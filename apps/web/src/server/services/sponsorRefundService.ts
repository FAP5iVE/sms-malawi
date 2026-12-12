/**
 * apps/web/src/server/services/sponsorRefundService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3 follow-up (I-153; PR-05 for sponsors; SoD-03; Part 4 §4.4).
 * [PURPOSE]: Give a sponsor back money it paid in advance that no charge has used.
 *
 *   REQUEST   Finance asks: which sponsor payment, how much (no more than the advance still held on it, less what other open
 *             requests already ask for), how it will be paid and from which account.
 *   APPROVE   A different High Rank person. In one conditional UPDATE the amount is moved from "held" to "refunded" on the
 *             payment (`refundedAmount`), so the same money cannot also be allocated to a charge or refunded twice.
 *             Posts Dr Sponsor funds in advance / Cr Refunds payable (party: the sponsor).
 *   PAY       A third person (never the approver; the requester may pay). Posts Dr Refunds payable / Cr the paying account.
 *   Reject and withdraw only while REQUESTED. After approval the money is already out of the advance, so there is no cancel.
 *   Only money held in advance can be given back here. Money that already settled a charge is not an advance; if an invoice is
 *   wrong, use a credit note or a reversal (P3-06) first.
 *
 * Ledger rows use the existing SPONSOR_PAYMENT type and source, with event keys REFUND-APPROVE:<id> and REFUND-PAY:<id>, so the
 * register's "one event once" rule (UQ-04) covers them.
 */

import 'server-only'
import type { FinancialTransactionType, PaymentMethod } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { gt, lte, round2, sub, sum, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { paidAtInstant, daysBefore } from '@/lib/businessDay'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { journalLinesFrom } from '@/server/services/invoiceAccrualService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import { assertRefundAccount, REFUND_METHODS, type RefundAccountReader } from '@/server/services/refundService'
import * as auditService from '@/server/services/auditService'
import { schoolDayOf } from '@shared/utils/assignment'

export const SPONSOR_REFUND_COUNTER_KEY = 'SRF'
export const formatSponsorRefundNumber = (year: number, value: number) => `SRF-${year}-${String(value).padStart(5, '0')}`
const REASON_MIN = 5
const PAID_ON_MAX_DAYS_BACK = 7

// ─── PURE ────────────────────────────────────────────────────────────────────

/** The advance still held on a sponsor payment: what came in, less what charges used, less what has gone back. */
export const advanceHeld = (p: { amount: MoneyLike; allocatedAmount: MoneyLike; refundedAmount: MoneyLike }) =>
  round2(sub(sub(p.amount, p.allocatedAmount), p.refundedAmount))

/** Approval: Dr Sponsor funds in advance / Cr Refunds payable. */
export function sponsorRefundApprovalPlan(input: {
  advanceCode: string; refundsPayableCode: string; amount: MoneyLike; sponsorId: string; reference: string; description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference, description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.advanceCode, signed: amount, party: 'SPONSOR' as const },
        { code: input.refundsPayableCode, signed: amount.negated(), party: 'SPONSOR' as const },
      ],
      '', input.sponsorId, input.description,
    ),
  }
}

/** Payment: Dr Refunds payable / Cr the paying account. */
export function sponsorRefundPaymentPlan(input: {
  refundsPayableCode: string; accountLedgerCode: string; amount: MoneyLike; sponsorId: string; reference: string; description: string
}): PostingPlan {
  const amount = round2(input.amount)
  return {
    reference: input.reference, description: input.description,
    lines: journalLinesFrom(
      [
        { code: input.refundsPayableCode, signed: amount, party: 'SPONSOR' as const },
        { code: input.accountLedgerCode, signed: amount.negated() },
      ],
      '', input.sponsorId, input.description,
    ),
  }
}

const reasonOf = (raw: string) => {
  const r = (raw ?? '').trim()
  if (r.length < REASON_MIN) throw new FinancialError('VALIDATION_ERROR', 422, `Give a reason of at least ${REASON_MIN} characters.`)
  return r.slice(0, 500)
}

// ─── REQUEST ─────────────────────────────────────────────────────────────────

