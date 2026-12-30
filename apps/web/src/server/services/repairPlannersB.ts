/**
 * apps/web/src/server/services/repairPlannersB.ts
 *
 * [CHANGE TYPE]: NEW FILE (kept apart from repairPlanners.ts, which holds class A)
 * [PLAN]: Finance Hardening Plan P9-03 (Part 6 §5.3 class B, RB-1..RB-8), P9-05 (RB-10, PR-29).
 * [PURPOSE]: One planner per class B rule. A planner only READS. What it returns is the adjusting entries High Rank is
 *   asked to approve: nothing old is edited or deleted, and what cannot be worked out from the books is a finding for
 *   manual review. RB-6, RB-7, RB-8 and RB-10 post only what a person attests, with the evidence attached to the batch.
 */
import 'server-only'
import type { ExpenseCategory, FinancialTransactionType, JournalEntryKind, PartyType, Prisma } from '@prisma/client'
import { add, gt, money, sum, toNumber, ZERO } from '@/lib/money'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { createMappingResolver, expenseKeyForCategory } from '@/server/services/accountMappingService'
import { paymentPostingPlan } from '@/server/services/accountingService'
import { standingCutover } from '@/server/services/cutoverState'
import { LEGACY_CASH_SOURCE, LegacyCashRefused, legacyMoveId, movableLegacyCash } from '@/server/services/legacyCashService'
import { MISSING_QUERIES, SCAN_LIMIT, type MissingRow, type MissingSource } from '@/server/services/postingRecoveryService'
import type { EntryLine, EntrySpec, RepairAction } from '@/server/services/repairActions'
import { emptyPlan, text, type PlanDb, type PlanContext, type Planner } from '@/server/services/repairPlanners'
import { LEGACY_SOURCE_ENTRIES } from '@/server/services/repairRules'
import { isAccountMappingKey } from '@shared/constants/chartOfAccounts'
import type { RepairAttestation } from '@shared/schemas/finance-repair'
import type { PreparableRuleId } from '@shared/types/finance-repair'
import { todayInSchool } from '@shared/utils/assignment'

/** The line text the old payroll entry used for everything taken from pay. */
export const LEGACY_DEDUCTIONS_TEXT = 'PAYE tax, pension, loans'

const invalid = (message: string) => new FinancialError('VALIDATION_ERROR', 400, message)
const monthName = (run: { month: number; year: number }) => `${run.year}-${String(run.month).padStart(2, '0')}`
/** Noon in the school's time zone, so the stored instant falls on the day that was typed. */
const noonOf = (day: string) => `${day}T10:00:00.000Z`

function post(entry: EntrySpec): RepairAction {
  return { op: 'post', entry }
}

// ─── RB-1: money records with no journal entry ────────────────────────────────────────────────────────────────────

