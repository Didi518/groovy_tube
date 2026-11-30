import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET

  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (process.env.MAINTENANCE_ENABLED !== 'true') {
    return NextResponse.json({
      status: 'disabled',
    })
  }

  try {
    const { reconcileMuxUploads } = await import('@/lib/mux-reconciliation')

    const { reconcileAccountDeletions } =
      await import('@/lib/account-lifecycle')

    const muxReport = await reconcileMuxUploads(false)
    const accountReport = await reconcileAccountDeletions(false)

    const failed = muxReport.failed > 0 || accountReport.failed > 0

    const report = {
      status: failed ? 'partial_failure' : 'completed',
      mux: muxReport,
      accounts: accountReport,
    }

    console.log('Maintenance report:', report)

    return NextResponse.json(report, {
      status: failed ? 500 : 200,
    })
  } catch (error) {
    console.error('Maintenance failed:', error)

    return NextResponse.json({ error: 'Maintenance failed' }, { status: 500 })
  }
}
