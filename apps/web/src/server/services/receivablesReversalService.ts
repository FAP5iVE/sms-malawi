/**
 * apps/web/src/server/services/receivablesReversalService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-06 (A1-§7 "no reversals"; SM-03, SoD-02; PR-06, PR-07, PR-09; INV-02; Part 4 §2.6, §3.2).
 * [PURPOSE]: Undoing money that was recorded, by request and approval, behind finance.v2.receivables.
 *
 *   PAYMENT REVERSAL. Finance asks (reason). A different High Rank person approves. Approving runs one transaction:
 *   the invoice is locked, the request and the payment are claimed (RECORDED -> REVERSED, once), what the payment paid
 *   comes off the fees and the invoice, the credit it made is claimed too (only a credit nobody has touched can go; if any
 *   was used or refunded the whole reversal stops and says which), and the ledger entry is reversed once through the register.
 *
 *   INVOICE VOID. Only an invoice with nothing paid on it. The ledger side is the mirror of what was posted for it: the
 *   receivable comes off, revenue already earned is taken back and deferred income not yet released is taken back. The
 *   invoice keeps its billed total and its lines; its balance becomes 0 and its status VOID.
 *
 *   CREDIT NOTE. A negative ADJUSTMENT line against one fee, never more than that fee still owes and never more than the
 *   invoice still owes, so the invoice cannot go below what was paid. It posts like an added fee, with the sign turned round
 *   (revenue if the fee was already earned, deferred income if not).
 *
 * The person who asked can never decide (also CHECK in the database). A request that was decided cannot be decided again.
 */

import 'server-only'
import type { FinancialTransactionType, PaymentMethod } from '@prisma/client'
import { logger } from '@/lib/logger'
import { add, eq, gt, lte, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { restateReversedReceipt } from '@/server/services/accrualRestatement'
import {
  journalLinesFrom, receivablesCodes, recognitionPlan, type PlanContext,
} from '@/server/services/invoiceAccrualService'
import { assertFeeLinesAddUp, storedStatusAfter } from '@/server/services/invoiceAdjustmentService'
import { resyncInstallmentPlan, reverseInstallmentAllocations } from '@/server/services/installmentReconciliationService' // [P3-09]
import { assertRefundAccount, openRefundForReversal, REFUND_METHODS, type RefundAccountReader } from '@/server/services/refundService' // [P3-F1]
import { voidChargeForInvoice } from '@/server/services/sponsorService'
import * as auditService from '@/server/services/auditService'
import * as algolia from '@/server/services/algoliaService'
import { schoolDayOf } from '@shared/utils/assignment'
import type { PostingPlan } from '@/server/services/financialRegisterService'

export const REASON_MIN = 5
export const REASON_MAX = 500
/** Far enough away that a line dated with it is always "deferred" to recognitionPlan. */
const DEFERRED_DAY = '9999-12-31'

function cleanReason(raw: string): string {
  const reason = (raw ?? '').trim()
  if (reason.length < REASON_MIN) {
    throw new FinancialError('VALIDATION_ERROR', 422, `Give a reason of at least ${REASON_MIN} characters.`)
  }
  if (reason.length > REASON_MAX) {
    throw new FinancialError('VALIDATION_ERROR', 422, `The reason can be at most ${REASON_MAX} characters.`)
  }
  return reason
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === 'P2002'

// ─────────────────────────────────────────────────────────────────────────────
// PURE
// ─────────────────────────────────────────────────────────────────────────────

export interface ReversibleLine {
  id: string
  paidAmount: MoneyLike
  feeName: string
}

/**
 * What a payment's allocations take back from the fees. Rows from before the new rules have no applied amount and are
 * not reversible here. Throws when a fee has less paid on it than this payment put there.
 */
export function reversalLinePlan(
  allocations: ReadonlyArray<{ lineItemId: string; appliedAmount: MoneyLike | null }>,
  lines: readonly ReversibleLine[],
): { perLine: Array<{ lineItemId: string; amount: ReturnType<typeof round2> }>; total: ReturnType<typeof round2> } {
  const byLine = new Map<string, ReturnType<typeof round2>>()
  for (const a of allocations) {
    if (a.appliedAmount === null) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'This payment was recorded before payments were split into fees and credit, so it cannot be reversed here. Ask the administrator to repair it.',
      )
    }
    const applied = round2(a.appliedAmount)
    if (!gt(applied, ZERO)) continue
    byLine.set(a.lineItemId, add(byLine.get(a.lineItemId) ?? ZERO, applied))
  }
  const perLine: Array<{ lineItemId: string; amount: ReturnType<typeof round2> }> = []
  for (const [lineItemId, amount] of byLine) {
    const line = lines.find((l) => l.id === lineItemId)
    if (!line || !lte(amount, line.paidAmount)) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `${line ? line.feeName : 'A fee'} has less paid on it than this payment put there, so the payment cannot be taken back. Ask Finance to check the invoice.`,
      )
    }
    perLine.push({ lineItemId, amount })
  }
  return { perLine, total: sum(perLine.map((p) => p.amount)) }
}

