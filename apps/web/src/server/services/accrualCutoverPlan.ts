/**
 * apps/web/src/server/services/accrualCutoverPlan.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04 (D-01a / OQ-02: move to accrual by entries at a cutover date; Part 6 §5.3 RB-9).
 * [PURPOSE]: What the accrual cutover would do, and whether it may run. Read only. Used twice: to prepare the batch, and
 *   again inside the transaction that applies it, where the plan must come out exactly as High Rank approved it.
 *
 *   Opening entries, all dated the cutover date (entry kind TRANSITION):
 *     invoices  Dr Student fees receivable  the open balance
 *                 Cr Deferred fee income        the unpaid fees of a term that has not started
 *                 Cr Transition adjustment      the rest
 *               and, for fees already paid for a term that has not started (income received in advance is a liability):
 *               Dr Fee income                   what was received this financial year
 *               Dr Transition adjustment        what was received in an earlier one
 *                 Cr Deferred fee income
 *               Every invoice from before accrual, open or settled, becomes a posted one (its lines say what is recognised).
 *     credits   Dr Fee income or Transition adjustment / Cr Student credit liability     what the ledger does not yet carry
 *     fines     Dr Library fines receivable / Cr Transition adjustment     each unpaid fine never accrued
 *     loans     Dr Staff loans receivable / Cr Transition adjustment       principal owed that the ledger does not carry
 *
 *   NOT part of the cutover: asset advances (1160, repair rule RB-8) and unpaid expenses from before (2000).
 *
 *   The same books give the same plan: everything is read in a fixed order and nothing depends on the clock.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { add, allocate, eq, gt, lt, min, money, sub, sum, ZERO, type MoneyLike } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { CONTROL_TIES, controlAccountReport } from '@/server/services/controlAccountService'
import { standingCutover } from '@/server/services/cutoverState'
import { assertDateOpen, fiscalYearOf, monthsOfFiscalYear } from '@/server/services/financialPeriodService'
import { dayToDate, recognitionDayFor, type TermDates } from '@/server/services/invoiceAccrualService'
import type { AccrueInvoice, EntryLine, RepairAction } from '@/server/services/repairActions'
import { canonicalJson } from '@/server/services/repairService'
import { CLASS_B_PLANNERS } from '@/server/services/repairPlannersB'
import { CLASS_A_PLANNERS, text, type Plan, type PlanDb, type Planner } from '@/server/services/repairPlanners'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS, type RevenueRecognitionMode } from '@shared/types/settings'
import { CUTOVER_MODULE_NAMES, CUTOVER_MODULES, type CutoverCheck, type CutoverEffect } from '@shared/types/finance-repair'
import { schoolDayOf, todayInSchool } from '@shared/utils/assignment'

export const CUTOVER_RULE = 'RB-9' as const
/** A cutover is one opening position, so it is never cut into parts: past this size it is refused instead. */
export const CUTOVER_ITEM_CAP = 3000
/** Settled invoices have nothing to post; they are converted this many to an item. */
export const SETTLED_CHUNK = 200
/** Repairs that must have nothing left to do before the opening balances are read. */
const REPAIRS_FIRST = ['RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7', 'RB-1', 'RB-2', 'RB-3', 'RB-4', 'RB-5'] as const

export interface CutoverPlan extends Plan {
  /** Records whose figures do not add up: the cutover is not prepared until they are put right. */
  blockers: Plan['review']
}

interface RecognitionSettings {
  mode: RevenueRecognitionMode
  currentAcademicYear: string
  termDates: TermDates
}

/** The first day of the financial year the cutover falls in: income received before it belongs to an earlier year. */
async function yearStartFor(cutoverDate: string): Promise<string> {
  const startMonth = Number(await settingsService.get(SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH)) || 1
  return monthsOfFiscalYear(fiscalYearOf(cutoverDate, startMonth), startMonth)[0]!.startDate
}

async function recognitionSettings(): Promise<RecognitionSettings> {
  const [mode, current, termDates] = await Promise.all([
    settingsService.get(SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE),
    settingsService.get(SETTING_KEYS.CURRENT_ACADEMIC_YEAR),
    settingsService.getTermDates(),
  ])
  return { mode: mode as RevenueRecognitionMode, currentAcademicYear: current as string, termDates }
}

