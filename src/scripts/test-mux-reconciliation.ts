import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Mux from '@mux/ts'
import { UTApi } from 'uploadthing/server'
import { eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { muxVideoSlots, users, videos } from '@/db/schema'
import { reserveMuxVideoSlot } from '@/lib/mux-quota'
import { reconcileMuxUploads } from '@/lib/mux-reconciliation'

type SlotStatus = typeof muxVideoSlots.$inferSelect.status

type FakeUpload = {
  id: string
  status: 'waiting' | 'asset_created' | 'cancelled'
  asset_id?: string
  new_asset_settings: { passthrough: string }
}

type FakeAsset = {
  id: string
  upload_id: string
  passthrough: string
  status: 'ready'
  playback_ids: { id: string; policy: 'public' }[]
  duration: number
}

async function getSlot(videoId: string) {
  const [slot] = await db.select().from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))
  return slot
}

async function getVideo(id: string) {
  const [video] = await db.select().from(videos).where(eq(videos.id, id))
  return video
}

async function main() {
  assert.notEqual(process.env.MUX_UPLOADS_ENABLED, 'true', 'Disable uploads first')
  assert.notEqual(process.env.MAINTENANCE_ENABLED, 'true', 'Disable maintenance first')
  assert.equal((await db.select().from(muxVideoSlots)).length, 0,
    'Use an isolated development database without existing slots')

  const userId = randomUUID()
  const fixtureIds: string[] = []
  const uploads = new Map<string, FakeUpload>()
  const assets = new Map<string, FakeAsset>()
  const missingAssets = new Set<string>()
  const networkErrors = new Set<string>()
  const allowedDeletes = new Set<string>()
  const simulatedDeletes: string[] = []
  let listEntries: FakeUpload[] = []
  let listCalls = 0
  let incompleteListing = false
  let unexpectedCalls = 0

  const originals = {
    list: mux.video.uploads.list,
    retrieveUpload: mux.video.uploads.retrieve,
    createUpload: mux.video.uploads.create,
    cancelUpload: mux.video.uploads.cancel,
    retrieveAsset: mux.video.assets.retrieve,
    deleteAsset: mux.video.assets.delete,
    deleteFiles: UTApi.prototype.deleteFiles,
  }

  function forbidden(message: string): never {
    unexpectedCalls++
    throw new Error(message)
  }

  // Deliberate test doubles: the code under test only awaits these methods.
  // Object.assign avoids pretending that a plain Promise is a real APIPromise.
  // These mocks are installed in this process only and never call Mux.
  Object.assign(mux.video.uploads, {
    list: async ({ page, limit }: { page: number; limit: number }) => {
      listCalls++
      if (incompleteListing) {
        return {
          data: Array.from({ length: limit }, (_, index) => ({
            id: `test-page-${page}-${index}`,
            status: 'waiting',
            new_asset_settings: { passthrough: 'unrelated-test-upload' },
          })).map((entry, index) =>
            page === 1 && index === 0 ? listEntries[0] : entry),
        }
      }
      return { data: listEntries.slice((page - 1) * limit, page * limit) }
    },
    retrieve: async (id: string) => uploads.get(id) ?? forbidden(`Unexpected upload lookup: ${id}`),
    create: () => forbidden('Unexpected Mux upload creation'),
    cancel: () => forbidden('Unexpected Mux upload cancellation'),
  })
  Object.assign(mux.video.assets, {
    retrieve: async (id: string) => {
      if (networkErrors.has(id)) throw new Error('Simulated Mux network failure')
      if (missingAssets.has(id)) {
        // Reproduce the instanceof branch without relying on SDK constructor internals.
        const error = new Error('Simulated Mux 404')
        Object.setPrototypeOf(error, Mux.NotFoundError.prototype)
        throw error
      }
      return assets.get(id) ?? forbidden(`Unexpected asset lookup: ${id}`)
    },
    delete: async (id: string) => {
      if (!allowedDeletes.has(id)) forbidden(`Unexpected asset deletion: ${id}`)
      simulatedDeletes.push(id)
      assets.delete(id)
    },
  })
  UTApi.prototype.deleteFiles = () => forbidden('Unexpected UploadThing deletion')

  async function fixture(status: SlotStatus, options: {
    old?: boolean
    localVideo?: boolean
    upload?: boolean
    asset?: boolean
    ready?: boolean
  } = {}) {
    const id = randomUUID()
    fixtureIds.push(id)
    const uploadId = `test-upload-${id}`
    const assetId = `test-asset-${id}`
    const playbackId = `test-playback-${id}`
    await reserveMuxVideoSlot(id)
    await db.update(muxVideoSlots).set({
      status,
      muxUploadId: options.upload ? uploadId : null,
      muxAssetId: options.asset ? assetId : null,
      updatedAt: new Date(Date.now() - (options.old ? 60 * 60 * 1000 : 0)),
    }).where(eq(muxVideoSlots.videoId, id))

    if (options.localVideo) {
      await db.insert(videos).values({
        id, userId, title: 'Reconciliation test', visibility: 'private',
        muxStatus: options.ready ? 'ready' : 'waiting',
        muxUploadId: options.upload ? uploadId : null,
        muxAssetId: options.asset ? assetId : null,
        muxPlaybackId: options.ready ? playbackId : null,
        thumbnailUrl: options.ready ? `https://image.mux.com/${playbackId}/thumbnail.jpg` : null,
        previewUrl: options.ready ? `https://image.mux.com/${playbackId}/animated.gif` : null,
        duration: options.ready ? 12000 : 0,
      })
    }

    const upload: FakeUpload = {
      id: uploadId, status: options.asset ? 'asset_created' : 'waiting',
      asset_id: options.asset ? assetId : undefined,
      new_asset_settings: { passthrough: id },
    }
    const asset: FakeAsset = {
      id: assetId, upload_id: uploadId, passthrough: id,
      status: 'ready', playback_ids: [{ id: playbackId, policy: 'public' }], duration: 12,
    }
    return { id, upload, asset, uploadId, assetId, playbackId }
  }

  async function cleanupFixtures() {
    if (fixtureIds.length === 0) return
    await db.delete(videos).where(inArray(videos.id, fixtureIds))
    await db.delete(muxVideoSlots).where(inArray(muxVideoSlots.videoId, fixtureIds))
  }

  async function assertAbsent(id: string) {
    assert.equal(await getSlot(id), undefined)
    assert.equal(await getVideo(id), undefined)
  }

  try {
    await db.insert(users).values({
      id: userId, clerkId: `test-${userId}`, name: 'Test reconciliation',
      imageUrl: 'https://example.invalid/avatar.png',
    })

    const fresh = await fixture('reserved')
    const abandoned = await fixture('reserved', { old: true })
    const recovered = await fixture('uncertain', { old: true, localVideo: true })
    const ambiguous = await fixture('uncertain', { old: true, localVideo: true })
    const unknown = await fixture('creating_upload', { old: true, localVideo: true })
    const healthy = await fixture('asset_created', { localVideo: true, upload: true, asset: true, ready: true })
    const missing = await fixture('asset_created', { localVideo: true, upload: true, asset: true, ready: true })
    const unconfirmed = await fixture('asset_created', { localVideo: true, upload: true, asset: true, ready: true })
    const network = await fixture('asset_created', { localVideo: true, upload: true, asset: true, ready: true })
    const deleting = await fixture('deleting', { localVideo: true, upload: true, asset: true })

    listEntries = [recovered.upload, ambiguous.upload, {
      ...ambiguous.upload, id: `test-duplicate-${randomUUID()}`,
    }]
    assets.set(healthy.assetId, healthy.asset)
    missingAssets.add(missing.assetId)
    missingAssets.add(unconfirmed.assetId)
    uploads.set(missing.uploadId, missing.upload)
    uploads.set(unconfirmed.uploadId, {
      ...unconfirmed.upload, new_asset_settings: { passthrough: randomUUID() },
    })
    networkErrors.add(network.assetId)
    allowedDeletes.add(deleting.assetId)

    // One network error is intentional in each pass.
    const snapshot = await Promise.all(fixtureIds.map(async id => ({
      slot: await getSlot(id), video: await getVideo(id),
    })))
    const preview = await reconcileMuxUploads()
    assert.equal(preview.dryRun, true)
    assert.equal(preview.inspected, 10)
    assert.equal(preview.freshReservations, 1)
    assert.equal(preview.abandonedReservations, 1)
    assert.equal(preview.uploadCandidates, 1)
    assert.equal(preview.healthy, 1)
    assert.equal(preview.missingAssets, 2)
    assert.equal(preview.pendingDeletion, 1)
    assert.equal(preview.failed, 1)
    assert.equal(preview.finalized, 0)
    assert.equal(preview.recoveredUploadIds, 0)
    assert.equal(simulatedDeletes.length, 0)
    assert.deepEqual(await Promise.all(fixtureIds.map(async id => ({
      slot: await getSlot(id), video: await getVideo(id),
    }))), snapshot)
    assert.equal(listCalls, 1)
    assert.equal(unexpectedCalls, 0)
    console.log('[PASS] Dry run preserves all database rows')

    const report = await reconcileMuxUploads(false)
    assert.equal(report.inspected, 10)
    assert.equal(report.finalized, 3)
    assert.equal(report.recoveredUploadIds, 1)
    assert.equal(report.healthy, 1)
    assert.equal(report.failed, 1)
    assert.equal(report.unresolved, 3)
    assert.equal(listCalls, 2)

    assert.equal((await getSlot(fresh.id))?.status, 'reserved')
    await assertAbsent(abandoned.id)
    console.log('[PASS] Fresh and abandoned reservations handled safely')

    assert.equal((await getSlot(recovered.id))?.status, 'uploading')
    assert.equal((await getSlot(recovered.id))?.muxUploadId, recovered.uploadId)
    assert.equal((await getVideo(recovered.id))?.muxUploadId, recovered.uploadId)
    console.log('[PASS] Lost upload ID recovered on both rows')

    for (const id of [ambiguous.id, unknown.id]) {
      assert.equal((await getSlot(id))?.muxUploadId, null)
      assert.ok(await getVideo(id))
    }
    console.log('[PASS] Ambiguous and unknown uploads preserved')

    assert.equal((await getSlot(healthy.id))?.status, 'asset_created')
    assert.equal((await getVideo(healthy.id))?.muxPlaybackId, healthy.playbackId)
    console.log('[PASS] Healthy remote asset verified')

    await assertAbsent(missing.id)
    console.log('[PASS] Corroborated missing asset finalized')

    assert.equal((await getSlot(unconfirmed.id))?.status, 'asset_created')
    assert.ok(await getVideo(unconfirmed.id))
    console.log('[PASS] Uncorroborated 404 preserves video and slot')

    assert.equal((await getSlot(network.id))?.status, 'asset_created')
    assert.ok(await getVideo(network.id))
    console.log('[PASS] Network failure preserves video and slot')

    await assertAbsent(deleting.id)
    assert.deepEqual(simulatedDeletes, [deleting.assetId])
    console.log('[PASS] Interrupted deletion resumed')
    assert.equal(unexpectedCalls, 0)

    // Start a second batch, retaining only this test's known UUIDs for cleanup.
    await cleanupFixtures()
    const pending = await fixture('uploading', { localVideo: true, upload: true })
    const cancelled = await fixture('uploading', { localVideo: true, upload: true })
    const incomplete = await fixture('uncertain', { old: true, localVideo: true })
    const orphan = await fixture('asset_created', { upload: true, asset: true })

    uploads.set(pending.uploadId, { ...pending.upload, status: 'asset_created', asset_id: pending.assetId })
    assets.set(pending.assetId, pending.asset)
    uploads.set(cancelled.uploadId, { ...cancelled.upload, status: 'cancelled' })
    assets.set(orphan.assetId, orphan.asset)
    listEntries = [incomplete.upload]
    incompleteListing = true
    listCalls = 0

    const second = await reconcileMuxUploads(false)
    assert.equal(second.inspected, 4)
    assert.equal(second.recovered, 1)
    assert.equal(second.finalized, 1)
    assert.equal(second.orphaned, 1)
    assert.equal(second.unresolved, 1)
    assert.equal(second.failed, 0)
    assert.equal(second.recoveredUploadIds, 0)
    assert.equal(listCalls, 4)

    assert.equal((await getSlot(pending.id))?.status, 'asset_created')
    assert.equal((await getSlot(pending.id))?.muxAssetId, pending.assetId)
    const recoveredVideo = await getVideo(pending.id)
    assert.equal(recoveredVideo?.muxAssetId, pending.assetId)
    assert.equal(recoveredVideo?.muxStatus, 'ready')
    assert.equal(recoveredVideo?.muxPlaybackId, pending.playbackId)
    assert.equal(recoveredVideo?.duration, 12000)
    assert.equal(recoveredVideo?.thumbnailUrl, `https://image.mux.com/${pending.playbackId}/thumbnail.jpg`)
    assert.equal(recoveredVideo?.previewUrl, `https://image.mux.com/${pending.playbackId}/animated.gif`)
    console.log('[PASS] Existing upload asset and metadata recovered')

    await assertAbsent(cancelled.id)
    console.log('[PASS] Cancelled upload finalized')

    assert.equal((await getSlot(incomplete.id))?.status, 'uncertain')
    assert.equal((await getSlot(incomplete.id))?.muxUploadId, null)
    assert.equal((await getVideo(incomplete.id))?.muxUploadId, null)
    console.log('[PASS] Incomplete pagination does not authorize recovery')

    assert.equal((await getSlot(orphan.id))?.status, 'asset_created')
    assert.equal(await getVideo(orphan.id), undefined)
    console.log('[PASS] Existing orphan asset reported, not deleted')
    assert.equal(unexpectedCalls, 0)
    assert.deepEqual(simulatedDeletes, [deleting.assetId])
  } finally {
    Object.assign(mux.video.uploads, {
      list: originals.list, retrieve: originals.retrieveUpload,
      create: originals.createUpload, cancel: originals.cancelUpload,
    })
    Object.assign(mux.video.assets, { retrieve: originals.retrieveAsset, delete: originals.deleteAsset })
    UTApi.prototype.deleteFiles = originals.deleteFiles

    await cleanupFixtures()
    await db.delete(users).where(eq(users.id, userId))
    const remainingSlots = fixtureIds.length ? await db.select().from(muxVideoSlots)
      .where(inArray(muxVideoSlots.videoId, fixtureIds)) : []
    const remainingVideos = fixtureIds.length ? await db.select().from(videos)
      .where(inArray(videos.id, fixtureIds)) : []
    const remainingUsers = await db.select().from(users).where(eq(users.id, userId))
    console.log('Remaining test slots:', remainingSlots.length)
    console.log('Remaining test videos:', remainingVideos.length)
    console.log('Remaining test users:', remainingUsers.length)
    console.log('Unexpected provider calls:', unexpectedCalls)
    assert.equal(remainingSlots.length, 0)
    assert.equal(remainingVideos.length, 0)
    assert.equal(remainingUsers.length, 0)
    assert.equal(unexpectedCalls, 0)
  }
  console.log('\nMux reconciliation test: PASSED')
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
