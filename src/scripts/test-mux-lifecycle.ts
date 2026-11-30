import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { muxVideoSlots, users, videos } from '@/db/schema'
import {
  reserveMuxVideoSlot,
  releaseReservedMuxVideoSlot,
  syncMuxAssetSlot,
} from '@/lib/mux-quota'
import {
  deleteMuxVideo,
  finalizeDeletedMuxAsset,
  finalizeInactiveMuxUpload,
} from '@/lib/mux-lifecycle'

async function getSlot(videoId: string) {
  const [slot] = await db
    .select()
    .from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))

  return slot
}

async function getVideo(videoId: string) {
  const [video] = await db.select().from(videos).where(eq(videos.id, videoId))

  return video
}

function hasForeignKeyViolation(error: unknown): boolean {
  const seen = new Set<object>()

  while (typeof error === 'object' && error !== null && !seen.has(error)) {
    seen.add(error)

    const current = error as {
      code?: string
      constraint?: string
      cause?: unknown
    }

    if (
      (current.code === '23001' || current.code === '23503') &&
      current.constraint === 'videos_user_id_users_id_fk'
    ) {
      return true
    }

    error = current.cause
  }

  return false
}

async function main() {
  // Ce script ne doit jamais contacter Mux, même en cas de régression.
  const forbidMuxCall = (): never => {
    throw new Error('Unexpected external Mux API call during test')
  }

  mux.video.assets.delete = forbidMuxCall
  mux.video.uploads.retrieve = forbidMuxCall
  mux.video.uploads.cancel = forbidMuxCall

  const existingSlots = await db.select().from(muxVideoSlots)

  assert.equal(
    existingSlots.length,
    0,
    'La table des réservations doit être vide.',
  )

  const userId = randomUUID()
  const videoId = randomUUID()
  const secondVideoId = randomUUID()
  const uploadId = `test-upload-${randomUUID()}`
  const assetId = `test-asset-${randomUUID()}`
  const secondUploadId = `test-upload-${randomUUID()}`

  const asset = {
    id: assetId,
    upload_id: uploadId,
    passthrough: videoId,
  }

  try {
    // Données fictives : aucune clé UploadThing, aucun asset distant.
    await db.insert(users).values({
      id: userId,
      clerkId: `test-${userId}`,
      name: 'Mux lifecycle test',
      imageUrl: 'https://example.com/avatar.png',
    })

    await db.insert(videos).values([
      {
        id: videoId,
        userId,
        title: 'Test asset deletion',
        muxUploadId: uploadId,
        muxStatus: 'waiting',
        visibility: 'private',
      },
      {
        id: secondVideoId,
        userId,
        title: 'Test upload cancellation',
        muxUploadId: secondUploadId,
        muxStatus: 'waiting',
        visibility: 'private',
      },
    ])

    // PostgreSQL doit refuser la suppression d'un compte avec des vidéos.
    await assert.rejects(async () => {
      await db.delete(users).where(eq(users.id, userId))
    }, hasForeignKeyViolation)
    assert.ok(await getVideo(videoId))
    assert.ok(await getVideo(secondVideoId))
    console.log('[PASS] Account deletion restricted')

    // 1. Réservation initiale
    const reservation = await reserveMuxVideoSlot(videoId)

    assert.equal(reservation.status, 'reserved')
    console.log('[PASS] Slot reservation')

    // 2. Simulation d'une création d'upload
    await db
      .update(muxVideoSlots)
      .set({
        status: 'uploading',
        muxUploadId: uploadId,
      })
      .where(eq(muxVideoSlots.videoId, videoId))

    // 3. Protection contre une libération prématurée
    await releaseReservedMuxVideoSlot(videoId)

    assert.equal((await getSlot(videoId))?.status, 'uploading')
    console.log('[PASS] Premature release prevented')

    // 4. Synchronisation de l'asset
    const synced = await syncMuxAssetSlot(asset)

    assert.equal(synced?.status, 'asset_created')
    assert.equal(synced?.muxAssetId, assetId)
    await db
      .update(videos)
      .set({ muxAssetId: assetId, muxStatus: 'ready' })
      .where(eq(videos.id, videoId))

    console.log('[PASS] Asset synchronization')

    // 5. Webhook dupliqué
    const duplicate = await syncMuxAssetSlot(asset)

    assert.equal(duplicate?.muxAssetId, assetId)
    console.log('[PASS] Duplicate asset event')

    // 6. Identifiants incohérents
    const invalid = await syncMuxAssetSlot({
      ...asset,
      id: `invalid-${randomUUID()}`,
    })

    assert.equal(invalid, null)
    console.log('[PASS] Inconsistent asset rejected')

    // 7. Un upload avec asset ne peut pas être libéré
    // par la finalisation d'un upload inactif
    await finalizeInactiveMuxUpload(uploadId)

    assert.equal((await getSlot(videoId))?.muxAssetId, assetId)
    console.log('[PASS] Active asset protected')

    // 8. Passage en suppression
    await db
      .update(muxVideoSlots)
      .set({ status: 'deleting' })
      .where(eq(muxVideoSlots.videoId, videoId))

    const lateEvent = await syncMuxAssetSlot(asset)

    assert.equal(lateEvent, null)
    console.log('[PASS] Deleting slot protected')

    // Une incohérence entre vidéo et slot ne doit pas déclencher d'appel Mux
    // ni permettre une finalisation destructive.
    const inconsistentAssetId = `invalid-${randomUUID()}`

    await db
      .update(videos)
      .set({ muxAssetId: inconsistentAssetId })
      .where(eq(videos.id, videoId))

    assert.equal(await deleteMuxVideo(videoId), false)

    await assert.rejects(
      () => finalizeDeletedMuxAsset(assetId),
      /Inconsistent Mux asset ID/,
    )

    assert.equal((await getVideo(videoId))?.muxAssetId, inconsistentAssetId)
    assert.equal((await getSlot(videoId))?.muxAssetId, assetId)
    assert.equal((await getSlot(videoId))?.status, 'deleting')
    console.log('[PASS] Inconsistent video references preserved')

    await db
      .update(videos)
      .set({ muxAssetId: assetId })
      .where(eq(videos.id, videoId))

    // 9. Simulation d'une suppression distante confirmée
    await finalizeDeletedMuxAsset(assetId)

    assert.equal(await getSlot(videoId), undefined)
    console.log('[PASS] Deleted asset slot released')

    assert.equal(await getVideo(videoId), undefined)
    console.log('[PASS] Deleted asset video removed')

    // 10. Réutilisation du slot
    const secondReservation = await reserveMuxVideoSlot(secondVideoId)

    assert.equal(secondReservation.slot, reservation.slot)
    console.log('[PASS] Slot successfully reused')

    // 11. Ancien événement de suppression
    await finalizeDeletedMuxAsset(assetId)

    assert.ok(await getSlot(secondVideoId))
    assert.ok(await getVideo(secondVideoId))
    console.log('[PASS] Reused slot protected')

    // 12. Simulation d'un upload abandonné
    await db
      .update(muxVideoSlots)
      .set({
        status: 'uploading',
        muxUploadId: secondUploadId,
      })
      .where(eq(muxVideoSlots.videoId, secondVideoId))

    await finalizeInactiveMuxUpload(secondUploadId)

    assert.equal(await getSlot(secondVideoId), undefined)
    console.log('[PASS] Inactive upload slot released')

    assert.equal(await getVideo(secondVideoId), undefined)
    console.log('[PASS] Cancelled upload video removed')

    // 13. Annulation reçue une seconde fois
    await finalizeInactiveMuxUpload(secondUploadId)

    assert.equal(await getSlot(secondVideoId), undefined)
    console.log('[PASS] Duplicate cancellation event')

    assert.equal(await deleteMuxVideo(videoId), true)
    assert.equal(await deleteMuxVideo(secondVideoId), true)
    console.log('[PASS] Completed video deletion is idempotent')

    console.log('\nMux lifecycle test: PASSED')
  } finally {
    await db
      .delete(muxVideoSlots)
      .where(inArray(muxVideoSlots.videoId, [videoId, secondVideoId]))

    // RESTRICT impose de supprimer les vidéos fictives avant le compte.
    await db.delete(videos).where(inArray(videos.id, [videoId, secondVideoId]))

    await db.delete(users).where(eq(users.id, userId))

    const remainingVideos = await db
      .select({ id: videos.id })
      .from(videos)
      .where(inArray(videos.id, [videoId, secondVideoId]))

    const remainingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))

    const remainingSlots = await db.select().from(muxVideoSlots)

    console.log('Remaining slots:', remainingSlots.length)
    console.log('Remaining test videos:', remainingVideos.length)
    console.log('Remaining test users:', remainingUsers.length)

    assert.equal(
      remainingSlots.filter(
        (slot) => slot.videoId === videoId || slot.videoId === secondVideoId,
      ).length,
      0,
    )
    assert.equal(remainingVideos.length, 0)
    assert.equal(remainingUsers.length, 0)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