export async function requestSponsorRefund(
  data: { sponsorPaymentId: string; amount: MoneyLike; method: string; financialAccountId: string; reason: string },
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  const amount = round2(data.amount)
  if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 422, 'The refund amount must be more than zero.')
  if (!REFUND_METHODS.includes(data.method)) throw new FinancialError('VALIDATION_ERROR', 422, 'Choose how the refund will be paid.')
  const reason = reasonOf(data.reason)
  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const payment = await tx.sponsorPayment.findUnique({ where: { id: data.sponsorPaymentId } })
    if (!payment) throw new FinancialError('NOT_FOUND', 404, 'That sponsor payment does not exist.')
    const held = advanceHeld(payment)
    if (!gt(held, ZERO)) throw new FinancialError('STATE_CONFLICT', 409, 'This payment has no money held in advance to give back.')
    const waiting = await tx.sponsorRefund.aggregate({
      where: { sponsorPaymentId: payment.id, status: 'REQUESTED' }, _sum: { amount: true },
    })
    const alreadyAsked = round2(waiting._sum.amount ?? 0)
    if (!lte(amount.plus(alreadyAsked), held)) {
      throw new FinancialError(
        'VALIDATION_ERROR', 422,
        `Only MWK ${held.toFixed(2)} of this payment is held in advance` +
          (gt(alreadyAsked, ZERO) ? `, and MWK ${alreadyAsked.toFixed(2)} of it is already asked for in another refund.` : '.'),
      )
    }
    await assertRefundAccount(tx as unknown as RefundAccountReader, data.financialAccountId, data.method)

    const year = Number(schoolDayOf(now).slice(0, 4))
    const refundNumber = formatSponsorRefundNumber(year, await nextNumber(tx, SPONSOR_REFUND_COUNTER_KEY, year))
    const refund = await tx.sponsorRefund.create({
      data: {
        refundNumber, sponsorId: payment.sponsorId, sponsorPaymentId: payment.id, amount: amount.toFixed(2),
        method: data.method as PaymentMethod, financialAccountId: data.financialAccountId, reason, requestedByUid: actorUid, requestedAt: now,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.sponsor_refund_requested', entityType: 'SponsorRefund', entityId: refund.id, actorUid, actorRole,
      after: { refundNumber, amount: toNumber(amount), sponsorPaymentId: payment.id, method: data.method }, reason,
    })
    return refund
  })
}

// ─── APPROVE ─────────────────────────────────────────────────────────────────

export async function approveSponsorRefund(
  refundId: string,
  approverUid: string,
  approverRole: string,
  notes?: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
) {
  const now = opts.now ?? new Date()
  return runFinancialTransaction({ actorUid: approverUid, idempotency: opts.idempotency }, async (tx) => {
    const refund = await tx.sponsorRefund.findUnique({ where: { id: refundId } })
    if (!refund) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
    if (refund.requestedByUid === approverUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this refund, so someone else must approve it.')
    }
    if (refund.status !== 'REQUESTED') throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been decided.')

    const claimed = await tx.sponsorRefund.updateMany({
      where: { id: refundId, status: 'REQUESTED' },
      data: { status: 'APPROVED', approvedByUid: approverUid, approvedAt: now, decisionNotes: notes?.trim() || null, version: { increment: 1 } },
    })
    if (claimed.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been decided.')

    // The advance is claimed in one statement: it must still hold the amount (not allocated to a charge or refunded meanwhile).
    const amount = round2(refund.amount)
    const x = amount.toFixed(2)
    const took = await tx.$executeRaw`
      UPDATE "sponsor_payments" SET "refundedAmount" = "refundedAmount" + ${x}::numeric
       WHERE "id" = ${refund.sponsorPaymentId} AND "allocatedAmount" + "refundedAmount" + ${x}::numeric <= "amount"`
    if (took !== 1) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'The sponsor payment no longer holds enough in advance for this refund (it was allocated to a charge or refunded in the meantime).',
      )
    }

    const resolver = createMappingResolver(tx)
    const [advanceCode, refundsPayableCode] = await Promise.all([resolver.code('LIAB.SPONSOR_ADVANCE'), resolver.code('LIAB.REFUNDS_PAYABLE')])
    const description = `Sponsor refund ${refund.refundNumber} approved`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'SPONSOR_PAYMENT' as FinancialTransactionType,
      sourceType: 'SPONSOR_PAYMENT', sourceId: refund.sponsorPaymentId, eventKey: `REFUND-APPROVE:${refund.id}`, direction: 'NONE',
      amount, occurredAt: now, actorUid: approverUid, actorRole: approverRole, approvedByUid: approverUid,
      partyType: 'SPONSOR', partyId: refund.sponsorId,
    }, sponsorRefundApprovalPlan({ advanceCode, refundsPayableCode, amount, sponsorId: refund.sponsorId, reference: refund.refundNumber, description }))
    await tx.sponsorRefund.update({ where: { id: refundId }, data: { approvalTransactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.sponsor_refund_approved', entityType: 'SponsorRefund', entityId: refund.id, actorUid: approverUid, actorRole: approverRole,
      financialTransactionId: posted.transactionId,
      after: { refundNumber: refund.refundNumber, amount: toNumber(amount), requestedByUid: refund.requestedByUid }, reason: notes?.trim() || undefined,
    })
    return tx.sponsorRefund.findUniqueOrThrow({ where: { id: refundId } })
  })
}

// ─── REJECT / WITHDRAW ───────────────────────────────────────────────────────

