/**
 * apps/web/src/server/services/libraryFinePaymentService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-02 (D-07, A1-F10; spec Part 4 §9.3; PR-24; SoD-02, SoD-07; UQ-29).
 * [PURPOSE]: Finance takes a library fine at the counter, students and staff alike, into a named financial account.
 *   receiveFinePayment()       claim the fine, write the LFP payment, post Dr account / Cr receivable, audit.
 *   requestPaymentReversal()   Finance asks for a payment to be undone, with a reason.
 *   approvePaymentReversal()   High Rank (never the person who took it or who asked) reverses the booking once.
 *   rejectPaymentReversal()    High Rank turns the request down; Finance may ask again.
 *   getPaymentReceipt()        the data of the LFP receipt, read from the stored rows.
 *
 * [WHY A NEW FILE]: receiptService.ts belongs to the receivables chat (P3, the RCT fee receipt) and libraryWorkflowService
 *   already holds the assessment and waiver work. The LFP receipt is built from the payment row on request, so nothing
 *   is stored or generated after commit that could go stale.
 *
 * Every money step runs in runFinancialTransaction. Lock order: idempotency key, the fine row (FOR UPDATE), the payment
 * row, the counter row, the ledger accounts (inside the journal), and the audit chain last.
 */
import 'server-only'
import type { LibraryFine, LibraryFinePayment, PaymentMethod, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { assertNotSelfReview, assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as settingsService from '@/server/services/settingsService'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import * as auditService from '@/server/services/auditService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { daysBefore } from '@/lib/businessDay'
import { BACKDATE_OVERRIDE_ROLES } from '@/server/services/paymentV2Service' // [I-417]
import { createMappingResolver } from '@/server/services/accountMappingService'
import { restateReversedReceipt } from '@/server/services/accrualRestatement'
import { standingCutover } from '@/server/services/cutoverState'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { assertChequeAccount, chequeNeedsClearing } from '@/server/lib/chequeClearing' // [P7-01]
import { add, eq, gt, lte, round2, sub, toNumber, ZERO, money } from '@/lib/money'
import { schoolDayOf } from '@shared/utils/assignment'
import { SETTING_KEYS } from '@shared/types/settings'
import { OPEN_FINE_STATUSES, fineOutstanding } from '@shared/schemas/finance'

export const PAYMENT_NUMBER_KEY = 'LFP'

/** The uses of an account that may take a library fine: its own, or the general receipt use. */
const RECEIVING_USES = ['RECEIVE_FINES', 'RECEIVE_STUDENT_PAYMENTS'] as const

// ─────────────────────────────────────────────────────────────────────────────
// REFERENCES (UQ-29; spec Part 3 §6.3)
// ─────────────────────────────────────────────────────────────────────────────

/** Trim, upper-case and strip separators, so "ab-12 / 3" and "AB123" are the same reference. */
export function normaliseReference(reference: string): string {
  return reference.trim().toUpperCase().replace(/[\s\-_/.]+/g, '')
}

/**
 * Who a reference is unique among: a mobile-money transaction id per provider, a bank slip, cheque number or card
 * approval code per financial account.
 */
export function referenceNamespace(method: PaymentMethod, financialAccountId: string): string {
  return method === 'AIRTEL_MONEY' || method === 'TNM_MPAMBA' ? method : `${method}:${financialAccountId}`
}

// ─────────────────────────────────────────────────────────────────────────────
// SMALL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** The party the register names for a fine's money. */
function party(fine: { studentId?: string | null; staffId?: string | null }) {
  if (fine.studentId) return { partyType: 'STUDENT' as const, partyId: fine.studentId }
  if (fine.staffId) return { partyType: 'STAFF' as const, partyId: fine.staffId }
  return {}
}

async function lockFine(tx: FinancialTx, fineId: string): Promise<LibraryFine> {
  await tx.$queryRaw`SELECT "id" FROM "library_fines" WHERE "id" = ${fineId} FOR UPDATE`
  const fine = await tx.libraryFine.findUnique({ where: { id: fineId } })
  if (!fine) throw new FinancialError('NOT_FOUND', 404, 'Library fine not found.')
  return fine
}

const conflict = (message: string, details?: unknown) => new FinancialError('STATE_CONFLICT', 409, message, details)
const invalid = (message: string) => new FinancialError('VALIDATION_ERROR', 422, message)

/** "2027-03-09" is that school day at noon; anything else must be an ISO instant. Never in the future. */
function businessDate(paidAt: string | undefined, now: Date): Date {
  if (!paidAt) return now
  const date = /^\d{4}-\d{2}-\d{2}$/.test(paidAt) ? new Date(`${paidAt}T12:00:00+02:00`) : new Date(paidAt)
  if (Number.isNaN(date.getTime())) throw invalid('The payment date is not a valid date.')
  const day = schoolDayOf(date)
  if (day > schoolDayOf(now)) throw invalid('The payment date cannot be in the future.')
  return day === schoolDayOf(now) ? now : date
}

// ─────────────────────────────────────────────────────────────────────────────
// RECEIVING A PAYMENT
// ─────────────────────────────────────────────────────────────────────────────

export interface ReceiveFinePaymentInput {
  fineId: string
  /** Left out: the whole outstanding amount. */
  amount?: number
  method: PaymentMethod
  financialAccountId: string
  /** Required unless the method is CASH. */
  reference?: string | null
  /** A school day (YYYY-MM-DD) or an instant. Left out: now. */
  paidAt?: string
  evidenceKey?: string | null
}

export async function receiveFinePayment(
  input: ReceiveFinePaymentInput,
  actorUid: string,
  actorRole: string,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<{ payment: LibraryFinePayment; fine: LibraryFine }> {
  // What can be refused without looking at the database.
  if (input.method === 'MOBILE_MONEY') {
    throw invalid('Choose Airtel Money or TNM Mpamba. "Mobile money" is no longer accepted for a new payment.')
  }
  const reference = input.reference?.trim() || null
  if (input.method !== 'CASH' && !reference) {
    throw new FinancialError('EVIDENCE_REQUIRED', 422, 'Enter the bank slip, cheque number or transaction reference of this payment.')
  }
  const normalised = reference ? normaliseReference(reference) : null
  if (reference && !normalised) throw new FinancialError('EVIDENCE_REQUIRED', 422, 'The reference has no letters or digits in it.')
  let requested: ReturnType<typeof money> | undefined
  if (input.amount !== undefined) {
    requested = money(input.amount)
    if (!gt(requested, ZERO) || !eq(round2(requested), requested)) {
      throw invalid('The amount must be more than zero, with at most two decimals.')
    }
  }
  const now = new Date()
  const paidAt = businessDate(input.paidAt, now)
  // [I-417] The same back-dating limit as a fee payment.
  const maxBackdateDays = await settingsService.get(SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS)
  if (daysBefore(schoolDayOf(now), schoolDayOf(paidAt)) > maxBackdateDays && !BACKDATE_OVERRIDE_ROLES.includes(actorRole)) {
    throw new FinancialError(
      'FORBIDDEN', 403,
      `A payment can be dated at most ${maxBackdateDays} days back. A High Rank approver must record an older one.`,
    )
  }
  const allowPartial = (await settingsService.get(SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL)) === true
  const chequeClearing = await chequeNeedsClearing(input.method) // [P7-01]

  const result = await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const current = await lockFine(tx, input.fineId)

    // SoD-07: nobody takes the money for their own fine. Always on: this workflow only exists with finance.v2.fines.
    assertSegregation('SoD-07', await resolvePerson(tx, actorUid), { staffId: current.staffId },
      'You cannot receive payment of your own fine. Ask another authorised user.')

    // A part-paid fine stays payable even if part payments were switched off since: then the exact remainder.
    if (current.status !== 'PENDING' && current.status !== 'PARTIALLY_PAID') {
      throw conflict(
        current.status === 'PAID' ? 'This fine has already been paid.' : `This fine is already ${current.status.toLowerCase()}.`,
        { status: current.status },
      )
    }
    const outstanding = sub(current.amount, current.amountPaid)
    if (!gt(outstanding, ZERO)) throw conflict('This fine has nothing left to pay.', { status: current.status })
    const amount = requested ?? outstanding
    if (!lte(amount, outstanding)) {
      throw invalid(`The amount is more than the ${toNumber(outstanding).toFixed(2)} still owed on this fine.`)
    }
    if (!allowPartial && !eq(amount, outstanding)) {
      throw invalid(`Part payments are switched off. The fine is paid in full: ${toNumber(outstanding).toFixed(2)}.`)
    }

    const account = await tx.financialAccount.findUnique({
      where: { id: input.financialAccountId },
      select: {
        id: true, accountCode: true, displayName: true, status: true, currency: true,
        allowedUses: true, supportedMethods: true, category: true, ledgerAccount: { select: { code: true } },
      },
    })
    if (!account) throw new FinancialError('NOT_FOUND', 404, 'The receiving account was not found.')
    if (account.status !== 'ACTIVE') {
      throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not active, so it cannot take a payment. Choose another account.`)
    }
    if (!account.allowedUses.some((use: string) => (RECEIVING_USES as readonly string[]).includes(use))) {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not set up to receive library fines.`)
    }
    if (!account.supportedMethods.includes(input.method)) {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} does not take this payment method.`)
    }
    assertChequeAccount(chequeClearing, account) // [P7-01]
    if (account.currency !== 'MWK') {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} does not hold Malawi kwacha.`)
    }

    const namespace = normalised ? referenceNamespace(input.method, account.id) : null
    if (normalised && namespace) {
      const used = await tx.libraryFinePayment.findFirst({
        where: { referenceNamespace: namespace, referenceNormalized: normalised, status: 'RECORDED' },
        select: { paymentNumber: true },
      })
      if (used) throw duplicate(used.paymentNumber)
    }

    await assertDateOpen(tx, paidAt)

    // The claim: this fine, in the status and with the amount we read under the lock.
    const paidInFull = eq(amount, outstanding)
    const claim = await tx.libraryFine.updateMany({
      where: { id: current.id, status: current.status, amountPaid: current.amountPaid },
      data: {
        status: paidInFull ? 'PAID' : 'PARTIALLY_PAID',
        amountPaid: { increment: toNumber(amount) },
        paidAt,
        clearedByUid: actorUid,
        version: { increment: 1 },
      },
    })
    if (claim.count !== 1) throw conflict('This fine was changed by someone else a moment ago. Open it again.', { status: current.status })

    const year = schoolDayOf(now).slice(0, 4)
    const paymentNumber = `${PAYMENT_NUMBER_KEY}-${year}-${String(await nextNumber(tx, PAYMENT_NUMBER_KEY, year)).padStart(4, '0')}`
    let payment: LibraryFinePayment
    try {
      payment = await tx.libraryFinePayment.create({
        data: {
          paymentNumber,
          fineId: current.id,
          amount: toNumber(amount),
          method: input.method,
          financialAccountId: account.id,
          reference,
          referenceNormalized: normalised,
          referenceNamespace: namespace,
          paidAt,
          receivedByUid: actorUid,
          source: 'COUNTER',
          evidenceKey: input.evidenceKey ?? null,
          idempotencyKey: options.idempotency ? `${options.idempotency.scope}:${options.idempotency.key}` : null,
        },
      })
    } catch (err) {
      const e = err as { code?: string; meta?: { target?: unknown } }
      if (e.code === 'P2002' && String(e.meta?.target ?? '').includes('reference')) throw duplicate()
      throw err
    }

    // PR-24. A fine booked as owed (P6-01) clears its receivable; one raised before is revenue only now.
    const accounts = createMappingResolver(tx)
    const credit = current.accruedAt ? 'AR.FINE' : 'REVENUE.LIBRARY_FINE'
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'LIBRARY_FINE_PAYMENT',
        sourceType: 'LIBRARY_FINE',
        sourceId: current.id,
        eventKey: `PAYMENT:${payment.id}`,
        direction: 'IN',
        amount,
        occurredAt: paidAt,
        actorUid,
        actorRole,
        financialAccountId: account.id,
        ...party(current),
        idempotency: options.idempotency,
      },
      {
        reference: paymentNumber,
        description: `Library fine paid — ${current.bookTitle} (${current.fineNumber ?? current.reason})`,
        lines: [
          { accountCode: account.ledgerAccount.code, debit: toNumber(amount), financialAccountId: account.id, description: `Received into ${account.displayName}` },
          { accountCode: await accounts.code(credit), credit: toNumber(amount), description: current.accruedAt ? 'Library fine receivable' : 'Library fine revenue' },
        ],
      },
    )
    await tx.libraryFinePayment.updateMany({ where: { id: payment.id }, data: { financialTransactionId: registered.transactionId } })

    await auditService.recordFinancial(tx, {
      action: 'library.fine_payment_received', entityType: 'LibraryFine', entityId: current.id, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: { status: current.status, amountPaid: current.amountPaid },
      after: { status: paidInFull ? 'PAID' : 'PARTIALLY_PAID', paymentNumber, amount, method: input.method, financialAccountId: account.id },
    })

    const fine = await tx.libraryFine.findUniqueOrThrow({ where: { id: current.id } })
    return { payment, fine }
  })

  if (!options.idempotency?.replayed) {
    logger.info({ event: 'library.fine.payment_received', fineId: input.fineId, paymentNumber: result.payment.paymentNumber, actorUid })
  }
  return result
}

