/**
 * apps/web/src/server/services/paymentVerificationService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-05 (Part 5 §4.12; A1-EV-D; A2-MC-04; A2-T-13).
 * [PURPOSE]: What is known about whether a recorded student payment really reached the school's account.
 *
 *   A payment is RECORDED when the school keys it in. It becomes MATCHED when statement lines account for all of it
 *   (reconciliationService does that, and undoes it when a match is removed). Finance can also mark it DISPUTED, with a
 *   reason, when the bank or provider says something different from the receipt, and clear the dispute later, which puts it
 *   back to MATCHED if the statement lines cover it and to UNVERIFIED if not.
 *
 *   The report adds up recorded money by what is known about it: verified, not yet verified, cash and disputed. A reversed payment
 *   is not money any more and is left out. Cash is counted in the cash box, not matched to a statement, so it is reported
 *   as its own group and never as "not yet verified".
 *
 * Every change is a claim on the expected state inside one transaction; the financial audit row is written last.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import { assertCashControlOn } from '@/server/services/accountTransferService'
import * as auditService from '@/server/services/auditService'
import { lockReconciliation, paymentMatchedInFull } from '@/server/services/reconciliationService'
import { endOfSchoolDay, startOfSchoolDay } from '@/server/services/cashbookService'
import { schoolDayOf } from '@shared/utils/assignment'
import type { PaymentVerificationReportQuery } from '@shared/schemas/finance'

type Opts = { idempotency?: IdempotencyContext; now?: Date }
export type VerificationStatus = 'UNVERIFIED' | 'MATCHED' | 'DISPUTED'

// ─── DISPUTE AND CLEAR ───────────────────────────────────────────────────────

const PAYMENT_FIELDS = {
  id: true, paymentNumber: true, amount: true, status: true, verificationStatus: true, financialAccountId: true,
} satisfies Prisma.PaymentSelect

async function lockedPayment(tx: FinancialTx, id: string) {
  const head = await tx.payment.findUnique({ where: { id }, select: PAYMENT_FIELDS })
  if (!head) throw new FinancialError('NOT_FOUND', 404, 'That payment does not exist.')
  // The same lock a match or an unmatch takes, so a dispute and a statement change on one account cannot cross.
  if (head.financialAccountId) await lockReconciliation(tx, head.financialAccountId)
  const payment = await tx.payment.findUniqueOrThrow({ where: { id }, select: PAYMENT_FIELDS })
  return payment
}

const label = (p: { paymentNumber: string | null; id: string }) => p.paymentNumber ?? p.id

export async function disputePayment(
  paymentId: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: Opts = {},
): Promise<{ id: string; verificationStatus: VerificationStatus }> {
  await assertCashControlOn()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  const now = opts.now ?? new Date()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const payment = await lockedPayment(tx, paymentId)
    if (payment.status !== 'RECORDED') {
      throw new FinancialError('STATE_CONFLICT', 409, `Payment ${label(payment)} was reversed, so there is nothing left to dispute.`)
    }
    if (payment.verificationStatus === 'DISPUTED') {
      throw new FinancialError('STATE_CONFLICT', 409, `Payment ${label(payment)} is already disputed.`)
    }
    const claim = await tx.payment.updateMany({
      where: { id: paymentId, status: 'RECORDED', verificationStatus: payment.verificationStatus },
      data: { verificationStatus: 'DISPUTED', disputeReason: why, disputedAt: now, disputedByUid: actorUid },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This payment was changed by someone else. Reload it and try again.')
    await auditService.recordFinancial(tx, {
      action: 'finance.payment_disputed', entityType: 'Payment', entityId: paymentId, actorUid, actorRole,
      before: { verificationStatus: payment.verificationStatus },
      after: { verificationStatus: 'DISPUTED', paymentNumber: payment.paymentNumber, amount: money(payment.amount).toFixed(2) },
      reason: why,
    })
  })
  return { id: paymentId, verificationStatus: 'DISPUTED' }
}

export async function clearPaymentDispute(
  paymentId: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: Opts = {},
): Promise<{ id: string; verificationStatus: VerificationStatus }> {
  await assertCashControlOn()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  const next = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const payment = await lockedPayment(tx, paymentId)
    if (payment.verificationStatus !== 'DISPUTED') {
      throw new FinancialError('STATE_CONFLICT', 409, `Payment ${label(payment)} is not disputed.`)
    }
    // Read after the lock: statement lines may have been matched or unmatched while it was disputed.
    const status: VerificationStatus = (await paymentMatchedInFull(tx, paymentId)) ? 'MATCHED' : 'UNVERIFIED'
    const claim = await tx.payment.updateMany({
      where: { id: paymentId, verificationStatus: 'DISPUTED' },
      data: { verificationStatus: status, disputeReason: null, disputedAt: null, disputedByUid: null },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This payment was changed by someone else. Reload it and try again.')
    await auditService.recordFinancial(tx, {
      action: 'finance.payment_dispute_cleared', entityType: 'Payment', entityId: paymentId, actorUid, actorRole,
      before: { verificationStatus: 'DISPUTED' },
      after: { verificationStatus: status, paymentNumber: payment.paymentNumber },
      reason: why,
    })
    return status
  })
  return { id: paymentId, verificationStatus: next }
}

// ─── REPORT ──────────────────────────────────────────────────────────────────

export interface VerificationFigures {
  verified: string
  /** Bank and mobile money payments no statement line accounts for yet. */
  notVerified: string
  /** Cash in a cash box: checked by counting the box, so neither verified nor "not yet verified". */
  cash: string
  disputed: string
  recorded: string
  verifiedCount: number
  notVerifiedCount: number
  cashCount: number
  disputedCount: number
  recordedCount: number
}