async function closeRequested(refundId: string, uid: string, role: string, how: 'REJECTED' | 'CANCELLED', notes: string | undefined, now: Date) {
  return runFinancialTransaction({ actorUid: uid }, async (tx) => {
    const refund = await tx.sponsorRefund.findUnique({ where: { id: refundId } })
    if (!refund) throw new FinancialError('NOT_FOUND', 404, 'That refund does not exist.')
    if (how === 'CANCELLED') {
      if (refund.requestedByUid !== uid) throw new FinancialError('FORBIDDEN', 403, 'Only the person who asked can withdraw a refund request.')
    } else {
      if (refund.requestedByUid === uid) throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You asked for this refund, so someone else must decide it.')
      if (!notes?.trim()) throw new FinancialError('VALIDATION_ERROR', 422, 'Say why it is being rejected.')
    }
    const claim = await tx.sponsorRefund.updateMany({
      where: { id: refundId, status: 'REQUESTED' },
      data: { status: how, decidedByUid: uid, decidedAt: now, decisionNotes: notes?.trim() || null, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already moved on, so it can no longer be changed.')
    await auditService.recordFinancial(tx, {
      action: `finance.sponsor_refund_${how.toLowerCase()}`, entityType: 'SponsorRefund', entityId: refundId, actorUid: uid, actorRole: role,
      reason: notes?.trim() || refund.reason,
    })
    return tx.sponsorRefund.findUniqueOrThrow({ where: { id: refundId } })
  })
}

export const rejectSponsorRefund = (id: string, uid: string, role: string, notes: string, now: Date = new Date()) =>
  closeRequested(id, uid, role, 'REJECTED', notes, now)
export const cancelSponsorRefund = (id: string, uid: string, role: string, now: Date = new Date()) =>
  closeRequested(id, uid, role, 'CANCELLED', undefined, now)

// ─── PAY ─────────────────────────────────────────────────────────────────────

export async function paySponsorRefund(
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
    const refund = await tx.sponsorRefund.findUnique({ where: { id: data.refundId } })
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
    const account = await assertRefundAccount(tx as unknown as RefundAccountReader, data.financialAccountId ?? refund.financialAccountId, method)
    await assertDateOpen(tx, paidAt)

    const claimed = await tx.sponsorRefund.updateMany({
      where: { id: refund.id, status: 'APPROVED' },
      data: {
        status: 'PAID', paidByUid: payerUid, paidAt, reference, method: method as PaymentMethod,
        financialAccountId: account.id, version: { increment: 1 },
      },
    })
    if (claimed.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This refund has already been paid.')

    const amount = round2(refund.amount)
    const refundsPayableCode = await createMappingResolver(tx).code('LIAB.REFUNDS_PAYABLE')
    const description = `Sponsor refund ${refund.refundNumber} paid`
    const posted = await financialRegister.recordAndPost(tx, {
      type: 'SPONSOR_PAYMENT' as FinancialTransactionType,
      sourceType: 'SPONSOR_PAYMENT', sourceId: refund.sponsorPaymentId, eventKey: `REFUND-PAY:${refund.id}`, direction: 'OUT',
      amount, occurredAt: paidAt, actorUid: payerUid, actorRole: payerRole, approvedByUid: refund.approvedByUid ?? undefined,
      partyType: 'SPONSOR', partyId: refund.sponsorId, financialAccountId: account.id,
    }, sponsorRefundPaymentPlan({
      refundsPayableCode, accountLedgerCode: account.ledgerCode, amount, sponsorId: refund.sponsorId, reference: refund.refundNumber, description,
    }))
    await tx.sponsorRefund.update({ where: { id: refund.id }, data: { paymentTransactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.sponsor_refund_paid', entityType: 'SponsorRefund', entityId: refund.id, actorUid: payerUid, actorRole: payerRole,
      financialTransactionId: posted.transactionId,
      after: { refundNumber: refund.refundNumber, amount: toNumber(amount), method, accountId: account.id, reference },
    })
    return tx.sponsorRefund.findUniqueOrThrow({ where: { id: refund.id } })
  })
}

// ─── READ ────────────────────────────────────────────────────────────────────

export interface SponsorRefundFilter { sponsorId?: string; status?: string }

export async function listSponsorRefunds(filter: SponsorRefundFilter = {}) {
  const rows = await prisma.sponsorRefund.findMany({
    where: {
      ...(filter.sponsorId ? { sponsorId: filter.sponsorId } : {}),
      ...(filter.status ? { status: filter.status as 'REQUESTED' } : {}),
    },
    orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
    take: 200,
    include: {
      sponsor: { select: { name: true } },
      sponsorPayment: { select: { paymentNumber: true } },
      financialAccount: { select: { displayName: true } },
    },
  })
  logger.debug({ event: 'sponsor_refunds.listed', count: rows.length })
  return rows
}

/** Total advance held across a set of payments (for the statement). */
export const totalAdvanceHeld = (payments: ReadonlyArray<{ amount: MoneyLike; allocatedAmount: MoneyLike; refundedAmount: MoneyLike }>) =>
  sum(payments.map(advanceHeld))
