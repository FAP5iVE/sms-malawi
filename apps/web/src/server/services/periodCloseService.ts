/**
 * apps/web/src/server/services/periodCloseService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-03 (A2-MC-09; Part 3 §7.2; Part 4 §12.2; SM-19; SoD-11; T-13).
 * [PURPOSE]: Closing a month. The checklist says what is still open; a soft close stops ordinary postings while
 *   the last items are put right; the close writes each account's balances for the month (the snapshot) and locks it.
 *   A reopen needs a reason, is for the most recent closed month only, and is audited. Posting into a soft closed month
 *   is possible only through a High Rank override (financialPeriodService.authorisePeriodOverride).
 *
 *   Soft close needs the month to have ended; it never needs the checklist to pass (it is the warning stage).
 *   The close needs every blocking item to pass. Locked payroll runs that are not fully paid out are accepted one by
 *   one, with a note, at the close itself.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { add, money, ZERO } from '@/lib/money'
import { todayInSchool } from '@shared/utils/assignment'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import * as settingsService from '@/server/services/settingsService'
import { peekIntegrity } from '@/server/services/integrityMonitorService'
import { reconciliationReadiness } from '@/server/services/reconciliationSignOffService'
import { runPayoutSummary } from '@/server/services/payrollDisbursementService'
import { trialBalance, incomeStatement } from '@/server/services/ledgerStatementService'
import type {
  CloseChecklist, CloseChecklistItem, ClosePeriodInput, PeriodCloseReport, PeriodCloseResult,
  UnpaidPayrollRun, AcceptedUnpaidRun,
} from '@shared/types/finance-period-close'

const day = (date: Date): string => date.toISOString().slice(0, 10)
const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
const MIN_REASON = 5

interface Actor { uid: string; role?: string }

async function loadPeriod(periodId: string) {
  const period = await prisma.financialPeriod.findUnique({ where: { id: periodId } })
  if (!period) throw new FinancialError('NOT_FOUND', 404, 'That financial period does not exist.')
  return period
}

// ─── The checklist ────────────────────────────────────────────────────────────

async function payrollItem(
  month: number, year: number, v2: boolean,
): Promise<{ item: CloseChecklistItem; unpaid: UnpaidPayrollRun[] }> {
  const base = { key: 'PAYROLL' as const, label: 'Payroll for the month is locked and paid out', blocking: true, screen: 'payroll' as const }
  const runs = await prisma.payrollRun.findMany({
    where: { month, year, status: { notIn: ['VOIDED', 'FAILED'] } },
    select: { id: true, status: true, version: true },
  })
  if (runs.length === 0) return { item: { ...base, status: 'NOT_APPLICABLE', detail: 'No payroll run for this month.' }, unpaid: [] }

  const notLocked = runs.filter((r) => !['LOCKED', 'COMPLETED'].includes(r.status))
  if (notLocked.length > 0) {
    return { item: { ...base, status: 'FAIL', detail: `${plural(notLocked.length, 'payroll run is', 'payroll runs are')} not locked yet.` }, unpaid: [] }
  }
  if (!v2) return { item: { ...base, status: 'PASS', detail: 'Payroll is locked. Payout tracking is not switched on.' }, unpaid: [] }

  const unpaid: UnpaidPayrollRun[] = []
  for (const run of runs) {
    const summary = await runPayoutSummary(run.id)
    const toPay = add(summary.toPay, summary.waiting)
    if (toPay.gt(ZERO)) unpaid.push({ runId: run.id, month, year, version: run.version, toPay: toPay.toFixed(2) })
  }
  if (unpaid.length > 0) {
    return { item: { ...base, status: 'FAIL', detail: `${plural(unpaid.length, 'locked run still has', 'locked runs still have')} net pay to pay out. Pay it, or accept it as unpaid at the close.` }, unpaid }
  }
  return { item: { ...base, status: 'PASS', detail: 'Payroll is locked and every payslip is paid out.' }, unpaid: [] }
}

async function deferredIncomeItem(endDate: string, active: boolean): Promise<CloseChecklistItem> {
  const base = { key: 'DEFERRED_INCOME' as const, label: 'Deferred income released up to the month end', blocking: true, screen: 'receivables' as const }
  if (!active) return { ...base, status: 'NOT_APPLICABLE', detail: 'Receivables accounting is not switched on.' }
  const rows = await prisma.$queryRaw<Array<{ invoices: number; lines: number }>>(Prisma.sql`
    SELECT COUNT(DISTINCT l."invoiceId")::int AS "invoices", COUNT(*)::int AS "lines"
    FROM "invoice_line_items" l JOIN "invoices" i ON i."id" = l."invoiceId"
    WHERE l."grossAmount" IS NOT NULL AND l."recognitionDate" IS NOT NULL
      AND l."recognitionDate" <= ${new Date(`${endDate}T23:59:59+02:00`)}
      AND l."recognisedAmount" <> l."amount" + l."sponsorFundedShare"
      AND i."status" <> 'VOID' AND i."recognitionStatus" <> 'NOT_POSTED'`)
  const open = rows[0] ?? { invoices: 0, lines: 0 }
  if (open.lines === 0) return { ...base, status: 'PASS', detail: 'Every fee due up to the month end has been recognised as income.' }
  return { ...base, status: 'FAIL', detail: `${plural(open.lines, 'fee line', 'fee lines')} on ${plural(open.invoices, 'invoice', 'invoices')} still to recognise as income. The nightly release will do it, or it can be run now from this checklist.` }
}

/** SoD-11: what the person has prepared in this month that they would now be closing. */
async function preparedBy(uid: string, startDate: string, endDate: string): Promise<{ reconciliations: number; manualJournals: number }> {
  const [reconciliations, manualJournals] = await Promise.all([
    prisma.reconciliation.count({ where: { preparedByUid: uid, periodEnd: { gte: new Date(`${startDate}T00:00:00Z`), lte: new Date(`${endDate}T00:00:00Z`) } } }),
    prisma.journalEntry.count({
      where: {
        createdByUid: uid, entryKind: 'MANUAL', status: { in: ['POSTED', 'REVERSED'] },
        entryDate: { gte: new Date(`${startDate}T00:00:00+02:00`), lt: new Date(new Date(`${endDate}T00:00:00+02:00`).getTime() + 86_400_000) },
      },
    }),
  ])
  return { reconciliations, manualJournals }
}