// ─── Invoices ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CutoverLine {
  id: string
  version: number
  kind: string
  amount: Prisma.Decimal | string
  paidAmount: Prisma.Decimal | string
  balance: Prisma.Decimal | string
  grossAmount: Prisma.Decimal | string | null
  discountShare: Prisma.Decimal | string
  sponsorFundedShare: Prisma.Decimal | string
  recognisedAmount: Prisma.Decimal | string
  recognitionDate: Date | null
  revenueMappingKey: string | null
}

export interface CutoverInvoice {
  id: string
  invoiceNumber: string
  version: number
  totalAmount: Prisma.Decimal | string
  paidAmount: Prisma.Decimal | string
  balance: Prisma.Decimal | string
  recognitionDate: Date | null
  lineItems: CutoverLine[]
}

/** Why an invoice cannot be converted: the database holds a posted invoice and its lines to these rules. */
export function invoiceProblem(invoice: CutoverInvoice): string | null {
  const total = money(invoice.totalAmount)
  const paid = money(invoice.paidAmount)
  const balance = money(invoice.balance)
  if (lt(paid, ZERO) || gt(paid, total) || !eq(balance, sub(total, paid))) {
    return `total ${text(total)}, paid ${text(paid)} and balance ${text(balance)} do not agree.`
  }
  for (const line of invoice.lineItems) {
    const amount = money(line.amount)
    const linePaid = money(line.paidAmount)
    const lineBalance = money(line.balance)
    const fine = lt(amount, ZERO)
      ? eq(linePaid, ZERO) && eq(lineBalance, amount)
      : !lt(linePaid, ZERO) && !gt(linePaid, amount) && eq(lineBalance, sub(amount, linePaid))
    if (!fine) return 'a fee line\'s amount, paid and balance do not agree.'
    if (!line.revenueMappingKey) return 'a fee line has no revenue account (repair rule RA-3 fills it).'
  }
  if (lt(sum(invoice.lineItems.map((l) => l.balance)), balance)) {
    return `the fee lines still owe less than the invoice balance ${text(balance)}.`
  }
  return null
}

export interface InvoiceConversion {
  accrue: AccrueInvoice
  balance: string
  /** The part of the balance that goes to deferred income; the rest of the balance goes to the transition adjustment. */
  deferred: string
  /** Fees already paid for a term that has not started: moved to deferred income, by when the money came in. */
  advance: { total: string; thisYear: string; earlierYears: string }
}

/**
 * What one invoice becomes. Fees of a term that has not started are unearned, whether they are still owed or were paid in
 * advance: that part of each line is not yet recognised and the daily job releases it at term start. `receivedEarlierYears`
 * is what was received on the invoice before the current financial year began.
 */
export function convertInvoice(
  invoice: CutoverInvoice, recognitionDay: string, cutoverDate: string, receivedEarlierYears: MoneyLike = ZERO,
): InvoiceConversion {
  const balance = money(invoice.balance)
  const notStarted = recognitionDay > cutoverDate
  const fees = invoice.lineItems.filter((l) => l.kind === 'FEE' && gt(l.amount, ZERO))
  const owing = fees.filter((l) => gt(l.balance, ZERO))
  const owed = notStarted && gt(balance, ZERO) && owing.length > 0 ? min(balance, sum(owing.map((l) => l.balance))) : ZERO
  const owedShares = gt(owed, ZERO) ? allocate(owed, owing.map((l) => l.balance)) : []
  const owedOf = new Map(owing.map((l, i) => [l.id, owedShares[i] ?? ZERO]))

  // What has been paid towards fees: never more than the fees not already counted as owed. Credit set off against the
  // invoice counts as paid, even where it was not spread over the lines.
  const room = notStarted && fees.length > 0 ? sub(min(invoice.totalAmount, sum(fees.map((l) => l.amount))), owed) : ZERO
  const advance = gt(room, ZERO) && gt(invoice.paidAmount, ZERO) ? min(invoice.paidAmount, room) : ZERO
  const advanceShares = gt(advance, ZERO) ? allocate(advance, fees.map((l) => sub(l.amount, owedOf.get(l.id) ?? ZERO))) : []
  const advanceOf = new Map(fees.map((l, i) => [l.id, advanceShares[i] ?? ZERO]))

  const earlierYears = gt(receivedEarlierYears, ZERO) ? min(advance, receivedEarlierYears) : ZERO
  const day = dayToDate(recognitionDay).toISOString()

  return {
    balance: balance.toFixed(2),
    deferred: owed.toFixed(2),
    advance: { total: advance.toFixed(2), thisYear: sub(advance, earlierYears).toFixed(2), earlierYears: earlierYears.toFixed(2) },
    accrue: {
      id: invoice.id,
      version: invoice.version,
      total: text(invoice.totalAmount),
      balance: balance.toFixed(2),
      status: gt(add(owed, advance), ZERO) ? 'DEFERRED' : 'POSTED',
      recognitionDate: day,
      recognitionDateBefore: invoice.recognitionDate?.toISOString() ?? null,
      lines: invoice.lineItems.map((l) => ({
        id: l.id,
        version: l.version,
        grossAmount: l.grossAmount === null ? add(l.amount, l.discountShare).toFixed(2) : text(l.grossAmount),
        recognisedAmount: sub(add(l.amount, l.sponsorFundedShare), add(owedOf.get(l.id) ?? ZERO, advanceOf.get(l.id) ?? ZERO)).toFixed(2),
        recognitionDate: day,
        before: {
          grossAmount: l.grossAmount === null ? null : text(l.grossAmount),
          recognisedAmount: text(l.recognisedAmount),
          recognitionDate: l.recognitionDate?.toISOString() ?? null,
        },
      })),
    },
  }
}

