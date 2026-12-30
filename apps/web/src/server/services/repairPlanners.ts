/**
 * apps/web/src/server/services/repairPlanners.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-02 (Part 6 §5.3 class A).
 * [PURPOSE]: One planner per rule. A planner READS every record its rule covers (not the sample a scan lists) and returns
 *   either the exact changes to make, or a finding for manual review saying why it will not. Nothing here writes.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { add, money, sum, ZERO } from '@/lib/money'
import { revenueKeyForFee } from '@/server/services/accountMappingService'
import { normalise, type RepairAction } from '@/server/services/repairActions'
import { replayInvoice, replayLoan } from '@/server/services/repairReplay'
import { EXPENSE_BUDGET_CANDIDATES } from '@/server/services/repairRules'
import type { RepairAttestation } from '@shared/schemas/finance-repair'
import type { RepairBatchRuleId } from '@shared/types/finance-repair'
import { todayInSchool } from '@shared/utils/assignment'

export interface PlannedItem {
  ruleId: RepairBatchRuleId
  sourceType: string
  sourceId: string
  amount: string
  summary: string
  actions: RepairAction[]
}

export interface ReviewFinding {
  ruleId: string
  sourceType: string
  sourceId: string
  amount: string
  evidence: string
}

export interface Plan { items: PlannedItem[]; review: ReviewFinding[] }

export type PlanDb = Prisma.TransactionClient

export interface PlanContext {
  now: Date
  attestations: RepairAttestation[]
}

export type Planner = (db: PlanDb, ctx: PlanContext) => Promise<Plan>

export const emptyPlan = (): Plan => ({ items: [], review: [] })
export const text = (value: Parameters<typeof money>[0]): string => money(value).toFixed(2)

// ─── RA-1 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const planAllocationAmounts: Planner = async (db) => {
  const plan = emptyPlan()
  const invoices = await db.invoice.findMany({
    where: { payments: { some: { status: { not: 'REVERSED' }, allocations: { some: { appliedAmount: null } } } } },
    select: {
      id: true, invoiceNumber: true,
      lineItems: { select: { id: true, amount: true, paidAmount: true } },
      payments: {
        select: {
          id: true, paidAt: true, amount: true, creditAmount: true, status: true,
          allocations: { select: { id: true, lineItemId: true, amount: true, appliedAmount: true, excessAmount: true, createdAt: true } },
        },
      },
      creditApplications: { where: { reversedAt: null }, select: { appliedAt: true, lines: { select: { lineItemId: true, amount: true } } } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  const paymentIds = invoices.flatMap((i) => i.payments.map((p) => p.id))
  const credits = await db.studentCredit.findMany({
    where: { OR: [{ sourcePaymentId: { in: paymentIds } }, { paymentId: { in: paymentIds } }] },
    select: { originalAmount: true, sourcePaymentId: true, paymentId: true },
  })
  const made = new Map<string, ReturnType<typeof add>>()
  for (const c of credits) {
    const id = c.paymentId ?? c.sourcePaymentId!
    made.set(id, add(made.get(id) ?? ZERO, c.originalAmount))
  }

  for (const invoice of invoices) {
    const result = replayInvoice({
      lines: invoice.lineItems,
      payments: invoice.payments.map((p) => ({
        id: p.id, paidAt: p.paidAt, amount: p.amount, creditAmount: p.creditAmount, reversed: p.status === 'REVERSED',
        creditsMade: made.get(p.id) ?? ZERO, allocations: p.allocations,
      })),
      creditUses: invoice.creditApplications.flatMap((a) => a.lines.map((l) => ({ at: a.appliedAt, lineItemId: l.lineItemId, amount: l.amount }))),
    })
    if (!result.ok) {
      const waiting = invoice.payments.filter((p) => p.status !== 'REVERSED' && p.allocations.some((a) => a.appliedAmount === null))
      plan.review.push({
        ruleId: 'RA-1', sourceType: 'INVOICE', sourceId: invoice.id, amount: sum(waiting.map((p) => p.amount)).toFixed(2),
        evidence: `${invoice.invoiceNumber}: ${result.reason}`,
      })
      continue
    }
    for (const replayed of result.payments) {
      const payment = invoice.payments.find((p) => p.id === replayed.id)!
      const actions: RepairAction[] = replayed.allocations.map((a) => {
        const row = payment.allocations.find((x) => x.id === a.id)!
        return {
          op: 'update', model: 'paymentAllocation', id: a.id,
          before: { appliedAmount: null, excessAmount: normalise(row.excessAmount) },
          after: { appliedAmount: a.applied, excessAmount: a.excess },
        }
      })
      actions.unshift({ op: 'expect', model: 'payment', id: payment.id, values: { status: payment.status, amount: text(payment.amount) } })
      if (text(payment.creditAmount) !== replayed.creditAmount) {
        actions.push({ op: 'update', model: 'payment', id: payment.id, before: { creditAmount: text(payment.creditAmount) }, after: { creditAmount: replayed.creditAmount } })
      }
      plan.items.push({
        ruleId: 'RA-1', sourceType: 'PAYMENT', sourceId: payment.id, amount: text(payment.amount),
        summary: `${invoice.invoiceNumber}: record what ${replayed.allocations.length} allocation(s) applied to fees; credit MWK ${replayed.creditAmount}.`,
        actions,
      })
    }
  }
  return plan
}

// ─── RA-2 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const planCreditLinks: Planner = async (db) => {
  const plan = emptyPlan()
  const credits = await db.studentCredit.findMany({
    where: { paymentId: null, sourcePaymentId: { not: null } },
    select: { id: true, sourcePaymentId: true, originalAmount: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  const payments = await db.payment.findMany({
    where: { id: { in: credits.map((c) => c.sourcePaymentId!) } }, select: { id: true },
  })
  const exists = new Set(payments.map((p) => p.id))
  for (const credit of credits) {
    if (!exists.has(credit.sourcePaymentId!)) continue // RC-7 lists it
    plan.items.push({
      ruleId: 'RA-2', sourceType: 'STUDENT_CREDIT', sourceId: credit.id, amount: text(credit.originalAmount),
      summary: `Link the student credit to payment ${credit.sourcePaymentId}.`,
      actions: [{ op: 'update', model: 'studentCredit', id: credit.id, before: { paymentId: null }, after: { paymentId: credit.sourcePaymentId! } }],
    })
  }
  return plan
}

// ─── RA-3 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const PENALTY = /penalt/i

const planLineSnapshots: Planner = async (db) => {
  const plan = emptyPlan()
  const invoices = await db.invoice.findMany({
    where: { lineItems: { some: { OR: [{ revenueMappingKey: null }, { feeCategory: null }] } } },
    select: {
      id: true, invoiceNumber: true,
      lineItems: {
        where: { OR: [{ revenueMappingKey: null }, { feeCategory: null }] },
        select: {
          id: true, kind: true, feeName: true, amount: true, feeCategory: true, revenueMappingKey: true,
          feeStructure: { select: { category: true, revenueMappingKey: true } },
        },
        orderBy: { id: 'asc' },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  for (const invoice of invoices) {
    const actions: RepairAction[] = []
    const unplaced: string[] = []
    for (const line of invoice.lineItems) {
      let category = line.feeCategory
      let key = line.revenueMappingKey
      if (line.kind === 'LATE_PENALTY' || (!line.feeStructure && PENALTY.test(line.feeName))) {
        category ??= 'OTHER'
        key ??= 'REVENUE.PENALTY'
      } else if (line.feeStructure) {
        category ??= line.feeStructure.category
        key ??= revenueKeyForFee({ category: String(line.feeStructure.category), revenueMappingKey: line.feeStructure.revenueMappingKey })
      } else {
        if (!category && !key) unplaced.push(line.feeName)
        category ??= 'OTHER'
        key ??= revenueKeyForFee({ category: String(category) })
      }
      actions.push({
        op: 'update', model: 'invoiceLineItem', id: line.id,
        before: { feeCategory: line.feeCategory, revenueMappingKey: line.revenueMappingKey },
        after: { feeCategory: category, revenueMappingKey: key },
      })
    }
    const amount = sum(invoice.lineItems.map((l) => l.amount)).toFixed(2)
    plan.items.push({
      ruleId: 'RA-3', sourceType: 'INVOICE', sourceId: invoice.id, amount,
      summary: `${invoice.invoiceNumber}: fill the fee category and revenue account of ${actions.length} line(s)`
        + (unplaced.length > 0 ? `; ${unplaced.length} could not be placed and become OTHER.` : '.'),
      actions,
    })
    if (unplaced.length > 0) {
      plan.review.push({
        ruleId: 'RA-3', sourceType: 'INVOICE', sourceId: invoice.id, amount,
        evidence: `${invoice.invoiceNumber}: no fee structure for "${unplaced.join('", "')}"; booked as other fee income. Check the category.`,
      })
    }
  }
  return plan
}

// ─── RA-4 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const planPaymentNumbers: Planner = async (db) => {
  const payments = await db.payment.findMany({
    where: { paymentNumber: null }, select: { id: true, amount: true, paidAt: true, receiptNumber: true, receiptKey: true },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
  })
  return {
    review: [],
    items: payments.map((p): PlannedItem => {
      const receipt = !p.receiptNumber && !p.receiptKey
      return {
        ruleId: 'RA-4', sourceType: 'PAYMENT', sourceId: p.id, amount: text(p.amount),
        summary: `Number the payment of ${todayInSchool(p.paidAt)}${receipt ? ' and give it a receipt number' : ''}.`,
        actions: [{ op: 'number-payment', paymentId: p.id, receipt }],
      }
    }),
  }
}

// ─── RA-5 ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface LinkRow {
  entryId: string
  reference: string
  entryNumber: string
  amount: Prisma.Decimal | string
  sourceType: 'PAYMENT' | 'EXPENSE' | 'EXPENSE_PAYMENT' | 'LIBRARY_FINE' | 'PAYROLL_RUN' | null
  sourceId: string | null
}

/** The school day of a stored instant. */
const DAY = (column: string) => Prisma.raw(`(((${column}) AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Blantyre')::date`)

