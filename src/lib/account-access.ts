import { alias } from 'drizzle-orm/pg-core'
import { and, eq, exists, notExists, type SQLWrapper } from 'drizzle-orm'

import { db } from '@/db'
import { clerkAccountDeletions, users } from '@/db/schema'

export async function isClerkAccountDeleted(clerkId: string) {
  const [deletion] = await db
    .select({
      clerkId: clerkAccountDeletions.clerkId,
    })
    .from(clerkAccountDeletions)
    .where(eq(clerkAccountDeletions.clerkId, clerkId))
    .limit(1)

  return Boolean(deletion)
}

export function hasActiveAccount(userId: string | SQLWrapper) {
  const activeUser = alias(users, 'active_user')

  return exists(
    db
      .select({ id: activeUser.id })
      .from(activeUser)
      .where(
        and(
          eq(activeUser.id, userId),
          notExists(
            db
              .select({
                clerkId: clerkAccountDeletions.clerkId,
              })
              .from(clerkAccountDeletions)
              .where(eq(clerkAccountDeletions.clerkId, activeUser.clerkId)),
          ),
        ),
      ),
  )
}