const transition = (
  cutoverDate: string, amount: string, reference: string, description: string, lines: EntryLine[],
): RepairAction => ({
  op: 'post',
  entry: {
    type: 'ACCRUAL_TRANSITION', sourceType: 'ACCRUAL_CUTOVER', direction: 'NONE', entryKind: 'TRANSITION',
    amount, date: dayToDate(cutoverDate).toISOString(), reference, description, lines,
  },
})

async function planInvoices(
  db: PlanDb, plan: CutoverPlan, cutoverDate: string,
  codes: Record<'AR.STUDENT' | 'LIAB.DEFERRED_INCOME' | 'EQUITY.TRANSITION' | 'REVENUE.FEE.TUITION', string>,
): Promise<void> {
  const [settings, yearStart] = await Promise.all([recognitionSettings(), yearStartFor(cutoverDate)])
  const invoices = await db.invoice.findMany({
    where: { recognitionStatus: 'NOT_POSTED', status: { not: 'VOID' } },
    select: {
      id: true, invoiceNumber: true, studentId: true, academicYear: true, term: true, version: true,
      totalAmount: true, paidAmount: true, balance: true, recognitionDate: true,
      lineItems: {
        select: {
          id: true, version: true, kind: true, amount: true, paidAmount: true, balance: true, grossAmount: true, discountShare: true,
          sponsorFundedShare: true, recognisedAmount: true, recognitionDate: true, revenueMappingKey: true,
        },
        orderBy: { id: 'asc' },
      },
      payments: { where: { status: 'RECORDED' }, select: { amount: true, creditAmount: true, paidAt: true } },
      creditApplications: { where: { reversedAt: null }, select: { amount: true, appliedAt: true } },
    },
    orderBy: { id: 'asc' },
  })

  const settled: InvoiceConversion[] = []
  const open: Array<{ invoice: (typeof invoices)[number]; conversion: InvoiceConversion }> = []
  for (const invoice of invoices) {
    const problem = invoiceProblem(invoice)
    if (problem) {
      plan.blockers.push({
        ruleId: CUTOVER_RULE, sourceType: 'INVOICE', sourceId: invoice.id, amount: text(invoice.balance),
        evidence: `${invoice.invoiceNumber}: ${problem}`,
      })
      continue
    }
    const day = recognitionDayFor({
      mode: settings.mode, academicYear: invoice.academicYear, term: invoice.term,
      currentAcademicYear: settings.currentAcademicYear, termDates: settings.termDates, today: cutoverDate,
    })
    const receivedEarlierYears = sum([
      ...invoice.payments.filter((p) => schoolDayOf(p.paidAt) < yearStart).map((p) => sub(p.amount, p.creditAmount)),
      ...invoice.creditApplications.filter((a) => schoolDayOf(a.appliedAt) < yearStart).map((a) => a.amount),
    ])
    const conversion = convertInvoice(invoice, day, cutoverDate, receivedEarlierYears)
    // Nothing owed and nothing paid in advance: there is nothing to post.
    if (eq(conversion.balance, ZERO) && eq(conversion.advance.total, ZERO)) settled.push(conversion)
    else open.push({ invoice, conversion })
  }

  for (let from = 0; from < settled.length; from += SETTLED_CHUNK) {
    const chunk = settled.slice(from, from + SETTLED_CHUNK)
    plan.items.push({
      ruleId: CUTOVER_RULE, sourceType: 'INVOICE_SET', sourceId: chunk[0]!.accrue.id, amount: '0.00',
      summary: `Mark ${chunk.length} settled invoice(s) as posted. Nothing is owed or unearned on them, so nothing is posted.`,
      actions: [{ op: 'accrue-invoices', invoices: chunk.map((c) => c.accrue) }],
    })
  }

  for (const { invoice, conversion } of open) {
    const party = { partyType: 'STUDENT' as const, partyId: invoice.studentId }
    const balance = money(conversion.balance)
    const rest = sub(balance, conversion.deferred)
    const { advance } = conversion
    const lines: EntryLine[] = []
    const say = (what: string) => `${invoice.invoiceNumber}: ${what}`
    if (gt(balance, ZERO)) {
      lines.push({ accountCode: codes['AR.STUDENT'], debit: balance.toFixed(2), ...party, description: say('fees owed') })
    }
    if (gt(conversion.deferred, ZERO)) {
      lines.push({ accountCode: codes['LIAB.DEFERRED_INCOME'], credit: conversion.deferred, description: say('term not started') })
    }
    if (gt(rest, ZERO)) {
      lines.push({ accountCode: codes['EQUITY.TRANSITION'], credit: rest.toFixed(2), description: say('opening balance') })
    }
    // Fee money taken before accrual was booked as tuition income whatever the fee, so it comes out of there.
    if (gt(advance.thisYear, ZERO)) {
      lines.push({ accountCode: codes['REVENUE.FEE.TUITION'], debit: advance.thisYear, description: say('received before the term started') })
    }
    if (gt(advance.earlierYears, ZERO)) {
      lines.push({ accountCode: codes['EQUITY.TRANSITION'], debit: advance.earlierYears, description: say('received in an earlier year') })
    }
    if (gt(advance.total, ZERO)) {
      lines.push({ accountCode: codes['LIAB.DEFERRED_INCOME'], credit: advance.total, description: say('paid in advance') })
    }

    const parts = [
      ...(gt(balance, ZERO) ? [
        `MWK ${balance.toFixed(2)} receivable${gt(conversion.deferred, ZERO) ? `, of which MWK ${conversion.deferred} is deferred to term start` : ''}`,
      ] : []),
      ...(gt(advance.total, ZERO) ? [`MWK ${advance.total} paid in advance moves to deferred income`] : []),
    ]
    const amount = add(balance, advance.total).toFixed(2)
    plan.items.push({
      ruleId: CUTOVER_RULE, sourceType: 'INVOICE', sourceId: invoice.id, amount,
      summary: `${invoice.invoiceNumber}: ${parts.join('; ')}.`,
      actions: [
        { op: 'accrue-invoices', invoices: [conversion.accrue] },
        transition(
          cutoverDate, amount, invoice.invoiceNumber,
          gt(balance, ZERO) ? `Opening receivable, invoice ${invoice.invoiceNumber}` : `Fees paid in advance, invoice ${invoice.invoiceNumber}`,
          lines,
        ),
      ],
    })
  }
}