const planEntryLinks: Planner = async (db) => {
  const rows = await db.$queryRaw<LinkRow[]>`
    WITH e AS (
      SELECT je."id", je."reference", je."entryNumber", ${DAY('je."entryDate"')} AS day,
             (SELECT COALESCE(SUM(jl."debit"), 0) FROM "journal_lines" jl WHERE jl."journalEntryId" = je."id") AS amount
      FROM "journal_entries" je
      WHERE je."isPosted" = true AND je."financialTransactionId" IS NULL AND je."sourceId" IS NULL AND je."reversalOfId" IS NULL
        AND je."reference" ~ '^(PAY|EXP|LIB|EXP-PAY)-[0-9A-Z]{8}$|^PAY-[0-9]{4}-[0-9]{2}$'
    ), c ("entryId", "sourceType", "sourceId") AS (
      SELECT e."id", 'EXPENSE', x."id" FROM e JOIN "expenses" x
        ON e."reference" = 'EXP-' || upper(right(x."id", 8)) AND x."amount" = e.amount AND ${DAY('x."approvedAt"')} = e.day
      UNION ALL
      SELECT e."id", 'EXPENSE_PAYMENT', x."id" FROM e JOIN "expenses" x
        ON e."reference" = 'EXP-PAY-' || upper(right(x."id", 8)) AND x."amount" = e.amount AND ${DAY('x."paidAt"')} = e.day
      UNION ALL
      SELECT e."id", 'LIBRARY_FINE', f."id" FROM e JOIN "library_fines" f
        ON e."reference" = 'LIB-' || upper(right(f."id", 8)) AND f."amount" = e.amount AND ${DAY('f."paidAt"')} = e.day
      UNION ALL
      SELECT e."id", 'PAYROLL_RUN', r."id" FROM e JOIN "payroll_runs" r
        ON e."reference" = 'PAY-' || r."year"::text || '-' || lpad(r."month"::text, 2, '0') AND r."totalGross" = e.amount
       AND ${DAY('COALESCE(r."lockedAt", r."approvedAt")')} = e.day
      UNION ALL
      SELECT e."id", 'PAYMENT', p."id" FROM e JOIN "payments" p
        ON e."reference" = 'PAY-' || upper(right(p."invoiceId", 8)) AND p."amount" = e.amount AND ${DAY('p."paidAt"')} = e.day
    )
    SELECT e."id" AS "entryId", e."reference", e."entryNumber", e.amount, c."sourceType", c."sourceId"
    FROM e LEFT JOIN c ON c."entryId" = e."id"
    ORDER BY e.day, e."entryNumber"`

  const byEntry = new Map<string, LinkRow[]>()
  const entriesOfSource = new Map<string, Set<string>>()
  for (const row of rows) {
    byEntry.set(row.entryId, [...(byEntry.get(row.entryId) ?? []), row])
    if (row.sourceId) {
      const key = `${row.sourceType}:${row.sourceId}`
      entriesOfSource.set(key, (entriesOfSource.get(key) ?? new Set()).add(row.entryId))
    }
  }
  const taken = await db.journalEntry.findMany({
    where: { sourceId: { in: rows.flatMap((r) => (r.sourceId ? [r.sourceId] : [])) } }, select: { sourceType: true, sourceId: true },
  })
  const linked = new Set(taken.map((t) => `${t.sourceType}:${t.sourceId}`))

  const plan = emptyPlan()
  for (const [entryId, matches] of byEntry) {
    const first = matches[0]!
    const amount = text(first.amount)
    const unmatched = (why: string) => plan.review.push({
      ruleId: 'RA-5', sourceType: 'JOURNAL_ENTRY', sourceId: entryId, amount,
      evidence: `${first.entryNumber} (${first.reference}): ${why}`,
    })
    if (!first.sourceId) { unmatched('no record matches its reference, amount and date.'); continue }
    if (matches.length > 1) { unmatched(`${matches.length} records match its reference, amount and date.`); continue }
    const key = `${first.sourceType}:${first.sourceId}`
    if ((entriesOfSource.get(key)?.size ?? 0) > 1) { unmatched('more than one entry matches the same record.'); continue }
    if (linked.has(key)) { unmatched('the matching record already has a linked entry.'); continue }
    plan.items.push({
      ruleId: 'RA-5', sourceType: 'JOURNAL_ENTRY', sourceId: entryId, amount,
      summary: `Link ${first.entryNumber} (${first.reference}) to its ${first.sourceType!.toLowerCase().replace(/_/g, ' ')}.`,
      actions: [{
        op: 'update', model: 'journalEntry', id: entryId,
        before: { sourceType: null, sourceId: null }, after: { sourceType: first.sourceType!, sourceId: first.sourceId },
      }],
    })
  }
  return plan
}

