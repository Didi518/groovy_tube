import { TRPCError } from '@trpc/server'
import { and, eq, or } from 'drizzle-orm'

import { db } from '@/db'
import { comments, videos } from '@/db/schema'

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
