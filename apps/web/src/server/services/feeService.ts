// apps/web/src/server/services/feeService.ts
//
// [CHANGE TYPE]: TARGETED EDIT, two fixes (a third — the "joined student
//   name on list functions" fix — applies to GET /invoices and
//   GET /scholarships directly in finances.ts, since that is where the
//   real list logic lives; see finances.ts's header comment)
// [R-PHASE]: R9 — Finance I: Invoicing, Fees & the Accounting Ledger
//   Reconnection
// [PURPOSE]:
//   1. checkBalanceGate() now resolves the incoming identifier through
//      studentService.resolveStudentFromUid() before querying. Its sole
//      caller, examService.getStudentResults(), is reached with a Firebase
//      UID in its confirmed caller chain — previously that UID was passed
//      straight through to this function's `studentId` param, which
//      queries Invoice.studentId (a Prisma FK, never a Firebase UID). No
//      invoice would ever match, so `!invoice` was always true and the
//      gate reported open (no outstanding balance) unconditionally —
//      genuinely-indebted students were never actually blocked. A UID
//      that fails to resolve to a Student record is treated as gate-open
//      (fee status cannot be evaluated for an unlinked account, so this
//      function does not itself deny access — see caller for the actual
//      403).
//   2. recordPayment() — THIS PHASE'S HEADLINE FIX — now calls
//      accountingService.recordPaymentEntry() immediately after the
//      payment row is persisted, reconnecting real tuition revenue to the
//      double-entry ledger for the first time. accountingService's own
//      functions use the global prisma singleton rather than accepting an
//      external transaction client, so this call cannot be nested inside
//      the payment/invoice-update $transaction above it; it runs
//      immediately after that transaction commits, wrapped in the same
//      try/catch-and-log-compensating-error pattern this function already
//      uses for receipt generation directly below it — a ledger-posting
//      failure is logged for reconciliation rather than rolling back an
//      already-committed, real payment.
// Fixed: Promise on checkBalanceGate (was empty Promise<>)
// Fixed: removed empty Promise<> from $transaction return (let TypeScript infer)
// Fixed: payment.paidAt (not recordedAt — actual Prisma field name)
//
// [2026-09-05 ADDITION] Invoice Entry & Allocation / Bulk Invoice Generator /
//   Finance Fee Structure redesign:
//   - generateInvoice() now assigns a real, sequential, human-readable
//     Invoice.invoiceNumber via invoiceNumberService.withInvoiceNumber()
//     instead of the bare cuid id being the only identifier.
//     [P2-07] The number now comes from the sequence counter (nextInvoiceNumber,
//     inside the invoice's own transaction); withInvoiceNumber() is gone.
//   - addInvoiceLineItem() (new) — append one more fee type to an
//     EXISTING invoice (the "+ Add a line" case), recomputing the
//     invoice's subtotal/totalAmount/balance/status in one transaction.
//   - getEligibleFeeStructuresForStudent() (new) — the single source of
//     truth for "which fee types apply to this student right now"
//     (mandatory-by-class/term, plus any actively COMMITTED optional
//     add-ons), now shared by GET /finances/fee-structures (when
//     studentId is given) and bulkInvoiceService — previously each
//     re-implemented the same where-clause independently.
//   - listStudentFeeCommitments() / upsertStudentFeeCommitment() /
//     updateStudentFeeCommitmentStatus() (new) — the Finance Fee
//     Structure workstation's "Enrolled Add-ons" / "Edit Add-on
//     Commitments" action.
//
// [2026-11-24 ADDITION] Invoice Entry & Allocation "who to bill" list:
//   - listStudentBillingStanding() (new, at the end of this file) — one row
//     per ACTIVE student with what they owe across every term and year, how
//     long the oldest unpaid invoice has been overdue, and whether they are
//     already billed for the term on screen. Read-only; nothing here writes.
import { STUDENT_STATUS_LABELS } from '@shared/schemas/student'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { logger } from '@/lib/logger'
import type {
  GenerateInvoiceInput,
  RecordPaymentInput,
  AddInvoiceLineItemInput,
  CreateStudentFeeCommitmentInput,
  UpdateStudentFeeCommitmentInput,
} from '@shared/schemas/finance'
import { generateReceipt } from '@/server/services/receiptService'
import * as accountingService from '@/server/services/accountingService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as algolia from '@/server/services/algoliaService'
import { resolveStudentFromUid } from '@/server/services/studentService'
import { getSchoolBranding } from '@/server/services/notificationService'
import * as settingsService from '@/server/services/settingsService'
import * as auditService from '@/server/services/auditService'
import { SETTING_KEYS } from '@shared/types/settings'
import { nextInvoiceNumber } from '@/server/services/invoiceNumberService'
import { generateInvoiceV2 } from '@/server/services/invoiceAccrualService'
import { applyCreditToInvoice } from '@/server/services/studentCreditService'
import { addInvoiceLineV2, applyLatePenaltiesV2 } from '@/server/services/invoiceAdjustmentService'
// [P1-01] Exact Decimal money arithmetic (half-up, 2 dp) replaces the float `Math.round(n * 100) / 100`
// that was repeated through this file (plan X-11, X-15).
import {
  add, sub, sum, mul, min, nonNegative, percentOf, round2, toNumber, gt, lte, eq, ZERO,
} from '@/lib/money'
import { summariseInvoices } from '@/server/services/analytics/financeLogic'
import { daysBetween } from '@/server/services/reporting/kpi'
import type { ApiStudentBillingStandingResponse } from '@shared/types/api'

export async function checkBalanceGate(
  studentId: string,
  term: number,
  academicYear: string
): Promise<boolean> {
  // [R9] The incoming identifier may be a Firebase UID (confirmed live via
  // examService.getStudentResults()'s caller chain) rather than a Prisma
  // Student.id — resolve it first so the Invoice.studentId lookup below
  // actually matches a real row instead of silently matching nothing.
  const resolved = await resolveStudentFromUid(studentId)
  const realStudentId = resolved?.id ?? studentId

  const invoice = await prisma.invoice.findUnique({
    where: { studentId_academicYear_term: { studentId: realStudentId, academicYear, term } },
    select: { balance: true, status: true },
  })
  if (!invoice) return true
  const balance = Number(invoice.balance)
  const gateOpen = balance <= 0
  logger.info({ event: 'fee_gate_check', studentId: realStudentId, academicYear, term, balance, gateOpen })
  return gateOpen
}