// ─── Student credits ──────────────────────────────────────────────────────────────────────────────────────────────

async function planCredits(
  db: PlanDb, plan: CutoverPlan, cutoverDate: string,
  codes: Record<'LIAB.STUDENT_CREDIT' | 'EQUITY.TRANSITION' | 'REVENUE.FEE.TUITION', string>,
): Promise<void> {
  const [held, ledger] = await Promise.all([
    db.studentCredit.findMany({
      where: { status: 'OPEN' }, select: { studentId: true, amount: true, paymentId: true, sourcePaymentId: true },
    }),
    db.journalLine.findMany({
      where: { account: { code: codes['LIAB.STUDENT_CREDIT'] }, journalEntry: { status: { in: ['POSTED', 'REVERSED'] } } },
      select: { partyType: true, partyId: true, debit: true, credit: true },
    }),
  ])
  const open = new Map<string, ReturnType<typeof money>>()
  for (const c of held) open.set(c.studentId, add(open.get(c.studentId) ?? ZERO, c.amount))
  const booked = new Map<string, ReturnType<typeof money>>()
  let unnamed: ReturnType<typeof money> = ZERO
  for (const l of ledger) {
    const net = sub(l.credit ?? ZERO, l.debit ?? ZERO)
    if (l.partyType === 'STUDENT' && l.partyId) booked.set(l.partyId, add(booked.get(l.partyId) ?? ZERO, net))
    else unnamed = add(unnamed, net)
  }
  if (!eq(unnamed, ZERO)) {
    plan.review.push({
      ruleId: CUTOVER_RULE, sourceType: 'ACCOUNT', sourceId: codes['LIAB.STUDENT_CREDIT'], amount: unnamed.toFixed(2),
      evidence: `MWK ${unnamed.toFixed(2)} of the student credit account names no student, so it cannot be set against a student's credits.`,
    })
  }

  // Credit left over from a payment taken the old way this financial year still sits in this year's income. The old way
  // named no payment account and booked the whole receipt as income; a payment into an account booked its credit as a
  // liability at the time.
  const sourceOf = (c: (typeof held)[number]) => c.paymentId ?? c.sourcePaymentId
  const yearStart = await yearStartFor(cutoverDate)
  const payments = await db.payment.findMany({
    where: { id: { in: held.map(sourceOf).filter((id): id is string => !!id) }, financialAccountId: null, status: 'RECORDED' },
    select: { id: true, paidAt: true },
  })
  const inIncome = new Set(payments.filter((p) => schoolDayOf(p.paidAt) >= yearStart).map((p) => p.id))
  const fromThisYear = new Map<string, ReturnType<typeof money>>()
  for (const c of held) {
    if (inIncome.has(sourceOf(c) ?? '')) fromThisYear.set(c.studentId, add(fromThisYear.get(c.studentId) ?? ZERO, c.amount))
  }

  for (const studentId of [...new Set([...open.keys(), ...booked.keys()])].sort()) {
    const difference = sub(open.get(studentId) ?? ZERO, booked.get(studentId) ?? ZERO)
    if (eq(difference, ZERO)) continue
    if (lt(difference, ZERO)) {
      plan.review.push({
        ruleId: CUTOVER_RULE, sourceType: 'STUDENT', sourceId: studentId, amount: difference.abs().toFixed(2),
        evidence: `The ledger holds MWK ${difference.abs().toFixed(2)} more credit for this student than the open credits do.`,
      })
      continue
    }
    const amount = difference.toFixed(2)
    const income = min(difference, fromThisYear.get(studentId) ?? ZERO)
    const equity = sub(difference, income)
    plan.items.push({
      ruleId: CUTOVER_RULE, sourceType: 'STUDENT_CREDIT_SET', sourceId: studentId, amount,
      summary: `Open credit of MWK ${amount} owed back to a student.`,
      actions: [transition(cutoverDate, amount, 'CUTOVER-CREDIT', 'Opening student credit', [
        ...(gt(income, ZERO)
          ? [{ accountCode: codes['REVENUE.FEE.TUITION'], debit: income.toFixed(2), description: 'Paid ahead, not yet used' }] : []),
        ...(gt(equity, ZERO)
          ? [{ accountCode: codes['EQUITY.TRANSITION'], debit: equity.toFixed(2), description: 'Opening student credit' }] : []),
        { accountCode: codes['LIAB.STUDENT_CREDIT'], credit: amount, partyType: 'STUDENT', partyId: studentId, description: 'Credit held for the student' },
      ])],
    })
  }
}

