import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { UTApi } from 'uploadthing/server'
import {
  and,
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
import { mux } from '@/lib/mux'
import { TRPCError } from '@trpc/server'
import { robotsRatelimit } from '@/lib/ratelimit'
import { deleteMuxVideo } from '@/lib/mux-lifecycle'
import { hasActiveAccount } from '@/lib/account-access'
import {
  getMuxPlaybackTokens,
  signMuxImageUrl,
  signMuxImages,
} from '@/lib/mux-signing'
import {
  baseProcedure,
  createTRPCRouter,
  protectedProcedure,
} from '@/trpc/init'
import {
  prepareMuxVideo,
  reserveMuxVideoSlot,
  releaseReservedMuxVideoSlot,
} from '@/lib/mux-quota'
import {
  muxVideoSlots,
  subscriptions,
  users,
  videoReactions,
  videos,
  videoUpdateSchema,
  videoViews,
} from '@/db/schema'

async function getRobotsVideo(videoId: string, userId: string) {
  if (process.env.MUX_ROBOTS_ENABLED !== 'true') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Les fonctionnalités IA sont temporairement désactivées.',
    })
  }

  const [video] = await db
    .select()
    .from(videos)
    .where(
      and(
        eq(videos.id, videoId),
        eq(videos.userId, userId),
        hasActiveAccount(userId),
      ),
    )

  if (!video) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Vidéo introuvable',
    })
  }

  if (!video.muxAssetId || video.muxStatus !== 'ready') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: "La vidéo n'est pas encore prête.",
    })
  }

  return {
    id: video.id,
    assetId: video.muxAssetId,
    playbackId: video.muxPlaybackId,
    thumbnailUrl: video.thumbnailUrl,
    thumbnailKey: video.thumbnailKey,
  }
}

async function getThumbnailVideo(videoId: string, userId: string) {
  const video = await getRobotsVideo(videoId, userId)

  if (!video.playbackId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: "La vidéo n'est pas encore prête.",
    })
  }

  return { ...video, playbackId: video.playbackId }
}

async function getOwnedThumbnailJob(
  video: Awaited<ReturnType<typeof getThumbnailVideo>>,
  jobId: string,
) {
  const job = await mux.robots.jobs.findBestThumbnails.retrieve(jobId)

  if (
    job.parameters.asset_id !== video.assetId ||
    job.passthrough !== video.id
  ) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Tâche introuvable',
    })
  }

  return job
}

function getThumbnailUrl(playbackId: string, time: number) {
  return `https://image.mux.com/${playbackId}/thumbnail.jpg?time=${time}`
}

