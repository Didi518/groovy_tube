import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { mux } from '@/lib/mux'
import { reserveMuxVideoSlot } from '@/lib/mux-quota'
import { isClerkAccountDeleted } from '@/lib/account-access'
import { finalizeInactiveMuxUpload } from '@/lib/mux-lifecycle'
import {
  processAccountDeletion,
  reconcileAccountDeletions,
} from '@/lib/account-lifecycle'
import {
  clerkAccountDeletions,
  muxVideoSlots,
  users,
  videos,
  playlists,
  subscriptions,
} from '@/db/schema'

async function getUser(id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id))
  return user
}

async function getDeletion(clerkId: string) {
  const [deletion] = await db
    .select()
    .from(clerkAccountDeletions)
    .where(eq(clerkAccountDeletions.clerkId, clerkId))
  return deletion
}

async function getVideo(id: string) {
  const [video] = await db.select().from(videos).where(eq(videos.id, id))
  return video
}

async function getSlot(videoId: string) {
  const [slot] = await db
    .select()
    .from(muxVideoSlots)
    .where(eq(muxVideoSlots.videoId, videoId))
  return slot
}

async function main() {
  assert.notEqual(
    process.env.MUX_UPLOADS_ENABLED,
    'true',
    'Disable uploads first',
  )
  const existingSlots = await db.select().from(muxVideoSlots)
  assert.equal(existingSlots.length, 0, 'Use an isolated development database')

  const existingDeletions = await db.select().from(clerkAccountDeletions)

  assert.equal(
    existingDeletions.length,
    0,
    'Use an isolated database without existing deletion markers',
  )

  const activeId = randomUUID()
  const emptyId = randomUUID()
  const pendingId = randomUUID()
  const missingId = randomUUID()
  const recreatedId = randomUUID()
  const activeClerkId = `test-${activeId}`
  const emptyClerkId = `test-${emptyId}`
  const pendingClerkId = `test-${pendingId}`
  const missingClerkId = `test-${missingId}`
  const userIds = [activeId, emptyId, pendingId, recreatedId]
  const clerkIds = [activeClerkId, emptyClerkId, pendingClerkId, missingClerkId]

  const videoId = randomUUID()
  const reservedVideoId = randomUUID()
  const playlistId = randomUUID()
  const uploadId = `test-upload-${randomUUID()}`

  const originalDelete = mux.video.assets.delete
  const originalRetrieve = mux.video.uploads.retrieve
  const originalCancel = mux.video.uploads.cancel
  let remoteAttempts = 0

  const forbidMuxCall = (): never => {
    remoteAttempts++
    throw new Error('Unexpected external Mux API call during test')
  }

  mux.video.assets.delete = forbidMuxCall
  mux.video.uploads.retrieve = forbidMuxCall
  mux.video.uploads.cancel = forbidMuxCall

  try {
    await db.insert(users).values(
      [activeId, emptyId, pendingId].map((id) => ({
        id,
        clerkId: `test-${id}`,
        name: `Test ${id}`,
        imageUrl: 'https://example.invalid/avatar.png',
      })),
    )

    // 1. No deletion request: the account must remain untouched.
    assert.deepEqual(await processAccountDeletion(activeClerkId, false), {
      status: 'not_requested',
    })
    assert.ok(await getUser(activeId))
    assert.equal(await getDeletion(activeClerkId), undefined)
    console.log('[PASS] Active account protected')

    await db
      .insert(clerkAccountDeletions)
      .values([
        { clerkId: emptyClerkId },
        { clerkId: pendingClerkId },
        { clerkId: missingClerkId },
      ])

    await db.insert(playlists).values({
      id: playlistId,
      userId: emptyId,
      name: 'Test account lifecycle',
    })

    await db.insert(subscriptions).values([
      { viewerId: activeId, creatorId: emptyId },
      { viewerId: emptyId, creatorId: activeId },
    ])

    // 2. Default mode is read-only.
    assert.deepEqual(await processAccountDeletion(emptyClerkId), {
      status: 'dry_run',
      userExists: true,
      videoCount: 0,
      hasBanner: false,
      completed: false,
    })
    assert.ok(await getUser(emptyId))
    assert.equal((await getDeletion(emptyClerkId))?.completedAt, null)
    console.log('[PASS] Dry run preserves account and deletion marker')

    // 3. Account without remote resources can be finalized.
    assert.deepEqual(await processAccountDeletion(emptyClerkId, false), {
      status: 'completed',
    })
    assert.equal(await getUser(emptyId), undefined)
    assert.ok((await getDeletion(emptyClerkId))?.completedAt)
    assert.equal(await isClerkAccountDeleted(emptyClerkId), true)
    console.log('[PASS] Account without remote resources deleted')

    // 4. Local dependent records are cleaned by the existing foreign keys.
    const remainingPlaylists = await db
      .select()
      .from(playlists)
      .where(eq(playlists.id, playlistId))

    const remainingSubscriptions = await db
      .select()
      .from(subscriptions)
      .where(inArray(subscriptions.viewerId, [emptyId]))

    const remainingCreatorSubscriptions = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.creatorId, emptyId))

    assert.equal(remainingPlaylists.length, 0)
    assert.equal(remainingSubscriptions.length, 0)
    assert.equal(remainingCreatorSubscriptions.length, 0)
    assert.ok(await getUser(activeId))
    console.log('[PASS] Local cascades preserve unrelated account')

    // 5. Simulate an unresolved upload with no known remote identifiers.
    // No remote asset or file is created by the script.
    await db.insert(videos).values({
      id: videoId,
      userId: pendingId,
      title: 'Test unresolved video',
      muxStatus: 'waiting',
    })

    await reserveMuxVideoSlot(videoId)
    await db
      .update(muxVideoSlots)
      .set({ status: 'uncertain' })
      .where(eq(muxVideoSlots.videoId, videoId))

    assert.deepEqual(await processAccountDeletion(pendingClerkId), {
      status: 'dry_run',
      userExists: true,
      videoCount: 1,
      hasBanner: false,
      completed: false,
    })
    assert.equal((await getSlot(videoId))?.status, 'uncertain')
    assert.ok(await getVideo(videoId))
    assert.equal((await getDeletion(pendingClerkId))?.completedAt, null)
    console.log('[PASS] Dry run detects unresolved video')

    // 6. Fail closed: do not discard references or mark the account complete.
    assert.deepEqual(await processAccountDeletion(pendingClerkId, false), {
      status: 'pending',
      unresolvedVideoIds: [videoId],
    })
    assert.ok(await getUser(pendingId))
    assert.ok(await getVideo(videoId))
    assert.equal((await getSlot(videoId))?.status, 'uncertain')
    assert.equal((await getDeletion(pendingClerkId))?.completedAt, null)
    assert.equal(await isClerkAccountDeleted(pendingClerkId), true)
    console.log('[PASS] Unresolved video prevents account deletion')

    await db.insert(videos).values({
      id: reservedVideoId,
      userId: pendingId,
      title: 'Test abandoned reservation',
      muxStatus: 'waiting',
    })

    await reserveMuxVideoSlot(reservedVideoId)

    assert.deepEqual(await processAccountDeletion(pendingClerkId, false), {
      status: 'pending',
      unresolvedVideoIds: [videoId],
    })

    assert.equal(await getVideo(reservedVideoId), undefined)
    assert.equal(await getSlot(reservedVideoId), undefined)

    assert.ok(await getUser(pendingId))
    assert.ok(await getVideo(videoId))
    assert.equal((await getSlot(videoId))?.status, 'uncertain')

    console.log('[PASS] Abandoned reservation safely discarded')

    // 7. Simulate a later recovery and confirmed cancellation.
    // This calls the LOCAL finalizer, not mux.video.uploads.cancel.
    await db
      .update(muxVideoSlots)
      .set({ status: 'uploading', muxUploadId: uploadId })
      .where(eq(muxVideoSlots.videoId, videoId))

    await db
      .update(videos)
      .set({ muxUploadId: uploadId })
      .where(eq(videos.id, videoId))

    await finalizeInactiveMuxUpload(uploadId)

    assert.equal(await getVideo(videoId), undefined)
    assert.equal(await getSlot(videoId), undefined)
    assert.ok(await getUser(pendingId))

    assert.deepEqual(await processAccountDeletion(pendingClerkId, false), {
      status: 'completed',
    })
    assert.equal(await getUser(pendingId), undefined)
    assert.ok((await getDeletion(pendingClerkId))?.completedAt)
    console.log('[PASS] Account cleanup resumes after local video finalization')

    // 8. A Clerk account can already be absent locally.
    assert.deepEqual(await processAccountDeletion(missingClerkId, false), {
      status: 'completed',
    })
    assert.ok((await getDeletion(missingClerkId))?.completedAt)
    console.log('[PASS] Missing local account finalized')

    // 9. Repeat the same operation without overwriting the completion date.
    const completedAt = (await getDeletion(emptyClerkId))?.completedAt
    assert.ok(completedAt)

    assert.deepEqual(await processAccountDeletion(emptyClerkId, false), {
      status: 'completed',
    })
    assert.equal(
      (await getDeletion(emptyClerkId))?.completedAt?.getTime(),
      completedAt.getTime(),
    )
    assert.deepEqual(await processAccountDeletion(emptyClerkId), {
      status: 'dry_run',
      userExists: false,
      videoCount: 0,
      hasBanner: false,
      completed: true,
    })
    console.log('[PASS] Completed deletion is idempotent')

    // 10. Simulate a local row recreated by a delayed concurrent operation.
    // This tests recovery, NOT prevention of concurrent recreation.
    await db.insert(users).values({
      id: recreatedId,
      clerkId: emptyClerkId,
      name: 'Test recreated account',
      imageUrl: 'https://example.invalid/avatar.png',
    })

    assert.equal(await isClerkAccountDeleted(emptyClerkId), true)
    assert.deepEqual(await processAccountDeletion(emptyClerkId, false), {
      status: 'completed',
    })
    assert.equal(await getUser(recreatedId), undefined)
    assert.equal(
      (await getDeletion(emptyClerkId))?.completedAt?.getTime(),
      completedAt.getTime(),
    )
    console.log('[PASS] Recreated local account cleaned on explicit retry')

    // Simulate a recreated account with a completed deletion marker
    await db.insert(users).values({
      id: recreatedId,
      clerkId: emptyClerkId,
      name: 'Test reconciliation',
      imageUrl: 'https://example.invalid/avatar.png',
    })

    // Simulate an interrupted account deletion
    await db
      .update(clerkAccountDeletions)
      .set({ completedAt: null })
      .where(eq(clerkAccountDeletions.clerkId, missingClerkId))

    // Global reconciliation: read-only mode
    assert.deepEqual(await reconcileAccountDeletions(), {
      dryRun: true,
      inspected: 2,
      completed: 0,
      pending: 0,
      failed: 0,
      dryRunAccounts: 2,
      videosToClean: 0,
      bannersToClean: 0,
      skipped: 0,
    })

    assert.ok(await getUser(recreatedId))
    assert.equal((await getDeletion(missingClerkId))?.completedAt, null)

    console.log('[PASS] Global reconciliation dry run')

    // Global reconciliation: actual local cleanup
    assert.deepEqual(await reconcileAccountDeletions(false), {
      dryRun: false,
      inspected: 2,
      completed: 2,
      pending: 0,
      failed: 0,
      dryRunAccounts: 0,
      videosToClean: 0,
      bannersToClean: 0,
      skipped: 0,
    })

    assert.equal(await getUser(recreatedId), undefined)
    assert.ok((await getDeletion(missingClerkId))?.completedAt)
    assert.ok(await getUser(activeId))

    assert.equal(
      (await getDeletion(emptyClerkId))?.completedAt?.getTime(),
      completedAt.getTime(),
    )

    console.log('[PASS] Global account reconciliation')

    // Already completed requests must not be processed again
    assert.deepEqual(await reconcileAccountDeletions(false), {
      dryRun: false,
      inspected: 0,
      completed: 0,
      pending: 0,
      failed: 0,
      dryRunAccounts: 0,
      videosToClean: 0,
      bannersToClean: 0,
      skipped: 0,
    })

    console.log('[PASS] Global reconciliation is idempotent')

    // Guard even against remote errors caught internally by the service.
    assert.equal(remoteAttempts, 0)
    assert.ok(await getUser(activeId))
    assert.equal(await getDeletion(activeClerkId), undefined)
  } finally {
    mux.video.assets.delete = originalDelete
    mux.video.uploads.retrieve = originalRetrieve
    mux.video.uploads.cancel = originalCancel

    // Only delete rows created by this script, in RESTRICT-compatible order.
    await db
      .delete(videos)
      .where(inArray(videos.id, [videoId, reservedVideoId]))

    await db
      .delete(muxVideoSlots)
      .where(inArray(muxVideoSlots.videoId, [videoId, reservedVideoId]))
    await db.delete(users).where(inArray(users.id, userIds))
    await db
      .delete(clerkAccountDeletions)
      .where(inArray(clerkAccountDeletions.clerkId, clerkIds))

    const remainingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, userIds))

    const remainingDeletions = await db
      .select()
      .from(clerkAccountDeletions)
      .where(inArray(clerkAccountDeletions.clerkId, clerkIds))

    const remainingVideo = await getVideo(videoId)
    const remainingSlot = await getSlot(videoId)

    console.log('Remaining test users:', remainingUsers.length)
    console.log('Remaining test videos:', remainingVideo ? 1 : 0)
    console.log('Remaining test slots:', remainingSlot ? 1 : 0)
    console.log('Remaining test deletion markers:', remainingDeletions.length)
    console.log('Unexpected Mux calls:', remoteAttempts)

    assert.equal(remainingUsers.length, 0)
    assert.equal(remainingDeletions.length, 0)
    assert.equal(remainingVideo, undefined)
    assert.equal(remainingSlot, undefined)
    assert.equal(remoteAttempts, 0)
    assert.equal(await getVideo(reservedVideoId), undefined)
    assert.equal(await getSlot(reservedVideoId), undefined)
  }

  console.log('\nAccount lifecycle test: PASSED')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
