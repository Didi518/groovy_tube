import { count } from 'drizzle-orm'

import { db } from '@/db'
import { muxVideoSlots } from '@/db/schema'
import { reconcileMuxUploads } from '@/lib/mux-reconciliation'
import { reconcileAccountDeletions } from '@/lib/account-lifecycle'

async function main() {
  const args = process.argv.slice(2)

  if (args.some((arg) => arg !== '--apply')) {
    throw new Error('Unknown maintenance argument')
  }

  const apply = args.includes('--apply')

  if (apply && process.env.MAINTENANCE_ENABLED !== 'true') {
    throw new Error('Active maintenance is disabled')
  }

  console.log('\n=== GroovyTube Maintenance ===')
  console.log('Mode:', apply ? 'ACTIVE' : 'READ ONLY')

  if (!apply) {
    const slots = await db
      .select({
        status: muxVideoSlots.status,
        total: count(),
      })
      .from(muxVideoSlots)
      .groupBy(muxVideoSlots.status)

    console.log('\n--- Local Mux reservations ---')
    if (slots.length === 0) {
      console.log('No active Mux reservations.')
    } else {
      console.table(slots)
    }

    const accounts = await reconcileAccountDeletions()

    console.log('\n--- Account deletion preview ---')
    console.table(accounts)

    return
  }

  const muxReport = await reconcileMuxUploads(false)

  console.log('\n--- Mux reconciliation ---')
  console.table(muxReport)

  const accountReport = await reconcileAccountDeletions(false)

  console.log('\n--- Account reconciliation ---')
  console.table(accountReport)

  if (muxReport.failed > 0 || accountReport.failed > 0) {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error('Maintenance failed:', error)
  process.exitCode = 1
})
