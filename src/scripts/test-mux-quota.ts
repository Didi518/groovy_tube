import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'

import { db } from '@/db'
import { clerkAccountDeletions, muxVideoSlots, users, videos } from '@/db/schema'
import {
  MAX_MUX_VIDEOS,
  prepareMuxVideo,
  releaseAbandonedMuxVideoSlot,
  reserveMuxVideoSlot,
  releaseReservedMuxVideoSlot,
} from '@/lib/mux-quota'

async function testQuotaConcurrency() {
  const existingSlots = await db.select().from(muxVideoSlots)

  if (existingSlots.length > 0) {
    throw new Error('La table des réservations doit être vide.')
  }

  const videoIds = Array.from({ length: MAX_MUX_VIDEOS + 1 }, () =>
    randomUUID(),
  )

  try {
    const results = await Promise.allSettled(
      videoIds.map((id) => reserveMuxVideoSlot(id)),
    )

    const accepted = results.filter((result) => result.status === 'fulfilled')

    const rejected = results.filter((result) => result.status === 'rejected')

    const quotaRejected = rejected.filter(
      (result) =>
        result.reason instanceof TRPCError &&
        result.reason.code === 'TOO_MANY_REQUESTS',
    )

    const slots = await db.select().from(muxVideoSlots)

    console.log({
      requested: videoIds.length,
      accepted: accepted.length,
      rejected: rejected.length,
      quotaRejected: quotaRejected.length,
      occupiedSlots: slots.length,
    })

    if (
      accepted.length !== MAX_MUX_VIDEOS ||
      quotaRejected.length !== 1 ||
      slots.length !== MAX_MUX_VIDEOS
    ) {
      throw new Error('Le test du quota a échoué.')
    }

    console.log('Quota concurrency test: PASSED')
  } finally {
    await Promise.all(videoIds.map((id) => releaseReservedMuxVideoSlot(id)))

    const remainingSlots = await db.select().from(muxVideoSlots)

    console.log('Remaining slots:', remainingSlots.length)
    assert.equal(remainingSlots.length, 0)
  }
}

async function getSlot(videoId: string) {
  const [slot] = await db.select().from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))
  return slot
}

async function getVideo(videoId: string) {
  const [video] = await db.select().from(videos)
    .where(eq(videos.id, videoId))
  return video
}

