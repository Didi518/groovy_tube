import { TRPCError } from '@trpc/server'
import { alias } from 'drizzle-orm/pg-core'
import { and, eq, exists, isNull, or } from 'drizzle-orm'

import { db } from '@/db'
import { comments, videos } from '@/db/schema'
import { hasActiveAccount } from '@/lib/account-access'

export const assertVideoAccess = async (
  videoId: string,
  userId?: string | null,
) => {
  const [video] = await db
    .select({ id: videos.id })
    .from(videos)
    .where(
      and(
        eq(videos.id, videoId),
        hasActiveAccount(videos.userId),
        or(
          eq(videos.visibility, 'public'),
          userId ? eq(videos.userId, userId) : undefined,
        ),
      ),
    )
    .limit(1)

  if (!video) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Vidéo introuvable',
    })
  }
}

export const assertCommentAccess = async (
  commentId: string,
  userId?: string | null,
) => {
  const [comment] = await db
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(videos, eq(comments.videoId, videos.id))
    .where(
      and(
        eq(comments.id, commentId),
        hasActiveAccount(videos.userId),
        hasVisibleCommentThread(),
        or(
          eq(videos.visibility, 'public'),
          userId ? eq(videos.userId, userId) : undefined,
        ),
      ),
    )
    .limit(1)

  if (!comment) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Commentaire introuvable',
    })
  }
}

export function hasVisibleCommentThread() {
  const parentComment = alias(comments, 'parent_comment')

  return and(
    hasActiveAccount(comments.userId),
    or(
      isNull(comments.parentId),
      exists(
        db
          .select({ id: parentComment.id })
          .from(parentComment)
          .where(
            and(
              eq(parentComment.id, comments.parentId),
              eq(parentComment.videoId, comments.videoId),
              isNull(parentComment.parentId),
              hasActiveAccount(parentComment.userId),
            ),
          ),
      ),
    ),
  )
}
