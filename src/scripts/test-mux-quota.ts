import { randomUUID } from 'node:crypto'
import { TRPCError } from '@trpc/server'

import { db } from '@/db'
import { muxVideoSlots } from '@/db/schema'
import {
  MAX_MUX_VIDEOS,
  reserveMuxVideoSlot,
  releaseReservedMuxVideoSlot,
} from '@/lib/mux-quota'

async function main() {
  const existingSlots = await db.select().from(muxVideoSlots)

  if (existingSlots.length > 0) {
    throw new Error('La table des réservations doit être vide.')
  }

  const videoIds = Array.from({ length: MAX_MUX_VIDEOS + 1 }, () =>
    randomUUID(),
  )

  try {
    const results = await Promise.allSettled(
      videoIds.map((id) => reserveMuxVideoSlot(id)),
    )

    const accepted = results.filter((result) => result.status === 'fulfilled')

    const rejected = results.filter((result) => result.status === 'rejected')

    const quotaRejected = rejected.filter(
      (result) =>
        result.reason instanceof TRPCError &&
        result.reason.code === 'TOO_MANY_REQUESTS',
    )

    const slots = await db.select().from(muxVideoSlots)

    console.log({
      requested: videoIds.length,
      accepted: accepted.length,
      rejected: rejected.length,
      quotaRejected: quotaRejected.length,
      occupiedSlots: slots.length,
    })

    if (
      accepted.length !== MAX_MUX_VIDEOS ||
      quotaRejected.length !== 1 ||
      slots.length !== MAX_MUX_VIDEOS
    ) {
      throw new Error('Le test du quota a échoué.')
    }

    console.log('Quota concurrency test: PASSED')
  } finally {
    await Promise.all(videoIds.map((id) => releaseReservedMuxVideoSlot(id)))

    const remainingSlots = await db.select().from(muxVideoSlots)

    console.log('Remaining slots:', remainingSlots.length)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