// [PRODUCTION FIX 2026-09-05] Now includes each invoice's lineItems (so a
// caller can show per-fee-type status -- "Balance Cleared" vs still owing
// -- without a second round trip) and payments (receiptKey included) so
// the Student Portal Statement's "Student Invoices & Receipts" list has
// everything it needs in this one call. Previously returned bare Invoice
// rows with neither relation, which is what left that section of the
// student finance view permanently empty.
//
// [FINANCE PAYMENT HISTORY] `academicYear` is now optional: omit it for the
// student's invoices across EVERY year (the finance "Fee Payment History"
// panel in InvoicesTab). Each payment also carries its allocations (which fee
// line each part of it paid) so the history can show where the money went.
export async function getStudentBalance(studentId: string, academicYear?: string) {
  const invoices = await prisma.invoice.findMany({
    where: { studentId, ...(academicYear ? { academicYear } : {}) },
    orderBy: [{ academicYear: 'asc' }, { term: 'asc' }],
    include: {
      lineItems: true,
      payments: {
        orderBy: { paidAt: 'desc' },
        include: { allocations: { include: { lineItem: { select: { feeName: true } } } } },
      },
    },
  })
  const totalBalance = invoices.reduce(
    (sum: number, inv: { balance: unknown }) => sum + Number(inv.balance),
    0
  )
  return { invoices, totalBalance }
}

// [PRODUCTION FIX] Full rewrite. Previously this summed every fee
// structure that happened to apply to the student's class/term into one
// undifferentiated total -- there was no way to know which fee types an
// invoice covered, pay some and not others, or track a balance per fee
// type. Now:
//   1. The caller picks specific fee types (feeStructureIds) -- sourced
//      from actual active FeeStructure rows in the UI, not free text.
//   2. Each becomes its own InvoiceLineItem, so "School Fee" and
//      "Transport" on the same invoice have independent balances.
//   3. Any scholarship + manual discount is distributed proportionally
//      across the selected line items (by each fee's share of the
//      subtotal) so sum(lineItem.amount) reconciles exactly with
//      invoice.totalAmount -- the last line item absorbs the rounding
//      remainder rather than leaving a stray kobo unaccounted for.
//   4. dueDate is no longer a manual input (it never represented real
//      negotiated payment terms) -- set automatically, net-30.
//   5. Any unapplied StudentCredit for this student (from a previous
//      overpayment -- see recordPayment()) is automatically applied here,
//      reducing the new invoice's total/balance -- this is what "carries
//      an overpayment to the next term" in practice: it's consumed the
//      next time that student is invoiced, not left inert.
// [2026-09-05 REFACTOR] The subtotal/discount/credit math below used to
// live inline in generateInvoice() only. Extracted into
// computeInvoiceCharges() -- a pure read-and-compute step with no
// persistence -- so the Bulk Invoice Generator's dry-run preview can call
// the *exact same* accounting logic to show real projected figures
// (scholarship absorbed, credit consumed, net payable) before anything is
// actually committed, instead of a second, drifting reimplementation.
// generateInvoice() itself now only adds the existing-invoice guard and
// the actual persistence step.
export interface InvoiceChargeOptions {
  /** Default true. false skips the scholarship lookup entirely --
   *  the Bulk Invoice Generator's "Apply Scholarship & Staff Discounts"
   *  checkbox. */
  applyScholarship?: boolean
  /** Default true. false skips applying any prior StudentCredit -- the
   *  Bulk Invoice Generator's "Consume Prior Advance Credit" checkbox. */
  consumeCredit?: boolean
  manualDiscount?: number
}

export async function computeInvoiceCharges(
  studentId: string,
  academicYear: string,
  feeStructureIds: string[],
  options?: InvoiceChargeOptions
) {
  const applyScholarship = options?.applyScholarship ?? true
  const consumeCredit = options?.consumeCredit ?? true

  const feeStructures = await prisma.feeStructure.findMany({
    where: { id: { in: feeStructureIds }, isActive: true },
  })
  if (feeStructures.length === 0) {
    throw new Error('Select at least one fee type.')
  }
  if (feeStructures.length !== feeStructureIds.length) {
    throw new Error('One or more selected fee types could not be found or are no longer active.')
  }

  const subtotalD = sum(feeStructures.map((f) => f.amount))
  const subtotal = toNumber(subtotalD)

  const scholarship = applyScholarship
    ? await prisma.scholarship.findFirst({ where: { studentId, academicYear, isActive: true, approvalStatus: 'APPROVED' } })
    : null
  let discountD = ZERO
  if (scholarship) {
    discountD = scholarship.discountType === 'PERCENTAGE'
      ? percentOf(subtotalD, scholarship.value)
      : round2(scholarship.value)
  }
  // Manual discount stacks on top of any scholarship discount rather than
  // replacing it -- a scholarship and a one-off manual adjustment are
  // independent reasons a family might owe less.
  if (options?.manualDiscount) discountD = add(discountD, round2(options.manualDiscount))
  discountD = min(discountD, subtotalD) // never a negative total from discount alone
  const discount = toNumber(discountD)

  // Distribute the discount proportionally across line items so each
  // fee type's own "amount owed" reflects its fair share -- the last
  // item absorbs whatever rounding remainder is left so the sum is exact.
  let allocatedDiscountD = ZERO
  const lineItemsData = feeStructures.map((f, idx) => {
    const full = round2(f.amount)
    const isLast = idx === feeStructures.length - 1
    let share = gt(subtotalD, 0) ? round2(mul(full, discountD).div(subtotalD)) : ZERO
    if (isLast) share = round2(sub(discountD, allocatedDiscountD))
    allocatedDiscountD = add(allocatedDiscountD, share)
    const amount = toNumber(nonNegative(round2(sub(full, share))))
    return {
      feeStructureId: f.id,
      feeName: f.name,
      amount,
      paidAmount: 0,
      balance: amount,
    }
  })

  const totalD = nonNegative(sub(subtotalD, discountD))

  // [PRODUCTION FIX] Auto-apply any unapplied credit from a prior
  // overpayment (see recordPayment()) -- oldest first, applied against
  // this new invoice's total before it's even created, so a family that
  // overpaid last term sees it reflected immediately rather than needing
  // a separate manual step.
  const availableCredits = consumeCredit
    ? await prisma.studentCredit.findMany({
        where: { studentId, amount: { gt: 0 } },
        orderBy: { createdAt: 'asc' },
      })
    : []
  const creditApplications: { id: string; amountUsed: number; remaining: number }[] = []
  let remainingToCoverD = totalD
  for (const credit of availableCredits) {
    if (lte(remainingToCoverD, 0)) break
    const available = round2(credit.amount)
    const used = min(available, remainingToCoverD)
    remainingToCoverD = sub(remainingToCoverD, used)
    creditApplications.push({ id: credit.id, amountUsed: toNumber(used), remaining: toNumber(sub(available, used)) })
  }
  const creditAppliedD = sum(creditApplications.map((c) => c.amountUsed))
  const creditApplied = toNumber(creditAppliedD)
  const totalAmount = toNumber(nonNegative(round2(sub(totalD, creditAppliedD))))

  return { feeStructures, subtotal, scholarship, discount, lineItemsData, totalAmount, creditApplications, creditApplied }
}