// ─── Library fines ────────────────────────────────────────────────────────────────────────────────────────────────

async function planFines(
  db: PlanDb, plan: CutoverPlan, cutoverDate: string, codes: Record<'AR.FINE' | 'EQUITY.TRANSITION', string>,
): Promise<void> {
  const fines = await db.libraryFine.findMany({
    where: { status: { in: ['PENDING', 'PARTIALLY_PAID'] }, accruedAt: null },
    select: { id: true, fineNumber: true, studentId: true, staffId: true, amount: true, amountPaid: true, version: true },
    orderBy: { id: 'asc' },
  })
  const accruedAt = dayToDate(cutoverDate).toISOString()
  for (const fine of fines) {
    const owed = sub(fine.amount, fine.amountPaid)
    if (!gt(owed, ZERO)) continue
    const amount = owed.toFixed(2)
    const name = fine.fineNumber ?? fine.id
    const party = fine.studentId
      ? { partyType: 'STUDENT' as const, partyId: fine.studentId }
      : fine.staffId ? { partyType: 'STAFF' as const, partyId: fine.staffId } : {}
    plan.items.push({
      ruleId: CUTOVER_RULE, sourceType: 'LIBRARY_FINE', sourceId: fine.id, amount,
      summary: `Fine ${name}: MWK ${amount} receivable.`,
      actions: [
        {
          op: 'update', model: 'libraryFine', id: fine.id,
          before: { accruedAt: null, version: fine.version }, after: { accruedAt, version: fine.version + 1 },
        },
        transition(cutoverDate, amount, name, `Opening receivable, library fine ${name}`, [
          { accountCode: codes['AR.FINE'], debit: amount, ...party, description: 'Fine owed' },
          { accountCode: codes['EQUITY.TRANSITION'], credit: amount, description: 'Opening balance' },
        ]),
      ],
    })
  }
}