async function testPreparationConcurrency() {
  const userId = randomUUID()
  const clerkId = `test-${userId}`
  const videoIds: string[] = []
  const cutoff = new Date(Date.now() - 15 * 60 * 1000)
  const abandonedAt = new Date(Date.now() - 60 * 60 * 1000)

  async function reserve(abandoned = false) {
    const videoId = randomUUID()
    videoIds.push(videoId)
    await reserveMuxVideoSlot(videoId)

    if (abandoned) {
      await db.update(muxVideoSlots)
        .set({ updatedAt: abandonedAt })
        .where(eq(muxVideoSlots.videoId, videoId))
    }

    return videoId
  }

  async function cleanup(videoId: string) {
    // All resources in this test are local, generated fixtures.
    await db.delete(videos).where(eq(videos.id, videoId))
    await db.delete(muxVideoSlots).where(eq(muxVideoSlots.videoId, videoId))
  }

  async function assertPrepared(videoId: string) {
    const video = await getVideo(videoId)
    const slot = await getSlot(videoId)
    assert.ok(video)
    assert.equal(video.userId, userId)
    assert.equal(video.title, 'Sans titre')
    assert.equal(video.visibility, 'private')
    assert.equal(video.muxStatus, 'waiting')
    assert.equal(video.muxAssetId, null)
    assert.equal(video.muxUploadId, null)
    assert.equal(slot?.status, 'creating_upload')
    assert.equal(slot?.muxAssetId, null)
    assert.equal(slot?.muxUploadId, null)
  }

  try {
    await db.insert(users).values({
      id: userId,
      clerkId,
      name: 'Test Mux quota',
      imageUrl: 'https://example.invalid/avatar.png',
    })

    // 1. Preparation without a reservation must not create a video.
    const missingId = randomUUID()
    videoIds.push(missingId)
    assert.equal(await prepareMuxVideo(missingId, userId), false)
    assert.equal(await getVideo(missingId), undefined)
    assert.equal(await getSlot(missingId), undefined)
    console.log('[PASS] Missing reservation prevents preparation')

    // 2. A fresh reservation cannot be reclaimed.
    const freshId = await reserve()
    assert.equal(await releaseAbandonedMuxVideoSlot(freshId, cutoff), false)
    assert.equal((await getSlot(freshId))?.status, 'reserved')
    assert.equal(await getVideo(freshId), undefined)
    console.log('[PASS] Fresh reservation protected')

    // 3. Preparation succeeds exactly once.
    assert.equal(await prepareMuxVideo(freshId, userId), true)
    assert.equal(await prepareMuxVideo(freshId, userId), false)
    await assertPrepared(freshId)
    console.log('[PASS] Atomic preparation and duplicate protection')

    // Age the slot to prove that status, not only age, protects it.
    await db.update(muxVideoSlots).set({ updatedAt: abandonedAt })
      .where(eq(muxVideoSlots.videoId, freshId))
    assert.equal(await releaseAbandonedMuxVideoSlot(freshId, cutoff), false)
    await assertPrepared(freshId)
    console.log('[PASS] Prepared reservation protected from cleanup')
    await cleanup(freshId)

    // 5. Once cleanup wins, late preparation cannot insert a video.
    const expiredId = await reserve(true)
    assert.equal(await releaseAbandonedMuxVideoSlot(expiredId, cutoff), true)
    assert.equal(await prepareMuxVideo(expiredId, userId), false)
    assert.equal(await getSlot(expiredId), undefined)
    assert.equal(await getVideo(expiredId), undefined)
    console.log('[PASS] Abandoned reservation released before preparation')

    // 6. A reserved slot that already has a local video must be preserved.
    const existingId = await reserve(true)
    await db.insert(videos).values({
      id: existingId,
      userId,
      title: 'Test existing local video',
      muxStatus: 'waiting',
    })
    assert.equal(await releaseAbandonedMuxVideoSlot(existingId, cutoff), false)
    assert.equal((await getSlot(existingId))?.status, 'reserved')
    assert.ok(await getVideo(existingId))
    console.log('[PASS] Reservation with local video preserved')

    // 7. A failed INSERT must roll back the slot transition.
    // The existing video forces a primary-key conflict.
    await assert.rejects(() => prepareMuxVideo(existingId, userId))
    assert.equal((await getSlot(existingId))?.status, 'reserved')
    assert.equal((await getVideo(existingId))?.title, 'Test existing local video')
    console.log('[PASS] Failed insertion rolls back slot transition')
    await cleanup(existingId)

    // 8. Race preparation and cleanup in separate HTTP queries.
    // Alternate launch order; the database decides the winner.
    let preparationWins = 0
    let cleanupWins = 0

    for (let i = 0; i < 8; i++) {
      const id = await reserve(true)
      const prepare = () => prepareMuxVideo(id, userId)
      const release = () => releaseAbandonedMuxVideoSlot(id, cutoff)
      const results = await Promise.allSettled(
        i % 2 === 0 ? [prepare(), release()] : [release(), prepare()],
      )

      // Wait for both operations, even when one rejects.
      const [preparedResult, releasedResult] =
        i % 2 === 0 ? results : [results[1], results[0]]

      if (preparedResult.status === 'rejected') throw preparedResult.reason
      if (releasedResult.status === 'rejected') throw releasedResult.reason

      const prepared = preparedResult.value
      const released = releasedResult.value
      assert.notEqual(prepared, released, 'Exactly one operation must win')

      if (prepared) {
        preparationWins++
        await assertPrepared(id)
      } else {
        cleanupWins++
        assert.equal(await getVideo(id), undefined)
        assert.equal(await getSlot(id), undefined)
      }

      await cleanup(id)
    }

    assert.equal(preparationWins + cleanupWins, 8)
    console.log('[PASS] Preparation vs cleanup concurrency', {
      preparationWins,
      cleanupWins,
    })

    // 9. A deletion marker blocks new local preparations.
    await db.insert(clerkAccountDeletions).values({ clerkId })
    const blockedId = await reserve()
    assert.equal(await prepareMuxVideo(blockedId, userId), false)
    assert.equal(await getVideo(blockedId), undefined)
    assert.equal((await getSlot(blockedId))?.status, 'reserved')
    console.log('[PASS] Deleted account cannot prepare video')

    console.log('\nMux preparation concurrency test: PASSED')
  } finally {
    if (videoIds.length > 0) {
      await db.delete(videos).where(inArray(videos.id, videoIds))
      await db.delete(muxVideoSlots).where(inArray(muxVideoSlots.videoId, videoIds))
    }

    await db.delete(users).where(eq(users.id, userId))
    await db.delete(clerkAccountDeletions)
      .where(eq(clerkAccountDeletions.clerkId, clerkId))

    const remainingSlots = await db.select().from(muxVideoSlots)
      .where(inArray(muxVideoSlots.videoId, videoIds))
    const remainingVideos = await db.select({ id: videos.id }).from(videos)
      .where(inArray(videos.id, videoIds))
    const remainingUsers = await db.select({ id: users.id }).from(users)
      .where(eq(users.id, userId))
    const remainingMarkers = await db.select().from(clerkAccountDeletions)
      .where(eq(clerkAccountDeletions.clerkId, clerkId))

    console.log('Remaining test slots:', remainingSlots.length)
    console.log('Remaining test videos:', remainingVideos.length)
    console.log('Remaining test users:', remainingUsers.length)
    console.log('Remaining test deletion markers:', remainingMarkers.length)

    assert.equal(remainingSlots.length, 0)
    assert.equal(remainingVideos.length, 0)
    assert.equal(remainingUsers.length, 0)
    assert.equal(remainingMarkers.length, 0)
  }
}

async function main() {
  await testQuotaConcurrency()
  await testPreparationConcurrency()
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