/** Shape of the invoice fields the search index needs — satisfied by generateInvoice()'s result. */
type InvoiceForSearchIndex = {
  id: string
  status: string
  academicYear: string
  term: number
  dueDate: Date
  balance: unknown
  createdAt: Date
  student: { firstName: string; lastName: string; registrationNo: string | null; class: { name: string } | null }
}

/** Builds the Algolia record for an invoice. Shared by generateInvoice() and the bulk generator. */
export function toAlgoliaInvoice(invoice: InvoiceForSearchIndex): algolia.AlgoliaInvoice {
  return {
    objectID:       invoice.id,
    studentName:    `${invoice.student.firstName} ${invoice.student.lastName}`,
    registrationNo: invoice.student.registrationNo,
    status:         invoice.status,
    academicYear:   invoice.academicYear,
    term:           invoice.term,
    className:      invoice.student.class?.name ?? null,
    dueDate:        invoice.dueDate.toISOString(),
    balance:        Number(invoice.balance),
    createdAt:      invoice.createdAt.toISOString(),
  }
}

export async function generateInvoice(
  data: GenerateInvoiceInput,
  actorUid: string,
  actorRole: string,
  chargeOptions?: Pick<InvoiceChargeOptions, 'applyScholarship' | 'consumeCredit'>,
  /**
   * Bulk callers set `deferSearchIndex` and index every created invoice in ONE
   * Algolia batch call afterwards (see bulkInvoiceService), instead of one
   * network round-trip per invoice. The invoice is still created identically;
   * only the search-index write moves to the caller.
   */
  options?: { deferSearchIndex?: boolean }
) {
  // SIS-1.4: only a student who is still with the school can be invoiced.
  const student = await prisma.student.findUnique({ where: { id: data.studentId }, select: { status: true } })
  if (!student) throw Object.assign(new Error('Student not found.'), { status: 404 })
  if (student.status !== 'ACTIVE' && student.status !== 'AWAITING_MANEB_RESULTS') {
    throw Object.assign(
      new Error(
        `This student is recorded as ${STUDENT_STATUS_LABELS[student.status].toLowerCase()}, so a new invoice cannot be raised.`,
      ),
      { status: 409 },
    )
  }

  // [P3-01] With finance.v2.receivables ON the invoice posts to the ledger as a receivable (invoiceAccrualService).
  if (await settingsService.isFinanceV2('receivables')) {
    // [P3-04] Open credit pays the new invoice inside the same transaction, as a claim on each credit (X-18).
    const created = await generateInvoiceV2(data, actorUid, actorRole, chargeOptions, {
      afterCreated: (chargeOptions?.consumeCredit ?? true)
        ? async (tx, inv) => {
            await applyCreditToInvoice(tx, { invoiceId: inv.id, appliedByUid: null, actorUid, actorRole })
          }
        : undefined,
    })
    if (!options?.deferSearchIndex) void algolia.indexInvoice(toAlgoliaInvoice(created))
    return created
  }

  const existing = await prisma.invoice.findUnique({
    where: { studentId_academicYear_term: { studentId: data.studentId, academicYear: data.academicYear, term: data.term } },
  })
  if (existing) throw new Error('Invoice already exists for this term')

  const {
    feeStructures, subtotal, scholarship, discount,
    lineItemsData, totalAmount, creditApplications, creditApplied,
  } = await computeInvoiceCharges(data.studentId, data.academicYear, data.feeStructureIds, {
    applyScholarship: chargeOptions?.applyScholarship,
    consumeCredit: chargeOptions?.consumeCredit,
    manualDiscount: data.manualDiscount,
  })

  const dueDate = new Date()
  dueDate.setDate(dueDate.getDate() + 30) // net-30, not user-configurable per invoice

  // [P2-07] The number comes from the counter inside this transaction: if anything below fails, it is given back.
  const invoice = await prisma.$transaction(async (tx) => {
    for (const c of creditApplications) {
      await tx.studentCredit.update({
        where: { id: c.id },
        data: { amount: c.remaining, lastAppliedAt: new Date() },
      })
    }
    // Taken late: every other invoice of the same year waits from here until this one is saved.
    const invoiceNumber = await nextInvoiceNumber(tx, data.academicYear)
    const created = await tx.invoice.create({
      data: {
        invoiceNumber,
        studentId: data.studentId,
        academicYear: data.academicYear,
        term: data.term,
        subtotal,
        discount,
        latePenalty: 0,
        totalAmount,
        paidAmount: 0,
        balance: totalAmount,
        status: totalAmount <= 0 ? 'PAID' : 'UNPAID',
        dueDate,
        scholarshipId: scholarship?.id ?? null,
        lineItems: { create: lineItemsData },
      },
      include: { lineItems: true, student: { select: { firstName: true, lastName: true, registrationNo: true, class: { select: { name: true } } } } },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.invoice_generated', entityType: 'Invoice', entityId: created.id, actorUid, actorRole,
      after: {
        invoiceNumber, studentId: data.studentId, academicYear: data.academicYear, term: data.term,
        subtotal, discount, totalAmount, scholarshipId: scholarship?.id ?? null, creditApplied,
        creditsLeft: creditApplications.map((c) => ({ creditId: c.id, remaining: c.remaining })),
        feeStructureIds: data.feeStructureIds,
      },
    })
    return created
    // Bulk generation and a busy fees desk queue on the counter, so allow for the wait.
  }, { maxWait: 10_000, timeout: 20_000 })

  logger.info({
    event: 'invoice.generated', invoiceId: invoice.id, studentId: data.studentId,
    totalAmount, feeTypes: feeStructures.map((f) => f.name), creditApplied, actorUid, actorRole,
  })
  // [ALGOLIA ROLLOUT — Tier 2 item 7, upgraded to high priority] New index.
  if (!options?.deferSearchIndex) void algolia.indexInvoice(toAlgoliaInvoice(invoice))
  return invoice
}

// [PRODUCTION FIX] Thrown when one or more allocations in a payment would
// exceed that specific line item's own remaining balance. The route layer
// catches this by name and returns it as a 409 with the overpayment
// breakdown, rather than a generic 500/400 -- the client shows a
// confirmation dialog ("this pays off Transport and leaves MWK X as
// credit -- continue?") and resubmits with confirmOverpayment: true once
// the person has actually seen and accepted that.
export class OverpaymentConfirmationRequiredError extends Error {
  constructor(public readonly overpayments: { lineItemId: string; feeName: string; excess: number }[]) {
    super('This payment exceeds the balance on one or more fees and will create a credit. Confirmation required.')
    this.name = 'OverpaymentConfirmationRequiredError'
  }
}

// [FIXED 2026-10-22] Thrown when a payment matches one already recorded on the
// same invoice -- see the duplicate guard in recordPayment(). The route maps it
// to a 409 with a plain message (no `overpayments`), which the client shows as
// an error instead of an overpayment prompt.
export class DuplicatePaymentError extends Error {
  constructor() {
    super(
      'This looks like a duplicate of a payment already recorded on this invoice (same amount, method and reference). Refresh the invoice to see its latest balance before recording it again.'
    )
    this.name = 'DuplicatePaymentError'
  }
}

