import { UTApi } from 'uploadthing/server'
import { and, asc, eq, exists, isNull, notExists, or } from 'drizzle-orm'

import { db } from '@/db'
import { deleteMuxVideo } from '@/lib/mux-lifecycle'
import { clerkAccountDeletions, users, videos } from '@/db/schema'

export async function processAccountDeletion(clerkId: string, dryRun = true) {
  const [deletion] = await db
    .select()
    .from(clerkAccountDeletions)
    .where(eq(clerkAccountDeletions.clerkId, clerkId))

  // Aucune demande de suppression enregistrée
  if (!deletion) {
    return { status: 'not_requested' as const }
  }

  const [user] = await db.select().from(users).where(eq(users.clerkId, clerkId))

  const userVideos = user
    ? await db
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.userId, user.id))
    : []

  // Inspection sans modification ni appel distant
  if (dryRun) {
    return {
      status: 'dry_run' as const,
      userExists: Boolean(user),
      videoCount: userVideos.length,
      hasBanner: Boolean(user?.bannerKey),
      completed: Boolean(deletion.completedAt),
    }
  }

  if (user) {
    const unresolvedVideoIds: string[] = []

    // Nettoyage des vidéos
    for (const video of userVideos) {
      try {
        const deleted = await deleteMuxVideo(video.id)

        if (!deleted) {
          unresolvedVideoIds.push(video.id)
        }
      } catch (error) {
        unresolvedVideoIds.push(video.id)

        console.error('Account video cleanup failed', {
          clerkId,
          videoId: video.id,
          error,
        })
      }
    }

    // Ne jamais supprimer un compte dont une vidéo
    // n'a pas pu être correctement nettoyée
    if (unresolvedVideoIds.length > 0) {
      return {
        status: 'pending' as const,
        unresolvedVideoIds,
      }
    }

    // Nettoyage de la bannière
    if (user.bannerKey) {
      const utapi = new UTApi()
      const result = await utapi.deleteFiles(user.bannerKey)

      if (!result.success) {
        throw new Error('Account banner cleanup failed')
      }
    }

    // Suppression conditionnelle du compte
    const [deletedUser] = await db
      .delete(users)
      .where(
        and(
          eq(users.id, user.id),
          eq(users.clerkId, clerkId),
          user.bannerKey
            ? eq(users.bannerKey, user.bannerKey)
            : isNull(users.bannerKey),
          notExists(
            db
              .select({ id: videos.id })
              .from(videos)
              .where(eq(videos.userId, user.id)),
          ),
        ),
      )
      .returning({ id: users.id })

    if (!deletedUser) {
      return {
        status: 'pending' as const,
        reason: 'account_changed',
      }
    }
  }

  // Finalisation persistante et idempotente
  await db
    .update(clerkAccountDeletions)
    .set({ completedAt: new Date() })
    .where(
      and(
        eq(clerkAccountDeletions.clerkId, clerkId),
        isNull(clerkAccountDeletions.completedAt),
      ),
    )

  return { status: 'completed' as const }
}

export async function reconcileAccountDeletions(dryRun = true) {
  const deletions = await db
    .select({
      clerkId: clerkAccountDeletions.clerkId,
    })
    .from(clerkAccountDeletions)
    .where(
      or(
        isNull(clerkAccountDeletions.completedAt),
        exists(
          db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.clerkId, clerkAccountDeletions.clerkId)),
        ),
      ),
    )
    .orderBy(asc(clerkAccountDeletions.createdAt))

  const report = {
    inspected: deletions.length,
    completed: 0,
    pending: 0,
    failed: 0,
    dryRunAccounts: 0,
    videosToClean: 0,
    bannersToClean: 0,
    skipped: 0,
  }

  for (const deletion of deletions) {
    try {
      const result = await processAccountDeletion(deletion.clerkId, dryRun)

      switch (result.status) {
        case 'completed':
          report.completed++
          break

        case 'pending':
          report.pending++
          break

        case 'dry_run':
          report.dryRunAccounts++
          report.videosToClean += result.videoCount
          report.bannersToClean += Number(result.hasBanner)
          break

        case 'not_requested':
          report.skipped++
          break
      }
    } catch (error) {
      report.failed++

      console.error('Account deletion reconciliation failed', {
        clerkId: deletion.clerkId,
        error,
      })
    }
  }

  return { dryRun, ...report }
}
