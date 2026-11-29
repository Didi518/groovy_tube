import { z } from 'zod'
import { and, eq } from 'drizzle-orm'

import { db } from '@/db'
import { videoViews } from '@/db/schema'
import { assertVideoAccess } from '@/lib/video-access'
import { createTRPCRouter, protectedProcedure } from '@/trpc/init'

export const videoViewsRouter = createTRPCRouter({
  create: protectedProcedure
    .input(z.object({ videoId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { videoId } = input
      const { id: userId } = ctx.user

      await assertVideoAccess(videoId, userId)

      const [existingVideoView] = await db
        .select()
        .from(videoViews)
        .where(
          and(eq(videoViews.videoId, videoId), eq(videoViews.userId, userId)),
        )

      if (existingVideoView) {
        return existingVideoView
      }

      const [createdVideoView] = await db
        .insert(videoViews)
        .values({
          userId,
          videoId,
        })
        .returning()

      return createdVideoView
    }),
})