// Same amount + method inside this window is treated as an accidental
// double-submit (double-click, retry after a slow response, a second tab).
const DUPLICATE_PAYMENT_WINDOW_MS = 2 * 60 * 1000

// [PRODUCTION FIX] Full rewrite. A payment previously applied as one
// undifferentiated amount against the whole invoice. It now allocates
// across specific fee-type line items (data.allocations), which is what
// makes "pay MWK 30,000 toward School Fee and MWK 5,000 toward Transport
// in the same transaction" possible, and what makes overpayment on one
// specific fee (rather than the invoice as a whole) detectable at all.
//
// Accounting rules enforced here, matching the actual request:
//   1. sum(allocations) must not exceed data.amount (the total actually
//      being paid in this transaction) -- you cannot allocate money you
//      are not paying. Any genuine unallocated remainder (amount minus
//      what was allocated to real line items) becomes a StudentCredit,
//      same as case 2 below, since it isn't tied to any specific fee.
//   2. If one allocation exceeds that line item's own remaining balance,
//      the excess does NOT create a negative balance or silently
//      overpay -- it becomes a StudentCredit against the student's
//      account, auto-applied to their next invoice (see
//      generateInvoice()). This requires confirmOverpayment: true on the
//      request; the first submission without it throws
//      OverpaymentConfirmationRequiredError so the client can warn and
//      get explicit confirmation first, exactly as requested.
//
// [P1-06] The payment, its allocations and credit, the invoice balances, the register row and the journal entry are
// ONE transaction (D-08; closes A1-F3): either the payment exists with its entry or neither does. With an
// idempotency key, sending the same request again returns the first answer and records nothing.
export async function recordPayment(
  data: RecordPaymentInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
) {
  // [FIXED 2026-10-22] The invoice (balances, existing payments) used to be read
  // OUTSIDE the transaction that wrote the payment. Two requests for the same
  // invoice -- a double-click, a retry, two cashiers -- could both read the
  // same balances, both pass validation and both be recorded. Everything now
  // happens inside one transaction that first takes a row lock on the invoice:
  // the second request waits, re-reads the committed state (including the
  // first payment) and is validated against that.
  const result = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${data.invoiceId} FOR UPDATE`

    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: data.invoiceId },
      include: { payments: true, lineItems: true },
    })

    // Duplicate guard. A bank / mobile-money transaction id (6+ chars with a
    // digit, e.g. NB783476292362) identifies ONE real-world payment, so the same
    // id + amount + method on this invoice is never legitimate. Without such a
    // reference, an identical payment inside the short window is an
    // accidental resubmit.
    const incomingRef = (data.reference ?? '').trim().toLowerCase()
    const isTransactionRef = incomingRef.length >= 6 && /\d/.test(incomingRef)
    const isDuplicate = invoice.payments.some((p) => {
      if (p.method !== data.method) return false
      if (!eq(round2(p.amount), round2(data.amount))) return false
      if (isTransactionRef && (p.reference ?? '').trim().toLowerCase() === incomingRef) return true
      return Date.now() - p.paidAt.getTime() < DUPLICATE_PAYMENT_WINDOW_MS
    })
    if (isDuplicate) throw new DuplicatePaymentError()

    const allocationTotalD = round2(sum(data.allocations.map((a) => a.amount)))
    const allocationTotal = toNumber(allocationTotalD)
    // [P1-01] Exact comparison. The old `> amount + 0.01` tolerance existed only to absorb float error.
    if (gt(allocationTotalD, round2(data.amount))) {
      throw new Error(
        `Allocated amount MWK ${allocationTotal.toLocaleString()} cannot exceed the total payment MWK ${data.amount.toLocaleString()}.`
      )
    }

    const lineItemsById = new Map(invoice.lineItems.map((li) => [li.id, li]))
    for (const a of data.allocations) {
      const li = lineItemsById.get(a.lineItemId)
      if (!li) throw new Error('One or more allocated fees do not belong to this invoice.')
      if (li.invoiceId !== invoice.id) throw new Error('One or more allocated fees do not belong to this invoice.')
    }

    // Detect per-line-item overpayment (allocation > that fee's own balance).
    const overpayments = data.allocations
      .map((a) => {
        const li = lineItemsById.get(a.lineItemId)!
        const excess = round2(sub(a.amount, li.balance))
        return gt(excess, 0) ? { lineItemId: a.lineItemId, feeName: li.feeName, excess: toNumber(excess) } : null
      })
      .filter((x): x is { lineItemId: string; feeName: string; excess: number } => x !== null)

    // The unallocated remainder (paid but not assigned to any fee) is also
    // effectively an overpayment against nothing in particular.
    const unallocatedRemainder = round2(sub(data.amount, allocationTotalD))
    if (gt(unallocatedRemainder, 0)) {
      overpayments.push({ lineItemId: '', feeName: 'Unallocated', excess: toNumber(unallocatedRemainder) })
    }

    // Nothing has been written yet, so throwing here rolls back nothing.
    if (overpayments.length > 0 && !data.confirmOverpayment) {
      throw new OverpaymentConfirmationRequiredError(overpayments)
    }

    const totalCreditToCreateD = sum(overpayments.map((o) => o.excess))
    const totalCreditToCreate = toNumber(totalCreditToCreateD)
    const appliedToInvoiceD = round2(sub(data.amount, totalCreditToCreateD))

    const p = await tx.payment.create({
      data: {
        invoiceId: data.invoiceId,
        amount: data.amount,
        method: data.method,
        reference: data.reference ?? null,
        notes: data.notes ?? null,
        recordedByUid: actorUid,
      },
    })

    // Apply each allocation to its line item, capped at that item's own
    // balance -- the capped portion is what actually reduces the
    // invoice's total balance; anything beyond the cap became credit above.
    for (const a of data.allocations) {
      const li = lineItemsById.get(a.lineItemId)!
      const appliedToLine = min(a.amount, li.balance)
      await tx.paymentAllocation.create({
        data: { paymentId: p.id, lineItemId: a.lineItemId, amount: a.amount },
      })
      await tx.invoiceLineItem.update({
        where: { id: a.lineItemId },
        data: {
          paidAmount: add(li.paidAmount, appliedToLine),
          balance: nonNegative(sub(li.balance, appliedToLine)),
        },
      })
    }

    if (totalCreditToCreate > 0) {
      await tx.studentCredit.create({
        data: {
          studentId: invoice.studentId,
          amount: totalCreditToCreate,
          originalAmount: totalCreditToCreate,
          sourcePaymentId: p.id,
          reason: `Overpayment on ${invoice.academicYear} Term ${invoice.term}: ${overpayments.map((o) => o.feeName).join(', ')}`,
        },
      })
    }

    const newPaid = add(invoice.paidAmount, appliedToInvoiceD)
    const newBalance = nonNegative(sub(invoice.totalAmount, newPaid))
    const newStatus = lte(newBalance, 0) ? 'PAID' : gt(newPaid, 0) ? 'PARTIAL' : 'UNPAID'
    const inv = await tx.invoice.update({
      where: { id: data.invoiceId },
      data: { paidAmount: newPaid, balance: newBalance, status: newStatus },
    })
    // [R9, moved inside the transaction by P1-06] The money event: register row, journal entry, balances. A posting
    // failure now cancels the whole payment instead of leaving a payment the ledger never saw.
    const student = await tx.student.findUnique({
      where: { id: invoice.studentId },
      select: { firstName: true, lastName: true },
    })
    const accounts = createMappingResolver(tx)
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'STUDENT_PAYMENT',
        sourceType: 'PAYMENT',
        sourceId: p.id,
        eventKey: 'RECEIPT',
        direction: 'IN',
        amount: data.amount,
        occurredAt: p.paidAt,
        actorUid,
        actorRole,
        partyType: 'STUDENT',
        partyId: invoice.studentId,
        idempotency: opts.idempotency,
      },
      accountingService.paymentPostingPlan({
        invoiceId: data.invoiceId,
        studentName: student ? `${student.firstName} ${student.lastName}` : invoice.studentId,
        amount: data.amount,
        paymentRef: p.reference ?? p.id,
      }, {
        // [P2-02] Where the money goes comes from the posting map (1000 and 4000 until the map is changed).
        cash: await accounts.code('ASSET.LEGACY_CASH'),
        revenue: await accounts.code('REVENUE.FEE.TUITION'),
      }),
    )
    // [P1-11] Saved with the payment, or neither is.
    await auditService.recordFinancial(tx, {
      action: 'finance.payment_recorded', entityType: 'Payment', entityId: p.id, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: {
        invoiceId: invoice.id, paidAmount: invoice.paidAmount, balance: invoice.balance, status: invoice.status,
      },
      after: {
        invoiceId: invoice.id, studentId: invoice.studentId, amount: data.amount, method: data.method,
        reference: p.reference, paidAmount: newPaid, balance: newBalance, status: newStatus,
        creditCreated: totalCreditToCreate, allocations: data.allocations,
      },
    })
    return { payment: p, invoice: inv }
  })

  // A repeat of a request that already succeeded: answer as the first time, with no second receipt or log.
  if (opts.idempotency?.replayed) return result
  const { payment, invoice: updatedInvoice } = result

  // Receipt generation must never roll back a committed payment — a failure is
  // logged and the receipt is regenerated on demand the first time someone
  // asks to preview it (see ensurePaymentReceipt / GET /payments/:id/receipt).
  let receiptKey: string | undefined
  try {
    receiptKey = (await ensurePaymentReceipt(payment.id)) ?? undefined
  } catch (err) {
    logger.error({ event: 'receipt.generation_failed', paymentId: payment.id, err })
  }

  logger.info({ event: 'payment.recorded', paymentId: payment.id, invoiceId: data.invoiceId, amount: data.amount, method: data.method, actorUid, actorRole })
  void algolia.updateInvoice({
    objectID: updatedInvoice.id,
    status:   updatedInvoice.status,
    balance:  Number(updatedInvoice.balance),
  })
  return { payment: { ...payment, receiptKey }, invoice: updatedInvoice }
}

/**
 * Returns the payment's receipt file id, generating (and persisting) the PDF if
 * it doesn't exist yet. Idempotent: an existing receiptKey is returned as-is.
 *
 * Why this exists: receipts are rendered by headless Chromium right after the
 * payment commits, inside a try/catch that deliberately never fails the
 * payment. When that render failed (cold-start timeout, Chromium unavailable),
 * Payment.receiptKey stayed null and GET /payments/:id/receipt answered
 * "Receipt not yet generated" FOREVER — the student and finance staff could
 * never preview it. Calling this from the route self-heals those rows.
 *
 * Returns null only when the payment's student can no longer be resolved.
 */
export async function ensurePaymentReceipt(paymentId: string): Promise<string | null> {
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: {
      invoice: { select: { id: true, studentId: true, academicYear: true, term: true } },
    },
  })
  if (payment.receiptKey) return payment.receiptKey

  const student = await prisma.student.findUnique({
    where: { id: payment.invoice.studentId },
    select: { firstName: true, lastName: true, registrationNo: true },
  })
  if (!student) return null

  const [branding, receiptPrefix] = await Promise.all([
    getSchoolBranding(),
    settingsService.get(SETTING_KEYS.RECEIPT_PREFIX),
  ])
  const receiptKey = await generateReceipt(
    payment.id,
    payment.invoice,
    {
      amount: Number(payment.amount),
      method: String(payment.method),
      reference: payment.reference ?? null,
      recordedAt: payment.paidAt,    // Prisma field is paidAt, not recordedAt
    },
    student,
    {
      schoolName: branding.schoolName,
      schoolAddress: branding.schoolAddress,
      schoolPhone: branding.schoolPhone,
      schoolEmail: branding.schoolEmail,
    },
    receiptPrefix,
  )
  await prisma.payment.update({ where: { id: payment.id }, data: { receiptKey } })
  return receiptKey
}

// R19: the late-payment penalty rate is an admin-configurable percentage
// exposed in FinanceSettings.tsx and persisted as the `late_payment_penalty_pct`
// SystemSettings row by the /settings/finance route (a raw, string-keyed
// setting outside the typed SETTING_KEYS map). Reading it here — instead of a
// hardcoded 0.05 — makes the admin control actually take effect. Value is a
// percentage (e.g. 5 => 5%); we convert to a fraction. Falls back to 5% to
// match the FinanceSettings default when the row is absent or invalid.
const LATE_PENALTY_PCT_SETTING_KEY = 'late_payment_penalty_pct'
const DEFAULT_LATE_PENALTY_RATE = 0.05

async function resolveLatePenaltyRate(): Promise<number> {
  const row = await prisma.systemSettings.findUnique({
    where: { key: LATE_PENALTY_PCT_SETTING_KEY },
  })
  if (!row) return DEFAULT_LATE_PENALTY_RATE
  const pct = Number(row.value)
  if (!Number.isFinite(pct) || pct < 0) return DEFAULT_LATE_PENALTY_RATE
  return pct / 100
}

/** Who the late-penalty run acts as. */
export const LATE_PENALTY_ACTOR = 'system:late-penalties'

/**
 * Add the late-payment penalty, once, to every unpaid or part-paid invoice past its due date.
 *
 * [P1-08] (A1-F13, A3-F18; plan Part 4 §2.4) Each invoice is its own transaction: the row is locked, claimed on
 * "no penalty yet, still owing, still unpaid", and the penalty is worked out from the balance as it is under that
 * lock. Two runs at once, or a payment arriving during a run, cannot add a second penalty or a penalty on money
 * already paid. Nothing is posted to the ledger (Phase 3 posts penalties).
 *
 * @returns how many invoices were penalised by this call.
 */
export async function applyLatePenalties(penaltyRate?: number): Promise<number> {
  const rate = penaltyRate ?? (await resolveLatePenaltyRate())
  // [P3-05] With finance.v2.receivables ON the penalty is claimed, posted (PR-08) and OVERDUE is derived, not stored.
  if (await settingsService.isFinanceV2('receivables')) return applyLatePenaltiesV2(rate)
  const now = new Date()
  const stillLate = {
    status: { in: ['UNPAID', 'PARTIAL'] as ('UNPAID' | 'PARTIAL')[] },
    dueDate: { lt: now },
    latePenalty: { equals: 0 },
    balance: { gt: 0 },
  }
  const candidates = await prisma.invoice.findMany({ where: stillLate, select: { id: true }, orderBy: { id: 'asc' } })

  let applied = 0
  const failures: unknown[] = []
  for (const { id } of candidates) {
    try {
      const updated = await runFinancialTransaction({ actorUid: LATE_PENALTY_ACTOR }, async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${id} FOR UPDATE`
        const invoice = await tx.invoice.findFirst({ where: { id, ...stillLate } })
        if (!invoice) return null
        // [P1-01] Rounded to the cent. It was an unrounded float, stored through three separate columns.
        const penalty = round2(mul(invoice.balance, rate))
        if (lte(penalty, 0)) return null
        const claim = await tx.invoice.updateMany({
          where: { id, ...stillLate },
          data: {
            latePenalty: { increment: penalty }, totalAmount: { increment: penalty },
            balance: { increment: penalty }, status: 'OVERDUE',
          },
        })
        if (claim.count !== 1) return null
        // [FIX] The penalty is a charge like any fee line, so it gets its own InvoiceLineItem, written with the
        // invoice update: sum(lineItems.amount) === invoice.totalAmount stays true.
        await tx.invoiceLineItem.create({
          data: {
            invoiceId: id,
            feeStructureId: null,
            feeName: 'Late Payment Penalty',
            amount: penalty,
            paidAmount: 0,
            balance: penalty,
          },
        })
        await auditService.recordFinancial(tx, {
          action: 'finance.late_penalty_applied', entityType: 'Invoice', entityId: id,
          actorUid: LATE_PENALTY_ACTOR, actorRole: 'system',
          before: { totalAmount: invoice.totalAmount, balance: invoice.balance, status: invoice.status },
          after: { penalty, rate, status: 'OVERDUE' },
        })
        return tx.invoice.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, balance: true } })
      })
      if (!updated) continue
      applied += 1
      void algolia.updateInvoice({ objectID: updated.id, status: updated.status, balance: Number(updated.balance) })
    } catch (err) {
      // One invoice that cannot be updated does not stop the others; the run still reports failure at the end.
      failures.push(err)
      logger.error({ event: 'late_penalties.invoice_failed', invoiceId: id, err })
    }
  }
  logger.info({ event: 'late_penalties.applied', count: applied, candidates: candidates.length, rate })
  if (failures.length > 0) {
    throw new Error(
      `Late penalties: ${failures.length} of ${candidates.length} invoices could not be updated (${applied} were).`,
      { cause: failures[0] },
    )
  }
  return applied
}

