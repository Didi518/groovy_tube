import Mux from '@mux/ts'
import { and, eq, exists, inArray, isNull, lt, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { muxVideoSlots, videos } from '@/db/schema'
import { syncMuxAssetSlot, releaseAbandonedMuxVideoSlot } from '@/lib/mux-quota'
import {
  deleteMuxAsset,
  deleteMuxUpload,
  finalizeDeletedMuxAsset,
  finalizeInactiveMuxUpload,
} from '@/lib/mux-lifecycle'

const RESERVED_SLOT_TTL_MS = 15 * 60 * 1000
const UPLOAD_SCAN_PAGE_SIZE = 25
const UPLOAD_SCAN_MAX_PAGES = 4

async function indexMuxUploads() {
  const index = new Map<string, Set<string>>()

  for (let page = 1; page <= UPLOAD_SCAN_MAX_PAGES; page++) {
    const uploads = await mux.video.uploads.list(
      {
        page,
        limit: UPLOAD_SCAN_PAGE_SIZE,
      },
      {
        maxRetries: 0,
        timeout: 5000,
      },
    )

    for (const upload of uploads.data) {
      const videoId = upload.new_asset_settings?.passthrough

      if (!videoId) {
        continue
      }

      const ids = index.get(videoId) ?? new Set<string>()

      ids.add(upload.id)
      index.set(videoId, ids)
    }

    if (uploads.data.length < UPLOAD_SCAN_PAGE_SIZE) {
      return index
    }
  }

  // Recherche potentiellement incomplète
  return null
}

async function recoverMuxUploadId(
  videoId: string,
  uploadId: string,
  cutoff: Date,
) {
  const compatibleVideo = and(
    eq(videos.id, videoId),
    isNull(videos.muxAssetId),
    or(isNull(videos.muxUploadId), eq(videos.muxUploadId, uploadId)),
  )

  const [claimedSlots, updatedVideos] = await db.batch([
    db
      .update(muxVideoSlots)
      .set({
        muxUploadId: uploadId,
        status: 'uploading',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(muxVideoSlots.videoId, videoId),
          inArray(muxVideoSlots.status, ['creating_upload', 'uncertain']),
          isNull(muxVideoSlots.muxUploadId),
          isNull(muxVideoSlots.muxAssetId),
          lt(muxVideoSlots.updatedAt, cutoff),
          exists(
            db.select({ id: videos.id }).from(videos).where(compatibleVideo),
          ),
        ),
      )
      .returning({ slot: muxVideoSlots.slot }),

    db
      .update(videos)
      .set({
        muxUploadId: uploadId,
        updatedAt: new Date(),
      })
      .where(
        and(
          compatibleVideo,
          exists(
            db
              .select({ slot: muxVideoSlots.slot })
              .from(muxVideoSlots)
              .where(
                and(
                  eq(muxVideoSlots.videoId, videoId),
                  eq(muxVideoSlots.muxUploadId, uploadId),
                  eq(muxVideoSlots.status, 'uploading'),
                ),
              ),
          ),
        ),
      )
      .returning({ id: videos.id }),
  ])

  return claimedSlots.length === 1 && updatedVideos.length === 1
}

async function retrieveMuxAsset(assetId: string) {
  try {
    return await mux.video.assets.retrieve(assetId, {
      maxRetries: 0,
      timeout: 5000,
    })
  } catch (error) {
    if (error instanceof Mux.NotFoundError) {
      return null
    }

    throw error
  }
}

async function recoverMuxAsset(
  videoId: string,
  uploadId: string,
  asset: Awaited<ReturnType<typeof mux.video.assets.retrieve>>,
) {
  if (
    asset.passthrough !== videoId ||
    (asset.upload_id && asset.upload_id !== uploadId)
  ) {
    throw new Error('Inconsistent asset references')
  }

  const slot = await syncMuxAssetSlot({
    id: asset.id,
    upload_id: uploadId,
    passthrough: asset.passthrough,
  })

  if (!slot) {
    return false
  }

  const playbackId = asset.playback_ids?.[0]?.id

  const thumbnailUrl = playbackId
    ? `https://image.mux.com/${playbackId}/thumbnail.jpg`
    : undefined

  const previewUrl = playbackId
    ? `https://image.mux.com/${playbackId}/animated.gif`
    : undefined

  const [video] = await db
    .update(videos)
    .set({
      muxAssetId: asset.id,
      muxUploadId: uploadId,
      muxPlaybackId: playbackId,
      muxStatus: sql`
        CASE
          WHEN ${asset.status} = 'preparing'
            AND ${videos.muxStatus} IN ('ready', 'errored')
          THEN ${videos.muxStatus}
          ELSE ${asset.status}
        END
      `,
      duration:
        asset.duration !== undefined
          ? Math.round(asset.duration * 1000)
          : undefined,
      thumbnailUrl: thumbnailUrl
        ? sql<string>`
            COALESCE(${videos.thumbnailUrl}, ${thumbnailUrl})
          `
        : undefined,
      previewUrl: previewUrl
        ? sql<string>`
            COALESCE(${videos.previewUrl}, ${previewUrl})
          `
        : undefined,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(videos.id, videoId),
        or(isNull(videos.muxAssetId), eq(videos.muxAssetId, asset.id)),
        or(isNull(videos.muxUploadId), eq(videos.muxUploadId, uploadId)),
      ),
    )
    .returning()

  return Boolean(video)
}

export async function reconcileMuxUploads(dryRun = true) {
  const cutoff = new Date(Date.now() - RESERVED_SLOT_TTL_MS)
  const slots = await db
    .select()
    .from(muxVideoSlots)
    .where(
      inArray(muxVideoSlots.status, [
        'reserved',
        'creating_upload',
        'uploading',
        'asset_created',
        'uncertain',
        'deleting',
      ]),
    )

  const report = {
    inspected: slots.length,
    waiting: 0,
    inactive: 0,
    assetFound: 0,
    finalized: 0,
    unresolved: 0,
    failed: 0,
    recovered: 0,
    healthy: 0,
    orphaned: 0,
    pendingDeletion: 0,
    freshReservations: 0,
    abandonedReservations: 0,
    uploadCandidates: 0,
    recoveredUploadIds: 0,
    missingAssets: 0,
  }

  let uploadIndex: ReturnType<typeof indexMuxUploads> | undefined

  for (const slot of slots) {
    try {
      if (slot.status === 'reserved') {
        if (slot.muxAssetId || slot.muxUploadId) {
          report.unresolved++
          continue
        }

        if (slot.updatedAt >= cutoff) {
          report.freshReservations++
          continue
        }

        const [video] = await db
          .select({ id: videos.id })
          .from(videos)
          .where(eq(videos.id, slot.videoId))

        if (video) {
          report.unresolved++
          continue
        }

        report.abandonedReservations++

        if (!dryRun) {
          const released = await releaseAbandonedMuxVideoSlot(
            slot.videoId,
            cutoff,
          )

          if (released) {
            report.finalized++
          } else {
            report.unresolved++
          }
        }

        continue
      }

      if (slot.status === 'deleting') {
        report.pendingDeletion++

        if (!dryRun) {
          if (slot.muxAssetId) {
            await deleteMuxAsset(slot.muxAssetId)
          } else if (slot.muxUploadId) {
            await deleteMuxUpload(slot.videoId, slot.muxUploadId)
          } else {
            report.unresolved++
            continue
          }

          const [remainingSlot] = await db
            .select({ slot: muxVideoSlots.slot })
            .from(muxVideoSlots)
            .where(eq(muxVideoSlots.videoId, slot.videoId))

          if (!remainingSlot) {
            report.finalized++
          } else {
            report.unresolved++
          }
        }

        continue
      }

      if (slot.muxAssetId) {
        const [video] = await db
          .select()
          .from(videos)
          .where(eq(videos.id, slot.videoId))

        if (
          video &&
          ((video.muxAssetId && video.muxAssetId !== slot.muxAssetId) ||
            (video.muxUploadId && video.muxUploadId !== slot.muxUploadId))
        ) {
          report.unresolved++
          continue
        }

        const asset = await retrieveMuxAsset(slot.muxAssetId)

        if (!asset) {
          report.missingAssets++

          if (!dryRun) {
            if (!slot.muxUploadId) {
              report.unresolved++
              continue
            }

            // Vérification supplémentaire de l'association distante
            const upload = await mux.video.uploads.retrieve(
              slot.muxUploadId,
              {
                maxRetries: 0,
                timeout: 5000,
              },
            )

            if (
              upload.asset_id !== slot.muxAssetId ||
              upload.new_asset_settings?.passthrough !== slot.videoId
            ) {
              report.unresolved++
              continue
            }

            await finalizeDeletedMuxAsset(slot.muxAssetId)

            const [remainingSlot] = await db
              .select({ slot: muxVideoSlots.slot })
              .from(muxVideoSlots)
              .where(eq(muxVideoSlots.videoId, slot.videoId))

            if (!remainingSlot) {
              report.finalized++
            } else {
              report.unresolved++
            }
          }

          continue
        }

        if (
          asset.id !== slot.muxAssetId ||
          asset.passthrough !== slot.videoId ||
          (asset.upload_id && asset.upload_id !== slot.muxUploadId)
        ) {
          report.unresolved++
          continue
        }

        report.assetFound++

        if (!video) {
          report.orphaned++
          continue
        }

        const matchingIds =
          video.muxAssetId === slot.muxAssetId &&
          video.muxUploadId === slot.muxUploadId

        const isComplete =
          matchingIds &&
          video.muxStatus === asset.status &&
          (video.muxStatus === 'errored' ||
            (video.muxStatus === 'ready' &&
              video.muxPlaybackId &&
              video.muxPlaybackId === asset.playback_ids?.[0]?.id &&
              video.thumbnailUrl &&
              video.previewUrl))

        if (isComplete) {
          report.healthy++
          continue
        }

        if (!slot.muxUploadId) {
          report.unresolved++
          continue
        }

        if (!dryRun) {
          const recovered = await recoverMuxAsset(
            slot.videoId,
            slot.muxUploadId,
            asset,
          )

          if (recovered) {
            report.recovered++
          } else {
            report.unresolved++
          }
        }

        continue
      }

      if (!slot.muxUploadId) {
        if (
          !['creating_upload', 'uncertain'].includes(slot.status) ||
          slot.updatedAt >= cutoff
        ) {
          report.unresolved++
          continue
        }

        const index = await (uploadIndex ??= indexMuxUploads())

        const matches = index?.get(slot.videoId)

        if (!matches || matches.size !== 1) {
          report.unresolved++
          continue
        }

        const [uploadId] = matches

        report.uploadCandidates++

        if (!dryRun) {
          const recovered = await recoverMuxUploadId(
            slot.videoId,
            uploadId,
            cutoff,
          )

          if (recovered) {
            report.recoveredUploadIds++
          } else {
            report.unresolved++
          }
        }

        continue
      }

      const upload = await mux.video.uploads.retrieve(slot.muxUploadId)

      if (upload.asset_id) {
        const asset = await retrieveMuxAsset(upload.asset_id)

        if (!asset) {
          report.missingAssets++
          report.unresolved++
          continue
        }

        report.assetFound++

        if (!dryRun) {
          const recovered = await recoverMuxAsset(
            slot.videoId,
            upload.id,
            asset,
          )

          if (recovered) {
            report.recovered++
          } else {
            report.unresolved++
          }
        }

        continue
      }

      if (upload.status === 'waiting') {
        report.waiting++
        continue
      }

      if (upload.status === 'cancelled' || upload.status === 'timed_out') {
        report.inactive++

        if (!dryRun && ['uploading', 'deleting'].includes(slot.status)) {
          await finalizeInactiveMuxUpload(upload.id)
          report.finalized++
        }

        continue
      }

      report.unresolved++
    } catch (error) {
      report.failed++

      console.error('Mux upload reconciliation failed', {
        videoId: slot.videoId,
        uploadId: slot.muxUploadId,
        error,
      })
    }
  }

  return { dryRun, ...report }
}