const planMissingEntries: Planner = async (db) => {
  const plan = emptyPlan()
  const accounts = createMappingResolver(db)
  const missing = async (source: MissingSource) => (await db.$queryRaw<MissingRow[]>(MISSING_QUERIES[source]())).slice(0, SCAN_LIMIT)
  const review = (sourceType: string, sourceId: string, amount: string, evidence: string) =>
    plan.review.push({ ruleId: 'RB-1', sourceType, sourceId, amount, evidence })

  // Fee payments, in the old form: cash received against tuition fees (RB-4 then sorts the revenue).
  const paid = await missing('PAYMENT')
  const payments = await db.payment.findMany({
    where: { id: { in: paid.map((r) => r.sourceId) } },
    select: {
      id: true, amount: true, paidAt: true, reference: true, status: true, financialAccountId: true,
      invoice: { select: { id: true, invoiceNumber: true, studentId: true } },
    },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
  })
  const cash = await accounts.code('ASSET.LEGACY_CASH')
  for (const p of payments) {
    const amount = text(p.amount)
    if (p.status === 'REVERSED') { review('PAYMENT', p.id, amount, `${p.invoice.invoiceNumber}: the payment is reversed and was never booked. Nothing is posted by rule.`); continue }
    if (p.financialAccountId) { review('PAYMENT', p.id, amount, `${p.invoice.invoiceNumber}: the payment names a payment account but has no entry. Post it by hand.`); continue }
    const old = paymentPostingPlan(
      { invoiceId: p.invoice.id, studentName: `invoice ${p.invoice.invoiceNumber}`, amount: toNumber(p.amount), paymentRef: p.reference ?? p.id },
      { cash, revenue: await accounts.code('REVENUE.FEE.TUITION') },
    )
    plan.items.push({
      ruleId: 'RB-1', sourceType: 'PAYMENT', sourceId: p.id, amount,
      summary: `${p.invoice.invoiceNumber}: post the missing receipt of ${todayInSchool(p.paidAt)}.`,
      actions: [
        { op: 'expect', model: 'payment', id: p.id, values: { status: p.status, amount } },
        { op: 'expect-unrecorded', sourceType: 'PAYMENT', sourceId: p.id },
        post({
          type: 'STUDENT_PAYMENT', sourceType: 'PAYMENT', sourceId: p.id, eventKey: 'RECEIPT', direction: 'IN', amount,
          date: p.paidAt.toISOString(), entryKind: 'BACKFILL', reference: old.reference, description: old.description,
          partyType: 'STUDENT', partyId: p.invoice.studentId,
          lines: old.lines.map((l) => ({
            accountCode: l.accountCode, description: l.description ?? old.description,
            ...(l.debit ? { debit: amount } : { credit: amount }),
          })),
        }),
      ],
    })
  }

  // Expenses: owed (cr payables) unless the record shows it was paid at the moment it was approved (cr legacy cash).
  const unbooked = await missing('EXPENSE')
  const expenses = await db.expense.findMany({
    where: { id: { in: unbooked.map((r) => r.sourceId) } },
    select: {
      id: true, amount: true, category: true, description: true, approvedAt: true, incurredAt: true, paidAt: true, supplierId: true,
      paymentAllocations: { select: { id: true }, take: 1 },
    },
    orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }],
  })
  const laterPaid: typeof expenses = []
  for (const x of expenses) {
    const amount = text(x.amount)
    const when = x.approvedAt ?? x.incurredAt
    const paidOnApproval = x.paidAt !== null && x.approvedAt !== null && x.paidAt.getTime() === x.approvedAt.getTime()
    const supplier = x.supplierId ? { partyType: 'SUPPLIER' as PartyType, partyId: x.supplierId } : {}
    const ref = `EXP-${x.id.slice(-8).toUpperCase()}`
    plan.items.push({
      ruleId: 'RB-1', sourceType: 'EXPENSE', sourceId: x.id, amount,
      summary: `${ref}: post the missing ${paidOnApproval ? 'cash' : 'owed'} expense of ${todayInSchool(when)}.`,
      actions: [
        { op: 'expect', model: 'expense', id: x.id, values: { status: 'APPROVED', amount } },
        { op: 'expect-unrecorded', sourceType: 'EXPENSE', sourceId: x.id },
        post({
          type: 'EXPENSE_RECOGNITION', sourceType: 'EXPENSE', sourceId: x.id, eventKey: 'RECOGNITION',
          direction: paidOnApproval ? 'OUT' : 'NONE', amount, date: when.toISOString(), entryKind: 'BACKFILL', reference: ref,
          description: `Expense approved — ${x.description} (${x.category})`, ...supplier,
          lines: [
            { accountCode: await accounts.code(expenseKeyForCategory(x.category as ExpenseCategory)), debit: amount, description: x.description },
            paidOnApproval
              ? { accountCode: cash, credit: amount, description: 'Cash paid for expense' }
              : { accountCode: await accounts.code('LIAB.AP'), credit: amount, description: `Owed — ${x.description}` },
          ],
        }),
      ],
    })
    if (x.paidAt && !paidOnApproval && x.paymentAllocations.length === 0) laterPaid.push(x)
  }

  // Settlements: those the check already lists, and those of the expenses booked as owed just above.
  const listed = await missing('EXPENSE_PAYMENT')
  const settled = await db.expense.findMany({
    where: { id: { in: listed.map((r) => r.sourceId) }, paymentAllocations: { none: {} } },
    select: { id: true, amount: true, description: true, paidAt: true, supplierId: true },
  })
  const alsoSettle = []
  for (const x of laterPaid) {
    const entry = await db.journalEntry.findFirst({
      where: { reference: `EXP-PAY-${x.id.slice(-8).toUpperCase()}`, isPosted: true }, select: { id: true },
    })
    if (!entry) alsoSettle.push(x)
  }
  for (const x of [...settled, ...alsoSettle].sort((a, b) => a.paidAt!.getTime() - b.paidAt!.getTime() || a.id.localeCompare(b.id))) {
    const amount = text(x.amount)
    const ref = `EXP-PAY-${x.id.slice(-8).toUpperCase()}`
    plan.items.push({
      ruleId: 'RB-1', sourceType: 'EXPENSE_PAYMENT', sourceId: x.id, amount,
      summary: `${ref}: post the missing settlement of ${todayInSchool(x.paidAt!)}.`,
      actions: [
        { op: 'expect', model: 'expense', id: x.id, values: { status: 'APPROVED', amount } },
        { op: 'expect-unrecorded', sourceType: 'EXPENSE_PAYMENT', sourceId: x.id },
        post({
          type: 'EXPENSE_PAYMENT', sourceType: 'EXPENSE_PAYMENT', sourceId: x.id, eventKey: 'PAYMENT', direction: 'OUT', amount,
          date: x.paidAt!.toISOString(), entryKind: 'BACKFILL', reference: ref, description: `Payable settled — ${x.description}`,
          ...(x.supplierId ? { partyType: 'SUPPLIER' as PartyType, partyId: x.supplierId } : {}),
          lines: [
            { accountCode: await accounts.code('LIAB.AP'), debit: amount, description: 'Clear payable' },
            { accountCode: cash, credit: amount, description: 'Cash paid' },
          ],
        }),
      ],
    })
  }

  // Locked payroll runs, in the old three-line form.
  const unpaidRuns = await missing('PAYROLL_RUN')
  const runs = await db.payrollRun.findMany({
    where: { id: { in: unpaidRuns.map((r) => r.sourceId) } },
    select: {
      id: true, month: true, year: true, status: true, totalGross: true, totalNet: true, lockedAt: true, approvedAt: true,
      remittances: { select: { id: true }, take: 1 },
    },
    orderBy: [{ year: 'asc' }, { month: 'asc' }, { id: 'asc' }],
  })
  for (const run of runs) {
    const gross = money(run.totalGross)
    const net = money(run.totalNet)
    const deductions = gross.minus(net)
    if (run.remittances.length > 0) { review('PAYROLL_RUN', run.id, text(gross), `${monthName(run)}: the run has remittances but no entry. Post it by hand.`); continue }
    if (deductions.isNegative()) { review('PAYROLL_RUN', run.id, text(gross), `${monthName(run)}: net pay is above gross pay.`); continue }
    const lines: EntryLine[] = []
    if (!gross.isZero()) lines.push({ accountCode: await accounts.code('EXPENSE.PAYROLL'), debit: gross.toFixed(2), description: 'Gross staff salaries' })
    if (!net.isZero()) {
      lines.push({
        accountCode: await accounts.code('LIAB.SALARIES'), description: 'Net payroll payable',
        ...(net.isNegative() ? { debit: net.negated().toFixed(2) } : { credit: net.toFixed(2) }),
      })
    }
    if (deductions.greaterThan(0)) lines.push({ accountCode: await accounts.code('LIAB.AP'), credit: deductions.toFixed(2), description: LEGACY_DEDUCTIONS_TEXT })
    const when = run.lockedAt ?? run.approvedAt ?? new Date(Date.UTC(run.year, run.month, 0, 10))
    plan.items.push({
      ruleId: 'RB-1', sourceType: 'PAYROLL_RUN', sourceId: run.id, amount: gross.toFixed(2),
      summary: `PAY-${monthName(run)}: post the missing payroll entry.`,
      actions: [
        { op: 'expect', model: 'payrollRun', id: run.id, values: { status: run.status, totalGross: gross.toFixed(2), totalNet: net.toFixed(2) } },
        { op: 'expect-unrecorded', sourceType: 'PAYROLL_RUN', sourceId: run.id, type: 'PAYROLL_RECOGNITION' },
        post({
          type: 'PAYROLL_RECOGNITION', sourceType: 'PAYROLL_RUN', sourceId: run.id, eventKey: 'RECOGNITION:v1', direction: 'NONE',
          amount: gross.toFixed(2), date: when.toISOString(), entryKind: 'BACKFILL', reference: `PAY-${monthName(run)}`,
          description: `Payroll run — ${run.month}/${run.year}`, lines,
        }),
      ],
    })
  }
  return plan
}