// [REPAIR] One-time-per-invoice backfill for invoices that already accrued
// a late penalty before the fix above existed (applyLatePenalties() used to
// bump invoice.totalAmount/balance with no matching InvoiceLineItem, so
// sum(lineItems.amount) permanently under-counted totalAmount by exactly
// the penalty). Safe to call any number of times: it only ever adds the
// missing line once per invoice (guarded by feeName below) and only when a
// real gap exists, so a clean invoice is always a no-op.
export async function repairMissingLatePenaltyLineItems(): Promise<{ checked: number; repaired: number }> {
  const candidates = await prisma.invoice.findMany({
    where: { latePenalty: { gt: 0 } },
    include: { lineItems: true },
  })
  let repaired = 0
  for (const inv of candidates) {
    const lineTotal = sum(inv.lineItems.map((li) => li.amount))
    const gap = sub(inv.totalAmount, lineTotal)
    const alreadyRepaired = inv.lineItems.some((li) => li.feeName === 'Late Payment Penalty')
    if (gt(gap, 1) && !alreadyRepaired) {
      await prisma.$transaction(async (tx) => {
        const line = await tx.invoiceLineItem.create({
          data: {
            invoiceId: inv.id,
            feeStructureId: null,
            feeName: 'Late Payment Penalty',
            amount: gap,
            paidAmount: 0,
            balance: gap,
          },
        })
        await auditService.recordFinancial(tx, {
          action: 'finance.late_penalty_line_repaired', entityType: 'Invoice', entityId: inv.id,
          actorUid: 'system:late-penalty-repair', actorRole: 'system',
          after: { lineItemId: line.id, amount: gap },
        })
      })
      repaired++
    }
  }
  if (repaired > 0) logger.info({ event: 'late_penalties.repaired', checked: candidates.length, repaired })
  return { checked: candidates.length, repaired }
}