// ─── Staff loans ──────────────────────────────────────────────────────────────────────────────────────────────────

async function planLoans(
  db: PlanDb, plan: CutoverPlan, cutoverDate: string, codes: Record<'ASSET.LOAN_RECEIVABLE' | 'EQUITY.TRANSITION', string>,
): Promise<void> {
  const [loans, disbursed, ledger] = await Promise.all([
    db.staffLoan.findMany({
      where: { status: { in: ['DISBURSED', 'REPAYING'] } },
      select: { id: true, staffId: true, amount: true, repayments: { where: { reversedAt: null }, select: { principalPortion: true } } },
      orderBy: { id: 'asc' },
    }),
    db.financialTransaction.findMany({
      where: { type: 'LOAN_DISBURSEMENT', sourceType: 'STAFF_LOAN', status: 'POSTED' }, select: { sourceId: true },
    }),
    db.journalLine.findMany({
      where: { account: { code: codes['ASSET.LOAN_RECEIVABLE'] }, journalEntry: { status: { in: ['POSTED', 'REVERSED'] } } },
      select: { debit: true, credit: true },
    }),
  ])
  const owed = loans.map((l) => ({
    id: l.id, staffId: l.staffId, principal: sub(l.amount, sum(l.repayments.map((r) => r.principalPortion))),
  }))
  const outstanding = sum(owed.map((l) => l.principal))
  const carried = sum(ledger.map((l) => sub(l.debit ?? ZERO, l.credit ?? ZERO)))
  const difference = sub(outstanding, carried)
  if (eq(difference, ZERO)) return
  if (lt(difference, ZERO)) {
    plan.review.push({
      ruleId: CUTOVER_RULE, sourceType: 'ACCOUNT', sourceId: codes['ASSET.LOAN_RECEIVABLE'], amount: difference.abs().toFixed(2),
      evidence: `The ledger holds MWK ${difference.abs().toFixed(2)} more staff-loan principal than the loans still owe.`,
    })
    return
  }

  // Loans whose payment out never reached the ledger are named one by one; whatever is left over is the net of
  // repayments already posted against them (payroll posts those without naming the person).
  const booked = new Set(disbursed.map((d) => d.sourceId))
  const unbooked = owed.filter((l) => !booked.has(l.id) && gt(l.principal, ZERO))
  const lines: EntryLine[] = unbooked.map((l) => ({
    accountCode: codes['ASSET.LOAN_RECEIVABLE'], debit: l.principal.toFixed(2), partyType: 'STAFF', partyId: l.staffId,
    description: 'Loan principal still owed',
  }))
  const balancing = sub(difference, sum(unbooked.map((l) => l.principal)))
  if (!eq(balancing, ZERO)) {
    lines.push({
      accountCode: codes['ASSET.LOAN_RECEIVABLE'],
      ...(gt(balancing, ZERO) ? { debit: balancing.toFixed(2) } : { credit: balancing.abs().toFixed(2) }),
      description: 'Loan repayments already in the ledger',
    })
  }
  const amount = difference.toFixed(2)
  lines.push({ accountCode: codes['EQUITY.TRANSITION'], credit: amount, description: 'Opening balance' })
  plan.items.push({
    ruleId: CUTOVER_RULE, sourceType: 'STAFF_LOAN_BOOK', sourceId: 'ACCRUAL', amount,
    summary: `Staff loans: bring the receivable to the MWK ${outstanding.toFixed(2)} of principal still owed (MWK ${amount} to add).`,
    actions: [transition(cutoverDate, amount, 'CUTOVER-LOANS', 'Opening staff-loan receivable', lines)],
  })
}