// ─── RB-2 and RB-3: entries posted or reversed too often ──────────────────────────────────────────────────────────

interface SourceEntry {
  id: string
  reference: string
  ref: string
  status: string
  sourceId: string | null
  createdAt: Date
  amt: Prisma.Decimal | string
  lines: string | null
}

const planRepeats = (rule: 'RB-2' | 'RB-3'): Planner => async (db) => {
  const plan = emptyPlan()
  const rows = await db.$queryRaw<SourceEntry[]>`
    SELECT e."id", e."reference", e.ref, e.status, e."sourceId", e."createdAt", e.amt, e.lines
    FROM (${LEGACY_SOURCE_ENTRIES}) e ORDER BY e.ref, e."createdAt", e."id"`
  const groups = new Map<string, SourceEntry[]>()
  for (const row of rows) groups.set(row.ref, [...(groups.get(row.ref) ?? []), row])

  for (const [ref, group] of groups) {
    const posted = group.filter((e) => !e.reference.startsWith('VOID-'))
    const voided = group.filter((e) => e.reference.startsWith('VOID-'))
    const surplus = rule === 'RB-2' ? posted.length - voided.length - 1 : voided.length - posted.length
    if (surplus <= 0) continue
    const pool = rule === 'RB-2' ? posted : voided
    // An entry already linked to its record is the one to keep, then the oldest.
    const open = pool.filter((e) => e.status === 'POSTED').sort((a, b) =>
      Number(!a.sourceId) - Number(!b.sourceId) || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    const chosen = open.slice(-surplus)
    const amount = sum(chosen.map((e) => e.amt)).toFixed(2)
    const refuse = (why: string) => plan.review.push({ ruleId: rule, sourceType: 'JOURNAL_REFERENCE', sourceId: ref, amount, evidence: `${ref}: ${why}` })
    if (new Set(pool.map((e) => e.lines)).size > 1) { refuse('the entries are not the same, so which one is extra cannot be told.'); continue }
    if (chosen.length < surplus) { refuse('there are not enough entries that can still be reversed.'); continue }
    plan.items.push({
      ruleId: rule, sourceType: 'JOURNAL_REFERENCE', sourceId: ref, amount,
      summary: `${ref}: reverse ${surplus} ${rule === 'RB-2' ? 'extra entry(ies)' : 'surplus reversal(s)'}.`,
      actions: [
        ...group.map((e): RepairAction => ({ op: 'expect', model: 'journalEntry', id: e.id, values: { status: e.status } })),
        ...chosen.map((e): RepairAction => ({ op: 'reverse-entry', journalEntryId: e.id, amount: text(e.amt), reference: e.reference })),
      ],
    })
  }
  return plan
}

// ─── RB-4: fee revenue the old code credited to tuition ───────────────────────────────────────────────────────────

interface RevenueRow { month: string; entryId: string; sourceType: string | null; sourceId: string | null; reference: string; net: Prisma.Decimal | string }

/** Payments whose revenue a standing or waiting RB-4 item already sorted, and how many items each month already has. */
async function sortedAlready(db: PlanDb): Promise<{ payments: Set<string>; months: Map<string, number> }> {
  const items = await db.repairBatchItem.findMany({
    where: {
      ruleId: 'RB-4',
      OR: [{ status: 'APPLIED' }, { status: 'PLANNED', batch: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] } } }],
    },
    select: { sourceId: true, change: true },
  })
  const payments = new Set<string>()
  const months = new Map<string, number>()
  for (const item of items) {
    const month = item.sourceId.split('#')[0]!
    months.set(month, (months.get(month) ?? 0) + 1)
    for (const a of (item.change as unknown as { actions: RepairAction[] }).actions) {
      if (a.op === 'expect' && a.model === 'payment') payments.add(a.id)
    }
  }
  return { payments, months }
}