// [ALGOLIA ROLLOUT — Tier 2 item 7] Bulk seed — same pattern as the other
// entities. Loops in batches rather than one findMany, since invoices can
// run into the thousands over a few years of history and the old route's
// own `take: 100` cap is exactly the bug this item exists to fix — the
// seed path must not silently repeat it.
export async function seedAllInvoicesToAlgolia(): Promise<algolia.BulkIndexResult> {
  const BATCH_SIZE = 500
  let cursor: string | undefined
  let totalIndexed = 0
  for (;;) {
    const invoices = await prisma.invoice.findMany({
      take: BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      include: { student: { select: { firstName: true, lastName: true, registrationNo: true, class: { select: { name: true } } } } },
    })
    if (invoices.length === 0) break
    const result = await algolia.bulkIndexInvoices(invoices.map((inv) => ({
      objectID:       inv.id,
      studentName:    `${inv.student.firstName} ${inv.student.lastName}`,
      registrationNo: inv.student.registrationNo,
      status:         inv.status,
      academicYear:   inv.academicYear,
      term:           inv.term,
      className:      inv.student.class?.name ?? null,
      dueDate:        inv.dueDate.toISOString(),
      balance:        Number(inv.balance),
      createdAt:      inv.createdAt.toISOString(),
    })))
    if (!result.configured) return result
    if (result.error) return result
    totalIndexed += result.indexed
    cursor = invoices[invoices.length - 1]!.id
    if (invoices.length < BATCH_SIZE) break
  }
  return { indexed: totalIndexed, configured: true }
}

