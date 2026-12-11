/**
 * apps/web/src/server/services/refundService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-07 (D-22, SM-15, SoD-03; PR-05; INV-04; X-19; Part 4 §4.2).
 * [PURPOSE]: Giving a student's credit back, behind finance.v2.receivables.
 *
 *   REQUEST (Finance). Names one credit, an amount no larger than what is left of it, how it will be paid and from which
 *   registered account (one that is allowed to pay refunds). Numbered RFD-YYYY-00000.
 *   APPROVE (High Rank, never the requester). The credit is CLAIMED in one statement (status OPEN and enough left): its
 *   remaining amount goes down and its refunded amount goes up, so the money can no longer be spent on an invoice. The
 *   ledger moves it from student credit to refunds payable (PR-05, first half).
 *   PAY (Finance, never the approver). The account is checked again, a reference is required unless the refund is cash, and
 *   the ledger moves it from refunds payable to the paying account (PR-05, second half).
 *   Reject or withdraw only while it is still REQUESTED: nothing has moved yet.
 *
 * A refund of a reversed payment (source PAYMENT_REVERSAL) is not offered: see decision I-140.
 */

import 'server-only'
import type { FinancialTransactionType, PaymentMethod } from '@prisma/client'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { gt, lte, round2, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { journalLinesFrom } from '@/server/services/invoiceAccrualService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { paidAtInstant, daysBefore } from '@/lib/businessDay'
import * as auditService from '@/server/services/auditService'
import { schoolDayOf } from '@shared/utils/assignment'

export const REFUND_COUNTER_KEY = 'RFD'
export const REFUND_METHODS: readonly string[] = ['CASH', 'BANK_TRANSFER', 'CHEQUE', 'AIRTEL_MONEY', 'TNM_MPAMBA']
const REASON_MIN = 5
/** A refund is paid for a day no earlier than this many days back, so a late "paid on" cannot reach into a closed month by accident. */
const PAID_ON_MAX_DAYS_BACK = 7

export const formatRefundNumber = (year: number, value: number) => `RFD-${year}-${String(value).padStart(5, '0')}`

// ─── PURE ────────────────────────────────────────────────────────────────────

/** PR-05, approval: Dr student credit / Cr refunds payable. */
export function refundApprovalPlan(input: {
  studentCreditCode: string; refundsPayableCode: string; amount: MoneyLike; studentId: string; reference: string; description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference, description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.studentCreditCode, signed: amount, party: 'STUDENT' as const },
        { code: input.refundsPayableCode, signed: amount.negated(), party: 'STUDENT' as const },
      ],
      input.studentId, null, input.description,
    ),
  }
}

/** PR-05, payment: Dr refunds payable / Cr the paying account. */
export function refundPaymentPlan(input: {
  refundsPayableCode: string; accountLedgerCode: string; amount: MoneyLike; studentId: string; reference: string; description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference, description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.refundsPayableCode, signed: amount, party: 'STUDENT' as const },
        { code: input.accountLedgerCode, signed: amount.negated() },
      ],
      input.studentId, null, input.description,
    ),
  }
}

/**
 * [P3-F1] A payment that was reversed because the money must go back to the payer. The reversal took the cash off the
 * account it was received into; this puts it back on hand as money owed to the payer: Dr that account / Cr refunds payable.
 * Paying the refund later is PR-05 as usual (Dr refunds payable / Cr the paying account).
 */
export function reversalRefundHoldPlan(input: {
  receivingAccountCode: string; refundsPayableCode: string; amount: MoneyLike; studentId: string; reference: string; description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference, description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.receivingAccountCode, signed: amount },
        { code: input.refundsPayableCode, signed: amount.negated(), party: 'STUDENT' as const },
      ],
      input.studentId, null, input.description,
    ),
  }
}

// ─── ACCOUNT CHECK ───────────────────────────────────────────────────────────

type AccountReader = {
  financialAccount: {
    findUnique(a: unknown): Promise<{
      id: string; displayName: string; status: string; currency: string; allowedUses: string[]; supportedMethods: string[]
      ledgerAccount: { code: string } | null
    } | null>
  }
}

