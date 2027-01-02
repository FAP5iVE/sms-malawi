/**
 * apps/web/src/server/services/controlCentreWorkService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan Part 5 §4.14 (Control Centre cards).
 * [PURPOSE]: What is still waiting on somebody: postings, bank lines, reconciliations, statutory payments, salaries and
 *   receipts. Counts only; nothing here writes. Approvals are counted by the Approvals hub, per person.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { add, gt, sub, sum, ZERO } from '@/lib/money'
import { todayInSchool } from '@shared/utils/assignment'
import { SETTING_KEYS } from '@shared/types/settings'
import * as settingsService from '@/server/services/settingsService'
import { reconciliationReadiness } from '@/server/services/reconciliationSignOffService'
import { runPayoutSummary } from '@/server/services/payrollDisbursementService'
import type { ControlCentreWaiting } from '@shared/types/finance-control'

/** The last day of the month before the school's current month. */
function lastMonthEnd(today: string): string {
  const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`)
  first.setUTCDate(0)
  return first.toISOString().slice(0, 10)
}

async function bankWork(monthEnd: string): Promise<ControlCentreWaiting['bank']> {
  const [accountsOn, reconciliationOn] = await Promise.all([
    settingsService.isFinanceV2('accountsRegistry'),
    settingsService.isFinanceV2('reconciliation'),
  ])
  if (!accountsOn || !reconciliationOn) return null
  const [unmatchedLines, readiness] = await Promise.all([
    prisma.statementLine.count({
      where: { isSplit: false, matchStatus: { in: ['UNMATCHED', 'SUGGESTED'] }, import: { status: 'IMPORTED' } },
    }),
    reconciliationReadiness(monthEnd),
  ])
  return { unmatchedLines, unreconciledAccounts: readiness.accounts.filter((a) => !a.reconciled).length, through: monthEnd }
}

async function statutoryWork(today: string): Promise<ControlCentreWaiting['statutory']> {
  const rows = await prisma.statutoryRemittance.findMany({
    where: { status: { in: ['DUE', 'PARTIAL', 'OVERDUE'] } },
    select: { amountDue: true, amountPaid: true, dueDate: true },
  })
  return {
    open: rows.length,
    // By the date, not the stored status: a payment can be late before anything has marked it so.
    overdue: rows.filter((r) => r.dueDate.toISOString().slice(0, 10) < today).length,
    amount: sum(rows.map((r) => sub(r.amountDue, r.amountPaid))).toFixed(2),
  }
}

/** Locked runs with salaries not yet confirmed as paid. Null while payouts are not tracked. */
async function payrollWork(): Promise<ControlCentreWaiting['payroll']> {
  if (!(await settingsService.isFinanceV2('payroll'))) return null
  const runs = await prisma.payrollRun.findMany({ where: { status: 'LOCKED' }, select: { id: true } })
  let unpaidRuns = 0
  let amount = ZERO
  for (const run of runs) {
    const summary = await runPayoutSummary(run.id)
    const owed = add(summary.toPay, summary.waiting)
    if (gt(owed, ZERO)) {
      unpaidRuns += 1
      amount = add(amount, owed)
    }
  }
  return { runs: unpaidRuns, amount: amount.toFixed(2) }
}

/** Expenses above the evidence threshold, waiting or approved, with no receipt or supplier invoice on file. */
async function expensesWithoutEvidence(): Promise<number> {
  const threshold = await settingsService.get(SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD)
  const rows = await prisma.$queryRaw<Array<{ missing: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS "missing" FROM "expenses" e
    WHERE e."status" IN ('PENDING', 'APPROVED') AND e."amount" > ${threshold} AND e."receiptKey" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "financial_evidence" f
        WHERE f."ownerType" = 'EXPENSE' AND f."ownerId" = e."id" AND f."supersededById" IS NULL)`)
  return rows[0]?.missing ?? 0
}

export async function waitingWork(now: Date = new Date()): Promise<ControlCentreWaiting> {
  const today = todayInSchool(now)
  const [postings, bank, statutory, payroll, missingEvidence] = await Promise.all([
    prisma.financialTransaction.count({ where: { status: { in: ['PENDING_POSTING', 'POSTING_FAILED'] } } }),
    bankWork(lastMonthEnd(today)),
    statutoryWork(today),
    payrollWork(),
    expensesWithoutEvidence(),
  ])
  return { postings, bank, statutory, payroll, missingEvidence }
}