function duplicate(paymentNumber?: string): FinancialError {
  return new FinancialError(
    'DUPLICATE_REFERENCE', 409,
    paymentNumber
      ? `This reference has already been used for payment ${paymentNumber}.`
      : 'This reference has already been used for another payment.',
    paymentNumber ? { paymentNumber } : undefined,
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// REVERSING A PAYMENT (Finance asks, High Rank decides)
// ─────────────────────────────────────────────────────────────────────────────

/** Read the payment, lock its fine, then read the payment again under that lock. */
async function lockPaymentAndFine(tx: FinancialTx, paymentId: string): Promise<{ payment: LibraryFinePayment; fine: LibraryFine }> {
  const first = await tx.libraryFinePayment.findUnique({ where: { id: paymentId } })
  if (!first) throw new FinancialError('NOT_FOUND', 404, 'Payment not found.')
  const fine = await lockFine(tx, first.fineId)
  const payment = await tx.libraryFinePayment.findUnique({ where: { id: paymentId } })
  if (!payment) throw new FinancialError('NOT_FOUND', 404, 'Payment not found.')
  return { payment, fine }
}

export async function requestPaymentReversal(
  paymentId: string,
  reason: string,
  actorUid: string,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<void> {
  const why = reason.trim()
  if (why.length < 3) throw invalid('Say why this payment should be reversed.')
  await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const { payment, fine } = await lockPaymentAndFine(tx, paymentId)
    const claim = await tx.libraryFinePayment.updateMany({
      where: { id: paymentId, status: 'RECORDED', reversalRequestedAt: null },
      data: { reversalRequestedByUid: actorUid, reversalRequestedAt: new Date(), reversalReason: why },
    })
    if (claim.count !== 1) {
      throw conflict(payment.status === 'REVERSED' ? 'This payment has already been reversed.' : 'A reversal of this payment is already waiting for a decision.')
    }
    await auditService.recordFinancial(tx, {
      action: 'library.fine_payment_reversal_requested', entityType: 'LibraryFine', entityId: fine.id, actorUid, reason: why,
      before: { paymentNumber: payment.paymentNumber, status: payment.status },
      after: { paymentNumber: payment.paymentNumber, reversalRequestedByUid: actorUid },
    })
  })
}

export async function approvePaymentReversal(
  paymentId: string,
  actorUid: string,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<void> {
  await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const { payment, fine } = await lockPaymentAndFine(tx, paymentId)
    if (payment.status !== 'RECORDED') throw conflict('This payment has already been reversed.')
    if (!payment.reversalRequestedAt) throw conflict('Nobody has asked to reverse this payment.')
    assertNotSelfReview(payment.reversalRequestedByUid, actorUid, 'payment reversal request')
    // SoD-02: the person who took the payment cannot approve its reversal.
    assertSegregation('SoD-02', await resolvePerson(tx, actorUid), { uid: payment.receivedByUid },
      'You received this payment, so another authorised user must approve its reversal.')
    if (fine.status !== 'PAID' && fine.status !== 'PARTIALLY_PAID') {
      throw conflict(`The fine is ${fine.status.toLowerCase()}, so this payment can no longer be reversed.`, { status: fine.status })
    }
    if (!payment.financialTransactionId) {
      throw new FinancialError('NOT_CONFIGURED', 409, 'This payment has no register entry to reverse. Raise it as a posting exception.')
    }
    const original = await tx.financialTransaction.findUnique({ where: { id: payment.financialTransactionId } })
    if (!original?.journalEntryId) {
      throw new FinancialError('NOT_CONFIGURED', 409, 'This payment has no journal entry to reverse. Raise it as a posting exception.')
    }

    const now = new Date()
    const decided = await tx.libraryFinePayment.updateMany({
      where: { id: paymentId, status: 'RECORDED', reversalRequestedAt: { not: null } },
      data: { status: 'REVERSED', reversedByUid: actorUid, reversedAt: now },
    })
    if (decided.count !== 1) throw conflict('This payment was decided by someone else a moment ago.')

    // The fine goes back to what the payments that remain add up to; its mirror fields point at the latest of them.
    const remaining = await tx.libraryFinePayment.findFirst({
      where: { fineId: fine.id, status: 'RECORDED', id: { not: paymentId } },
      orderBy: { paidAt: 'desc' },
      select: { paidAt: true, receivedByUid: true },
    })
    const left = sub(fine.amountPaid, payment.amount)
    const claim = await tx.libraryFine.updateMany({
      where: { id: fine.id, status: fine.status, amountPaid: fine.amountPaid },
      data: {
        status: gt(left, ZERO) ? 'PARTIALLY_PAID' : 'PENDING',
        amountPaid: { decrement: toNumber(payment.amount) },
        paidAt: remaining?.paidAt ?? null,
        clearedByUid: remaining?.receivedByUid ?? null,
        version: { increment: 1 },
      },
    })
    if (claim.count !== 1) throw conflict('This fine was changed by someone else a moment ago. Open it again.')

    const reversal = await financialRegister.reverseAndPost(tx, {
      originalTransactionId: payment.financialTransactionId,
      journalEntryId: original.journalEntryId,
      reason: payment.reversalReason ?? 'Payment reversed',
      event: {
        type: 'LIBRARY_FINE_PAYMENT_REVERSAL',
        sourceType: 'LIBRARY_FINE',
        sourceId: fine.id,
        eventKey: `REVERSAL:${payment.id}`,
        direction: 'OUT',
        amount: payment.amount,
        occurredAt: now,
        actorUid,
        approvedByUid: actorUid,
        financialAccountId: payment.financialAccountId,
        ...party(fine),
        idempotency: options.idempotency,
      },
    })
    await tx.libraryFinePayment.updateMany({ where: { id: paymentId }, data: { reversalTransactionId: reversal.transactionId } })

    // [P9-04] Once the school is on accrual the fine is owed in the ledger too, also when it was paid before the cutover.
    if (fine.accruedAt || await standingCutover(tx)) {
      const receivable = await createMappingResolver(tx).code('AR.FINE')
      const posted = await restateReversedReceipt(tx, {
        journalEntryId: original.journalEntryId,
        legs: [{ accountCode: receivable, amount: payment.amount, description: 'Fine owed again' }],
        sourceType: 'LIBRARY_FINE', sourceId: fine.id, eventKey: `RESTATE:${payment.id}`,
        reference: `${payment.paymentNumber}-RESTATE`,
        party: party(fine), actorUid, now,
      })
      if (posted && !fine.accruedAt) await tx.libraryFine.update({ where: { id: fine.id }, data: { accruedAt: now } })
    }

    await auditService.recordFinancial(tx, {
      action: 'library.fine_payment_reversed', entityType: 'LibraryFine', entityId: fine.id, actorUid,
      financialTransactionId: reversal.transactionId,
      reason: payment.reversalReason ?? undefined,
      before: { status: fine.status, amountPaid: fine.amountPaid, paymentNumber: payment.paymentNumber },
      after: { status: gt(left, ZERO) ? 'PARTIALLY_PAID' : 'PENDING', requestedByUid: payment.reversalRequestedByUid },
    })
  })
  logger.info({ event: 'library.fine.payment_reversed', paymentId, actorUid })
}