export async function getFinanceSummary(academicYear: string, term: number) {
  const invoices = await prisma.invoice.findMany({
    where: { academicYear, term },
    select: { totalAmount: true, paidAmount: true, balance: true },
  })
  // Same maths as the reports overview (financeLogic.summariseInvoices), so the
  // dashboard gauge and the report show the identical figure.
  const s = summariseInvoices(
    invoices.map((i) => ({ totalAmount: Number(i.totalAmount), paidAmount: Number(i.paidAmount), balance: Number(i.balance) })),
  )
  // [P8-02, D-26] With finance.v2.reports ON the school's spending for the term is what the ledger holds for the term's days,
  // payroll included, so the dashboard agrees with the income statement. OFF, or with no usable term dates: approved expenses.
  let totalExpenses: number | null = null
  if (await settingsService.isFinanceV2('reports')) {
    const [{ loadTermWindow }, { incomeStatement }] = await Promise.all([
      import('@/server/services/registerReportingService'),
      import('@/server/services/ledgerStatementService'),
    ])
    const window = await loadTermWindow(academicYear, term)
    if (window) totalExpenses = Number((await incomeStatement(window)).totalExpenses)
  }
  if (totalExpenses === null) {
    const expenses = await prisma.expense.aggregate({
      where: { academicYear, term, status: 'APPROVED' },
      _sum: { amount: true },
    })
    totalExpenses = Number(expenses._sum.amount ?? 0)
  }
  return {
    totalCollected: s.collected,
    totalOutstanding: s.outstanding,
    totalExpenses,
    collectionTarget: s.billed,
    // null — not 0 — when nothing has been billed for the term.
    collectionPercent: s.collectionRate,
  }
}
// ─── ADD LINE TO EXISTING INVOICE ────────────────────────
// [NEW] Append one more fee type to an EXISTING invoice -- the Invoice
// Entry screen's "+ Add a line" affordance for a student who already has
// an invoice this term (e.g. joining Transport partway through). Added at
// the fee's full standard rate: the original invoice's scholarship/manual
// discount was computed once, at generation time, over the line items
// that existed then (see generateInvoice()) -- it is not retroactively
// redistributed onto a line added afterward. A discount on this specific
// addition would need its own adjustment, which is out of scope here,
// exactly as GenerateInvoiceSchema documents for manualDiscount.
export async function addInvoiceLineItem(
  data: AddInvoiceLineItemInput,
  actorUid: string,
  actorRole: string
) {
  // [P3-05] With finance.v2.receivables ON the added fee is locked, incremented and posted (invoiceAdjustmentService).
  if (await settingsService.isFinanceV2('receivables')) {
    return addInvoiceLineV2(data, actorUid, actorRole)
  }
  const invoice = await prisma.invoice.findUniqueOrThrow({
    where: { id: data.invoiceId },
    include: { lineItems: true },
  })

  if (invoice.lineItems.some((li) => li.feeStructureId === data.feeStructureId)) {
    throw new Error('This fee type is already on this invoice.')
  }

  const feeStructure = await prisma.feeStructure.findUnique({ where: { id: data.feeStructureId } })
  if (!feeStructure || !feeStructure.isActive) {
    throw new Error('This fee type could not be found or is no longer active.')
  }

  const amount = round2(feeStructure.amount)

  const updated = await prisma.$transaction(async (tx) => {
    await tx.invoiceLineItem.create({
      data: {
        invoiceId: invoice.id,
        feeStructureId: feeStructure.id,
        feeName: feeStructure.name,
        amount,
        paidAmount: 0,
        balance: amount,
      },
    })
    const newSubtotal = round2(add(invoice.subtotal, amount))
    const newTotal = round2(add(invoice.totalAmount, amount))
    const newBalance = round2(add(invoice.balance, amount))
    const newStatus = lte(newBalance, 0) ? 'PAID' : gt(invoice.paidAmount, 0) ? 'PARTIAL' : 'UNPAID'
    const saved = await tx.invoice.update({
      where: { id: invoice.id },
      data: { subtotal: newSubtotal, totalAmount: newTotal, balance: newBalance, status: newStatus },
      include: { lineItems: true },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.invoice_edited', entityType: 'Invoice', entityId: invoice.id, actorUid, actorRole,
      before: {
        subtotal: invoice.subtotal, totalAmount: invoice.totalAmount, balance: invoice.balance, status: invoice.status,
      },
      after: {
        addedFeeStructureId: feeStructure.id, addedAmount: amount,
        subtotal: newSubtotal, totalAmount: newTotal, balance: newBalance, status: newStatus,
      },
    })
    return saved
  })

  logger.info({
    event: 'invoice.line_item_added', invoiceId: invoice.id,
    feeStructureId: feeStructure.id, amount, actorUid, actorRole,
  })
  return updated
}

// ─── ELIGIBLE FEE STRUCTURES FOR A STUDENT ───────────────
// [NEW] Single source of truth for "which fee types apply to this student
// right now": every active, mandatory FeeStructure matching their class
// and this term (applies automatically -- no commitment row needed), plus
// any OPTIONAL fee type they have an active COMMITTED StudentFeeCommitment
// for this academic year. Replaces two independent, near-identical
// where-clauses that used to live separately in GET
// /finances/fee-structures (studentId branch) and bulkInvoiceService.ts --
// both now call this instead. The `options` flags map directly onto the
// Bulk Invoice Generator's "Include Mandatory Core Levies" / "Include
// Enrolled Optional Services" checkboxes.
export async function getEligibleFeeStructuresForStudent(
  studentId: string,
  academicYear: string,
  term: number,
  options?: { includeMandatory?: boolean; includeOptionalCommitted?: boolean }
) {
  const includeMandatory = options?.includeMandatory ?? true
  const includeOptionalCommitted = options?.includeOptionalCommitted ?? true

  const student = await prisma.student.findUnique({
    where: { id: studentId },
    select: { classId: true },
  })

  const results: Awaited<ReturnType<typeof prisma.feeStructure.findMany>> = []
  const seen = new Set<string>()

  if (includeMandatory) {
    const where: Prisma.FeeStructureWhereInput = {
      academicYear,
      isActive: true,
      mandatory: true,
      OR: [{ classId: null }, ...(student?.classId ? [{ classId: student.classId }] : [])],
      AND: [{ OR: [{ term: null }, { term }] }],
    }
    const mandatoryFees = await prisma.feeStructure.findMany({ where, orderBy: { name: 'asc' } })
    for (const f of mandatoryFees) {
      results.push(f)
      seen.add(f.id)
    }
  }

  if (includeOptionalCommitted) {
    const commitments = await prisma.studentFeeCommitment.findMany({
      where: { studentId, academicYear, status: 'COMMITTED' },
      include: { feeStructure: true },
    })
    for (const c of commitments) {
      const f = c.feeStructure
      if (!seen.has(f.id) && f.isActive && f.academicYear === academicYear) {
        results.push(f)
        seen.add(f.id)
      }
    }
  }

  return results
}

