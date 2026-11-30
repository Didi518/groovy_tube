import Mux from '@mux/ts'
import { UTApi } from 'uploadthing/server'
import { and, eq, exists, inArray, isNull, notExists } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { muxVideoSlots, videos } from '@/db/schema'

async function cleanupVideoFiles(video: typeof videos.$inferSelect) {
  const fileKeys = [video.thumbnailKey, video.previewKey].filter(
    (key): key is string => Boolean(key),
  )

  if (fileKeys.length === 0) {
    return
  }

  const utapi = new UTApi()
  const result = await utapi.deleteFiles(fileKeys)

  if (!result.success) {
    throw new Error('UploadThing cleanup failed')
  }
}

async function cleanupAndDeleteVideo(video: typeof videos.$inferSelect) {
  await cleanupVideoFiles(video)

  const [deletedVideo] = await db
    .delete(videos)
    .where(
      and(
        eq(videos.id, video.id),
        video.thumbnailKey
          ? eq(videos.thumbnailKey, video.thumbnailKey)
          : isNull(videos.thumbnailKey),
        video.previewKey
          ? eq(videos.previewKey, video.previewKey)
          : isNull(videos.previewKey),
        video.muxAssetId
          ? eq(videos.muxAssetId, video.muxAssetId)
          : isNull(videos.muxAssetId),
        video.muxUploadId
          ? eq(videos.muxUploadId, video.muxUploadId)
          : isNull(videos.muxUploadId),
      ),
    )
    .returning({ id: videos.id })

  if (!deletedVideo) {
    const [remainingVideo] = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.id, video.id))

    if (remainingVideo) {
      throw new Error('Video changed during cleanup. Retry required.')
    }
  }
}

export async function finalizeDeletedMuxAsset(assetId: string) {
  const [slot] = await db
    .update(muxVideoSlots)
    .set({
      status: 'deleting',
      updatedAt: new Date(),
    })
    .where(eq(muxVideoSlots.muxAssetId, assetId))
    .returning()

  if (!slot) {
    return
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.id, slot.videoId))

  if (video) {
    if (video.muxAssetId && video.muxAssetId !== assetId) {
      throw new Error('Inconsistent Mux asset ID')
    }

    await cleanupAndDeleteVideo(video)
  }

  await db
    .delete(muxVideoSlots)
    .where(
      and(
        eq(muxVideoSlots.videoId, slot.videoId),
        eq(muxVideoSlots.muxAssetId, assetId),
        eq(muxVideoSlots.status, 'deleting'),
      ),
    )
}

export async function deleteMuxAsset(assetId: string) {
  try {
    await mux.video.assets.delete(assetId)
  } catch (error) {
    if (!(error instanceof Mux.NotFoundError)) {
      throw error
    }
  }

  await finalizeDeletedMuxAsset(assetId)
}

export async function deleteMuxUpload(videoId: string, uploadId: string) {
  const [slot] = await db
    .update(muxVideoSlots)
    .set({
      status: 'deleting',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(muxVideoSlots.videoId, videoId),
        eq(muxVideoSlots.muxUploadId, uploadId),
        isNull(muxVideoSlots.muxAssetId),
        inArray(muxVideoSlots.status, ['uploading', 'deleting']),
      ),
    )
    .returning()

  if (!slot) {
    throw new Error('Invalid upload reservation')
  }

  let upload = await mux.video.uploads.retrieve(uploadId)

  if (upload.status === 'waiting') {
    try {
      upload = await mux.video.uploads.cancel(uploadId)
    } catch {
      upload = await mux.video.uploads.retrieve(uploadId)
    }
  }

  if (upload.asset_id) {
    const [updatedSlot] = await db
      .update(muxVideoSlots)
      .set({
        muxAssetId: upload.asset_id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(muxVideoSlots.videoId, videoId),
          eq(muxVideoSlots.muxUploadId, uploadId),
          eq(muxVideoSlots.status, 'deleting'),
          isNull(muxVideoSlots.muxAssetId),
        ),
      )
      .returning()

    if (!updatedSlot) {
      throw new Error('Unable to associate Mux asset')
    }

    await deleteMuxAsset(upload.asset_id)

    return
  }

  if (upload.status !== 'cancelled' && upload.status !== 'timed_out') {
    throw new Error(`Unresolved Mux upload: ${upload.status}`)
  }

  await finalizeInactiveMuxUpload(uploadId)
}