// ─── RA-6 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const planLoanRepayments: Planner = async (db) => {
  const plan = emptyPlan()
  const slips = await db.payslip.findMany({
    where: {
      loanDeduction: { gt: 0 }, loanRepaymentId: null, payrollRun: { status: 'LOCKED' },
      loanRepayments: { none: { reversedAt: null } },
    },
    select: {
      id: true, staffUid: true, loanDeduction: true,
      payrollRun: { select: { id: true, month: true, year: true, lockedAt: true, approvedAt: true } },
    },
    orderBy: [{ staffUid: 'asc' }, { id: 'asc' }],
  })
  const staff = await db.staffProfile.findMany({
    where: { uid: { in: [...new Set(slips.map((s) => s.staffUid))] } }, select: { id: true, uid: true, firstName: true, lastName: true },
  })
  for (const person of staff) {
    const mine = slips.filter((s) => s.staffUid === person.uid)
    const deducted = sum(mine.map((s) => s.loanDeduction)).toFixed(2)
    const name = `${person.firstName} ${person.lastName}`.trim()
    const loans = await db.staffLoan.findMany({
      where: { staffId: person.id, status: { in: ['DISBURSED', 'REPAYING', 'SETTLED'] }, totalRepaid: { gt: 0 } },
      select: {
        id: true, amount: true, interestAmount: true, totalRepaid: true,
        repayments: { where: { reversedAt: null }, select: { id: true, amount: true, source: true, recordedByUid: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    const loan = loans[0]
    if (!loan) {
      plan.review.push({
        ruleId: 'RA-6', sourceType: 'STAFF', sourceId: person.id, amount: deducted,
        evidence: `${name}: payslips deducted a loan, but no paid-out loan records any repayment.`,
      })
      continue
    }
    const result = replayLoan({
      loan,
      payslips: mine.map((s) => ({
        payslipId: s.id, payrollRunId: s.payrollRun.id, deduction: s.loanDeduction,
        repaidAt: s.payrollRun.lockedAt ?? s.payrollRun.approvedAt ?? new Date(Date.UTC(s.payrollRun.year, s.payrollRun.month - 1, 28)),
      })),
      liveRows: loan.repayments.map((r) => ({ id: r.id, amount: r.amount, carried: r.source === 'SETTLEMENT' && r.recordedByUid === 'system:migration' })),
      repaidLoansOfStaff: loans.length,
    })
    if (!result.ok) {
      plan.review.push({ ruleId: 'RA-6', sourceType: 'STAFF_LOAN', sourceId: loan.id, amount: deducted, evidence: `${name}: ${result.reason}` })
      continue
    }
    plan.items.push({
      ruleId: 'RA-6', sourceType: 'STAFF_LOAN', sourceId: loan.id, amount: deducted,
      summary: `${name}: rebuild ${result.rows.length} repayment(s) from payslips${result.replaces ? ', replacing the carried-over total' : ''}.`,
      actions: [{ op: 'rebuild-repayments', loanId: loan.id, replaces: result.replaces, rows: result.rows }],
    })
  }
  return plan
}

// ─── RA-7 ────────────────────────────────────────────────────────────────────────────────────────────────────────

const planExpenseBudgets: Planner = async (db) => {
  const rows = await db.$queryRaw<Array<{ id: string; amount: Prisma.Decimal | string; budgetId: string; academicYear: string; category: string }>>`
    SELECT c."id", c."amount", c."budgetId", c."academicYear", c.category
    FROM (${EXPENSE_BUDGET_CANDIDATES}) c
    WHERE c.n = 1 AND NOT EXISTS (SELECT 1 FROM "expense_budget_allocations" a WHERE a."expenseId" = c."id")
    ORDER BY c."incurredAt", c."id"`
  return {
    review: [],
    items: rows.map((r): PlannedItem => ({
      ruleId: 'RA-7', sourceType: 'EXPENSE', sourceId: r.id, amount: text(r.amount),
      summary: `Charge the expense to the one ${r.category.toLowerCase()} budget of ${r.academicYear} that covers it.`,
      actions: [{ op: 'allocate-budget', expenseId: r.id, budgetId: r.budgetId, amount: text(r.amount) }],
    })),
  }
}

export const CLASS_A_PLANNERS = {
  'RA-1': planAllocationAmounts, 'RA-2': planCreditLinks, 'RA-3': planLineSnapshots, 'RA-4': planPaymentNumbers,
  'RA-5': planEntryLinks, 'RA-6': planLoanRepayments, 'RA-7': planExpenseBudgets,
} satisfies Partial<Record<RepairBatchRuleId, Planner>>
