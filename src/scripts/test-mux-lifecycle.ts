import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { muxVideoSlots } from '@/db/schema'
import {
  reserveMuxVideoSlot,
  releaseReservedMuxVideoSlot,
  syncMuxAssetSlot,
} from '@/lib/mux-quota'
import {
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

async function main() {
  const existingSlots = await db.select().from(muxVideoSlots)

  assert.equal(
    existingSlots.length,
    0,
    'La table des réservations doit être vide.',
  )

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

    // 9. Simulation d'une suppression distante confirmée
    await finalizeDeletedMuxAsset(assetId)

    assert.equal(await getSlot(videoId), undefined)
    console.log('[PASS] Deleted asset slot released')

    // 10. Réutilisation du slot
    const secondReservation = await reserveMuxVideoSlot(secondVideoId)

    assert.equal(secondReservation.slot, reservation.slot)
    console.log('[PASS] Slot successfully reused')

    // 11. Ancien événement de suppression
    await finalizeDeletedMuxAsset(assetId)

    assert.ok(await getSlot(secondVideoId))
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

    // 13. Annulation reçue une seconde fois
    await finalizeInactiveMuxUpload(secondUploadId)

    assert.equal(await getSlot(secondVideoId), undefined)
    console.log('[PASS] Duplicate cancellation event')

    console.log('\nMux lifecycle test: PASSED')
  } finally {
    await db
      .delete(muxVideoSlots)
      .where(inArray(muxVideoSlots.videoId, [videoId, secondVideoId]))

    const remainingSlots = await db.select().from(muxVideoSlots)

    console.log('Remaining slots:', remainingSlots.length)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
