import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from 'drizzle-orm'

import { db } from '@/db'
import { hasActiveAccount } from '@/lib/account-access'
import { assertVideoAccess, hasVisibleCommentThread } from '@/lib/video-access'
import { commentReactions, comments, users } from '@/db/schema'
import {
  baseProcedure,
  createTRPCRouter,
  protectedProcedure,
} from '@/trpc/init'

export const commentsRouter = createTRPCRouter({
  remove: protectedProcedure
    .input(
      z.object({
        id: z.uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id } = input
      const { id: userId } = ctx.user

      const [deletedComment] = await db
        .delete(comments)
        .where(and(eq(comments.id, id), eq(comments.userId, userId)))
        .returning()

      if (!deletedComment) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Commentaire introuvable',
        })
      }

      return deletedComment
    }),

  create: protectedProcedure
    .input(
      z.object({
        parentId: z.uuid().nullish(),
        videoId: z.uuid(),
        value: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { parentId, videoId, value } = input
      const { id: userId } = ctx.user

      await assertVideoAccess(videoId, userId)

      const [existingComment] = await db
        .select()
        .from(comments)
        .where(
          and(
            inArray(comments.id, parentId ? [parentId] : []),
            eq(comments.videoId, videoId),
            hasActiveAccount(comments.userId),
          ),
        )

      if (!existingComment && parentId) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Commentaire parent introuvable',
        })
      }

      if (existingComment?.parentId && parentId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Le commentaire parent est déjà associé à un autre commentaire',
        })
      }

      const [createdComment] = await db
        .insert(comments)
        .values({
          userId,
          videoId,
          parentId,
          value,
        })
        .returning()

      return createdComment
    }),

  getMany: baseProcedure
    .input(
      z.object({
        videoId: z.uuid(),
        parentId: z.uuid().nullish(),
        cursor: z
          .object({
            id: z.uuid(),
            updatedAt: z.date(),
          })
          .nullish(),
        limit: z.number().min(1).max(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { clerkUserId } = ctx
      const { cursor, limit, parentId, videoId } = input

      let userId

      const [user] = await db
        .select()
        .from(users)
        .where(inArray(users.clerkId, clerkUserId ? [clerkUserId] : []))

      if (user) {
        userId = user.id
      }

      await assertVideoAccess(videoId, userId)

      const viewerReactions = db.$with('viewer_reactions').as(
        db
          .select({
            commentId: commentReactions.commentId,
            type: commentReactions.type,
          })
          .from(commentReactions)
          .where(inArray(commentReactions.userId, userId ? [user.id] : [])),
      )

      const replies = db.$with('replies').as(
        db
          .select({
            parentId: comments.parentId,
            count: count(comments.id).as('count'),
          })
          .from(comments)
          .where(
            and(
              isNotNull(comments.parentId),
              eq(comments.videoId, videoId),
              hasVisibleCommentThread(),
            ),
          )
          .groupBy(comments.parentId),
      )

      const [totalData, data] = await Promise.all([
        db
          .select({
            count: count(),
          })
          .from(comments)
          .where(and(eq(comments.videoId, videoId), hasVisibleCommentThread())),
        db
          .with(viewerReactions, replies)
          .select({
            ...getTableColumns(comments),
            user: users,
            viewerReaction: viewerReactions.type,
            replyCount: replies.count,
            likeCount: db.$count(
              commentReactions,
              and(
                eq(commentReactions.type, 'like'),
                eq(commentReactions.commentId, comments.id),
              ),
            ),
            dislikeCount: db.$count(
              commentReactions,
              and(
                eq(commentReactions.type, 'dislike'),
                eq(commentReactions.commentId, comments.id),
              ),
            ),
          })
          .from(comments)
          .where(
            and(
              eq(comments.videoId, videoId),
              hasVisibleCommentThread(),
              parentId
                ? eq(comments.parentId, parentId)
                : isNull(comments.parentId),
              cursor
                ? or(
                    lt(comments.updatedAt, cursor.updatedAt),
                    and(
                      eq(comments.updatedAt, cursor.updatedAt),
                      lt(comments.id, cursor.id),
                    ),
                  )
                : undefined,
            ),
          )
          .innerJoin(users, eq(comments.userId, users.id))
          .leftJoin(viewerReactions, eq(comments.id, viewerReactions.commentId))
          .leftJoin(replies, eq(comments.id, replies.parentId))
          .orderBy(desc(comments.updatedAt), desc(comments.id))
          .limit(limit + 1),
      ])

      const hasMore = data.length > limit
      const items = hasMore ? data.slice(0, -1) : data
      const lastItem = items[items.length - 1]
      const nextCursor = hasMore
        ? {
            id: lastItem.id,
            updatedAt: lastItem.updatedAt,
          }
        : null

      return {
        totalCount: totalData[0].count,
        items,
        nextCursor,
      }
    }),
})
