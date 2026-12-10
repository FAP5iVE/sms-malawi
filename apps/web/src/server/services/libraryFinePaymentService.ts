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
import { createMappingResolver } from '@/server/services/accountMappingService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { eq, gt, lte, round2, sub, toNumber, ZERO, money } from '@/lib/money'
import { schoolDayOf } from '@shared/utils/assignment'
import { SETTING_KEYS } from '@shared/types/settings'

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
  const allowPartial = (await settingsService.get(SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL)) === true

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
        allowedUses: true, supportedMethods: true, ledgerAccount: { select: { code: true } },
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