export async function evaluateChecklist(periodId: string, viewerUid?: string, now: Date = new Date()): Promise<CloseChecklist> {
  const period = await loadPeriod(periodId)
  const startDate = day(period.startDate)
  const endDate = day(period.endDate)
  const today = todayInSchool(now)
  const [accountsOn, receivablesOn, payrollOn] = await Promise.all([
    settingsService.isFinanceV2('accountsRegistry'),
    settingsService.isFinanceV2('receivables'),
    settingsService.isFinanceV2('payroll'),
  ])
  const items: CloseChecklistItem[] = []

  const ended = endDate < today
  items.push({
    key: 'PERIOD_ENDED', label: 'The month has ended', blocking: true, screen: 'periods',
    status: ended ? 'PASS' : 'FAIL',
    detail: ended ? `The month ended on ${endDate}.` : `The month ends on ${endDate}. It can be closed from the next day.`,
  })

  if (!accountsOn) {
    items.push({ key: 'RECONCILED', label: 'Bank and mobile money accounts reconciled to the month end', blocking: true, screen: 'reconciliation', status: 'NOT_APPLICABLE', detail: 'The accounts registry is not switched on.' })
  } else {
    const readiness = await reconciliationReadiness(endDate)
    const missing = readiness.accounts.filter((a) => !a.reconciled)
    items.push({
      key: 'RECONCILED', label: 'Bank and mobile money accounts reconciled to the month end', blocking: true, screen: 'reconciliation',
      status: readiness.accounts.length === 0 ? 'NOT_APPLICABLE' : missing.length === 0 ? 'PASS' : 'FAIL',
      detail: readiness.accounts.length === 0
        ? 'No account needs reconciling.'
        : missing.length === 0
          ? `${plural(readiness.accounts.length, 'account is', 'accounts are')} reconciled.`
          : `Not reconciled to ${endDate}: ${missing.map((a) => a.displayName).join(', ')}.`,
    })
  }

  const open = await prisma.postingException.groupBy({
    by: ['status'], _count: { _all: true },
    where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] }, severity: { in: ['ERROR', 'CRITICAL'] } },
  })
  const openCount = open.find((g) => g.status === 'OPEN')?._count._all ?? 0
  const seenCount = open.find((g) => g.status === 'ACKNOWLEDGED')?._count._all ?? 0
  items.push({
    key: 'EXCEPTIONS', label: 'No open posting problems of error level or worse', blocking: true, screen: 'control',
    status: openCount === 0 ? 'PASS' : 'FAIL',
    detail: openCount === 0
      ? (seenCount > 0 ? `${plural(seenCount, 'problem is', 'problems are')} acknowledged and still being worked on.` : 'Nothing is waiting in the control centre.')
      : `${plural(openCount, 'problem is', 'problems are')} open in the control centre.`,
  })

  items.push(await deferredIncomeItem(endDate, receivablesOn))

  const payroll = await payrollItem(period.startDate.getUTCMonth() + 1, period.startDate.getUTCFullYear(), payrollOn)
  items.push(payroll.item)

  const peek = await peekIntegrity(now)
  const serious = peek.findings.filter((f) => f.severity === 'ERROR' || f.severity === 'CRITICAL')
  const minor = peek.findings.filter((f) => f.severity !== 'ERROR' && f.severity !== 'CRITICAL')
  items.push({
    key: 'INTEGRITY', label: 'The integrity checks are clean', blocking: true, screen: 'control',
    status: serious.length > 0 || peek.failed.length > 0 ? 'FAIL' : minor.length > 0 ? 'WARN' : 'PASS',
    detail: peek.failed.length > 0
      ? `${plural(peek.failed.length, 'check', 'checks')} could not run (${peek.failed.join(', ')}). Try again.`
      : serious.length > 0
        ? `Serious findings: ${serious.map((f) => `${f.id} (${f.found}${f.incomplete ? '+' : ''})`).join(', ')}.`
        : minor.length > 0
          ? `Minor findings only: ${minor.map((f) => f.id).join(', ')}.`
          : `All ${peek.rulesChecked} checks are clean.`,
  })

  const tb = await trialBalance({ from: startDate, to: endDate, periodId })
  items.push({
    key: 'TRIAL_BALANCE', label: 'The trial balance balances', blocking: true, screen: 'ledger',
    status: tb.balanced ? 'PASS' : 'FAIL',
    detail: tb.balanced ? 'Debits equal credits for the month.' : `Debits and credits differ by ${tb.difference}.`,
  })

  const earlier = await prisma.financialPeriod.count({ where: { startDate: { lt: period.startDate }, status: 'OPEN' } })
  items.push({
    key: 'EARLIER_OPEN', label: 'Earlier months are closed', blocking: false, screen: 'periods',
    status: earlier === 0 ? 'PASS' : 'WARN',
    detail: earlier === 0 ? 'No earlier month is still open.' : `${plural(earlier, 'earlier month is', 'earlier months are')} still open.`,
  })

  const blockers = items.filter((i) => i.blocking && i.status === 'FAIL')
  // Unpaid payroll is the one blocker the close itself can accept, by name and with a note.
  const onlyUnpaidPayroll = blockers.length === 1 && blockers[0]?.key === 'PAYROLL' && payroll.unpaid.length > 0
  const sodSelf = viewerUid ? await preparedBy(viewerUid, startDate, endDate) : null

  return {
    periodId, startDate, endDate, status: period.status,
    items, unpaidPayrollRuns: payroll.unpaid,
    canSoftClose: ended && period.status === 'OPEN',
    canClose: period.status !== 'CLOSED' && (blockers.length === 0 || onlyUnpaidPayroll),
    blockers: blockers.map((b) => b.detail),
    evaluatedAt: now.toISOString(),
    preparedBySelf: sodSelf && (sodSelf.reconciliations > 0 || sodSelf.manualJournals > 0) ? sodSelf : null,
  }
}

