import { Webhook } from 'svix'
import { headers } from 'next/headers'
import { eq } from 'drizzle-orm'
import { WebhookEvent } from '@clerk/nextjs/server'

import { db } from '@/db'
import { clerkAccountDeletions, users } from '@/db/schema'
import { isClerkAccountDeleted } from '@/lib/account-access'

export async function POST(req: Request) {
  const SIGNING_SECRET = process.env.CLERK_SIGN_IN_SECRET

  if (!SIGNING_SECRET) {
    throw new Error(
      'Error: Please add CLERK_SIGN_IN_SECRET from Clerk Dashboard to .env or .env.local',
    )
  }

  // Create new Svix instance with secret
  const wh = new Webhook(SIGNING_SECRET)

  // Get headers
  const headerPayload = await headers()
  const svix_id = headerPayload.get('svix-id')
  const svix_timestamp = headerPayload.get('svix-timestamp')
  const svix_signature = headerPayload.get('svix-signature')

  // If there are no headers, error out
  if (!svix_id || !svix_timestamp || !svix_signature) {
    return new Response('Error: Missing Svix headers', {
      status: 400,
    })
  }

  // Get body
  const body = await req.text()

  let evt: WebhookEvent

  // Verify payload with headers
  try {
    evt = wh.verify(body, {
      'svix-id': svix_id,
      'svix-timestamp': svix_timestamp,
      'svix-signature': svix_signature,
    }) as WebhookEvent
  } catch (err) {
    console.error('Error: Could not verify webhook:', err)
    return new Response('Error: Verification error', {
      status: 400,
    })
  }

  // Do something with payload
  // For this guide, log payload to console
  const eventType = evt.type

  if (eventType === 'user.created') {
    const { data } = evt

    if (await isClerkAccountDeleted(data.id)) {
      return new Response('Account already deleted', {
        status: 200,
      })
    }

    await db
      .insert(users)
      .values({
        clerkId: data.id,
        name:
          [data.first_name, data.last_name].filter(Boolean).join(' ') ||
          data.username ||
          'Utilisateur',
        imageUrl: data.image_url,
      })
      .onConflictDoNothing({
        target: users.clerkId,
      })
  }

  if (eventType === 'user.updated') {
    const { data } = evt

    if (await isClerkAccountDeleted(data.id)) {
      return new Response('Account already deleted', {
        status: 200,
      })
    }

    await db
      .update(users)
      .set({
        name:
          [data.first_name, data.last_name].filter(Boolean).join(' ') ||
          data.username ||
          'Utilisateur',
        imageUrl: data.image_url,
        updatedAt: new Date(),
      })
      .where(eq(users.clerkId, data.id))
  }

  if (eventType === 'user.deleted') {
    const { data } = evt

    if (!data.id) {
      return new Response('Missing user id', {
        status: 400,
      })
    }

    await db
      .insert(clerkAccountDeletions)
      .values({
        clerkId: data.id,
      })
      .onConflictDoNothing({
        target: clerkAccountDeletions.clerkId,
      })
  }

  return new Response('Webhook received', { status: 200 })
}