/** The whole cutover as at a date. */
export async function planCutover(db: PlanDb, cutoverDate: string): Promise<CutoverPlan> {
  const plan: CutoverPlan = { items: [], review: [], blockers: [] }
  const codes = await createMappingResolver(db).codes([
    'AR.STUDENT', 'AR.FINE', 'ASSET.LOAN_RECEIVABLE', 'LIAB.STUDENT_CREDIT', 'LIAB.DEFERRED_INCOME', 'EQUITY.TRANSITION',
    'REVENUE.FEE.TUITION',
  ] as const)
  await planInvoices(db, plan, cutoverDate, codes)
  await planCredits(db, plan, cutoverDate, codes)
  await planFines(db, plan, cutoverDate, codes)
  await planLoans(db, plan, cutoverDate, codes)
  return plan
}

/** The planned items as they are stored (and compared again when applying). */
export const storedRows = (items: Plan['items']) => JSON.parse(JSON.stringify(items.map((i) => ({
  ruleId: i.ruleId, sourceType: i.sourceType, sourceId: i.sourceId, amount: money(i.amount).toFixed(2),
  change: { summary: i.summary, actions: i.actions },
})))) as unknown[]

// ─── May it run? ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What the repair rules that come first still find, by rule. */
async function repairsLeft(db: PlanDb, now: Date): Promise<string[]> {
  const planners: Partial<Record<string, Planner>> = { ...CLASS_A_PLANNERS, ...CLASS_B_PLANNERS }
  const left: string[] = []
  for (const rule of REPAIRS_FIRST) {
    const found = await planners[rule]!(db, { now, attestations: [] })
    if (found.items.length > 0) left.push(`${rule} (${found.items.length})`)
  }
  return left
}

/**
 * Every condition for the cutover (runbook: class A done, class B approved). `ownBatchId` is the batch being applied, which
 * does not count as "already applied".
 */
export async function cutoverChecks(db: PlanDb, cutoverDate: string, now: Date, ownBatchId?: string): Promise<CutoverCheck[]> {
  const checks: CutoverCheck[] = []
  const flags = await settingsService.getFinanceV2Flags()
  const off = CUTOVER_MODULES.filter((m) => !flags[m]).map((m) => CUTOVER_MODULE_NAMES[m])
  checks.push({
    id: 'modules', label: 'The finance modules that post the balances are switched on', passed: off.length === 0,
    detail: off.length === 0 ? 'All on.' : `Still off: ${off.join(', ')}. Turn them on under Settings → Finance → Rollout.`,
  })

  const today = todayInSchool(now)
  let dateDetail = `${cutoverDate} is in an open period.`
  let dateOk = cutoverDate <= today
  if (!dateOk) dateDetail = 'The cutover date cannot be after today.'
  else {
    try {
      await assertDateOpen(db, dayToDate(cutoverDate))
    } catch (err) {
      if (!(err instanceof FinancialError)) throw err
      dateOk = false
      dateDetail = err.message
    }
  }
  checks.push({ id: 'date', label: 'The cutover date is open for posting', passed: dateOk, detail: dateDetail })

  const standing = await standingCutover(db)
  const applied = standing && standing.id !== ownBatchId ? standing : null
  checks.push({
    id: 'once', label: 'The cutover has not been applied', passed: !applied,
    detail: applied ? `Batch ${applied.batchNumber} applied it as at ${applied.cutoverDate}.` : 'Not applied.',
  })

  const waiting = await db.repairBatch.findMany({
    where: { repairClass: { in: ['A', 'B'] }, status: { in: ['PENDING_APPROVAL', 'APPROVED'] } },
    select: { batchNumber: true }, orderBy: { batchNumber: 'asc' },
  })
  checks.push({
    id: 'batches', label: 'No repair batch is waiting', passed: waiting.length === 0,
    detail: waiting.length === 0 ? 'None.' : `Apply or cancel batch ${waiting.map((b) => b.batchNumber).join(', ')} first.`,
  })

  const left = await repairsLeft(db, now)
  checks.push({
    id: 'repairs', label: 'Repair rules RA-1 to RA-7 and RB-1 to RB-5 have nothing left to do', passed: left.length === 0,
    detail: left.length === 0 ? 'Nothing left.' : `Still found: ${left.join(', ')}.`,
  })
  return checks
}