const planRevenueSorting: Planner = async (db, ctx) => {
  const plan = emptyPlan()
  const rows = await db.$queryRaw<RevenueRow[]>`
    SELECT to_char(date_trunc('month', je."entryDate"), 'YYYY-MM') AS month, je."id" AS "entryId", je."sourceType"::text AS "sourceType",
           je."sourceId", je."reference", SUM(jl."credit") - SUM(jl."debit") AS net
    FROM "journal_entries" je
    JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
    JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '4000'
    WHERE je."isPosted" = true AND (je."financialTransactionId" IS NULL OR je."entryKind" = 'BACKFILL') AND je."reversalOfId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "journal_entries" m WHERE m."reversalOfId" = je."id" AND m."status" <> 'REVERSED')
    GROUP BY je."id" ORDER BY 1, je."entryDate", je."id"`

  const done = await sortedAlready(db)
  // An old-style "VOID-PAY-…" reversal cannot be tied to one payment, so its invoice is left to a person.
  const voidedRefs = new Set(rows.filter((r) => r.reference.startsWith('VOID-PAY-')).map((r) => r.reference.slice(5)))
  const linked = rows.filter((r) => r.sourceType === 'PAYMENT' && r.sourceId && !done.payments.has(r.sourceId))
  const payments = await db.payment.findMany({
    where: { id: { in: linked.map((r) => r.sourceId!) } },
    select: {
      id: true, amount: true, status: true, invoiceId: true, invoice: { select: { invoiceNumber: true } },
      allocations: { select: { appliedAmount: true, lineItem: { select: { revenueMappingKey: true } } } },
    },
  })
  const byId = new Map(payments.map((p) => [p.id, p]))
  const accounts = createMappingResolver(db)
  const tuition = await accounts.code('REVENUE.FEE.TUITION')

  interface MonthTotals { payments: string[]; byCode: Map<string, ReturnType<typeof add>> }
  const months = new Map<string, MonthTotals>()
  for (const row of rows) {
    const amount = text(row.net)
    const refuse = (sourceType: string, sourceId: string, why: string) =>
      plan.review.push({ ruleId: 'RB-4', sourceType, sourceId, amount, evidence: why })
    if (row.reference.startsWith('VOID-')) continue
    if (row.sourceType !== 'PAYMENT' || !row.sourceId) {
      if (row.reference.startsWith('PAY-')) refuse('JOURNAL_ENTRY', row.entryId, `${row.reference} (${row.month}): the entry is not linked to a payment. Run RA-5 first.`)
      continue
    }
    const p = byId.get(row.sourceId)
    if (!p) continue // already sorted
    const name = `${p.invoice.invoiceNumber} (${row.month})`
    if (p.status === 'REVERSED') { refuse('PAYMENT', p.id, `${name}: the payment is reversed but its entry is not.`); continue }
    if (voidedRefs.has(`PAY-${p.invoiceId.slice(-8).toUpperCase()}`)) { refuse('PAYMENT', p.id, `${name}: an old reversal on this invoice cannot be tied to a payment.`); continue }
    if (p.allocations.some((a) => a.appliedAmount === null)) { refuse('PAYMENT', p.id, `${name}: what the payment applied to fees is not recorded. Run RA-1 first.`); continue }
    if (p.allocations.some((a) => gt(a.appliedAmount!, ZERO) && !a.lineItem.revenueMappingKey)) { refuse('PAYMENT', p.id, `${name}: a fee line has no revenue account. Run RA-3 first.`); continue }
    if (gt(sum(p.allocations.map((a) => a.appliedAmount!)), row.net)) { refuse('PAYMENT', p.id, `${name}: more was applied to fees than the entry booked.`); continue }

    const month: MonthTotals = months.get(row.month) ?? { payments: [], byCode: new Map() }
    months.set(row.month, month)
    month.payments.push(p.id)
    for (const a of p.allocations) {
      const key = a.lineItem.revenueMappingKey
      if (!key || !gt(a.appliedAmount!, ZERO) || !isAccountMappingKey(key)) continue
      const code = await accounts.code(key)
      if (code !== tuition) month.byCode.set(code, add(month.byCode.get(code) ?? ZERO, a.appliedAmount!))
    }
  }

  for (const [month, m] of months) {
    const total = sum([...m.byCode.values()]).toFixed(2)
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0, 10))
    const actions: RepairAction[] = m.payments.map((id): RepairAction => (
      { op: 'expect', model: 'payment', id, values: { status: 'RECORDED' } }))
    if (gt(total, ZERO)) {
      actions.push(post({
        type: 'RECLASSIFICATION', direction: 'NONE', amount: total, entryKind: 'RECLASSIFICATION', reference: `RB4-${month}`,
        date: (lastDay > ctx.now ? ctx.now : lastDay).toISOString(), description: `Fee revenue of ${month} moved to its own accounts`,
        lines: [
          { accountCode: tuition, debit: total, description: 'Booked as tuition by the old code' },
          ...[...m.byCode].sort(([a], [b]) => a.localeCompare(b)).map(([accountCode, amount]) => (
            { accountCode, credit: amount.toFixed(2), description: 'Fee revenue by category' })),
        ],
      }))
    }
    const earlier = done.months.get(month) ?? 0
    plan.items.push({
      ruleId: 'RB-4', sourceType: 'MONTH', sourceId: earlier > 0 ? `${month}#${earlier + 1}` : month, amount: total,
      summary: gt(total, ZERO)
        ? `${month}: move MWK ${total} of ${m.payments.length} payment(s) out of tuition.`
        : `${month}: ${m.payments.length} payment(s) are all tuition; nothing moves.`,
      actions,
    })
  }
  return plan
}

