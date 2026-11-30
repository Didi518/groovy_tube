import { z } from 'zod'
import { and, eq, getTableColumns, inArray, isNotNull } from 'drizzle-orm'

import { db } from '@/db'
import { TRPCError } from '@trpc/server'
import { hasActiveAccount } from '@/lib/account-access'
import { subscriptions, users, videos } from '@/db/schema'
import { baseProcedure, createTRPCRouter } from '@/trpc/init'

export const usersRouter = createTRPCRouter({
  getOne: baseProcedure
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const { clerkUserId } = ctx
      let userId

      const [user] = await db
        .select()
        .from(users)
        .where(inArray(users.clerkId, clerkUserId ? [clerkUserId] : []))

      if (user) {
        userId = user.id
      }

      const viewerSubscriptions = db.$with('viewer_subscriptions').as(
        db
          .select()
          .from(subscriptions)
          .where(inArray(subscriptions.viewerId, userId ? [userId] : [])),
      )

      const [existingUser] = await db
        .with(viewerSubscriptions)
        .select({
          ...getTableColumns(users),
          viewerSubscribed: isNotNull(viewerSubscriptions.viewerId).mapWith(
            Boolean,
          ),
          videoCount: db.$count(
            videos,
            and(eq(videos.userId, users.id), eq(videos.visibility, 'public')),
          ),
          subscriberCount: db.$count(
            subscriptions,
            and(
              eq(subscriptions.creatorId, users.id),
              hasActiveAccount(subscriptions.viewerId),
            ),
          ),
        })
        .from(users)
        .leftJoin(
          viewerSubscriptions,
          eq(viewerSubscriptions.creatorId, users.id),
        )
        .where(and(eq(users.id, input.id), hasActiveAccount(users.id)))

      if (!existingUser) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Utilisateur introuvable',
        })
      }

      return existingUser
    }),
})