export interface VerificationAccountRow extends VerificationFigures {
  financialAccountId: string | null
  accountName: string
  /** CASH boxes are checked by counting, not by a statement. */
  category: 'BANK' | 'MOBILE_MONEY' | 'CASH' | 'CLEARING' | null
}

export interface DisputedPaymentRow {
  id: string
  paymentNumber: string | null
  amount: string
  paidAt: string
  payerName: string | null
  reference: string | null
  accountName: string | null
  studentName: string | null
  disputeReason: string | null
  disputedAt: string | null
  disputedByName: string | null
}

export interface VerificationReport {
  from: string
  to: string
  totals: VerificationFigures
  accounts: VerificationAccountRow[]
  disputedTotal: number
  disputed: DisputedPaymentRow[]
}

export const DISPUTED_LIST_LIMIT = 100

const text = (cents: number): string => (cents / 100).toFixed(2)
const toCents = (value: Prisma.Decimal | string | number | null): number => Math.round(money(value ?? 0).toNumber() * 100)

interface Bucket {
  verified: number; notVerified: number; cash: number; disputed: number
  verifiedCount: number; notVerifiedCount: number; cashCount: number; disputedCount: number
}
const emptyBucket = (): Bucket => ({ verified: 0, notVerified: 0, cash: 0, disputed: 0, verifiedCount: 0, notVerifiedCount: 0, cashCount: 0, disputedCount: 0 })

/** Every recorded payment lands in exactly one of the four, so they always add up to what was recorded. */
function add(bucket: Bucket, status: VerificationStatus, inCashBox: boolean, cents: number, count: number): void {
  if (status === 'DISPUTED') { bucket.disputed += cents; bucket.disputedCount += count }
  else if (status === 'MATCHED') { bucket.verified += cents; bucket.verifiedCount += count }
  else if (inCashBox) { bucket.cash += cents; bucket.cashCount += count }
  else { bucket.notVerified += cents; bucket.notVerifiedCount += count }
}

export function figures(bucket: Bucket): VerificationFigures {
  const total = bucket.verified + bucket.notVerified + bucket.cash + bucket.disputed
  const count = bucket.verifiedCount + bucket.notVerifiedCount + bucket.cashCount + bucket.disputedCount
  return {
    verified: text(bucket.verified), notVerified: text(bucket.notVerified), cash: text(bucket.cash), disputed: text(bucket.disputed),
    recorded: text(total),
    verifiedCount: bucket.verifiedCount, notVerifiedCount: bucket.notVerifiedCount, cashCount: bucket.cashCount,
    disputedCount: bucket.disputedCount, recordedCount: count,
  }
}