// ─── STUDENT FEE COMMITMENTS (enrolled add-ons) ──────────
// [NEW] The Finance Fee Structure workstation's "Enrolled Add-ons" list
// and "Edit Add-on Commitments" action -- see StudentFeeCommitment in
// schema.prisma.
export async function listStudentFeeCommitments(studentId: string, academicYear: string) {
  return prisma.studentFeeCommitment.findMany({
    where: { studentId, academicYear },
    include: {
      feeStructure: {
        select: { id: true, name: true, code: true, category: true, amount: true, mandatory: true, schedule: true },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
}

export async function upsertStudentFeeCommitment(
  data: CreateStudentFeeCommitmentInput,
  actorUid: string
) {
  const feeStructure = await prisma.feeStructure.findUnique({ where: { id: data.feeStructureId } })
  if (!feeStructure) throw new Error('Fee type not found.')
  if (feeStructure.mandatory) {
    throw new Error('Mandatory fees apply automatically and cannot be committed to individually.')
  }
  if (!feeStructure.isActive) {
    throw new Error('This fee type has been archived and can no longer be committed to.')
  }

  // Reactivate an existing (possibly WAIVED) row for this exact triple
  // instead of creating a duplicate -- see @@unique([studentId,
  // feeStructureId, academicYear]) on StudentFeeCommitment.
  const existing = await prisma.studentFeeCommitment.findUnique({
    where: {
      studentId_feeStructureId_academicYear: {
        studentId: data.studentId,
        feeStructureId: data.feeStructureId,
        academicYear: data.academicYear,
      },
    },
  })

  const commitment = await prisma.$transaction(async (tx) => {
    const saved = existing
      ? await tx.studentFeeCommitment.update({
          where: { id: existing.id },
          data: { status: 'COMMITTED', notes: data.notes ?? existing.notes },
        })
      : await tx.studentFeeCommitment.create({
          data: {
            studentId: data.studentId,
            feeStructureId: data.feeStructureId,
            academicYear: data.academicYear,
            notes: data.notes ?? null,
            createdByUid: actorUid,
          },
        })
    await auditService.recordFinancial(tx, {
      action: 'finance.fee_commitment_saved', entityType: 'StudentFeeCommitment', entityId: saved.id, actorUid,
      before: existing ? { status: existing.status } : undefined,
      after: {
        studentId: data.studentId, feeStructureId: data.feeStructureId, academicYear: data.academicYear,
        status: 'COMMITTED',
      },
    })
    return saved
  })

  logger.info({
    event: 'studentFeeCommitment.upserted', studentId: data.studentId,
    feeStructureId: data.feeStructureId, academicYear: data.academicYear, actorUid,
  })
  return commitment
}

export async function updateStudentFeeCommitmentStatus(
  id: string,
  data: UpdateStudentFeeCommitmentInput,
  actorUid: string,
) {
  const commitment = await prisma.$transaction(async (tx) => {
    const before = await tx.studentFeeCommitment.findUnique({ where: { id }, select: { status: true } })
    const saved = await tx.studentFeeCommitment.update({
      where: { id },
      data: { status: data.status, ...(data.notes !== undefined ? { notes: data.notes } : {}) },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.fee_commitment_status_changed', entityType: 'StudentFeeCommitment', entityId: id, actorUid,
      before: before ?? undefined,
      after: { status: data.status },
    })
    return saved
  })
  logger.info({ event: 'studentFeeCommitment.statusChanged', id, status: data.status, actorUid })
  return commitment
}

// ─── INVOICE ENTRY "WHO TO BILL" LIST ────────────────────────────────────────
//
// One row per ACTIVE student (the same set the student search on that screen
// offers), summarising what they owe across ALL terms and years -- arrears
// carried from an earlier term are exactly the "overdue for a very long time"
// cases the list must put first, and a query scoped to the term on screen would
// hide them.
//
// "Overdue" = an invoice that still has a balance and whose due date has
// passed. It is read from the due date, not from Invoice.status: the OVERDUE
// status is only set when the late-penalty job runs, so an invoice a month past
// due can still say UNPAID or PARTIAL. This is the same definition the
// receivables aging report uses (analytics/financeAging.ts), so the two screens
// can never disagree about who is overdue. Days are counted from the OLDEST
// unpaid overdue invoice, because that is how long the family has really been
// behind.
//
// Credits (StudentCredit) are deliberately not netted off: they are applied to
// the next invoice at generation time, and the balances here are the invoice
// balances the cashier will actually see after selecting the student.
export async function listStudentBillingStanding(
  academicYear: string,
  term: number,
  asOf: Date = new Date(),
): Promise<ApiStudentBillingStandingResponse> {
  const [students, owing, billed] = await Promise.all([
    prisma.student.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        registrationNo: true,
        firstName: true,
        lastName: true,
        class: { select: { name: true, form: true, stream: true } },
      },
    }),
    prisma.invoice.findMany({
      where: { balance: { gt: 0 }, student: { status: 'ACTIVE' } },
      select: { studentId: true, balance: true, dueDate: true },
    }),
    prisma.invoice.findMany({
      where: { academicYear, term, student: { status: 'ACTIVE' } },
      select: { studentId: true },
    }),
  ])

  interface Owed {
    total: number
    overdue: number
    count: number
    oldestDue: Date
    latestDue: Date
    daysOverdue: number
  }
  const owedByStudent = new Map<string, Owed>()
  for (const inv of owing) {
    const balance = Number(inv.balance)
    if (!(balance > 0)) continue
    const days = daysBetween(inv.dueDate, asOf)
    const cur = owedByStudent.get(inv.studentId)
    if (!cur) {
      owedByStudent.set(inv.studentId, {
        total: balance,
        overdue: days > 0 ? balance : 0,
        count: 1,
        oldestDue: inv.dueDate,
        latestDue: inv.dueDate,
        daysOverdue: Math.max(0, days),
      })
      continue
    }
    cur.total += balance
    if (days > 0) cur.overdue += balance
    cur.count += 1
    if (inv.dueDate < cur.oldestDue) cur.oldestDue = inv.dueDate
    if (inv.dueDate > cur.latestDue) cur.latestDue = inv.dueDate
    if (days > cur.daysOverdue) cur.daysOverdue = days
  }

  const billedIds = new Set(billed.map((b) => b.studentId))
  const money = (n: number) => toNumber(round2(n))

  return {
    asOf: asOf.toISOString(),
    academicYear,
    term,
    students: students.map((st) => {
      const owed = owedByStudent.get(st.id)
      return {
        studentId: st.id,
        registrationNo: st.registrationNo,
        firstName: st.firstName,
        lastName: st.lastName,
        className: st.class?.name ?? null,
        classForm: st.class?.form ?? null,
        classStream: st.class?.stream ?? null,
        totalOwed: owed ? money(owed.total) : 0,
        overdueAmount: owed ? money(owed.overdue) : 0,
        owingInvoices: owed?.count ?? 0,
        daysOverdue: owed?.daysOverdue ?? 0,
        oldestDueDate: owed ? owed.oldestDue.toISOString() : null,
        latestDueDate: owed ? owed.latestDue.toISOString() : null,
        billedThisTerm: billedIds.has(st.id),
      }
    }),
  }
}