// ─── RB-5: what was taken from pay, out of accounts payable ───────────────────────────────────────────────────────

interface DeductionEntry { entryId: string; runId: string; month: number; year: number; entryDate: Date; accountCode: string; credit: Prisma.Decimal | string; live: number }

const planPayrollDeductions: Planner = async (db) => {
  const plan = emptyPlan()
  const rows = await db.$queryRaw<DeductionEntry[]>`
    SELECT je."id" AS "entryId", r."id" AS "runId", r."month", r."year", je."entryDate", a."code" AS "accountCode", jl."credit",
           (SELECT (COUNT(*) FILTER (WHERE x."reference" = k.ref) - COUNT(*) FILTER (WHERE x."reference" <> k.ref))::int
              FROM "journal_entries" x
              WHERE x."isPosted" = true AND x."reversalOfId" IS NULL AND x."reference" IN (k.ref, 'VOID-' || k.ref)
                AND NOT EXISTS (SELECT 1 FROM "journal_entries" m WHERE m."reversalOfId" = x."id" AND m."status" <> 'REVERSED')) AS live
    FROM "payroll_runs" r
    CROSS JOIN LATERAL (SELECT 'PAY-' || r."year"::text || '-' || lpad(r."month"::text, 2, '0') AS ref) k
    JOIN "journal_entries" je ON je."reference" = k.ref AND je."isPosted" = true AND je."reversalOfId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "journal_entries" m WHERE m."reversalOfId" = je."id" AND m."status" <> 'REVERSED')
    JOIN "journal_lines" jl ON jl."journalEntryId" = je."id" AND jl."credit" > 0
    JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '2000'
    WHERE r."status" = 'LOCKED'
      AND NOT EXISTS (SELECT 1 FROM "statutory_remittances" sr WHERE sr."payrollRunId" = r."id")
      AND NOT EXISTS (SELECT 1 FROM "repair_items" i WHERE i."ruleId" = 'RB-5' AND i."sourceId" = r."id" AND i."status" = 'APPLIED')
    ORDER BY r."year", r."month", r."id", je."createdAt" DESC`

  const accounts = createMappingResolver(db)
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.runId)) continue
    seen.add(row.runId)
    const slips = await db.payslip.findMany({
      where: { payrollRunId: row.runId },
      select: {
        staffUid: true, staffId: true, staffName: true, paye: true, pension: true, loanDeduction: true, otherDeduction: true, fineDeduction: true,
        loanRepayments: { where: { reversedAt: null }, select: { principalPortion: true, interestPortion: true } },
      },
      orderBy: { staffName: 'asc' },
    })
    const paye = sum(slips.map((s) => s.paye))
    const pension = sum(slips.map((s) => s.pension))
    const loans = sum(slips.map((s) => s.loanDeduction))
    const fines = sum(slips.map((s) => s.fineDeduction))
    const moved = sum([paye, pension, loans, fines])
    if (!gt(moved, ZERO)) continue
    const name = monthName(row)
    const refuse = (why: string) => plan.review.push({
      ruleId: 'RB-5', sourceType: 'PAYROLL_RUN', sourceId: row.runId, amount: moved.toFixed(2), evidence: `${name}: ${why}`,
    })
    if (row.live !== 1) { refuse('more than one entry is standing for this month. Repair the duplicates (RB-2) first.'); continue }
    const expected = add(moved, sum(slips.map((s) => s.otherDeduction)))
    if (expected.toFixed(2) !== text(row.credit)) {
      refuse(`the payslips add up to ${expected.toFixed(2)} of deductions, but the entry credited ${text(row.credit)} to account 2000.`)
      continue
    }
    const unrepaid = slips.filter((s) => gt(s.loanDeduction, ZERO)
      && sum(s.loanRepayments.flatMap((r) => [r.principalPortion, r.interestPortion])).toFixed(2) !== text(s.loanDeduction))
    if (unrepaid.length > 0) { refuse(`the loan deduction of ${unrepaid.map((s) => s.staffName).join(', ')} has no matching repayment. Run RA-6 first.`); continue }

    const lines: EntryLine[] = [{ accountCode: row.accountCode, debit: moved.toFixed(2), description: 'Payroll deductions reclassified' }]
    if (gt(paye, ZERO)) lines.push({ accountCode: await accounts.code('LIAB.PAYE'), credit: paye.toFixed(2), description: 'PAYE payable' })
    if (gt(pension, ZERO)) lines.push({ accountCode: await accounts.code('LIAB.PENSION_EE'), credit: pension.toFixed(2), description: 'Employee pension payable' })
    let interest = ZERO
    for (const s of slips.filter((x) => gt(x.loanDeduction, ZERO))) {
      const principal = sum(s.loanRepayments.map((r) => r.principalPortion))
      interest = add(interest, sum(s.loanRepayments.map((r) => r.interestPortion)))
      if (!gt(principal, ZERO)) continue
      const staffId = s.staffId ?? (await db.staffProfile.findUnique({ where: { uid: s.staffUid }, select: { id: true } }))?.id
      lines.push({
        accountCode: await accounts.code('ASSET.LOAN_RECEIVABLE'), credit: principal.toFixed(2),
        ...(staffId ? { partyType: 'STAFF' as PartyType, partyId: staffId } : {}),
        description: `Staff loan principal repaid by ${s.staffName}`,
      })
    }
    if (gt(interest, ZERO)) lines.push({ accountCode: await accounts.code('REVENUE.LOAN_INTEREST'), credit: interest.toFixed(2), description: 'Staff loan interest collected by payroll' })
    if (gt(fines, ZERO)) lines.push({ accountCode: await accounts.code('AR.FINE'), credit: fines.toFixed(2), description: 'Fines taken from salary' })

    plan.items.push({
      ruleId: 'RB-5', sourceType: 'PAYROLL_RUN', sourceId: row.runId, amount: moved.toFixed(2),
      summary: `PAY-${name}: move MWK ${moved.toFixed(2)} of deductions to PAYE, pension and loan accounts.`,
      actions: [
        { op: 'expect', model: 'payrollRun', id: row.runId, values: { status: 'LOCKED' } },
        { op: 'expect', model: 'journalEntry', id: row.entryId, values: { status: 'POSTED' } },
        post({
          type: 'RECLASSIFICATION', direction: 'NONE', amount: moved.toFixed(2), entryKind: 'RECLASSIFICATION',
          date: row.entryDate.toISOString(), reference: `RB5-${name}`, description: `Payroll deductions of ${name} by component`, lines,
        }),
      ],
    })
  }
  return plan
}

