import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'

import { db } from '@/db'
import { muxVideoSlots } from '@/db/schema'

export const MAX_MUX_VIDEOS = 10

export async function reserveMuxVideoSlot(videoId: string) {
  const existingSlots = await db
    .select({ slot: muxVideoSlots.slot })
    .from(muxVideoSlots)

  const occupiedSlots = new Set(existingSlots.map(({ slot }) => slot))

  for (let slot = 1; slot <= MAX_MUX_VIDEOS; slot++) {
    if (occupiedSlots.has(slot)) {
      continue
    }

    const [reservation] = await db
      .insert(muxVideoSlots)
      .values({
        slot,
        videoId,
        status: 'reserved',
      })
      .onConflictDoNothing({
        target: muxVideoSlots.slot,
      })
      .returning()

    if (reservation) {
      return reservation
    }
  }

  throw new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: 'La plateforme a atteint sa capacité maximale de 10 vidéos.',
  })
}

export async function releaseReservedMuxVideoSlot(videoId: string) {
  await db
    .delete(muxVideoSlots)
    .where(
      and(
        eq(muxVideoSlots.videoId, videoId),
        eq(muxVideoSlots.status, 'reserved'),
      ),
    )
}

export async function syncMuxAssetSlot(data: {
  id: string
  upload_id?: string
  passthrough?: string
}) {
  const parsedVideoId = z.uuid().safeParse(data.passthrough)

  if (!parsedVideoId.success || !data.upload_id) {
    return null
  }

  const [slot] = await db
    .update(muxVideoSlots)
    .set({
      muxAssetId: data.id,
      muxUploadId: data.upload_id,
      status: 'asset_created',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(muxVideoSlots.videoId, parsedVideoId.data),
        inArray(muxVideoSlots.status, [
          'creating_upload',
          'uploading',
          'asset_created',
          'uncertain',
        ]),
        or(
          isNull(muxVideoSlots.muxUploadId),
          eq(muxVideoSlots.muxUploadId, data.upload_id),
        ),
        or(
          isNull(muxVideoSlots.muxAssetId),
          eq(muxVideoSlots.muxAssetId, data.id),
        ),
      ),
    )
    .returning()

  return slot ?? null
}
