/**
 * apps/web/src/server/jobs/reconciliationOverdueJob.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7 closing item ("reconciliation overdue", A2-MC-01 / A2-T-12).
 * [PURPOSE]: A bank or mobile money account the school receives money on must be reconciled and signed off (locked) about
 *   once a month. This job finds live accounts whose last LOCKED reconciliation ended more than
 *   `RECONCILIATION_OVERDUE_DAYS` ago (or that have never had one and have been live that long) and tells Finance and
 *   High Rank, in the in-app list and by push. It changes no money and no record.
 * [HOW OFTEN]: Daily with the other tasks. A person gets one note per account per school week (the key carries the Monday of
 *   the week), so a late reconciliation is a weekly nudge and not a daily one.
 * [OFF]: Does nothing while the accounts registry or cash control is switched off.
 */
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { sendToUser } from '@/lib/push'
import { daysBetween, schoolDayOf } from '@shared/utils/assignment'
import * as settingsService from '@/server/services/settingsService'
import * as notificationFeedService from '@/server/services/notificationFeedService'

/** A month and a few days of grace: statements arrive after the month ends. */
export const RECONCILIATION_OVERDUE_DAYS = 35

export interface OverdueAccount {
  accountId: string
  displayName: string
  /** The day the last locked reconciliation ended, or null when there has never been one. */
  lastReconciledTo: string | null
  /** Days since that day, or since the account went live when never reconciled. */
  daysOverdueSince: number
}

/** The Monday (school day) of the week that `day` is in, as YYYY-MM-DD. */
export function mondayOf(day: string): string {
  const at = new Date(`${day}T00:00:00Z`)
  const back = (at.getUTCDay() + 6) % 7
  return new Date(at.getTime() - back * 86_400_000).toISOString().slice(0, 10)
}

/** Live bank and mobile money accounts with no locked reconciliation in the last `thresholdDays`. Read only. */
export async function findOverdueAccounts(now: Date, thresholdDays = RECONCILIATION_OVERDUE_DAYS): Promise<OverdueAccount[]> {
  const today = schoolDayOf(now)
  const accounts = await prisma.financialAccount.findMany({
    where: { status: 'ACTIVE', category: { in: ['BANK', 'MOBILE_MONEY'] } },
    select: { id: true, displayName: true, approvedAt: true, createdAt: true },
    orderBy: { displayName: 'asc' },
  })
  if (accounts.length === 0) return []
  const locked = await prisma.reconciliation.groupBy({
    by: ['financialAccountId'],
    where: { status: 'LOCKED', financialAccountId: { in: accounts.map((a) => a.id) } },
    _max: { periodEnd: true },
  })
  const lastEnd = new Map(locked.map((l) => [l.financialAccountId, l._max.periodEnd]))

  const overdue: OverdueAccount[] = []
  for (const a of accounts) {
    const end = lastEnd.get(a.id) ?? null
    const lastReconciledTo = end ? end.toISOString().slice(0, 10) : null
    const since = lastReconciledTo ?? schoolDayOf(a.approvedAt ?? a.createdAt)
    const days = daysBetween(since, today)
    if (days > thresholdDays) overdue.push({ accountId: a.id, displayName: a.displayName, lastReconciledTo, daysOverdueSince: days })
  }
  return overdue
}

export interface OverdueRunSummary { overdue: number; notified: number; skipped?: 'cash-control-off' | 'nobody-to-tell' }

export async function reconciliationOverdueJob(now: Date = new Date()): Promise<OverdueRunSummary> {
  if (!(await settingsService.isFinanceV2('accountsRegistry')) || !(await settingsService.isFinanceV2('reconciliation'))) {
    return { overdue: 0, notified: 0, skipped: 'cash-control-off' }
  }
  const overdue = await findOverdueAccounts(now)
  if (overdue.length === 0) return { overdue: 0, notified: 0 }

  const people = await prisma.staffProfile.findMany({
    where: { role: { in: ['finance', 'high_rank'] }, status: 'ACTIVE' },
    select: { uid: true },
  })
  if (people.length === 0) {
    logger.warn({ event: 'reconciliation_overdue.no_recipients', overdue: overdue.length })
    return { overdue: overdue.length, notified: 0, skipped: 'nobody-to-tell' }
  }

  const week = mondayOf(schoolDayOf(now))
  let notified = 0
  for (const account of overdue) {
    const since = account.lastReconciledTo
      ? `The last reconciliation ended on ${account.lastReconciledTo}.`
      : 'It has never been reconciled.'
    const body = `${account.displayName} has not been reconciled and signed off for ${account.daysOverdueSince} days. ${since} Import its statement and send it for approval.`
    try {
      const created = await notificationFeedService.pushToManyFeedsOnce(
        people.map((p) => p.uid),
        { title: 'Reconciliation overdue', body, type: 'WARNING', category: 'finance', actionUrl: '/finances' },
        `recon_overdue_${account.accountId}_${week}`,
      )
      notified += created.length
      for (const uid of created) {
        await sendToUser(uid, {
          title: 'Reconciliation overdue', body: body.slice(0, 240), clickAction: '/finances',
          tag: `recon_overdue_${account.accountId}`, data: { type: 'reconciliation_overdue', accountId: account.accountId },
        })
      }
    } catch (err) {
      // One account failing must not stop the others; the next run tries again.
      logger.error({ err, accountId: account.accountId }, '[reconciliationOverdueJob] could not notify')
    }
  }
  return { overdue: overdue.length, notified }
}