// ─── Attested rules ───────────────────────────────────────────────────────────────────────────────────────────────

type Attested<R extends RepairAttestation['ruleId']> = Extract<RepairAttestation, { ruleId: R }>

/** The lines of one rule, each record named once and none dated in the future. */
function attestedFor<R extends RepairAttestation['ruleId']>(
  ctx: PlanContext, rule: R, keyOf: (a: Attested<R>) => string,
): Attested<R>[] {
  const lines = ctx.attestations.filter((a): a is Attested<R> => a.ruleId === rule)
  const today = todayInSchool(ctx.now)
  if (new Set(lines.map(keyOf)).size !== lines.length) throw invalid(`${rule}: the same record is attested twice.`)
  for (const a of lines) {
    if ('paidOn' in a && a.paidOn > today) throw invalid(`${rule}: ${a.paidOn} is in the future.`)
  }
  return lines
}

/** An entry that pays money out of the old cash account. */
function paidOut(
  cash: string, entry: Omit<EntrySpec, 'direction' | 'entryKind' | 'lines'>,
  debit: { accountCode: string; description: string; partyType?: PartyType; partyId?: string }, reference: string,
): RepairAction {
  return post({
    ...entry, direction: 'OUT', entryKind: 'BACKFILL' as JournalEntryKind,
    lines: [
      { ...debit, debit: entry.amount },
      { accountCode: cash, credit: entry.amount, description: reference },
    ],
  })
}

