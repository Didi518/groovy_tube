import { z } from 'zod'
import { auth } from '@clerk/nextjs/server'
import { and, eq, exists, inArray, isNull } from 'drizzle-orm'
import { UploadThingError, UTApi } from 'uploadthing/server'
import { createUploadthing, type FileRouter } from 'uploadthing/next'

import { db } from '@/db'
import { muxVideoSlots, users, videos } from '@/db/schema'
import { hasActiveAccount, isClerkAccountDeleted } from '@/lib/account-access'

const f = createUploadthing()

async function cleanupFile(key: string | null) {
  if (!key) return

  try {
    const utapi = new UTApi()
    const result = await utapi.deleteFiles(key)

    if (!result.success) {
      throw new Error('UploadThing cleanup failed')
    }
  } catch (error) {
    console.error('UploadThing file cleanup failed', {
      key,
      error,
    })
  }
}

function hasActiveVideoSlot(videoId: string) {
  return exists(
    db
      .select({ slot: muxVideoSlots.slot })
      .from(muxVideoSlots)
      .where(
        and(
          eq(muxVideoSlots.videoId, videoId),
          inArray(muxVideoSlots.status, ['uploading', 'asset_created']),
        ),
      ),
  )
}

export const ourFileRouter = {
  bannerUploader: f({
    image: {
      maxFileSize: '4MB',
      maxFileCount: 1,
    },
  })
    .middleware(async () => {
      const { userId: clerkUserId } = await auth()

      if (!clerkUserId || (await isClerkAccountDeleted(clerkUserId))) {
        throw new UploadThingError('Non autorisé')
      }

      const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.clerkId, clerkUserId))

      if (!existingUser) {
        throw new UploadThingError('Non autorisé')
      }

      return {
        userId: existingUser.id,
        previousBannerKey: existingUser.bannerKey,
      }
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const [updatedUser] = await db
        .update(users)
        .set({
          bannerUrl: file.url,
          bannerKey: file.key,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(users.id, metadata.userId),
            hasActiveAccount(metadata.userId),
            metadata.previousBannerKey
              ? eq(users.bannerKey, metadata.previousBannerKey)
              : isNull(users.bannerKey),
          ),
        )
        .returning()

      if (!updatedUser) {
        const [currentUser] = await db
          .select({ bannerKey: users.bannerKey })
          .from(users)
          .where(eq(users.id, metadata.userId))

        if (currentUser?.bannerKey === file.key) {
          return { uploadedBy: metadata.userId }
        }

        await cleanupFile(file.key)

        throw new UploadThingError(
          'La bannière a été modifiée. Veuillez réessayer.',
        )
      }

      if (metadata.previousBannerKey !== file.key) {
        await cleanupFile(metadata.previousBannerKey)
      }

      return { uploadedBy: metadata.userId }
    }),

  thumbnailUploader: f({
    image: {
      maxFileSize: '4MB',
      maxFileCount: 1,
    },
  })
    .input(
      z.object({
        videoId: z.uuid(),
      }),
    )
    .middleware(async ({ input }) => {
      const { userId: clerkUserId } = await auth()

      if (!clerkUserId || (await isClerkAccountDeleted(clerkUserId))) {
        throw new UploadThingError('Non autorisé')
      }

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.clerkId, clerkUserId))

      if (!user) {
        throw new UploadThingError('Non autorisé')
      }

      const [existingVideo] = await db
        .select({
          thumbnailKey: videos.thumbnailKey,
        })
        .from(videos)
        .where(
          and(
            eq(videos.id, input.videoId),
            eq(videos.userId, user.id),
            hasActiveVideoSlot(input.videoId),
          ),
        )

      if (!existingVideo) {
        throw new UploadThingError('Vidéo introuvable ou indisponible')
      }

      return {
        userId: user.id,
        videoId: input.videoId,
        previousThumbnailKey: existingVideo.thumbnailKey,
      }
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const [updatedVideo] = await db
        .update(videos)
        .set({
          thumbnailUrl: file.url,
          thumbnailKey: file.key,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(videos.id, metadata.videoId),
            eq(videos.userId, metadata.userId),
            hasActiveAccount(metadata.userId),
            hasActiveVideoSlot(metadata.videoId),
            metadata.previousThumbnailKey
              ? eq(videos.thumbnailKey, metadata.previousThumbnailKey)
              : isNull(videos.thumbnailKey),
          ),
        )
        .returning()

      if (!updatedVideo) {
        const [currentVideo] = await db
          .select({ thumbnailKey: videos.thumbnailKey })
          .from(videos)
          .where(
            and(
              eq(videos.id, metadata.videoId),
              eq(videos.userId, metadata.userId),
            ),
          )

        if (currentVideo?.thumbnailKey === file.key) {
          return { uploadedBy: metadata.userId }
        }

        await cleanupFile(file.key)

        throw new UploadThingError('La vidéo a été modifiée ou supprimée.')
      }

      if (metadata.previousThumbnailKey !== file.key) {
        await cleanupFile(metadata.previousThumbnailKey)
      }

      return { uploadedBy: metadata.userId }
    }),
} satisfies FileRouter

export type OurFileRouter = typeof ourFileRouter