/**
 * Recorded, verified and disputed student payments for the days chosen (by the day the money arrived), per payment account.
 * Disputed payments are listed whatever their date: an open dispute stays open until someone clears it.
 */
export async function verificationReport(query: PaymentVerificationReportQuery): Promise<VerificationReport> {
  await assertCashControlOn()
  const groups = await prisma.payment.groupBy({
    by: ['financialAccountId', 'verificationStatus'],
    where: { status: 'RECORDED', paidAt: { gte: startOfSchoolDay(query.from), lt: endOfSchoolDay(query.to) } },
    _sum: { amount: true },
    _count: { _all: true },
  })
  const accountIds = [...new Set(groups.map((g) => g.financialAccountId).filter((id): id is string => id !== null))]
  const accounts = accountIds.length
    ? await prisma.financialAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true, category: true } })
    : []
  const info = new Map(accounts.map((a) => [a.id, a]))

  const perAccount = new Map<string, { row: Omit<VerificationAccountRow, keyof VerificationFigures>; bucket: Bucket }>()
  const everything = emptyBucket()
  for (const g of groups) {
    const key = g.financialAccountId ?? ''
    const account = g.financialAccountId ? info.get(g.financialAccountId) : undefined
    if (!perAccount.has(key)) {
      perAccount.set(key, {
        row: { financialAccountId: g.financialAccountId, accountName: account?.displayName ?? 'No payment account recorded', category: account?.category ?? null },
        bucket: emptyBucket(),
      })
    }
    const cents = toCents(g._sum.amount)
    // A cash box is never "not yet verified": there is no statement to match. Cash that is disputed still counts as disputed.
    const inCashBox = account?.category === 'CASH'
    add(perAccount.get(key)!.bucket, g.verificationStatus, inCashBox, cents, g._count._all)
    add(everything, g.verificationStatus, inCashBox, cents, g._count._all)
  }

  const disputedWhere = { status: 'RECORDED' as const, verificationStatus: 'DISPUTED' as const }
  const [disputedTotal, disputedRows] = await Promise.all([
    prisma.payment.count({ where: disputedWhere }),
    prisma.payment.findMany({
      where: disputedWhere, orderBy: [{ disputedAt: 'desc' }, { id: 'desc' }], take: DISPUTED_LIST_LIMIT,
      select: {
        id: true, paymentNumber: true, amount: true, paidAt: true, payerName: true, reference: true, disputeReason: true,
        disputedAt: true, disputedByUid: true, financialAccount: { select: { displayName: true } },
        invoice: { select: { studentId: true } },
      },
    }),
  ])
  const uids = [...new Set(disputedRows.map((r) => r.disputedByUid).filter((u): u is string => !!u))]
  const staff = uids.length ? await prisma.staffProfile.findMany({ where: { uid: { in: uids } }, select: { uid: true, firstName: true, lastName: true } }) : []
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`.trim()]))
  const studentIds = [...new Set(disputedRows.map((r) => r.invoice.studentId))]
  const students = studentIds.length ? await prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, lastName: true } }) : []
  const studentNames = new Map(students.map((s) => [s.id, `${s.firstName} ${s.lastName}`.trim()]))

  return {
    from: query.from,
    to: query.to,
    totals: figures(everything),
    accounts: [...perAccount.values()]
      .map(({ row, bucket }) => ({ ...row, ...figures(bucket) }))
      .sort((a, b) => a.accountName.localeCompare(b.accountName)),
    disputedTotal,
    disputed: disputedRows.map((r) => ({
      id: r.id,
      paymentNumber: r.paymentNumber,
      amount: money(r.amount).toFixed(2),
      paidAt: schoolDayOf(r.paidAt),
      payerName: r.payerName,
      reference: r.reference,
      accountName: r.financialAccount?.displayName ?? null,
      studentName: studentNames.get(r.invoice.studentId) ?? null,
      disputeReason: r.disputeReason,
      disputedAt: r.disputedAt?.toISOString() ?? null,
      disputedByName: r.disputedByUid ? names.get(r.disputedByUid) ?? null : null,
    })),
  }
}