const COMPONENT = {
  PAYROLL_NET: { item: 'PAYROLL_NET', key: 'LIAB.SALARIES', type: 'PAYROLL_DISBURSEMENT', label: 'Net salaries paid' },
  PAYE: { item: 'PAYROLL_PAYE', key: 'LIAB.PAYE', type: 'STATUTORY_REMITTANCE', label: 'PAYE paid over' },
  PENSION: { item: 'PAYROLL_PENSION', key: 'LIAB.PENSION_EE', type: 'STATUTORY_REMITTANCE', label: 'Employee pension paid over' },
} as const

const planAttestedPayroll: Planner = async (db, ctx) => {
  const plan = emptyPlan()
  const lines = attestedFor(ctx, 'RB-6', (a) => `${a.payrollRunId}|${a.component}`)
  const accounts = createMappingResolver(db)
  const cash = await accounts.code('ASSET.LEGACY_CASH')
  for (const a of lines) {
    const run = await db.payrollRun.findUnique({
      where: { id: a.payrollRunId },
      select: {
        id: true, month: true, year: true, status: true, totalNet: true,
        payslips: { select: { paye: true, pension: true, payments: { select: { id: true }, take: 1 } } },
        remittances: { select: { id: true }, take: 1 },
      },
    })
    if (!run) throw invalid('RB-6: that payroll run does not exist.')
    const name = monthName(run)
    if (run.status !== 'LOCKED') throw invalid(`RB-6: the payroll run of ${name} is not locked.`)
    if (run.remittances.length > 0 || run.payslips.some((p) => p.payments.length > 0)) {
      throw invalid(`RB-6: ${name} was booked and paid through the payroll screens. Record the payment there.`)
    }
    const recognised = await db.journalEntry.findFirst({
      where: { reference: `PAY-${name}`, isPosted: true, status: 'POSTED', reversalOfId: null }, select: { id: true },
    })
    if (!recognised) throw invalid(`RB-6: ${name} has no payroll entry yet. Apply RB-1 first.`)
    if (a.component !== 'PAYROLL_NET') {
      const split = await db.repairBatchItem.findFirst({ where: { ruleId: 'RB-5', sourceId: run.id, status: 'APPLIED' }, select: { id: true } })
      if (!split) throw invalid(`RB-6: apply RB-5 for ${name} before attesting its ${a.component === 'PAYE' ? 'PAYE' : 'pension'}.`)
    }
    const amount = (a.component === 'PAYROLL_NET' ? money(run.totalNet)
      : sum(run.payslips.map((p) => (a.component === 'PAYE' ? p.paye : p.pension))))
    if (!gt(amount, ZERO)) throw invalid(`RB-6: there is nothing to pay for that part of ${name}.`)
    const part = COMPONENT[a.component]
    plan.items.push({
      ruleId: 'RB-6', sourceType: part.item, sourceId: run.id, amount: amount.toFixed(2),
      summary: `${part.label} for ${name} on ${a.paidOn} (${a.reference}).`,
      actions: [
        { op: 'expect', model: 'payrollRun', id: run.id, values: { status: 'LOCKED' } },
        { op: 'expect', model: 'journalEntry', id: recognised.id, values: { status: 'POSTED' } },
        paidOut(cash, {
          type: part.type as FinancialTransactionType, amount: amount.toFixed(2), date: noonOf(a.paidOn),
          reference: `RB6-${name}`, description: `${part.label}, ${name} (attested)`,
        }, { accountCode: await accounts.code(part.key), description: part.label }, a.reference),
      ],
    })
  }
  return plan
}

const planAttestedLoans: Planner = async (db, ctx) => {
  const plan = emptyPlan()
  const lines = attestedFor(ctx, 'RB-7', (a) => a.loanId)
  const accounts = createMappingResolver(db)
  const cash = await accounts.code('ASSET.LEGACY_CASH')
  // [P9-04] The cutover already put every loan's outstanding principal on the receivable: afterwards, recording an old
  // payment out must not add it a second time, so the other side goes to the transition adjustment.
  const cutover = await standingCutover(db)
  for (const a of lines) {
    const loan = await db.staffLoan.findUnique({
      where: { id: a.loanId },
      select: {
        id: true, staffId: true, amount: true, status: true, disbursement: { select: { id: true } },
        staff: { select: { firstName: true, lastName: true } },
      },
    })
    if (!loan) throw invalid('RB-7: that staff loan does not exist.')
    const name = `${loan.staff.firstName} ${loan.staff.lastName}`.trim()
    if (!['DISBURSED', 'REPAYING', 'SETTLED'].includes(loan.status) || loan.disbursement) {
      throw invalid(`RB-7: the loan of ${name} is not one that was paid out without a record.`)
    }
    const amount = text(loan.amount)
    plan.items.push({
      ruleId: 'RB-7', sourceType: 'STAFF_LOAN', sourceId: loan.id, amount,
      summary: `Staff loan paid to ${name} on ${a.paidOn} (${a.reference}).`,
      actions: [
        { op: 'expect', model: 'staffLoan', id: loan.id, values: { amount } },
        { op: 'expect-unrecorded', sourceType: 'STAFF_LOAN', sourceId: loan.id, type: 'LOAN_DISBURSEMENT' },
        paidOut(cash, {
          type: 'LOAN_DISBURSEMENT', sourceType: 'STAFF_LOAN', sourceId: loan.id, eventKey: 'DISBURSEMENT', amount,
          date: noonOf(a.paidOn), reference: `LOAN-${loan.id.slice(-8).toUpperCase()}`, description: `Staff loan paid out — ${name} (attested)`,
          partyType: 'STAFF', partyId: loan.staffId,
        }, cutover
          ? { accountCode: await accounts.code('EQUITY.TRANSITION'), description: 'Loan principal carried since the accrual cutover' }
          : { accountCode: await accounts.code('ASSET.LOAN_RECEIVABLE'), description: 'Staff loan principal', partyType: 'STAFF', partyId: loan.staffId }, a.reference),
      ],
    })
  }
  return plan
}