const failureOf = (checks: CutoverCheck[]) => checks.filter((c) => !c.passed).map((c) => `${c.label}: ${c.detail}`).join(' ')

export function assertChecksPass(checks: CutoverCheck[]): void {
  if (checks.some((c) => !c.passed)) throw new FinancialError('STATE_CONFLICT', 409, `The cutover cannot run yet. ${failureOf(checks)}`)
}

/**
 * Run inside the applying transaction, before the first item: the conditions still hold and the books still give exactly
 * the plan that was approved. A record added since (an invoice, a fine) would otherwise be left out of the opening position.
 */
export async function assertCutoverStillHolds(
  tx: PlanDb, batch: { id: string; cutoverDate: Date | null }, now: Date, approved: unknown[],
): Promise<void> {
  const cutoverDate = schoolDayOf(batch.cutoverDate!)
  assertChecksPass(await cutoverChecks(tx, cutoverDate, now, batch.id))
  const plan = await planCutover(tx, cutoverDate)
  if (plan.blockers.length > 0 || canonicalJson(storedRows(plan.items)) !== canonicalJson(approved)) {
    throw new FinancialError(
      'STATE_CONFLICT', 409, 'The books have changed since this cutover was previewed. Cancel the batch and prepare it again.',
    )
  }
}

// ─── What it would do ─────────────────────────────────────────────────────────────────────────────────────────────

/** The entries of a prepared cutover, added up by account and set against the sub-ledgers. Read only. */
export async function cutoverEffect(changes: Array<{ actions: RepairAction[] }>): Promise<CutoverEffect> {
  const byCode = new Map<string, { debit: ReturnType<typeof money>; credit: ReturnType<typeof money> }>()
  for (const action of changes.flatMap((c) => c.actions)) {
    if (action.op !== 'post') continue
    for (const line of action.entry.lines) {
      const total = byCode.get(line.accountCode) ?? { debit: ZERO, credit: ZERO }
      byCode.set(line.accountCode, { debit: add(total.debit, line.debit ?? ZERO), credit: add(total.credit, line.credit ?? ZERO) })
    }
  }
  const [accounts, report] = await Promise.all([
    prisma.chartOfAccount.findMany({ where: { code: { in: [...byCode.keys()] } }, select: { code: true, name: true } }),
    controlAccountReport(),
  ])
  const names = new Map(accounts.map((a) => [a.code, a.name]))

  const controlAccounts = report.ties.flatMap((tie) => {
    if (tie.subLedgerTotal === null) return []
    const natural = CONTROL_TIES.find((t) => t.code === tie.accountCode)!.natural
    const posted = byCode.get(tie.accountCode)
    const moves = posted ? sub(posted.debit, posted.credit).times(natural) : ZERO
    const after = add(tie.ledger, moves)
    // The deferred schedule is made by the cutover itself: its lines join the sub-ledger as they are converted.
    const subAfter = tie.accountCode === '2210' ? add(tie.subLedgerTotal, moves) : money(tie.subLedgerTotal)
    if (eq(after, ZERO) && eq(subAfter, ZERO)) return []
    return [{
      code: tie.accountCode, name: tie.accountName, ledgerNow: money(tie.ledger).toFixed(2), ledgerAfter: after.toFixed(2),
      subLedgerAfter: subAfter.toFixed(2), differenceAfter: sub(after, subAfter).toFixed(2),
    }]
  })

  return {
    accounts: [...byCode.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([code, t]) => ({
      code, name: names.get(code) ?? code, debit: t.debit.toFixed(2), credit: t.credit.toFixed(2),
    })),
    controlAccounts,
  }
}