export type RefundAccountReader = AccountReader
/** [P3-F1] Also used when a payment reversal asks for the money to go back to the payer. */
export const assertRefundAccount = (tx: AccountReader, id: string, method: string) => payingAccount(tx, id, method)

async function payingAccount(tx: AccountReader, id: string, method: string) {
  const account = await tx.financialAccount.findUnique({
    where: { id },
    select: {
      id: true, displayName: true, status: true, currency: true, allowedUses: true, supportedMethods: true,
      ledgerAccount: { select: { code: true } },
    },
  })
  if (!account) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  if (account.status !== 'ACTIVE') throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not active.`)
  if (!account.allowedUses.includes('REFUNDS')) {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not set up to pay refunds.`)
  }
  if (account.currency !== 'MWK') {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} holds ${account.currency}. Refunds are paid in MWK.`)
  }
  if (!account.supportedMethods.includes(method)) {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} does not pay by this method.`)
  }
  if (!account.ledgerAccount) {
    throw new FinancialError('NOT_CONFIGURED', 422, `${account.displayName} is not linked to a ledger account.`)
  }
  return { ...account, ledgerCode: account.ledgerAccount.code }
}

const reasonOf = (raw: string) => {
  const r = (raw ?? '').trim()
  if (r.length < REASON_MIN) throw new FinancialError('VALIDATION_ERROR', 422, `Give a reason of at least ${REASON_MIN} characters.`)
  return r.slice(0, 500)
}

// ─── REQUEST ─────────────────────────────────────────────────────────────────

export async function requestRefund(
  data: { studentCreditId: string; amount: MoneyLike; method: string; financialAccountId: string; reason: string },
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const amount = round2(data.amount)
  if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'The refund amount must be more than zero.')
  if (!REFUND_METHODS.includes(data.method)) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'Choose how the refund will be paid.')
  }
  const reason = reasonOf(data.reason)
  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const credit = await tx.studentCredit.findUnique({ where: { id: data.studentCreditId } })
    if (!credit) throw new FinancialError('NOT_FOUND', 404, 'That credit does not exist.')
    if (credit.status !== 'OPEN') throw new FinancialError('STATE_CONFLICT', 409, 'That credit has no money left to refund.')
    if (!lte(amount, credit.amount)) {
      throw new FinancialError('VALIDATION_ERROR', 422, `Only MWK ${Number(credit.amount).toFixed(2)} of this credit is left.`)
    }
    // Refunds already waiting count against what is left, so two requests cannot both ask for all of it.
    const waiting = await tx.refund.aggregate({
      where: { studentCreditId: credit.id, status: { in: ['REQUESTED'] } }, _sum: { amount: true },
    })
    const alreadyAsked = round2(waiting._sum.amount ?? 0)
    if (!lte(amount.plus(alreadyAsked), credit.amount)) {
      throw new FinancialError(
        'VALIDATION_ERROR', 422,
        `MWK ${alreadyAsked.toFixed(2)} of this credit is already asked for in another refund. Only MWK ${round2(credit.amount).minus(alreadyAsked).toFixed(2)} more can be requested.`,
      )
    }
    await payingAccount(tx as unknown as AccountReader, data.financialAccountId, data.method)

    const year = Number(schoolDayOf(now).slice(0, 4))
    const refundNumber = formatRefundNumber(year, await nextNumber(tx, REFUND_COUNTER_KEY, year))
    const refund = await tx.refund.create({
      data: {
        refundNumber, studentId: credit.studentId, source: 'CREDIT', studentCreditId: credit.id,
        amount: amount.toFixed(2), method: data.method as PaymentMethod, financialAccountId: data.financialAccountId,
        reason, requestedByUid: actorUid, requestedAt: now,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.refund_requested', entityType: 'Refund', entityId: refund.id, actorUid, actorRole,
      after: { refundNumber, amount: toNumber(amount), studentCreditId: credit.id, method: data.method }, reason,
    })
    return refund
  })
}

// ─── APPROVE ─────────────────────────────────────────────────────────────────