const planAttestedAdvances: Planner = async (db, ctx) => {
  const plan = emptyPlan()
  const lines = attestedFor(ctx, 'RB-8', (a) => a.advanceId)
  const accounts = createMappingResolver(db)
  const cash = await accounts.code('ASSET.LEGACY_CASH')
  for (const a of lines) {
    const advance = await db.assetAdvance.findUnique({
      where: { id: a.advanceId }, select: { id: true, amount: true, supplier: true, financialTransactionId: true },
    })
    if (!advance) throw invalid('RB-8: that asset advance does not exist.')
    if (advance.financialTransactionId || !gt(advance.amount, ZERO)) throw invalid(`RB-8: the advance to ${advance.supplier} is already in the register.`)
    const amount = text(advance.amount)
    plan.items.push({
      ruleId: 'RB-8', sourceType: 'ASSET_ADVANCE', sourceId: advance.id, amount,
      summary: `Advance paid to ${advance.supplier} on ${a.paidOn} (${a.reference}).`,
      actions: [
        { op: 'expect', model: 'assetAdvance', id: advance.id, values: { amount } },
        paidOut(cash, {
          type: 'ADVANCE_PAYMENT', sourceType: 'ASSET_ADVANCE', sourceId: advance.id, eventKey: 'PAID', amount, date: noonOf(a.paidOn),
          reference: `ADV-${advance.id.slice(-8).toUpperCase()}`, description: `Asset advance — ${advance.supplier} (attested)`,
          linkAdvanceId: advance.id,
        }, { accountCode: await accounts.code('ASSET.ADVANCES'), description: `Advance to ${advance.supplier}` }, a.reference),
      ],
    })
  }
  return plan
}

// ─── RB-10: legacy cash into the registered payment accounts (P9-05, PR-29) ───────────────────────────────────────

const planLegacyCash: Planner = async (db, ctx) => {
  const plan = emptyPlan()
  const lines = attestedFor(ctx, 'RB-10', (a) => legacyMoveId(a.financialAccountId, a.asOfDate))
  // Attested together, the lines may not add up to more than legacy cash holds.
  let planned = ZERO
  for (const a of lines) {
    const amount = money(a.amount).toFixed(2)
    const found = await movableLegacyCash(db, a.financialAccountId, a.asOfDate, ctx.now).catch((err: unknown) => {
      if (err instanceof LegacyCashRefused) throw invalid(`RB-10: ${err.message}`)
      throw err
    })
    planned = add(planned, amount)
    if (gt(planned, found.movable)) {
      throw invalid(`RB-10: only MWK ${found.movable} of legacy cash can be moved to ${found.account.displayName} as at ${a.asOfDate}.`)
    }
    const description = `Legacy cash held in ${found.account.displayName} as at ${a.asOfDate}`
    plan.items.push({
      ruleId: 'RB-10', sourceType: LEGACY_CASH_SOURCE, sourceId: legacyMoveId(found.account.id, a.asOfDate), amount,
      summary: `Move MWK ${amount} from legacy cash to ${found.account.displayName} as at ${a.asOfDate} (${a.reference}).`,
      actions: [
        { op: 'expect-movable-cash', financialAccountId: found.account.id, asOfDate: a.asOfDate, amount },
        post({
          // Nothing moves at the bank: the books catch up with where the money already is.
          type: 'RECLASSIFICATION', direction: 'NONE', amount, entryKind: 'RECLASSIFICATION', date: noonOf(a.asOfDate),
          reference: `RB10-${a.asOfDate}`, description: `${description} (attested: ${a.reference})`,
          financialAccountId: found.account.id,
          lines: [
            { accountCode: found.account.ledgerCode, debit: amount, description, financialAccountId: found.account.id },
            { accountCode: found.legacyCode, credit: amount, description: a.reference },
          ],
        }),
      ],
    })
  }
  return plan
}

export const CLASS_B_PLANNERS = {
  'RB-1': planMissingEntries, 'RB-2': planRepeats('RB-2'), 'RB-3': planRepeats('RB-3'), 'RB-4': planRevenueSorting,
  'RB-5': planPayrollDeductions, 'RB-6': planAttestedPayroll, 'RB-7': planAttestedLoans, 'RB-8': planAttestedAdvances,
  'RB-10': planLegacyCash,
} satisfies Partial<Record<PreparableRuleId, Planner>>