export interface VoidableLine {
  amount: MoneyLike
  sponsorFundedShare: MoneyLike
  recognisedAmount: MoneyLike
  revenueMappingKey: string | null
  grossAmount: MoneyLike | null
}

/**
 * PR-07: the mirror of what was posted for the invoice's lines. Cr receivable (and sponsor receivable), Dr revenue for what
 * was earned, Dr deferred income for what was not. A line that never posted (grossAmount null) is left out.
 */
export function voidPlan(
  lines: readonly VoidableLine[],
  ctx: Pick<PlanContext, 'codes' | 'studentId' | 'sponsorId'>,
  reference: string,
  description: string,
): PostingPlan | null {
  const entries: Array<{ code: string; signed: ReturnType<typeof round2>; party?: 'STUDENT' | 'SPONSOR' }> = []
  for (const l of lines) {
    if (l.grossAmount === null || !l.revenueMappingKey) continue
    const amount = round2(l.amount)
    const sponsor = round2(l.sponsorFundedShare)
    const target = add(amount, sponsor)
    const earned = round2(l.recognisedAmount)
    entries.push({ code: ctx.codes.ar, signed: amount.negated(), party: 'STUDENT' })
    entries.push({ code: ctx.codes.arSponsor, signed: sponsor.negated(), party: 'SPONSOR' })
    entries.push({ code: ctx.codes.revenue(l.revenueMappingKey), signed: earned })
    entries.push({ code: ctx.codes.deferred, signed: sub(target, earned) })
  }
  const jl = journalLinesFrom(entries, ctx.studentId, ctx.sponsorId, description)
  return jl.length === 0 ? null : { reference, description, lines: jl }
}

/** The negative line a credit note adds, and where it posts: revenue if the fee was already earned, deferred income if not. */
export function creditNoteLine(
  target: { amount: MoneyLike; sponsorFundedShare: MoneyLike; recognisedAmount: MoneyLike; grossAmount: MoneyLike | null },
  amount: MoneyLike,
) {
  const x = round2(amount)
  const earnedInFull =
    target.grossAmount !== null &&
    gt(add(target.amount, target.sponsorFundedShare), ZERO) &&
    eq(target.recognisedAmount, add(target.amount, target.sponsorFundedShare))
  return {
    amount: x.negated(),
    recognisedAmount: earnedInFull ? x.negated() : ZERO,
    recognitionDay: earnedInFull ? null : DEFERRED_DAY,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// PAYMENT REVERSAL
// ─────────────────────────────────────────────────────────────────────────────

export async function requestPaymentReversal(
  // [P3-F1, I-140] `refund`: also pay the money back to the payer, by this method from this account, once the reversal is approved.
  data: { paymentId: string; reason: string; refund?: { method: string; financialAccountId: string } | null },
  actorUid: string,
  actorRole: string,
) {
  const reason = cleanReason(data.reason)
  const request = await runFinancialTransaction({ actorUid }, async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { id: data.paymentId },
      select: { id: true, status: true, paymentNumber: true, amount: true, invoiceId: true },
    })
    if (!payment) throw new FinancialError('NOT_FOUND', 404, 'That payment does not exist.')
    if (!payment.paymentNumber) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'This payment was recorded before the new payment rules, so it cannot be reversed here. Ask the administrator to repair it.',
      )
    }
    if (payment.status !== 'RECORDED') {
      throw new FinancialError('ALREADY_REVERSED', 409, `Payment ${payment.paymentNumber} has already been reversed.`)
    }
    if (data.refund) {
      if (!REFUND_METHODS.includes(data.refund.method)) {
        throw new FinancialError('VALIDATION_ERROR', 422, 'Choose how the money will be paid back.')
      }
      await assertRefundAccount(tx as unknown as RefundAccountReader, data.refund.financialAccountId, data.refund.method)
    }
    let created
    try {
      created = await tx.paymentReversalRequest.create({
        data: {
          paymentId: payment.id, reason, requestedByUid: actorUid,
          ...(data.refund
            ? { refundMethod: data.refund.method as PaymentMethod, refundAccountId: data.refund.financialAccountId }
            : {}),
        },
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new FinancialError('STATE_CONFLICT', 409, `A reversal of payment ${payment.paymentNumber} is already waiting for approval.`)
      }
      throw err
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.payment_reversal_requested', entityType: 'Payment', entityId: payment.id, actorUid, actorRole,
      after: { requestId: created.id, paymentNumber: payment.paymentNumber, amount: toNumber(payment.amount), refundToPayer: !!data.refund }, reason,
    })
    return created
  })
  logger.info({ event: 'payment_reversal.requested', requestId: request.id, paymentId: data.paymentId, actorUid })
  return request
}