export async function approveRefund(
  refundId: string,
  approverUid: string,
  approverRole: string,
  notes?: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  return runFinancialTransaction({ actorUid: approverUid, idempotency: opts.idempotency }, async (tx) => {
    const refund = await tx.refund.findUnique({ where: { id: refundId } })
    if (!refund) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
    if (refund.requestedByUid === approverUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this refund, so someone else must approve it.')
    }
    if (refund.status !== 'REQUESTED') throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been decided.')
    if (!refund.studentCreditId) {
      throw new FinancialError('STATE_CONFLICT', 409, 'Only refunds of student credit can be approved here.')
    }

    const claimed = await tx.refund.updateMany({
      where: { id: refundId, status: 'REQUESTED' },
      data: { status: 'APPROVED', approvedByUid: approverUid, approvedAt: now, decisionNotes: notes?.trim() || null, version: { increment: 1 } },
    })
    if (claimed.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been decided.')

    // The credit is claimed in one statement: it must still be open and still hold the amount (X-18, X-19).
    const amount = round2(refund.amount)
    const credit = await tx.$executeRaw`
      UPDATE "student_credits"
         SET "amount" = "amount" - ${amount.toFixed(2)}::numeric,
             "refundedAmount" = "refundedAmount" + ${amount.toFixed(2)}::numeric,
             "status" = CASE WHEN "amount" - ${amount.toFixed(2)}::numeric = 0 THEN 'REFUNDED'::"StudentCreditStatus" ELSE "status" END,
             "version" = "version" + 1
       WHERE "id" = ${refund.studentCreditId} AND "status" = 'OPEN' AND "amount" >= ${amount.toFixed(2)}::numeric`
    if (credit !== 1) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'The credit no longer has enough left for this refund (it was used on an invoice or refunded in the meantime).',
      )
    }

    const resolver = createMappingResolver(tx)
    const [studentCreditCode, refundsPayableCode] = await Promise.all([
      resolver.code('LIAB.STUDENT_CREDIT'), resolver.code('LIAB.REFUNDS_PAYABLE'),
    ])
    const description = `Refund ${refund.refundNumber} approved`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'STUDENT_REFUND' as FinancialTransactionType,
      sourceType: 'REFUND', sourceId: refund.id, eventKey: 'APPROVE', direction: 'NONE',
      amount, occurredAt: now, actorUid: approverUid, actorRole: approverRole, approvedByUid: approverUid,
      partyType: 'STUDENT', partyId: refund.studentId,
    }, refundApprovalPlan({
      studentCreditCode, refundsPayableCode, amount, studentId: refund.studentId, reference: refund.refundNumber, description,
    }))
    await tx.refund.update({ where: { id: refundId }, data: { approvalTransactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.refund_approved', entityType: 'Refund', entityId: refund.id, actorUid: approverUid, actorRole: approverRole,
      financialTransactionId: posted.transactionId,
      after: { refundNumber: refund.refundNumber, amount: toNumber(amount), requestedByUid: refund.requestedByUid }, reason: notes?.trim() || undefined,
    })
    return tx.refund.findUniqueOrThrow({ where: { id: refundId } })
  })
}

// ─── REJECT / WITHDRAW ───────────────────────────────────────────────────────

