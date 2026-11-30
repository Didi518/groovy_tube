import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'

import { db } from '@/db'
import {
  users,
  videos,
  comments,
  subscriptions,
  playlists,
  playlistVideos,
  clerkAccountDeletions,
} from '@/db/schema'
import { hasActiveAccount, isClerkAccountDeleted } from '@/lib/account-access'
import {
  assertVideoAccess,
  assertCommentAccess,
  hasVisibleCommentThread,
} from '@/lib/video-access'

async function main() {
  const ownerId = randomUUID()
  const viewerId = randomUUID()
  const deletedUserId = randomUUID()

  const userIds = [ownerId, viewerId, deletedUserId]

  const deletedClerkId = `test-${deletedUserId}`

  const publicVideoId = randomUUID()
  const privateVideoId = randomUUID()
  const hiddenVideoId = randomUUID()

  const activeParentId = randomUUID()
  const hiddenParentId = randomUUID()
  const activeReplyId = randomUUID()
  const hiddenReplyId = randomUUID()
  const deletedAuthorReplyId = randomUUID()

  const playlistId = randomUUID()

  try {
    // Création des comptes fictifs
    await db.insert(users).values(
      userIds.map((id) => ({
        id,
        clerkId: `test-${id}`,
        name: `Test ${id}`,
        imageUrl: 'https://example.com/avatar.png',
      })),
    )

    await db.insert(videos).values([
      {
        id: publicVideoId,
        userId: ownerId,
        title: 'Test public video',
        visibility: 'public',
        thumbnailUrl: 'https://example.com/public.jpg',
      },
      {
        id: privateVideoId,
        userId: ownerId,
        title: 'Test private video',
        visibility: 'private',
        thumbnailUrl: 'https://example.com/private.jpg',
      },
      {
        id: hiddenVideoId,
        userId: deletedUserId,
        title: 'Test hidden video',
        visibility: 'public',
        thumbnailUrl: 'https://example.com/hidden.jpg',
      },
    ])

    await db.insert(comments).values([
      {
        id: activeParentId,
        userId: ownerId,
        videoId: publicVideoId,
        value: 'Visible parent',
      },
      {
        id: hiddenParentId,
        userId: deletedUserId,
        videoId: publicVideoId,
        value: 'Hidden parent',
      },
    ])

    await db.insert(comments).values([
      {
        id: activeReplyId,
        parentId: activeParentId,
        userId: viewerId,
        videoId: publicVideoId,
        value: 'Visible reply',
      },
      {
        id: hiddenReplyId,
        parentId: hiddenParentId,
        userId: viewerId,
        videoId: publicVideoId,
        value: 'Reply to hidden parent',
      },
      {
        id: deletedAuthorReplyId,
        parentId: activeParentId,
        userId: deletedUserId,
        videoId: publicVideoId,
        value: 'Reply from deleted account',
      },
    ])

    await db.insert(subscriptions).values([
      {
        viewerId,
        creatorId: ownerId,
      },
      {
        viewerId: deletedUserId,
        creatorId: ownerId,
      },
      {
        viewerId,
        creatorId: deletedUserId,
      },
    ])

    await db.insert(playlists).values({
      id: playlistId,
      userId: viewerId,
      name: 'Test playlist',
    })

    await db.insert(playlistVideos).values(
      [publicVideoId, privateVideoId, hiddenVideoId].map((videoId, index) => ({
        playlistId,
        videoId,
        updatedAt: new Date(1700000000000 + index * 1000),
      })),
    )

    // 1. Vérification avant suppression
    assert.equal(await isClerkAccountDeleted(deletedClerkId), false)

    await assertVideoAccess(hiddenVideoId)
    await assertCommentAccess(hiddenReplyId)

    console.log('[PASS] Initial account access')

    // Simulation du webhook Clerk
    await db.insert(clerkAccountDeletions).values({
      clerkId: deletedClerkId,
    })

    // 2. Détection du compte supprimé
    assert.equal(await isClerkAccountDeleted(deletedClerkId), true)

    console.log('[PASS] Account deletion detected')

    // 3. Vérification de l'alias active_user
    const activeUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, userIds), hasActiveAccount(users.id)))

    assert.deepEqual(
      new Set(activeUsers.map((user) => user.id)),
      new Set([ownerId, viewerId]),
    )

    console.log('[PASS] Active account SQL filtering')

    // 4. Vidéo publique
    await assertVideoAccess(publicVideoId)

    console.log('[PASS] Public video accessible')

    // 5. Vidéo privée accessible à son propriétaire
    await assertVideoAccess(privateVideoId, ownerId)

    console.log('[PASS] Private video owner access')

    // 6. Vidéo privée inaccessible aux autres
    await assert.rejects(() => assertVideoAccess(privateVideoId, viewerId), {
      code: 'NOT_FOUND',
    })

    await assert.rejects(() => assertVideoAccess(privateVideoId), {
      code: 'NOT_FOUND',
    })

    console.log('[PASS] Private video access denied')

    // 7. Vidéo du compte supprimé
    await assert.rejects(() => assertVideoAccess(hiddenVideoId), {
      code: 'NOT_FOUND',
    })

    await assert.rejects(
      () => assertVideoAccess(hiddenVideoId, deletedUserId),
      { code: 'NOT_FOUND' },
    )

    console.log('[PASS] Deleted account video hidden')

    // 8. Commentaires et réponses visibles
    const visibleComments = await db
      .select({ id: comments.id })
      .from(comments)
      .where(
        and(eq(comments.videoId, publicVideoId), hasVisibleCommentThread()),
      )

    assert.deepEqual(
      new Set(visibleComments.map((comment) => comment.id)),
      new Set([activeParentId, activeReplyId]),
    )

    console.log('[PASS] Visible comment threads')

    // 9. Accès direct aux commentaires
    await assertCommentAccess(activeReplyId)

    for (const commentId of [
      hiddenParentId,
      hiddenReplyId,
      deletedAuthorReplyId,
    ]) {
      await assert.rejects(() => assertCommentAccess(commentId), {
        code: 'NOT_FOUND',
      })
    }

    console.log('[PASS] Hidden comment access denied')

    // 10. Compteur d'abonnés
    const [creator] = await db
      .select({
        subscriberCount: db.$count(
          subscriptions,
          and(
            eq(subscriptions.creatorId, users.id),
            hasActiveAccount(subscriptions.viewerId),
          ),
        ),
      })
      .from(users)
      .where(eq(users.id, ownerId))

    assert.equal(creator.subscriberCount, 1)

    console.log('[PASS] Active subscriber count')

    // 11. Chaînes actives uniquement
    const activeSubscriptions = await db
      .select({ creatorId: subscriptions.creatorId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.viewerId, viewerId),
          hasActiveAccount(subscriptions.creatorId),
        ),
      )

    assert.deepEqual(
      activeSubscriptions.map((item) => item.creatorId),
      [ownerId],
    )

    console.log('[PASS] Deleted channel hidden')

    // 12. Sous-requêtes SQL de la playlist
    const playlistQuery = db
      .select({
        videoCount: sql<number>`(
          SELECT COUNT(*)::int
          FROM ${playlistVideos} pv
          JOIN ${videos} v ON v.id = pv.video_id
          WHERE pv.playlist_id = "playlists"."id"
            AND v.visibility = 'public'
            AND ${hasActiveAccount(sql`v.user_id`)}
        )`,
        thumbnailUrl: sql<string | null>`(
          SELECT v.thumbnail_url
          FROM ${playlistVideos} pv
          JOIN ${videos} v ON v.id = pv.video_id
          WHERE pv.playlist_id = "playlists"."id"
            AND v.visibility = 'public'
            AND ${hasActiveAccount(sql`v.user_id`)}
          ORDER BY pv.updated_at DESC
          LIMIT 1
        )`,
      })
      .from(playlists)
      .where(eq(playlists.id, playlistId))

    console.log(playlistQuery.toSQL())

    const [playlist] = await playlistQuery

    console.log('Playlist result:', playlist)

    assert.equal(playlist.videoCount, 1)
    assert.equal(playlist.thumbnailUrl, 'https://example.com/public.jpg')

    console.log('[PASS] Playlist count and thumbnail')

    // 13. Une suppression finalisée reste bloquante
    await db
      .update(clerkAccountDeletions)
      .set({ completedAt: new Date() })
      .where(eq(clerkAccountDeletions.clerkId, deletedClerkId))

    assert.equal(await isClerkAccountDeleted(deletedClerkId), true)

    console.log('[PASS] Completed deletion remains blocked')

    console.log('\nAccount access test: PASSED')
  } finally {
    // Suppression exclusive des données fictives
    await db
      .delete(videos)
      .where(inArray(videos.id, [publicVideoId, privateVideoId, hiddenVideoId]))

    await db.delete(users).where(inArray(users.id, userIds))

    await db
      .delete(clerkAccountDeletions)
      .where(eq(clerkAccountDeletions.clerkId, deletedClerkId))

    const remainingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, userIds))

    console.log('Remaining test users:', remainingUsers.length)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