/** Approve and carry out a payment reversal. Everything below is one transaction or nothing. */
export async function approvePaymentReversal(
  requestId: string,
  approverUid: string,
  approverRole: string,
  notes?: string,
  now: Date = new Date(),
) {
  const result = await runFinancialTransaction({ actorUid: approverUid }, async (tx) => {
    const found = await tx.paymentReversalRequest.findUnique({
      where: { id: requestId },
      include: { payment: { select: { id: true, invoiceId: true } } },
    })
    if (!found) throw new FinancialError('NOT_FOUND', 404, 'That reversal request does not exist.')
    if (found.requestedByUid === approverUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this reversal, so someone else must approve it.')
    }
    if (found.status !== 'REQUESTED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This reversal request has already been decided.')
    }

    // Lock order: invoice, then its fees, then the credits (Part 4 §1.2).
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${found.payment.invoiceId} FOR UPDATE`

    const claimRequest = await tx.paymentReversalRequest.updateMany({
      where: { id: requestId, status: 'REQUESTED' },
      data: { status: 'APPROVED', decidedByUid: approverUid, decidedAt: now, decisionNotes: notes?.trim() || null },
    })
    if (claimRequest.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This reversal request has already been decided.')
    }
    const claimPayment = await tx.payment.updateMany({
      where: { id: found.payment.id, status: 'RECORDED' },
      data: {
        status: 'REVERSED', reversedAt: now, reversedByUid: found.requestedByUid,
        reversalReason: found.reason, reversalApprovedByUid: approverUid,
      },
    })
    if (claimPayment.count !== 1) {
      throw new FinancialError('ALREADY_REVERSED', 409, 'This payment has already been reversed.')
    }

    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: found.payment.id },
      include: { allocations: true, studentCredits: true },
    })
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: payment.invoiceId },
      include: { lineItems: true },
    })
    if (invoice.status === 'VOID') {
      throw new FinancialError('STATE_CONFLICT', 409, 'The invoice has been voided, so this payment cannot be taken back from it.')
    }

    // 1. What it paid comes off the fees and the invoice.
    const plan = reversalLinePlan(payment.allocations, invoice.lineItems)
    for (const p of plan.perLine) {
      await tx.invoiceLineItem.update({
        where: { id: p.lineItemId },
        data: { paidAmount: { decrement: p.amount.toFixed(2) }, balance: { increment: p.amount.toFixed(2) }, version: { increment: 1 } },
      })
    }
    const newPaid = sub(invoice.paidAmount, plan.total)
    const newBalance = add(invoice.balance, plan.total)
    if (newPaid.isNegative()) {
      throw new FinancialError('STATE_CONFLICT', 409, 'The invoice has less paid on it than this payment put there. Ask Finance to check the invoice.')
    }
    const status = storedStatusAfter({ current: invoice.status, paid: newPaid, balance: newBalance })
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        paidAmount: { decrement: plan.total.toFixed(2) },
        balance: { increment: plan.total.toFixed(2) },
        status,
        version: { increment: 1 },
      },
    })

    // [P3-09] The instalments it paid are unpaid again (PENDING, OVERDUE or PARTIAL).
    await reverseInstallmentAllocations(tx, { paymentId: payment.id }, now)

    // 2. The credit it made goes too, but only if nobody has used or refunded any of it.
    const blockers: string[] = []
    for (const credit of payment.studentCredits) {
      const claimed = await tx.$executeRaw`
        UPDATE "student_credits"
           SET "amount" = 0, "status" = 'REVERSED', "version" = "version" + 1
         WHERE "id" = ${credit.id} AND "status" = 'OPEN' AND "amount" = "originalAmount" AND "refundedAmount" = 0`
      if (claimed !== 1) {
        const used = await tx.creditApplication.findMany({
          where: { creditId: credit.id, reversedAt: null },
          include: { invoice: { select: { invoiceNumber: true } } },
        })
        for (const u of used) blockers.push(`MWK ${Number(u.amount).toFixed(2)} of it was used on invoice ${u.invoice.invoiceNumber}`)
        if (gt(credit.refundedAmount, ZERO)) blockers.push(`MWK ${Number(credit.refundedAmount).toFixed(2)} of it was refunded`)
        if (blockers.length === 0) blockers.push('it is no longer untouched')
      }
    }
    if (blockers.length > 0) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `The credit this payment made cannot be taken back: ${blockers.join('; ')}. Undo those first, then reverse the payment.`,
        { blockers },
      )
    }

    // 3. The ledger entry is reversed, once.
    const original = await tx.financialTransaction.findFirst({
      where: { sourceType: 'PAYMENT', sourceId: payment.id, eventKey: 'RECEIPT', type: 'STUDENT_PAYMENT' },
      select: { id: true, journalEntryId: true, status: true },
    })
    if (!original || !original.journalEntryId || original.status !== 'POSTED') {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'This payment has no posted ledger entry to reverse. It needs the administrator’s repair first.',
      )
    }
    const reversal = await financialRegister.reverseAndPost(tx, {
      originalTransactionId: original.id,
      journalEntryId: original.journalEntryId,
      reason: `Payment ${payment.paymentNumber ?? payment.id} reversed: ${found.reason}`.slice(0, 500),
      event: {
        type: 'STUDENT_PAYMENT_REVERSAL' as FinancialTransactionType,
        sourceType: 'PAYMENT',
        sourceId: payment.id,
        eventKey: 'REVERSAL',
        direction: 'OUT',
        amount: payment.amount,
        occurredAt: now,
        actorUid: approverUid, actorRole: approverRole,
        approvedByUid: approverUid,
        partyType: 'STUDENT',
        ...(payment.financialAccountId ? { financialAccountId: payment.financialAccountId } : {}),
      },
    })

    // [P9-04] A receipt from before accrual went to income: put what is owed again back where it belongs.
    if (invoice.recognitionStatus === 'POSTED' || invoice.recognitionStatus === 'DEFERRED') {
      const codes = await createMappingResolver(tx).codes(['AR.STUDENT', 'LIAB.STUDENT_CREDIT'] as const)
      await restateReversedReceipt(tx, {
        journalEntryId: original.journalEntryId,
        legs: [
          { accountCode: codes['AR.STUDENT'], amount: plan.total, description: 'Fees owed again' },
          { accountCode: codes['LIAB.STUDENT_CREDIT'], amount: payment.creditAmount, description: 'Credit taken back' },
        ],
        sourceType: 'PAYMENT', sourceId: payment.id, eventKey: 'RESTATE',
        reference: `${payment.paymentNumber ?? payment.id}-RESTATE`,
        party: { partyType: 'STUDENT', partyId: invoice.studentId },
        actorUid: approverUid, actorRole: approverRole, now,
      })
    }

    await tx.paymentReversalRequest.update({
      where: { id: requestId },
      data: { reversalTransactionId: reversal.transactionId },
    })
    await assertFeeLinesAddUp(tx, invoice.id)

    // [P3-F1, I-140] The money goes back to the payer: put it on hand as owed, and open the refund for a third person to pay.
    let refund: { refundId: string; refundNumber: string } | null = null
    if (found.refundMethod && found.refundAccountId) {
      const opened = await openRefundForReversal(tx, {
        payment: { id: payment.id, amount: payment.amount, financialAccountId: payment.financialAccountId, paymentNumber: payment.paymentNumber },
        studentId: invoice.studentId, method: found.refundMethod, refundAccountId: found.refundAccountId,
        reason: `Payment ${payment.paymentNumber ?? payment.id} reversed: ${found.reason}`.slice(0, 500),
        requestedByUid: found.requestedByUid, approverUid, approverRole, now,
      })
      refund = { refundId: opened.refundId, refundNumber: opened.refundNumber }
    }

    await auditService.recordFinancial(tx, {
      action: 'finance.payment_reversed', entityType: 'Payment', entityId: payment.id,
      actorUid: approverUid, actorRole: approverRole, financialTransactionId: reversal.transactionId,
      before: { status: 'RECORDED', invoicePaid: toNumber(invoice.paidAmount), invoiceBalance: toNumber(invoice.balance) },
      after: {
        status: 'REVERSED', invoicePaid: toNumber(newPaid), invoiceBalance: toNumber(newBalance), invoiceStatus: status,
        creditReversed: toNumber(payment.creditAmount), requestedByUid: found.requestedByUid,
      },
      reason: found.reason,
    })
    return { invoiceId: invoice.id, status, balance: newBalance, paymentId: payment.id, reversalTransactionId: reversal.transactionId, refund }
  })
  logger.info({ event: 'payment_reversal.approved', requestId, paymentId: result.paymentId, approverUid })
  void algolia.updateInvoice({ objectID: result.invoiceId, status: result.status, balance: Number(result.balance) })
  return result
}

async function decideWithoutExecuting(
  kind: 'payment' | 'invoice',
  requestId: string,
  uid: string,
  role: string,
  how: 'REJECTED' | 'CANCELLED',
  notes: string | undefined,
  now: Date,
) {
  const table = kind === 'payment' ? 'paymentReversalRequest' : 'invoiceAdjustmentRequest'
  await runFinancialTransaction({ actorUid: uid }, async (tx) => {
    const repo = tx[table] as unknown as {
      findUnique(a: unknown): Promise<{ id: string; status: string; requestedByUid: string; reason: string } | null>
      updateMany(a: unknown): Promise<{ count: number }>
    }
    const found = await repo.findUnique({ where: { id: requestId } })
    if (!found) throw new FinancialError('NOT_FOUND', 404, 'That request does not exist.')
    if (how === 'CANCELLED') {
      if (found.requestedByUid !== uid) throw new FinancialError('FORBIDDEN', 403, 'Only the person who asked can withdraw a request.')
    } else {
      if (found.requestedByUid === uid) throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this, so someone else must decide it.')
      if (!notes?.trim()) throw new FinancialError('VALIDATION_ERROR', 422, 'Say why it is being rejected.')
    }
    const claim = await repo.updateMany({
      where: { id: requestId, status: 'REQUESTED' },
      data: { status: how, decidedByUid: uid, decidedAt: now, decisionNotes: notes?.trim() || null },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This request has already been decided.')
    await auditService.recordFinancial(tx, {
      action: `finance.${kind === 'payment' ? 'payment_reversal' : 'invoice_adjustment'}_${how.toLowerCase()}`,
      entityType: kind === 'payment' ? 'PaymentReversalRequest' : 'InvoiceAdjustmentRequest',
      entityId: requestId, actorUid: uid, actorRole: role, reason: notes?.trim() || found.reason,
    })
  })
}

export const rejectPaymentReversal = (id: string, uid: string, role: string, notes: string, now: Date = new Date()) =>
  decideWithoutExecuting('payment', id, uid, role, 'REJECTED', notes, now)
export const cancelPaymentReversal = (id: string, uid: string, role: string, now: Date = new Date()) =>
  decideWithoutExecuting('payment', id, uid, role, 'CANCELLED', undefined, now)

// ─────────────────────────────────────────────────────────────────────────────
// INVOICE VOID AND CREDIT NOTE
// ─────────────────────────────────────────────────────────────────────────────

export async function requestInvoiceVoid(data: { invoiceId: string; reason: string }, actorUid: string, actorRole: string) {
  const reason = cleanReason(data.reason)
  const request = await runFinancialTransaction({ actorUid }, async (tx) => {
    const invoice = await tx.invoice.findUnique({
      where: { id: data.invoiceId },
      select: { id: true, invoiceNumber: true, status: true, paidAmount: true },
    })
    if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'That invoice does not exist.')
    if (invoice.status === 'VOID') throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has already been voided.')
    if (gt(invoice.paidAmount, ZERO)) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `Invoice ${invoice.invoiceNumber} has MWK ${Number(invoice.paidAmount).toFixed(2)} paid on it. Reverse those payments (and any credit used) first, then void it.`,
      )
    }
    let created
    try {
      created = await tx.invoiceAdjustmentRequest.create({
        data: { invoiceId: invoice.id, kind: 'VOID', reason, requestedByUid: actorUid },
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new FinancialError('STATE_CONFLICT', 409, `A void of invoice ${invoice.invoiceNumber} is already waiting for approval.`)
      }
      throw err
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.invoice_void_requested', entityType: 'Invoice', entityId: invoice.id, actorUid, actorRole,
      after: { requestId: created.id }, reason,
    })
    return created
  })
  logger.info({ event: 'invoice_void.requested', requestId: request.id, invoiceId: data.invoiceId, actorUid })
  return request
}

export async function requestCreditNote(
  data: { invoiceId: string; lineItemId: string; amount: MoneyLike; reason: string },
  actorUid: string,
  actorRole: string,
) {
  const reason = cleanReason(data.reason)
  const amount = round2(data.amount)
  if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'The credit note amount must be more than zero.')
  const request = await runFinancialTransaction({ actorUid }, async (tx) => {
    const invoice = await tx.invoice.findUnique({
      where: { id: data.invoiceId },
      include: { lineItems: { where: { id: data.lineItemId } } },
    })
    if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'That invoice does not exist.')
    if (invoice.status === 'VOID') throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has been voided.')
    const line = invoice.lineItems[0]
    if (!line) throw new FinancialError('NOT_FOUND', 404, 'That fee is not on this invoice.')
    assertCreditNoteFits(amount, line, invoice)
    const created = await tx.invoiceAdjustmentRequest.create({
      data: {
        invoiceId: invoice.id, kind: 'CREDIT_NOTE', lineItemId: line.id, amount: amount.toFixed(2),
        reason, requestedByUid: actorUid,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.credit_note_requested', entityType: 'Invoice', entityId: invoice.id, actorUid, actorRole,
      after: { requestId: created.id, lineItemId: line.id, amount: toNumber(amount) }, reason,
    })
    return created
  })
  logger.info({ event: 'credit_note.requested', requestId: request.id, invoiceId: data.invoiceId, actorUid })
  return request
}

/** A credit note cannot reduce a fee below what is paid on it, nor the invoice below what is paid on it. */
export function assertCreditNoteFits(
  amount: MoneyLike,
  line: { feeName: string; balance: MoneyLike; amount: MoneyLike },
  invoice: { balance: MoneyLike; invoiceNumber: string },
) {
  if (!gt(line.amount, ZERO)) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'A credit note can only reduce a fee, not another credit note.')
  }
  if (!lte(amount, line.balance)) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `${line.feeName} only has MWK ${Number(line.balance).toFixed(2)} still to pay. A credit note cannot take it below what was paid; refund the excess instead.`,
    )
  }
  if (!lte(amount, invoice.balance)) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `Invoice ${invoice.invoiceNumber} only has MWK ${Number(invoice.balance).toFixed(2)} still to pay.`,
    )
  }
}

/** Approve and carry out a void or a credit note. */
export async function approveInvoiceAdjustment(
  requestId: string,
  approverUid: string,
  approverRole: string,
  notes?: string,
  now: Date = new Date(),
) {
  const today = schoolDayOf(now)
  const result = await runFinancialTransaction({ actorUid: approverUid }, async (tx) => {
    const found = await tx.invoiceAdjustmentRequest.findUnique({ where: { id: requestId } })
    if (!found) throw new FinancialError('NOT_FOUND', 404, 'That request does not exist.')
    if (found.requestedByUid === approverUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this, so someone else must approve it.')
    }
    if (found.status !== 'REQUESTED') throw new FinancialError('STATE_CONFLICT', 409, 'This request has already been decided.')

    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${found.invoiceId} FOR UPDATE`
    const claim = await tx.invoiceAdjustmentRequest.updateMany({
      where: { id: requestId, status: 'REQUESTED' },
      data: { status: 'APPROVED', decidedByUid: approverUid, decidedAt: now, decisionNotes: notes?.trim() || null },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This request has already been decided.')

    const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: found.invoiceId }, include: { lineItems: true } })
    if (invoice.status === 'VOID') throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has already been voided.')
    const posts = invoice.recognitionStatus !== 'NOT_POSTED'
    const resolver = createMappingResolver(tx)

    if (found.kind === 'VOID') {
      const applications = await tx.creditApplication.count({ where: { invoiceId: invoice.id, reversedAt: null } })
      if (gt(invoice.paidAmount, ZERO) || applications > 0) {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          `Invoice ${invoice.invoiceNumber} now has payments or credit on it. Reverse those first, then void it.`,
        )
      }
      const voided = await tx.invoice.updateMany({
        where: { id: invoice.id, status: { not: 'VOID' } },
        data: {
          status: 'VOID', balance: 0, voidedAt: now, voidedByUid: approverUid, voidReason: found.reason,
          version: { increment: 1 },
        },
      })
      if (voided.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This invoice has already been voided.')
      // [P3-F2, I-159] Nothing is owed on a void invoice, so its unpaid instalments go.
      await resyncInstallmentPlan(tx, invoice.id, ZERO, { actorUid: approverUid, actorRole: approverRole, now })
      // [P3-08] What a sponsor owes on this invoice goes with it; refused when the sponsor has already paid on it.
      const sponsorCharge = await voidChargeForInvoice(tx, invoice.id, now)

      // [P9-04] An invoice from before accrual may have had credit taken off its total but not off its fees: a void posts
      // from the fees, so it would take more off the receivable than was ever put there.
      if (posts && !eq(sum(invoice.lineItems.map((l) => l.amount)), invoice.totalAmount)) {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          `The fees on invoice ${invoice.invoiceNumber} add up to more than its total, so it cannot be voided. Use credit notes to bring what is owed to zero.`,
        )
      }

      let transactionId: string | null = null
      if (posts) {
        const keys = invoice.lineItems.map((l) => l.revenueMappingKey).filter((k): k is string => Boolean(k))
        const codes = await receivablesCodes(resolver, keys)
        const plan = voidPlan(
          invoice.lineItems,
          { codes, studentId: invoice.studentId, sponsorId: sponsorCharge?.sponsorId ?? null },
          invoice.invoiceNumber,
          `Invoice ${invoice.invoiceNumber} voided: ${found.reason}`.slice(0, 200),
        )
        if (plan) {
          const posted = await financialRegister.recordAndPost(tx, {
            type: 'INVOICE_VOID' as FinancialTransactionType,
            sourceType: 'INVOICE',
            sourceId: invoice.id,
            eventKey: 'VOID',
            direction: 'NONE',
            amount: invoice.totalAmount,
            occurredAt: now,
            actorUid: approverUid, actorRole: approverRole, approvedByUid: approverUid,
            partyType: 'STUDENT', partyId: invoice.studentId,
          }, plan)
          transactionId = posted.transactionId
        }
      }
      await tx.invoiceAdjustmentRequest.update({ where: { id: requestId }, data: { transactionId } })
      await auditService.recordFinancial(tx, {
        action: 'finance.invoice_voided', entityType: 'Invoice', entityId: invoice.id,
        actorUid: approverUid, actorRole: approverRole, ...(transactionId ? { financialTransactionId: transactionId } : {}),
        before: { status: invoice.status, totalAmount: toNumber(invoice.totalAmount), balance: toNumber(invoice.balance) },
        after: { status: 'VOID', balance: 0, posted: posts, requestedByUid: found.requestedByUid }, reason: found.reason,
      })
      return { invoiceId: invoice.id, status: 'VOID', balance: ZERO, kind: 'VOID' as const }
    }

    // CREDIT NOTE
    const target = invoice.lineItems.find((l) => l.id === found.lineItemId)
    if (!target || found.amount === null) throw new FinancialError('NOT_FOUND', 404, 'The fee for this credit note is no longer on the invoice.')
    const amount = round2(found.amount)
    assertCreditNoteFits(amount, target, invoice)
    const note = creditNoteLine(target, amount)
    const line = await tx.invoiceLineItem.create({
      data: {
        invoiceId: invoice.id,
        kind: 'ADJUSTMENT',
        feeStructureId: null,
        feeName: `Credit note: ${target.feeName}`,
        feeCategory: target.feeCategory,
        revenueMappingKey: target.revenueMappingKey,
        grossAmount: posts ? note.amount : null,
        discountShare: 0,
        sponsorFundedShare: 0,
        amount: note.amount,
        paidAmount: 0,
        balance: note.amount,
        recognitionDate: posts ? target.recognitionDate : null,
        recognisedAmount: posts ? note.recognisedAmount : 0,
      },
    })
    const newBalance = add(invoice.balance, note.amount)
    const status = storedStatusAfter({ current: invoice.status, paid: invoice.paidAmount, balance: newBalance })
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        subtotal: { increment: note.amount.toFixed(2) },
        totalAmount: { increment: note.amount.toFixed(2) },
        balance: { increment: note.amount.toFixed(2) },
        status,
        version: { increment: 1 },
      },
    })
    // [P3-F2, I-159] The unpaid instalments shrink with the fee.
    await resyncInstallmentPlan(tx, invoice.id, newBalance, { actorUid: approverUid, actorRole: approverRole, now })

    let transactionId: string | null = null
    if (posts && target.revenueMappingKey) {
      const codes = await receivablesCodes(resolver, [target.revenueMappingKey])
      const description = `Credit note on invoice ${invoice.invoiceNumber}: ${target.feeName}`
      const plan = recognitionPlan(
        [{ amount: note.amount, sponsorFundedShare: 0, revenueMappingKey: target.revenueMappingKey, recognitionDay: note.recognitionDay }],
        { codes, studentId: invoice.studentId, sponsorId: null, postingDay: today },
        invoice.invoiceNumber,
        description,
      )
      if (plan) {
        const posted = await financialRegister.recordAndPost(tx, {
          type: 'INVOICE_ADJUSTMENT' as FinancialTransactionType,
          sourceType: 'INVOICE',
          sourceId: invoice.id,
          eventKey: `CREDIT_NOTE:${requestId}`,
          direction: 'NONE',
          amount: amount,
          occurredAt: now,
          actorUid: approverUid, actorRole: approverRole, approvedByUid: approverUid,
          partyType: 'STUDENT', partyId: invoice.studentId,
        }, plan)
        transactionId = posted.transactionId
      }
      await assertFeeLinesAddUp(tx, invoice.id)
    }
    await tx.invoiceAdjustmentRequest.update({ where: { id: requestId }, data: { resultLineItemId: line.id, transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.credit_note_issued', entityType: 'Invoice', entityId: invoice.id,
      actorUid: approverUid, actorRole: approverRole, ...(transactionId ? { financialTransactionId: transactionId } : {}),
      before: { totalAmount: toNumber(invoice.totalAmount), balance: toNumber(invoice.balance), status: invoice.status },
      after: {
        lineId: line.id, amount: toNumber(amount), totalAmount: toNumber(add(invoice.totalAmount, note.amount)),
        balance: toNumber(newBalance), status, posted: posts, requestedByUid: found.requestedByUid,
      },
      reason: found.reason,
    })
    return { invoiceId: invoice.id, status, balance: newBalance, kind: 'CREDIT_NOTE' as const }
  })
  logger.info({ event: 'invoice_adjustment.approved', requestId, kind: result.kind, approverUid })
  void algolia.updateInvoice({ objectID: result.invoiceId, status: result.status, balance: Number(result.balance) })
  return result
}

export const rejectInvoiceAdjustment = (id: string, uid: string, role: string, notes: string, now: Date = new Date()) =>
  decideWithoutExecuting('invoice', id, uid, role, 'REJECTED', notes, now)
export const cancelInvoiceAdjustment = (id: string, uid: string, role: string, now: Date = new Date()) =>
  decideWithoutExecuting('invoice', id, uid, role, 'CANCELLED', undefined, now)