// ─── Soft close, close, reopen ────────────────────────────────────────────────

const lockPeriod = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw`SELECT "id" FROM "financial_periods" WHERE "id" = ${id} FOR UPDATE`

export async function softClosePeriod(periodId: string, actor: Actor, now: Date = new Date()): Promise<PeriodCloseResult> {
  const period = await loadPeriod(periodId)
  if (day(period.endDate) >= todayInSchool(now)) {
    throw new FinancialError('PERIOD_NOT_ENDED', 422, `The month ends on ${day(period.endDate)}. It can be soft closed from the next day.`)
  }
  return runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    await lockPeriod(tx, periodId)
    const fresh = await tx.financialPeriod.findUniqueOrThrow({ where: { id: periodId } })
    if (fresh.status !== 'OPEN') throw new FinancialError('INVALID_STATE', 409, `This month is already ${fresh.status === 'CLOSED' ? 'closed' : 'being closed'}.`)
    await tx.financialPeriod.update({ where: { id: periodId }, data: { status: 'SOFT_CLOSED' } })
    await recordFinancial(tx, {
      action: 'finance.period_soft_closed', entityType: 'FinancialPeriod', entityId: periodId,
      actorUid: actor.uid, before: { status: 'OPEN' }, after: { status: 'SOFT_CLOSED' },
    })
    return { periodId, status: 'SOFT_CLOSED' as const }
  })
}