export async function finalizeInactiveMuxUpload(uploadId: string) {
  const [slot] = await db
    .update(muxVideoSlots)
    .set({
      status: 'deleting',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(muxVideoSlots.muxUploadId, uploadId),
        isNull(muxVideoSlots.muxAssetId),
        inArray(muxVideoSlots.status, ['uploading', 'deleting']),
      ),
    )
    .returning()

  if (!slot) {
    return
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.id, slot.videoId))

  if (video) {
    if (video.muxAssetId) {
      throw new Error('Unexpected Mux asset')
    }

    await cleanupAndDeleteVideo(video)
  }

  await db
    .delete(muxVideoSlots)
    .where(
      and(
        eq(muxVideoSlots.videoId, slot.videoId),
        eq(muxVideoSlots.muxUploadId, uploadId),
        eq(muxVideoSlots.status, 'deleting'),
        isNull(muxVideoSlots.muxAssetId),
      ),
    )
}

async function discardReservedMuxVideo(videoId: string) {
  const reservedSlot = and(
    eq(muxVideoSlots.videoId, videoId),
    eq(muxVideoSlots.status, 'reserved'),
    isNull(muxVideoSlots.muxAssetId),
    isNull(muxVideoSlots.muxUploadId),
  )

  await db.batch([
    // Verrouillage de la réservation pendant la transaction
    db.update(muxVideoSlots).set({ updatedAt: new Date() }).where(reservedSlot),

    // Suppression uniquement en l'absence de ressources distantes
    db
      .delete(videos)
      .where(
        and(
          eq(videos.id, videoId),
          isNull(videos.muxAssetId),
          isNull(videos.muxUploadId),
          isNull(videos.muxPlaybackId),
          isNull(videos.thumbnailKey),
          isNull(videos.previewKey),
          exists(
            db
              .select({ slot: muxVideoSlots.slot })
              .from(muxVideoSlots)
              .where(reservedSlot),
          ),
        ),
      ),

    // Libération uniquement si la vidéo locale a disparu
    db
      .delete(muxVideoSlots)
      .where(
        and(
          reservedSlot,
          notExists(
            db
              .select({ id: videos.id })
              .from(videos)
              .where(eq(videos.id, videoId)),
          ),
        ),
      ),
  ])
}

export async function deleteMuxVideo(videoId: string) {
  const [video] = await db.select().from(videos).where(eq(videos.id, videoId))

  const [slot] = await db
    .select()
    .from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))

  // Vidéo déjà intégralement supprimée
  if (!video && !slot) {
    return true
  }

  // État incohérent : aucune suppression aveugle
  if (!video || !slot) {
    return false
  }

  if (
    (video.muxAssetId && video.muxAssetId !== slot.muxAssetId) ||
    (video.muxUploadId && video.muxUploadId !== slot.muxUploadId)
  ) {
    return false
  }

  if (slot.status === 'reserved') {
    await discardReservedMuxVideo(videoId)
  } else if (slot.muxAssetId) {
    const [deletingSlot] = await db
      .update(muxVideoSlots)
      .set({
        status: 'deleting',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(muxVideoSlots.videoId, videoId),
          eq(muxVideoSlots.muxAssetId, slot.muxAssetId),
          inArray(muxVideoSlots.status, ['asset_created', 'deleting']),
        ),
      )
      .returning()

    if (!deletingSlot) {
      return false
    }

    await deleteMuxAsset(slot.muxAssetId)
  } else if (
    slot.muxUploadId &&
    ['uploading', 'deleting'].includes(slot.status)
  ) {
    await deleteMuxUpload(videoId, slot.muxUploadId)
  } else {
    return false
  }

  const [remainingVideo] = await db
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.id, videoId))

  const [remainingSlot] = await db
    .select({ slot: muxVideoSlots.slot })
    .from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))

  return !remainingVideo && !remainingSlot
}
