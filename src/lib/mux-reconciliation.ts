import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { syncMuxAssetSlot } from '@/lib/mux-quota'
import { muxVideoSlots, videos } from '@/db/schema'
import {
  deleteMuxAsset,
  deleteMuxUpload,
  finalizeInactiveMuxUpload,
} from '@/lib/mux-lifecycle'

async function recoverMuxAsset(
  videoId: string,
  uploadId: string,
  assetId: string,
) {
  const asset = await mux.video.assets.retrieve(assetId)

  if (asset.passthrough !== videoId) {
    throw new Error('Inconsistent asset passthrough')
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
  }

  for (const slot of slots) {
    try {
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
        report.assetFound++

        const [video] = await db
          .select()
          .from(videos)
          .where(eq(videos.id, slot.videoId))

        if (!video) {
          report.orphaned++
          continue
        }

        const matchingIds =
          video.muxAssetId === slot.muxAssetId &&
          video.muxUploadId === slot.muxUploadId

        const isComplete =
          matchingIds &&
          (video.muxStatus === 'errored' ||
            (video.muxStatus === 'ready' &&
              video.muxPlaybackId &&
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
            slot.muxAssetId,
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
        report.unresolved++
        continue
      }

      const upload = await mux.video.uploads.retrieve(slot.muxUploadId)

      if (upload.asset_id) {
        report.assetFound++

        if (!dryRun) {
          const recovered = await recoverMuxAsset(
            slot.videoId,
            upload.id,
            upload.asset_id,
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