export async function closePeriod(periodId: string, actor: Actor, input: ClosePeriodInput = {}, now: Date = new Date()): Promise<PeriodCloseResult> {
  const checklist = await evaluateChecklist(periodId, actor.uid, now)
  if (checklist.status === 'CLOSED') throw new FinancialError('INVALID_STATE', 409, 'This month is already closed.')
  if (!checklist.canClose) {
    throw new FinancialError('CHECKLIST_FAILED', 422, `The month cannot be closed yet: ${checklist.blockers.join(' ')}`)
  }

  // Locked payroll runs that are not fully paid are accepted one by one, with a note.
  const accepted: AcceptedUnpaidRun[] = []
  for (const run of checklist.unpaidPayrollRuns) {
    const given = (input.acceptUnpaidRuns ?? []).find((a) => a.runId === run.runId)
    if (!given || given.note.trim().length < MIN_REASON) {
      throw new FinancialError('UNPAID_PAYROLL_NOT_ACCEPTED', 422, `Payroll ${run.month}/${run.year} still has ${run.toPay} to pay out. Pay it, or accept it as unpaid with a note.`)
    }
    accepted.push({ runId: run.runId, note: given.note.trim(), toPay: run.toPay })
  }

  // SoD-11: the person closing prepared something in this month. A reason is needed, and it is recorded.
  const overrideReason = (input.overrideReason ?? '').trim()
  if (checklist.preparedBySelf && overrideReason.length < MIN_REASON) {
    const { reconciliations, manualJournals } = checklist.preparedBySelf
    throw new FinancialError(
      'SEPARATION_OF_DUTIES', 422,
      `You prepared ${[reconciliations > 0 ? plural(reconciliations, 'reconciliation', 'reconciliations') : '', manualJournals > 0 ? plural(manualJournals, 'manual journal', 'manual journals') : ''].filter(Boolean).join(' and ')} in this month. Give the reason you are closing it yourself, or ask another High Rank person.`,
    )
  }

  return runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    // Posters hold a share lock on the period row (TRG-04). Taking the row for update waits for those in flight, and
    // anything later finds the month closed.
    await lockPeriod(tx, periodId)
    const fresh = await tx.financialPeriod.findUniqueOrThrow({ where: { id: periodId } })
    if (fresh.status === 'CLOSED') throw new FinancialError('INVALID_STATE', 409, 'This month is already closed.')

    const tb = await trialBalance({ from: day(fresh.startDate), to: day(fresh.endDate), periodId })
    if (!tb.balanced) throw new FinancialError('CHECKLIST_FAILED', 422, `The trial balance is out by ${tb.difference}. The month cannot be closed.`)

    await tx.accountPeriodBalance.deleteMany({ where: { periodId } })
    const rows = tb.rows.filter((r) => !money(r.opening).isZero() || !money(r.debits).isZero() || !money(r.credits).isZero() || !money(r.closing).isZero())
    await tx.accountPeriodBalance.createMany({
      data: rows.map((r) => ({
        accountId: r.accountId, periodId,
        openingBalance: r.opening, debits: r.debits, credits: r.credits, closingBalance: r.closing,
      })),
    })

    const closedAt = new Date()
    await tx.financialPeriod.update({
      where: { id: periodId },
      data: {
        status: 'CLOSED', closedByUid: actor.uid, closedAt,
        closeChecklist: {
          evaluatedAt: checklist.evaluatedAt,
          items: checklist.items.map(({ key, label, status, detail }) => ({ key, label, status, detail })),
          acceptedUnpaid: accepted,
          overrideReason: overrideReason || null,
          snapshotRows: rows.length,
        } as unknown as Prisma.InputJsonValue,
      },
    })
    await recordFinancial(tx, {
      action: 'finance.period_closed', entityType: 'FinancialPeriod', entityId: periodId,
      actorUid: actor.uid, reason: overrideReason || undefined,
      before: { status: fresh.status },
      after: { status: 'CLOSED', snapshotRows: rows.length, acceptedUnpaidRuns: accepted.length },
    })
    return { periodId, status: 'CLOSED' as const, snapshots: rows.length, closedAt: closedAt.toISOString() }
  })
}