export async function rejectPaymentReversal(
  paymentId: string,
  reason: string,
  actorUid: string,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<void> {
  const why = reason.trim()
  if (why.length < 3) throw invalid('Say why the reversal is refused.')
  await runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const { payment, fine } = await lockPaymentAndFine(tx, paymentId)
    if (payment.status !== 'RECORDED' || !payment.reversalRequestedAt) throw conflict('There is no reversal request waiting for this payment.')
    assertNotSelfReview(payment.reversalRequestedByUid, actorUid, 'payment reversal request')
    const claim = await tx.libraryFinePayment.updateMany({
      where: { id: paymentId, status: 'RECORDED', reversalRequestedAt: { not: null } },
      data: { reversalRequestedByUid: null, reversalRequestedAt: null, reversalReason: null },
    })
    if (claim.count !== 1) throw conflict('This request was decided by someone else a moment ago.')
    await auditService.recordFinancial(tx, {
      action: 'library.fine_payment_reversal_rejected', entityType: 'LibraryFine', entityId: fine.id, actorUid, reason: why,
      before: { paymentNumber: payment.paymentNumber, requestedByUid: payment.reversalRequestedByUid, reason: payment.reversalReason },
      after: { paymentNumber: payment.paymentNumber, status: 'RECORDED' },
    })
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// READING
// ─────────────────────────────────────────────────────────────────────────────

export interface FinePaymentView {
  id: string
  paymentNumber: string
  fineId: string
  amount: number
  method: PaymentMethod
  financialAccountId: string
  accountName: string
  reference: string | null
  paidAt: Date
  receivedByUid: string
  status: 'RECORDED' | 'REVERSED'
  reversalRequestedByUid: string | null
  reversalRequestedAt: Date | null
  reversalReason: string | null
  reversedAt: Date | null
}

type PaymentWithAccount = Prisma.LibraryFinePaymentGetPayload<{ include: { financialAccount: { select: { displayName: true } } } }>

function view(row: PaymentWithAccount): FinePaymentView {
  return {
    id: row.id,
    paymentNumber: row.paymentNumber,
    fineId: row.fineId,
    amount: Number(row.amount),
    method: row.method,
    financialAccountId: row.financialAccountId,
    accountName: row.financialAccount.displayName,
    reference: row.reference,
    paidAt: row.paidAt,
    receivedByUid: row.receivedByUid,
    status: row.status,
    reversalRequestedByUid: row.reversalRequestedByUid,
    reversalRequestedAt: row.reversalRequestedAt,
    reversalReason: row.reversalReason,
    reversedAt: row.reversedAt,
  }
}

export async function listFinePayments(fineId: string): Promise<FinePaymentView[]> {
  const rows = await prisma.libraryFinePayment.findMany({
    where: { fineId },
    orderBy: { createdAt: 'asc' },
    include: { financialAccount: { select: { displayName: true } } },
  })
  return rows.map(view)
}

/** What the LFP receipt prints: who paid, for what, how much, into which account, under which reference. */
export async function getPaymentReceipt(paymentId: string) {
  const row = await prisma.libraryFinePayment.findUnique({
    where: { id: paymentId },
    include: {
      financialAccount: { select: { displayName: true, providerName: true, accountNumberLast4: true } },
      fine: {
        select: {
          fineNumber: true, bookTitle: true, reason: true, kind: true, amount: true, amountPaid: true, status: true,
          student: { select: { firstName: true, lastName: true, registrationNo: true } },
          staff: { select: { firstName: true, lastName: true } },
        },
      },
    },
  })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'Payment not found.')
  const borrower = row.fine.student
    ? { type: 'STUDENT' as const, name: `${row.fine.student.firstName} ${row.fine.student.lastName}`, number: row.fine.student.registrationNo ?? null }
    : { type: 'STAFF' as const, name: `${row.fine.staff?.firstName ?? ''} ${row.fine.staff?.lastName ?? ''}`.trim(), number: null }
  const receiver = await prisma.staffProfile.findUnique({ where: { uid: row.receivedByUid }, select: { firstName: true, lastName: true } })
  return {
    paymentNumber: row.paymentNumber,
    status: row.status,
    paidAt: row.paidAt,
    amount: Number(row.amount),
    method: row.method,
    reference: row.reference,
    account: {
      name: row.financialAccount.displayName,
      provider: row.financialAccount.providerName,
      last4: row.financialAccount.accountNumberLast4,
    },
    receivedBy: receiver ? `${receiver.firstName} ${receiver.lastName}` : null,
    borrower,
    fine: {
      fineNumber: row.fine.fineNumber,
      bookTitle: row.fine.bookTitle,
      reason: row.fine.reason,
      kind: row.fine.kind,
      amount: Number(row.fine.amount),
      amountPaid: Number(row.fine.amountPaid),
      balance: toNumber(sub(row.fine.amount, row.fine.amountPaid)),
      status: row.fine.status,
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// [P6-04] HR CLEARANCE AND THE FINE REPORTS (spec Part 4 §9.4 point 3, §9.6). Everything below only reads.
// ─────────────────────────────────────────────────────────────────────────────

export interface StaffClearanceView {
  staffId: string
  staffName: string
  cleared: boolean
  totalOutstanding: number
  openFines: Array<{
    id: string; fineNumber: string | null; bookTitle: string; kind: string; amount: number; amountPaid: number
    outstanding: number; status: string; createdAt: Date; requestPending: 'WAIVER' | 'CANCEL' | null
  }>
}

/**
 * What a staff member still owes the library, for HR's exit and contract-end checks. It informs. It never deducts, never
 * clears and never blocks: the decision stays with HR, and payment is taken at the Finance counter.
 */
export async function getStaffClearance(staffId: string): Promise<StaffClearanceView> {
  const staff = await prisma.staffProfile.findUnique({ where: { id: staffId }, select: { id: true, firstName: true, lastName: true } })
  if (!staff) throw new FinancialError('NOT_FOUND', 404, 'Staff member not found.')
  const fines = await prisma.libraryFine.findMany({
    where: { staffId, status: { in: [...OPEN_FINE_STATUSES] } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, fineNumber: true, bookTitle: true, kind: true, amount: true, amountPaid: true, status: true, createdAt: true,
      waiverRequests: { where: { status: 'PENDING' }, select: { id: true, requestKind: true }, take: 1 },
    },
  })
  const openFines = fines.map((f) => ({
    id: f.id, fineNumber: f.fineNumber, bookTitle: f.bookTitle, kind: f.kind, amount: Number(f.amount), amountPaid: Number(f.amountPaid),
    outstanding: fineOutstanding(f), status: f.status, createdAt: f.createdAt,
    requestPending: f.waiverRequests[0] ? (f.waiverRequests[0].requestKind === 'CANCEL' ? 'CANCEL' as const : 'WAIVER' as const) : null,
  }))
  const totalOutstanding = toNumber(openFines.reduce((sum, f) => add(sum, f.outstanding), ZERO))
  return { staffId: staff.id, staffName: `${staff.firstName} ${staff.lastName}`, cleared: openFines.length === 0, totalOutstanding, openFines }
}

// ── Receivable ageing ──

const AGEING_BUCKETS = [
  { key: '0-30', label: '0 to 30 days', max: 30 },
  { key: '31-60', label: '31 to 60 days', max: 60 },
  { key: '61-90', label: '61 to 90 days', max: 90 },
  { key: '90+', label: 'Over 90 days', max: Infinity },
] as const

/**
 * Open balances by how long they have been booked as owed (PR-23). A fine written before accrual was introduced is not in
 * account 1110, so it is reported apart and the tie to the ledger stays honest.
 */
export function ageFines(
  fines: ReadonlyArray<{ amount: unknown; amountPaid: unknown; accruedAt: Date | null }>,
  asOf: Date,
) {
  const sums = AGEING_BUCKETS.map(() => ({ count: 0, amount: ZERO }))
  let booked = ZERO
  let unbooked = ZERO
  let unbookedCount = 0
  for (const f of fines) {
    const left = sub(money(f.amount as string | number), money((f.amountPaid ?? 0) as string | number))
    if (!gt(left, ZERO)) continue
    if (!f.accruedAt) { unbooked = add(unbooked, left); unbookedCount += 1; continue }
    const days = Math.max(0, Math.floor((asOf.getTime() - f.accruedAt.getTime()) / 86_400_000))
    const i = AGEING_BUCKETS.findIndex((b) => days <= b.max)
    sums[i]!.count += 1
    sums[i]!.amount = add(sums[i]!.amount, left)
    booked = add(booked, left)
  }
  return {
    buckets: AGEING_BUCKETS.map((b, i) => ({ key: b.key, label: b.label, count: sums[i]!.count, amount: toNumber(sums[i]!.amount) })),
    booked: toNumber(booked), unbooked: toNumber(unbooked), unbookedCount,
  }
}

// ── Collected ──

export interface CollectedRow { key: string; label: string; count: number; amount: number }

function tally(rows: Map<string, { label: string; count: number; amount: ReturnType<typeof money> }>): CollectedRow[] {
  return [...rows.entries()]
    .map(([key, v]) => ({ key, label: v.label, count: v.count, amount: toNumber(v.amount) }))
    .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label))
}

/** What was received, by financial account, by payment method and by payer type. Each way adds up to the same total. */
export function groupCollected(payments: ReadonlyArray<{
  amount: unknown; method: string; financialAccountId: string
  financialAccount: { displayName: string }; fine: { studentId: string | null; staffId: string | null }
}>) {
  const byAccount = new Map<string, { label: string; count: number; amount: ReturnType<typeof money> }>()
  const byMethod = new Map<string, { label: string; count: number; amount: ReturnType<typeof money> }>()
  const byPayer = new Map<string, { label: string; count: number; amount: ReturnType<typeof money> }>()
  let total = ZERO
  const bump = (m: typeof byAccount, key: string, label: string, amount: ReturnType<typeof money>) => {
    const cur = m.get(key) ?? { label, count: 0, amount: ZERO }
    m.set(key, { label, count: cur.count + 1, amount: add(cur.amount, amount) })
  }
  for (const p of payments) {
    const amount = money(p.amount as string | number)
    total = add(total, amount)
    bump(byAccount, p.financialAccountId, p.financialAccount.displayName, amount)
    bump(byMethod, p.method, p.method, amount)
    const payer = p.fine.studentId ? 'STUDENT' : 'STAFF'
    bump(byPayer, payer, payer === 'STUDENT' ? 'Students' : 'Staff', amount)
  }
  return { total: toNumber(total), byAccount: tally(byAccount), byMethod: tally(byMethod), byPayerType: tally(byPayer) }
}

export interface FineReportRange { from?: Date | undefined; to?: Date | undefined }

/**
 * The fine reports (spec Part 4 §9.6). Ageing and the staff list are as of now; collected, waived and the oversight
 * listing cover the period given (all time when none).
 */
export async function getFineReports(range: FineReportRange = {}, asOf: Date = new Date()) {
  const window: { gte?: Date; lte?: Date } | null = range.from || range.to
    ? { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) }
    : null

  const [openFines, payments, waivers, raised] = await Promise.all([
    prisma.libraryFine.findMany({
      where: { status: { in: [...OPEN_FINE_STATUSES] } },
      select: { id: true, fineNumber: true, studentId: true, staffId: true, amount: true, amountPaid: true, accruedAt: true, status: true },
    }),
    prisma.libraryFinePayment.findMany({
      where: { status: 'RECORDED', ...(window ? { paidAt: window } : {}) },
      select: {
        amount: true, method: true, financialAccountId: true,
        financialAccount: { select: { displayName: true } }, fine: { select: { studentId: true, staffId: true } },
      },
    }),
    prisma.fineWaiverRequest.findMany({
      where: { status: 'APPROVED', requestKind: 'WAIVER', ...(window ? { reviewedAt: window } : {}) },
      orderBy: { reviewedAt: 'desc' },
      take: 500,
      select: {
        id: true, approvedAmount: true, reason: true, reviewedByUid: true, reviewedAt: true, requestedByUid: true,
        fine: { select: { fineNumber: true, studentId: true, staffId: true, bookTitle: true } },
      },
    }),
    prisma.libraryFine.findMany({
      where: window ? { createdAt: window } : {},
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true, fineNumber: true, studentId: true, staffId: true, bookTitle: true, amount: true, markedByUid: true, status: true, createdAt: true,
        payments: { where: { status: 'RECORDED' }, select: { receivedByUid: true } },
        waiverRequests: { where: { status: 'APPROVED' }, select: { reviewedByUid: true } },
      },
    }),
  ])

  // Names, looked up once: the people who acted by sign-in id, and the borrowers by record id.
  const uids = new Set<string>()
  for (const w of waivers) if (w.reviewedByUid) uids.add(w.reviewedByUid)
  for (const f of raised) {
    uids.add(f.markedByUid)
    for (const p of f.payments) uids.add(p.receivedByUid)
    for (const w of f.waiverRequests) if (w.reviewedByUid) uids.add(w.reviewedByUid)
  }
  const staffIds = new Set<string>()
  const studentIds = new Set<string>()
  for (const f of [...openFines, ...raised]) { if (f.staffId) staffIds.add(f.staffId); if (f.studentId) studentIds.add(f.studentId) }
  for (const w of waivers) { if (w.fine.staffId) staffIds.add(w.fine.staffId); if (w.fine.studentId) studentIds.add(w.fine.studentId) }

  const [actors, staffByIdRows, studentRows, receivableCode] = await Promise.all([
    uids.size ? prisma.staffProfile.findMany({ where: { uid: { in: [...uids] } }, select: { uid: true, firstName: true, lastName: true } }) : [],
    staffIds.size ? prisma.staffProfile.findMany({ where: { id: { in: [...staffIds] } }, select: { id: true, firstName: true, lastName: true } }) : [],
    studentIds.size ? prisma.student.findMany({ where: { id: { in: [...studentIds] } }, select: { id: true, firstName: true, lastName: true } }) : [],
    createMappingResolver().code('AR.FINE'),
  ])
  const actorName = new Map<string, string>(actors.map((a: { uid: string; firstName: string; lastName: string }) => [a.uid, `${a.firstName} ${a.lastName}`]))
  const staffName = new Map<string, string>(staffByIdRows.map((s: { id: string; firstName: string; lastName: string }) => [s.id, `${s.firstName} ${s.lastName}`]))
  const studentName = new Map<string, string>(studentRows.map((s: { id: string; firstName: string; lastName: string }) => [s.id, `${s.firstName} ${s.lastName}`]))
  const who = (uid: string | null | undefined) => (uid ? actorName.get(uid) ?? 'Unknown user' : null)
  const borrower = (f: { studentId: string | null; staffId: string | null }) =>
    (f.studentId ? studentName.get(f.studentId) : f.staffId ? staffName.get(f.staffId) : undefined) ?? null

  // Ageing, tied to the receivable account.
  const ageing = ageFines(openFines, asOf)
  const ledger = await prisma.chartOfAccount.findUnique({ where: { code: receivableCode }, select: { code: true, balance: true } })
  const ledgerBalance = ledger ? toNumber(money(ledger.balance as unknown as string)) : null
  const difference = ledgerBalance === null ? null : toNumber(sub(money(ledgerBalance), money(ageing.booked)))

  // Outstanding by staff member, largest first.
  const staffTotals = new Map<string, { count: number; amount: ReturnType<typeof money> }>()
  for (const f of openFines) {
    if (!f.staffId) continue
    const cur = staffTotals.get(f.staffId) ?? { count: 0, amount: ZERO }
    staffTotals.set(f.staffId, { count: cur.count + 1, amount: add(cur.amount, sub(money(f.amount), money(f.amountPaid))) })
  }
  const outstandingByStaff = [...staffTotals.entries()]
    .map(([staffId, v]) => ({ staffId, staffName: staffName.get(staffId) ?? 'Unknown staff member', openFines: v.count, outstanding: toNumber(v.amount) }))
    .sort((a, b) => b.outstanding - a.outstanding)

  const waivedRows = waivers.map((w) => ({
    id: w.id, fineNumber: w.fine.fineNumber, borrowerName: borrower(w.fine), bookTitle: w.fine.bookTitle,
    amount: Number(w.approvedAmount ?? 0), reason: w.reason, approvedBy: who(w.reviewedByUid), approvedAt: w.reviewedAt,
    requestedBy: who(w.requestedByUid),
  }))

  return {
    asOf,
    period: { from: range.from ?? null, to: range.to ?? null },
    ageing: { ...ageing, ledgerAccountCode: receivableCode, ledgerBalance, difference },
    collected: groupCollected(payments),
    waived: { total: toNumber(waivedRows.reduce((s, r) => add(s, r.amount), ZERO)), rows: waivedRows },
    outstandingByStaff,
    oversight: raised.map((f) => ({
      id: f.id, fineNumber: f.fineNumber, borrowerName: borrower(f), bookTitle: f.bookTitle, amount: Number(f.amount), status: f.status,
      createdAt: f.createdAt,
      assessedBy: who(f.markedByUid),
      collectedBy: [...new Set(f.payments.map((p) => who(p.receivedByUid)).filter((n): n is string => n !== null))],
      approvedBy: [...new Set(f.waiverRequests.map((w) => who(w.reviewedByUid)).filter((n): n is string => n !== null))],
    })),
  }
}