export const videosRouter = createTRPCRouter({
  getManySubscribed: protectedProcedure
    .input(
      z.object({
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
      const { id: userId } = ctx.user
      const { cursor, limit } = input

      const viewerSubscriptions = db.$with('viewer_subscriptions').as(
        db
          .select({
            userId: subscriptions.creatorId,
          })
          .from(subscriptions)
          .where(eq(subscriptions.viewerId, userId)),
      )

      const data = await db
        .with(viewerSubscriptions)
        .select({
          ...getTableColumns(videos),
          user: users,
          viewCount: db.$count(videoViews, eq(videoViews.videoId, videos.id)),
          likeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'like'),
            ),
          ),
          dislikeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'dislike'),
            ),
          ),
        })
        .from(videos)
        .innerJoin(users, eq(videos.userId, users.id))
        .innerJoin(
          viewerSubscriptions,
          eq(viewerSubscriptions.userId, users.id),
        )
        .where(
          and(
            eq(videos.visibility, 'public'),
            hasActiveAccount(videos.userId),
            cursor
              ? or(
                  lt(videos.updatedAt, cursor.updatedAt),
                  and(
                    eq(videos.updatedAt, cursor.updatedAt),
                    lt(videos.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(videos.updatedAt), desc(videos.id))
        .limit(limit + 1)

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
        items: await Promise.all(items.map(signMuxImages)),
        nextCursor,
      }
    }),

  getManyTrending: baseProcedure
    .input(
      z.object({
        cursor: z
          .object({
            id: z.uuid(),
            viewCount: z.number(),
          })
          .nullish(),
        limit: z.number().min(1).max(100),
      }),
    )
    .query(async ({ input }) => {
      const { cursor, limit } = input

      const viewCountSubquery = db.$count(
        videoViews,
        eq(videoViews.videoId, videos.id),
      )

      const data = await db
        .select({
          ...getTableColumns(videos),
          user: users,
          viewCount: viewCountSubquery,
          likeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'like'),
            ),
          ),
          dislikeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'dislike'),
            ),
          ),
        })
        .from(videos)
        .innerJoin(users, eq(videos.userId, users.id))
        .where(
          and(
            eq(videos.visibility, 'public'),
            hasActiveAccount(videos.userId),
            cursor
              ? or(
                  lt(viewCountSubquery, cursor.viewCount),
                  and(
                    eq(viewCountSubquery, cursor.viewCount),
                    lt(videos.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(viewCountSubquery), desc(videos.id))
        .limit(limit + 1)

      const hasMore = data.length > limit
      const items = hasMore ? data.slice(0, -1) : data
      const lastItem = items[items.length - 1]
      const nextCursor = hasMore
        ? {
            id: lastItem.id,
            viewCount: lastItem.viewCount,
          }
        : null

      return {
        items: await Promise.all(items.map(signMuxImages)),
        nextCursor,
      }
    }),

  getMany: baseProcedure
    .input(
      z.object({
        categoryId: z.uuid().nullish(),
        userId: z.uuid().nullish(),
        cursor: z
          .object({
            id: z.uuid(),
            updatedAt: z.date(),
          })
          .nullish(),
        limit: z.number().min(1).max(100),
      }),
    )
    .query(async ({ input }) => {
      const { categoryId, cursor, limit, userId } = input

      const data = await db
        .select({
          ...getTableColumns(videos),
          user: users,
          viewCount: db.$count(videoViews, eq(videoViews.videoId, videos.id)),
          likeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'like'),
            ),
          ),
          dislikeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'dislike'),
            ),
          ),
        })
        .from(videos)
        .innerJoin(users, eq(videos.userId, users.id))
        .where(
          and(
            eq(videos.visibility, 'public'),
            hasActiveAccount(videos.userId),
            userId ? eq(videos.userId, userId) : undefined,
            categoryId ? eq(videos.categoryId, categoryId) : undefined,
            cursor
              ? or(
                  lt(videos.updatedAt, cursor.updatedAt),
                  and(
                    eq(videos.updatedAt, cursor.updatedAt),
                    lt(videos.id, cursor.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(videos.updatedAt), desc(videos.id))
        .limit(limit + 1)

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
        items: await Promise.all(items.map(signMuxImages)),
        nextCursor,
      }
    }),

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

      const viewerReactions = db.$with('viewer_reactions').as(
        db
          .select({
            videoId: videoReactions.videoId,
            type: videoReactions.type,
          })
          .from(videoReactions)
          .where(inArray(videoReactions.userId, userId ? [userId] : [])),
      )

      const viewerSubscriptions = db.$with('viewer_subscriptions').as(
        db
          .select()
          .from(subscriptions)
          .where(inArray(subscriptions.viewerId, userId ? [userId] : [])),
      )

      const [existingVideo] = await db
        .with(viewerReactions, viewerSubscriptions)
        .select({
          ...getTableColumns(videos),
          user: {
            ...getTableColumns(users),
            subscriberCount: db.$count(
              subscriptions,
              and(
                eq(subscriptions.creatorId, users.id),
                hasActiveAccount(subscriptions.viewerId),
              ),
            ),
            viewerSubscribed: isNotNull(viewerSubscriptions.viewerId).mapWith(
              Boolean,
            ),
          },
          viewCount: db.$count(videoViews, eq(videoViews.videoId, videos.id)),
          likeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'like'),
            ),
          ),
          dislikeCount: db.$count(
            videoReactions,
            and(
              eq(videoReactions.videoId, videos.id),
              eq(videoReactions.type, 'dislike'),
            ),
          ),
          viewerReaction: viewerReactions.type,
        })
        .from(videos)
        .innerJoin(users, eq(videos.userId, users.id))
        .leftJoin(viewerReactions, eq(viewerReactions.videoId, videos.id))
        .leftJoin(
          viewerSubscriptions,
          eq(viewerSubscriptions.creatorId, users.id),
        )
        .where(
          and(
            eq(videos.id, input.id),
            hasActiveAccount(videos.userId),
            or(
              eq(videos.visibility, 'public'),
              userId ? eq(videos.userId, userId) : undefined,
            ),
          ),
        )

      if (!existingVideo) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      return await signMuxImages(existingVideo)
    }),

  getPlayback: baseProcedure
    .input(
      z.object({
        id: z.uuid(),
        playbackId: z.string().min(1),
        viewerId: z.string().nullable(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { clerkUserId } = ctx

      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.clerkId, clerkUserId ? [clerkUserId] : []))

      const [video] = await db
        .select({
          playbackId: videos.muxPlaybackId,
          thumbnailUrl: videos.thumbnailUrl,
        })
        .from(videos)
        .where(
          and(
            eq(videos.id, input.id),
            eq(videos.muxPlaybackId, input.playbackId),
            hasActiveAccount(videos.userId),
            or(
              eq(videos.visibility, 'public'),
              user ? eq(videos.userId, user.id) : undefined,
            ),
          ),
        )

      if (!video) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      return {
        playbackId: video.playbackId,
        thumbnailUrl: await signMuxImageUrl(video.thumbnailUrl),
        tokens: await getMuxPlaybackTokens(video.playbackId),
      }
    }),

  generateThumbnail: protectedProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const video = await getThumbnailVideo(input.id, ctx.user.id)
      const { success } = await robotsRatelimit.limit('global')

      if (!success) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'La limite quotidienne de générations IA est atteinte.',
        })
      }

      const job = await mux.robots.jobs.findBestThumbnails.create(
        {
          parameters: {
            asset_id: video.assetId,
            max_thumbnails: 3,
            update_asset_thumbnail: false,
          },
          passthrough: video.id,
        },
        { maxRetries: 0 },
      )

      return { jobId: job.id }
    }),

  getThumbnailJob: protectedProcedure
    .input(z.object({ id: z.uuid(), jobId: z.string().min(1).max(128) }))
    .query(async ({ ctx, input }) => {
      const video = await getThumbnailVideo(input.id, ctx.user.id)
      const job = await getOwnedThumbnailJob(video, input.jobId)

      const candidates =
        job.status === 'completed'
          ? (job.outputs?.best_thumbnails ?? []).filter(
              (candidate) =>
                Number.isFinite(candidate.time) && candidate.time >= 0,
            )
          : []

      return {
        status: job.status,
        thumbnails: await Promise.all(
          candidates.map(async ({ time }) => ({
            time,
            url: await signMuxImageUrl(getThumbnailUrl(video.playbackId, time)),
          })),
        ),
      }
    }),

  selectThumbnail: protectedProcedure
    .input(
      z.object({
        id: z.uuid(),
        jobId: z.string().min(1).max(128),
        time: z.number().finite().nonnegative(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.user.id
      const video = await getThumbnailVideo(input.id, userId)
      const job = await getOwnedThumbnailJob(video, input.jobId)

      if (
        job.status !== 'completed' ||
        !job.outputs?.best_thumbnails.some(
          (candidate) => candidate.time === input.time,
        )
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Miniature indisponible.',
        })
      }

      const thumbnailUrl = getThumbnailUrl(video.playbackId, input.time)
      const [updatedVideo] = await db
        .update(videos)
        .set({ thumbnailUrl, thumbnailKey: null, updatedAt: new Date() })
        .where(
          and(
            eq(videos.id, video.id),
            eq(videos.userId, userId),
            hasActiveAccount(userId),
            eq(videos.muxAssetId, video.assetId),
            eq(videos.muxPlaybackId, video.playbackId),
            eq(videos.muxStatus, 'ready'),
            video.thumbnailKey
              ? eq(videos.thumbnailKey, video.thumbnailKey)
              : isNull(videos.thumbnailKey),
            video.thumbnailUrl
              ? eq(videos.thumbnailUrl, video.thumbnailUrl)
              : isNull(videos.thumbnailUrl),
          ),
        )
        .returning({ id: videos.id })

      if (!updatedVideo) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'La vidéo a été modifiée. Veuillez réessayer.',
        })
      }

      if (video.thumbnailKey) {
        try {
          await new UTApi().deleteFiles(video.thumbnailKey)
        } catch (error) {
          console.error('Thumbnail cleanup failed', {
            videoId: video.id,
            thumbnailKey: video.thumbnailKey,
            error,
          })
        }
      }

      return updatedVideo
    }),

  revalidate: protectedProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { id: userId } = ctx.user

      const [existingVideo] = await db
        .select()
        .from(videos)
        .where(and(eq(videos.id, input.id), eq(videos.userId, userId)))

      if (!existingVideo) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      if (!existingVideo.muxUploadId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: "La vidéo n'a pas encore été traitée",
        })
      }

      const upload = await mux.video.uploads.retrieve(existingVideo.muxUploadId)

      if (!upload || !upload.asset_id) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Upload introuvable',
        })
      }

      const asset = await mux.video.assets.retrieve(upload.asset_id)

      if (!asset) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Asset introuvable',
        })
      }

      const playbackId = asset.playback_ids?.[0]?.id
      const duration = asset.duration ? Math.round(asset.duration * 1000) : 0

      const [updatedVideo] = await db
        .update(videos)
        .set({
          muxStatus: asset.status,
          muxPlaybackId: playbackId,
          muxAssetId: asset.id,
          duration,
        })
        .where(and(eq(videos.id, input.id), eq(videos.userId, userId)))
        .returning()

      return updatedVideo
    }),

  restoreThumbnail: protectedProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { id: userId } = ctx.user

      const [existingVideo] = await db
        .select()
        .from(videos)
        .where(and(eq(videos.id, input.id), eq(videos.userId, userId)))

      if (!existingVideo) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      if (!existingVideo.muxPlaybackId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: "La vidéo n'a pas encore été traitée",
        })
      }

      const thumbnailUrl = `https://image.mux.com/${existingVideo.muxPlaybackId}/thumbnail.jpg`

      const [updatedVideo] = await db
        .update(videos)
        .set({
          thumbnailUrl,
          thumbnailKey: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(videos.id, input.id),
            eq(videos.userId, userId),
            eq(videos.muxPlaybackId, existingVideo.muxPlaybackId),
            existingVideo.thumbnailKey
              ? eq(videos.thumbnailKey, existingVideo.thumbnailKey)
              : isNull(videos.thumbnailKey),
          ),
        )
        .returning()

      if (!updatedVideo) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'La vidéo a été modifiée. Veuillez réessayer.',
        })
      }

      if (existingVideo.thumbnailKey) {
        try {
          const utapi = new UTApi()
          await utapi.deleteFiles(existingVideo.thumbnailKey)
        } catch (error) {
          console.error('Thumbnail cleanup failed', {
            videoId: input.id,
            thumbnailKey: existingVideo.thumbnailKey,
            error,
          })
        }
      }

      return updatedVideo
    }),

  remove: protectedProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { id: userId } = ctx.user

      const [existingVideo] = await db
        .select()
        .from(videos)
        .where(and(eq(videos.id, input.id), eq(videos.userId, userId)))

      if (!existingVideo) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      let deleted: boolean

      try {
        deleted = await deleteMuxVideo(input.id)
      } catch (error) {
        console.error('Video deletion failed', {
          videoId: input.id,
          error,
        })

        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: "La suppression n'a pas pu être finalisée.",
        })
      }

      if (!deleted) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: "L'état de la vidéo doit être vérifié.",
        })
      }

      return existingVideo
    }),

  update: protectedProcedure
    .input(videoUpdateSchema)
    .mutation(async ({ ctx, input }) => {
      const { id: userId } = ctx.user

      if (!input.id) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Une erreur est survenue',
        })
      }

      const [updatedVideo] = await db
        .update(videos)
        .set({
          title: input.title,
          description: input.description,
          categoryId: input.categoryId,
          visibility: input.visibility,
          updatedAt: new Date(),
        })
        .where(and(eq(videos.id, input.id), eq(videos.userId, userId)))
        .returning()

      if (!updatedVideo) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vidéo introuvable',
        })
      }

      return updatedVideo
    }),

  create: protectedProcedure.mutation(async ({ ctx }) => {
    const { id: userId } = ctx.user

    if (process.env.MUX_UPLOADS_ENABLED !== 'true') {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Les uploads sont temporairement désactivés.',
      })
    }

    const videoId = randomUUID()

    await reserveMuxVideoSlot(videoId)

    try {
      const prepared = await prepareMuxVideo(videoId, userId)

      if (!prepared) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: "La préparation de l'upload a échoué.",
        })
      }
    } catch (error) {
      try {
        await releaseReservedMuxVideoSlot(videoId)
      } catch (cleanupError) {
        console.error('Mux reservation cleanup failed', {
          videoId,
          error: cleanupError,
        })
      }

      throw error
    }

    try {
      const upload = await mux.video.uploads.create(
        {
          new_asset_settings: {
            passthrough: videoId,
            playback_policies: ['signed'],
            video_quality: 'basic',
            max_resolution_tier: '1080p',
            inputs: [
              {
                generated_subtitles: [
                  {
                    language_code: 'auto',
                  },
                ],
              },
            ],
          },
          cors_origin: '*',
        },
        {
          maxRetries: 0,
        },
      )

      const [slot] = await db
        .update(muxVideoSlots)
        .set({
          muxUploadId: upload.id,
          status: 'uploading',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(muxVideoSlots.videoId, videoId),
            eq(muxVideoSlots.status, 'creating_upload'),
          ),
        )
        .returning()

      if (!slot) {
        throw new Error('Réservation introuvable')
      }

      const [video] = await db
        .update(videos)
        .set({
          muxUploadId: upload.id,
          updatedAt: new Date(),
        })
        .where(and(eq(videos.id, videoId), eq(videos.userId, userId)))
        .returning()

      if (!video) {
        throw new Error('Vidéo introuvable')
      }

      return {
        video,
        url: upload.url,
      }
    } catch {
      await db
        .update(muxVideoSlots)
        .set({
          status: 'uncertain',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(muxVideoSlots.videoId, videoId),
            eq(muxVideoSlots.status, 'creating_upload'),
          ),
        )

      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: "Impossible de finaliser la création de l'upload.",
      })
    }
  }),

  generateMetadata: protectedProcedure
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const video = await getRobotsVideo(input.id, ctx.user.id)
      const { success } = await robotsRatelimit.limit('global')

      if (!success) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'La limite quotidienne de générations IA est atteinte.',
        })
      }

      const job = await mux.robots.jobs.summarize.create({
        parameters: {
          asset_id: video.assetId,
          output_language_code: 'fr',
          tone: 'neutral',
        },
        passthrough: video.id,
      })

      return { jobId: job.id }
    }),

  getMetadataJob: protectedProcedure
    .input(
      z.object({
        id: z.uuid(),
        jobId: z.string().min(1).max(128),
      }),
    )
    .query(async ({ ctx, input }) => {
      const video = await getRobotsVideo(input.id, ctx.user.id)

      const job = await mux.robots.jobs.summarize.retrieve(input.jobId)

      if (
        job.parameters.asset_id !== video.assetId ||
        job.passthrough !== video.id
      ) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Tâche introuvable',
        })
      }

      return {
        status: job.status,
        title: job.outputs?.title,
        description: job.outputs?.description,
      }
    }),
})
