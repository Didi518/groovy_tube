import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { and, eq, inArray, isNull, lt, notExists, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { muxVideoSlots, videos } from '@/db/schema'
import { hasActiveAccount } from '@/lib/account-access'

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

export async function prepareMuxVideo(videoId: string, userId: string) {
  const result = await db.execute(sql`
    WITH claimed_slot AS (
      UPDATE ${muxVideoSlots}
      SET
        status = 'creating_upload',
        updated_at = NOW()
      WHERE video_id = ${videoId}::uuid
        AND status = 'reserved'
        AND mux_asset_id IS NULL
        AND mux_upload_id IS NULL
        AND ${hasActiveAccount(userId)}
      RETURNING video_id
    )
    INSERT INTO ${videos} (
      id,
      user_id,
      title,
      mux_status
    )
    SELECT
      video_id,
      ${userId}::uuid,
      'Sans titre',
      'waiting'
    FROM claimed_slot
    RETURNING id
  `)

  return result.rows.length === 1
}

export async function releaseAbandonedMuxVideoSlot(
  videoId: string,
  cutoff: Date,
) {
  const [releasedSlot] = await db
    .delete(muxVideoSlots)
    .where(
      and(
        eq(muxVideoSlots.videoId, videoId),
        eq(muxVideoSlots.status, 'reserved'),
        isNull(muxVideoSlots.muxAssetId),
        isNull(muxVideoSlots.muxUploadId),
        lt(muxVideoSlots.updatedAt, cutoff),
        notExists(
          db
            .select({ id: videos.id })
            .from(videos)
            .where(eq(videos.id, videoId)),
        ),
      ),
    )
    .returning({ slot: muxVideoSlots.slot })

  return Boolean(releasedSlot)
}
