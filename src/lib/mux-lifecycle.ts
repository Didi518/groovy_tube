import Mux from '@mux/ts'
import { UTApi } from 'uploadthing/server'
import { and, eq, inArray, isNull } from 'drizzle-orm'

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

    await cleanupVideoFiles(video)

    await db.delete(videos).where(eq(videos.id, slot.videoId))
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

    await cleanupVideoFiles(video)

    await db.delete(videos).where(eq(videos.id, slot.videoId))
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