async function closeRequested(refundId: string, uid: string, role: string, how: 'REJECTED' | 'CANCELLED', notes: string | undefined, now: Date) {
  return runFinancialTransaction({ actorUid: uid }, async (tx) => {
    const refund = await tx.refund.findUnique({ where: { id: refundId } })
    if (!refund) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
    if (how === 'CANCELLED') {
      if (refund.requestedByUid !== uid) throw new FinancialError('FORBIDDEN', 403, 'Only the person who asked can withdraw a refund request.')
    } else {
      if (refund.requestedByUid === uid) throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this refund, so someone else must decide it.')
      if (!notes?.trim()) throw new FinancialError('VALIDATION_ERROR', 422, 'Say why it is being rejected.')
    }
    const claim = await tx.refund.updateMany({
      where: { id: refundId, status: 'REQUESTED' },
      data: { status: how, decidedByUid: uid, decidedAt: now, decisionNotes: notes?.trim() || null, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already moved on, so it can no longer be changed.')
    await auditService.recordFinancial(tx, {
      action: `finance.refund_${how.toLowerCase()}`, entityType: 'Refund', entityId: refundId, actorUid: uid, actorRole: role,
      reason: notes?.trim() || refund.reason,
    })
    return tx.refund.findUniqueOrThrow({ where: { id: refundId } })
  })
}

export const rejectRefund = (id: string, uid: string, role: string, notes: string, now: Date = new Date()) =>
  closeRequested(id, uid, role, 'REJECTED', notes, now)
export const cancelRefund = (id: string, uid: string, role: string, now: Date = new Date()) =>
  closeRequested(id, uid, role, 'CANCELLED', undefined, now)

// ─── PAY ─────────────────────────────────────────────────────────────────────

export async function payRefund(
  data: { refundId: string; reference?: string; paidAt?: string; financialAccountId?: string; method?: string },
  payerUid: string,
  payerRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const today = schoolDayOf(now)
  if (data.paidAt && (data.paidAt > today || daysBefore(today, data.paidAt) > PAID_ON_MAX_DAYS_BACK)) {
    throw new FinancialError('VALIDATION_ERROR', 422, `The payment date cannot be in the future or more than ${PAID_ON_MAX_DAYS_BACK} days ago.`)
  }
  const paidAt = paidAtInstant(data.paidAt, now)
  return runFinancialTransaction({ actorUid: payerUid, idempotency: opts.idempotency }, async (tx) => {
    const refund = await tx.refund.findUnique({ where: { id: data.refundId } })
    if (!refund) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
    if (refund.approvedByUid === payerUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You approved this refund, so someone else must pay it.')
    }
    if (refund.status !== 'APPROVED') {
      throw new FinancialError('STATE_CONFLICT', 409, refund.status === 'PAID' ? 'This refund has already been paid.' : 'This refund is not approved, so it cannot be paid.')
    }
    const method = data.method ?? refund.method
    if (!REFUND_METHODS.includes(method)) throw new FinancialError('VALIDATION_ERROR', 422, 'Choose how the refund was paid.')
    const reference = data.reference?.trim() || null
    if (method !== 'CASH' && !reference) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Enter the bank, mobile money or cheque reference of this refund.')
    }
    const account = await payingAccount(tx as unknown as AccountReader, data.financialAccountId ?? refund.financialAccountId, method)
    await assertDateOpen(tx, paidAt)

    const claimed = await tx.refund.updateMany({
      where: { id: refund.id, status: 'APPROVED' },
      data: {
        status: 'PAID', paidByUid: payerUid, paidAt, reference, method: method as PaymentMethod,
        financialAccountId: account.id, version: { increment: 1 },
      },
    })
    if (claimed.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been paid.')

    const amount = round2(refund.amount)
    const refundsPayableCode = await createMappingResolver(tx).code('LIAB.REFUNDS_PAYABLE')
    const description = `Refund ${refund.refundNumber} paid`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'STUDENT_REFUND' as FinancialTransactionType,
      sourceType: 'REFUND', sourceId: refund.id, eventKey: 'PAY', direction: 'OUT',
      amount, occurredAt: paidAt, actorUid: payerUid, actorRole: payerRole, approvedByUid: refund.approvedByUid ?? undefined,
      partyType: 'STUDENT', partyId: refund.studentId, financialAccountId: account.id,
    }, refundPaymentPlan({
      refundsPayableCode, accountLedgerCode: account.ledgerCode, amount, studentId: refund.studentId,
      reference: refund.refundNumber, description,
    }))
    await tx.refund.update({ where: { id: refund.id }, data: { paymentTransactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.refund_paid', entityType: 'Refund', entityId: refund.id, actorUid: payerUid, actorRole: payerRole,
      financialTransactionId: posted.transactionId,
      after: { refundNumber: refund.refundNumber, amount: toNumber(amount), method, accountId: account.id, reference },
    })
    return tx.refund.findUniqueOrThrow({ where: { id: refund.id } })
  })
}

// ─── OPENED BY A PAYMENT REVERSAL ────────────────────────────────────────────

/**
 * [P3-F1, I-140] Called inside the transaction that approves a payment reversal which asked for the money back.
 * The reversal approver is the refund's approver (the requester of the reversal is the refund's requester, and they are
 * never the same person), so the refund starts APPROVED and waits for a third person to pay it. One per payment (unique index).
 */
export async function openRefundForReversal(
  tx: FinancialTx,
  input: {
    payment: { id: string; amount: MoneyLike; financialAccountId: string | null; paymentNumber: string | null }
    studentId: string; method: string; refundAccountId: string; reason: string
    requestedByUid: string; approverUid: string; approverRole: string; now: Date
  },
) {
  if (!REFUND_METHODS.includes(input.method)) throw new FinancialError('VALIDATION_ERROR', 422, 'Choose how the refund will be paid.')
  if (!input.payment.financialAccountId) {
    throw new FinancialError('STATE_CONFLICT', 409, 'This payment has no receiving account, so its money cannot be put back on hand for a refund.')
  }
  const payer = await payingAccount(tx as unknown as AccountReader, input.refundAccountId, input.method)
  const receiving = await tx.financialAccount.findUnique({
    where: { id: input.payment.financialAccountId },
    select: { id: true, displayName: true, status: true, currency: true, allowedUses: true, supportedMethods: true, ledgerAccount: { select: { code: true } } },
  })
  if (!receiving?.ledgerAccount) {
    throw new FinancialError('NOT_CONFIGURED', 422, 'The account this payment was received into is not linked to a ledger account.')
  }
  const amount = round2(input.payment.amount)
  const year = Number(schoolDayOf(input.now).slice(0, 4))
  const refundNumber = formatRefundNumber(year, await nextNumber(tx, REFUND_COUNTER_KEY, year))
  let refund
  try {
    refund = await tx.refund.create({
      data: {
        refundNumber, studentId: input.studentId, source: 'PAYMENT_REVERSAL', paymentId: input.payment.id,
        amount: amount.toFixed(2), method: input.method as PaymentMethod, financialAccountId: payer.id,
        reason: input.reason, status: 'APPROVED', requestedByUid: input.requestedByUid, requestedAt: input.now,
        approvedByUid: input.approverUid, approvedAt: input.now,
      },
    })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      throw new FinancialError('STATE_CONFLICT', 409, 'A refund for this payment already exists.')
    }
    throw err
  }
  const refundsPayableCode = await createMappingResolver(tx).code('LIAB.REFUNDS_PAYABLE')
  const description = `Refund ${refundNumber}: payment ${input.payment.paymentNumber ?? input.payment.id} reversed, money owed to the payer`
  const posted = await financialRegister.recordAndPost(tx, {
    type: 'STUDENT_REFUND' as FinancialTransactionType,
    sourceType: 'REFUND', sourceId: refund.id, eventKey: 'APPROVE', direction: 'IN',
    amount, occurredAt: input.now, actorUid: input.approverUid, actorRole: input.approverRole, approvedByUid: input.approverUid,
    partyType: 'STUDENT', partyId: input.studentId, financialAccountId: receiving.id,
  }, reversalRefundHoldPlan({
    receivingAccountCode: receiving.ledgerAccount.code, refundsPayableCode, amount, studentId: input.studentId,
    reference: refundNumber, description,
  }))
  await tx.refund.update({ where: { id: refund.id }, data: { approvalTransactionId: posted.transactionId } })
  return { refundId: refund.id, refundNumber, amount }
}

// ─── READ ────────────────────────────────────────────────────────────────────

export interface RefundFilter { studentId?: string; status?: string }

/** Refunds for the Credits & refunds screen, newest first. */
export async function listRefunds(filter: RefundFilter = {}) {
  const rows = await prisma.refund.findMany({
    where: {
      ...(filter.studentId ? { studentId: filter.studentId } : {}),
      ...(filter.status ? { status: filter.status as 'REQUESTED' } : {}),
    },
    orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
    take: 200,
    include: {
      student: { select: { firstName: true, lastName: true } },
      financialAccount: { select: { displayName: true } },
    },
  })
  logger.debug({ event: 'refunds.listed', count: rows.length })
  return rows
}