/** Reopen the most recent closed month, with a reason. The snapshot is removed; closing again writes a new one. */
export async function reopenPeriod(periodId: string, actor: Actor, reason: string): Promise<PeriodCloseResult> {
  const why = (reason ?? '').trim()
  if (why.length < MIN_REASON) throw new FinancialError('REASON_REQUIRED', 422, 'Give the reason for reopening this month.')
  return runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    await lockPeriod(tx, periodId)
    const fresh = await tx.financialPeriod.findUnique({ where: { id: periodId } })
    if (!fresh) throw new FinancialError('NOT_FOUND', 404, 'That financial period does not exist.')
    if (fresh.status === 'OPEN') throw new FinancialError('INVALID_STATE', 409, 'This month is already open.')

    if (fresh.status === 'CLOSED') {
      // Later months were closed on top of this one's balances: reopen from the latest backwards.
      const later = await tx.financialPeriod.findFirst({ where: { startDate: { gt: fresh.startDate }, status: 'CLOSED' }, orderBy: { startDate: 'asc' }, select: { startDate: true } })
      if (later) throw new FinancialError('LATER_PERIOD_CLOSED', 409, `The month starting ${day(later.startDate)} is closed after this one. Reopen the latest closed month first.`)
    }

    // Status first (the database wants who, when and why in the same update), then the snapshot, which is no longer locked.
    await tx.financialPeriod.update({
      where: { id: periodId },
      data: { status: 'OPEN', reopenedAt: new Date(), reopenedByUid: actor.uid, reopenReason: why, closedAt: null, closedByUid: null, closeChecklist: Prisma.DbNull },
    })
    const removed = await tx.accountPeriodBalance.deleteMany({ where: { periodId } })
    await recordFinancial(tx, {
      action: 'finance.period_reopened', entityType: 'FinancialPeriod', entityId: periodId,
      actorUid: actor.uid, reason: why,
      before: { status: fresh.status, closedByUid: fresh.closedByUid, closedAt: fresh.closedAt?.toISOString() ?? null },
      after: { status: 'OPEN', snapshotRowsRemoved: removed.count },
    })
    return { periodId, status: 'OPEN' as const }
  })
}

// ─── The close report ─────────────────────────────────────────────────────────

/** Checklist results, balances and approver of a closed (or soft closed) month: what the close report prints. */
export async function periodCloseReport(periodId: string): Promise<PeriodCloseReport> {
  const period = await loadPeriod(periodId)
  const from = day(period.startDate)
  const to = day(period.endDate)
  const stored = (period.closeChecklist ?? null) as null | {
    items?: PeriodCloseReport['checklist']; acceptedUnpaid?: AcceptedUnpaidRun[]; overrideReason?: string | null
  }
  const [tb, income, snapshot] = await Promise.all([
    trialBalance({ from, to, periodId }),
    incomeStatement({ from, to, periodId }),
    prisma.accountPeriodBalance.findMany({ where: { periodId }, include: { account: { select: { code: true, name: true } } }, orderBy: { account: { code: 'asc' } } }),
  ])
  const revenue = income.netRevenue
  const expenses = income.totalExpenses
  return {
    period: { id: period.id, startDate: from, endDate: to, status: period.status, fiscalYear: period.fiscalYear },
    closedBy: period.closedByUid, closedAt: period.closedAt?.toISOString() ?? null,
    checklist: stored?.items ?? [],
    acceptedUnpaid: stored?.acceptedUnpaid ?? [],
    overrideReason: stored?.overrideReason ?? null,
    totals: { debits: tb.totals.debits, credits: tb.totals.credits, revenue, expenses, result: income.netResult },
    snapshots: snapshot.map((s) => ({
      accountId: s.accountId, code: s.account.code, name: s.account.name,
      openingBalance: s.openingBalance.toFixed(2), debits: s.debits.toFixed(2), credits: s.credits.toFixed(2), closingBalance: s.closingBalance.toFixed(2),
    })),
  }
}
