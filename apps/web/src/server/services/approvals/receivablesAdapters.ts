/**
 * apps/web/src/server/services/approvals/receivablesAdapters.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-06 (Part 5 §4.4: reversals and voids are decided in the Approvals hub, no separate inbox).
 * [PURPOSE]: Hub adapters for receivables.
 *   payment_reversal    a request to reverse a recorded payment
 *   invoice_adjustment  a request to void an invoice, or to reduce one fee on it with a credit note
 *   refund              a request to give back student credit (P3-07); approved here, paid on the Credits & refunds screen
 *   Decisions go to receivablesReversalService, which repeats the "someone else decides" check and claims the request, so a
 *   request can be decided once however many people click at the same time.
 */

import 'server-only'
import { PAYMENT_EVIDENCE_OWNER, REVERSAL_EVIDENCE_OWNER } from '@/server/services/financeEvidenceService'
import type { AdjustmentRequestStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ApprovalStatus } from '@shared/constants/approvals'
import * as reversals from '@/server/services/receivablesReversalService'
import * as refunds from '@/server/services/refundService'
import * as scholarships from '@/server/services/scholarshipService'
import * as sponsorRefunds from '@/server/services/sponsorRefundService' // [P3-F3]
import type { AdapterItem, ApprovalAdapter } from './types'
import {
  dateFilter, detailList, emptyCounts, expandStatuses, fullName, humanize,
  lookupNames, makeItem, money, person, shortDate, tally,
} from './helpers'

const REQUEST_STATUS: Record<ApprovalStatus, readonly AdjustmentRequestStatus[]> = {
  PENDING: ['REQUESTED'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}
const unified = (s: AdjustmentRequestStatus): ApprovalStatus => (s === 'REQUESTED' ? 'PENDING' : s)

async function studentNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return new Map()
  const rows = await prisma.student.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true } })
  return new Map(rows.map((r) => [r.id, fullName(r.firstName, r.lastName)]))
}

// ─── PAYMENT REVERSAL ─────────────────────────────────────

type ReversalRow = Awaited<ReturnType<typeof loadReversals>>[number]

function loadReversals(where: Record<string, unknown>, take?: number, order: 'asc' | 'desc' = 'desc') {
  return prisma.paymentReversalRequest.findMany({
    where, orderBy: { requestedAt: order }, ...(take ? { take } : {}),
    include: { payment: { include: { invoice: { select: { invoiceNumber: true, studentId: true } } } } },
  })
}

/** The files of each payment and of the request to reverse it, by payment id and by request id. */
async function reversalFiles(rows: ReversalRow[]): Promise<Map<string, NonNullable<AdapterItem['attachments']>>> {
  const out = new Map<string, NonNullable<AdapterItem['attachments']>>()
  if (rows.length === 0) return out
  const files = await prisma.financialEvidence.findMany({
    where: {
      OR: [
        { ownerType: PAYMENT_EVIDENCE_OWNER, ownerId: { in: rows.map((r) => r.paymentId) } },
        { ownerType: REVERSAL_EVIDENCE_OWNER, ownerId: { in: rows.map((r) => r.id) } },
      ],
      supersededById: null,
    },
    select: { id: true, ownerType: true, ownerId: true, fileName: true },
  })
  for (const f of files) {
    const about = f.ownerType === REVERSAL_EVIDENCE_OWNER ? 'Request' : 'Payment'
    out.set(f.ownerId, [...(out.get(f.ownerId) ?? []), { label: `${about}: ${f.fileName}`, path: `/finances/payment-evidence/${f.id}` }])
  }
  return out
}

function reversalItem(
  r: ReversalRow, names: Map<string, string>, students: Map<string, string>, files: Map<string, NonNullable<AdapterItem['attachments']>>,
): AdapterItem {
  const p = r.payment
  const who = students.get(p.invoice.studentId) ?? ''
  return makeItem('payment_reversal', {
    sourceId: r.id,
    title: `Reverse payment ${p.paymentNumber ?? ''} — ${money(p.amount)}`.trim(),
    summary: r.reason,
    status: unified(r.status),
    sourceStatus: r.status,
    requester: person(r.requestedByUid, names.get(r.requestedByUid) ?? ''),
    amount: Number(p.amount),
    details: detailList([
      ['Payment', p.paymentNumber],
      ['Student', who],
      ['Invoice', p.invoice.invoiceNumber],
      ['Amount', money(p.amount)],
      ['Method', humanize(p.method)],
      ['Paid on', shortDate(p.paidAt)],
      ['Reference', p.reference],
      ['Went to student credit', Number(p.creditAmount) > 0 ? money(p.creditAmount) : null],
      ['Money goes back to the payer', r.refundMethod ? `Yes, by ${humanize(r.refundMethod)} (someone else pays it after you approve)` : 'No'],
      ['Reason', r.reason],
    ]),
    attachments: [...(files.get(r.id) ?? []), ...(files.get(r.paymentId) ?? [])],
    createdAt: r.requestedAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedByUid ? person(r.decidedByUid, names.get(r.decidedByUid) ?? '') : null,
    decisionNotes: r.decisionNotes,
  })
}

export const paymentReversalAdapter: ApprovalAdapter = {
  source: 'payment_reversal',

  async list(q) {
    const statuses = expandStatuses(q.statuses, REQUEST_STATUS)
    if (statuses.length === 0) return []
    const requestedAt = dateFilter(q)
    const rows = await loadReversals({
      status: { in: statuses },
      ...(q.requesterUid ? { requestedByUid: q.requesterUid } : {}),
      ...(requestedAt ? { requestedAt } : {}),
    }, q.take, q.order)
    const [names, students, files] = await Promise.all([
      lookupNames(rows.flatMap((r) => [r.requestedByUid, r.decidedByUid])),
      studentNames(rows.map((r) => r.payment.invoice.studentId)),
      reversalFiles(rows),
    ])
    return rows.map((r) => reversalItem(r, names, students, files))
  },

  async counts(requesterUid) {
    const rows = await prisma.paymentReversalRequest.groupBy({
      by: ['status'], where: requesterUid ? { requestedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, REQUEST_STATUS) : emptyCounts()
  },

  async get(id) {
    const [r] = await loadReversals({ id }, 1)
    if (!r) return null
    const [names, students, files] = await Promise.all([
      lookupNames([r.requestedByUid, r.decidedByUid]),
      studentNames([r.payment.invoice.studentId]),
      reversalFiles([r]),
    ])
    return reversalItem(r, names, students, files)
  },

  async approve(id, actor, input) {
    await reversals.approvePaymentReversal(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await reversals.rejectPaymentReversal(id, actor.uid, actor.role, input.notes)
  },
  async cancel(id, actor) {
    await reversals.cancelPaymentReversal(id, actor.uid, actor.role)
  },
}

// ─── INVOICE VOID / CREDIT NOTE ───────────────────────────

type AdjustmentRow = Awaited<ReturnType<typeof loadAdjustments>>[number]

function loadAdjustments(where: Record<string, unknown>, take?: number, order: 'asc' | 'desc' = 'desc') {
  return prisma.invoiceAdjustmentRequest.findMany({
    where, orderBy: { requestedAt: order }, ...(take ? { take } : {}),
    include: {
      invoice: { select: { invoiceNumber: true, studentId: true, totalAmount: true, balance: true } },
      lineItem: { select: { feeName: true } },
    },
  })
}

function adjustmentItem(r: AdjustmentRow, names: Map<string, string>, students: Map<string, string>): AdapterItem {
  const isVoid = r.kind === 'VOID'
  return makeItem('invoice_adjustment', {
    sourceId: r.id,
    title: isVoid
      ? `Void invoice ${r.invoice.invoiceNumber}`
      : `Credit note ${money(r.amount)} on invoice ${r.invoice.invoiceNumber}`,
    summary: r.reason,
    status: unified(r.status),
    sourceStatus: r.status,
    requester: person(r.requestedByUid, names.get(r.requestedByUid) ?? ''),
    amount: isVoid ? Number(r.invoice.totalAmount) : Number(r.amount),
    details: detailList([
      ['Request', isVoid ? 'Void the invoice' : 'Credit note (reduce one fee)'],
      ['Student', students.get(r.invoice.studentId) ?? ''],
      ['Invoice', r.invoice.invoiceNumber],
      ['Invoice total', money(r.invoice.totalAmount)],
      ['Still to pay', money(r.invoice.balance)],
      ['Fee', r.lineItem?.feeName],
      ['Credit note amount', isVoid ? null : money(r.amount)],
      ['Reason', r.reason],
    ]),
    createdAt: r.requestedAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedByUid ? person(r.decidedByUid, names.get(r.decidedByUid) ?? '') : null,
    decisionNotes: r.decisionNotes,
  })
}

export const invoiceAdjustmentAdapter: ApprovalAdapter = {
  source: 'invoice_adjustment',

  async list(q) {
    const statuses = expandStatuses(q.statuses, REQUEST_STATUS)
    if (statuses.length === 0) return []
    const requestedAt = dateFilter(q)
    const rows = await loadAdjustments({
      status: { in: statuses },
      ...(q.requesterUid ? { requestedByUid: q.requesterUid } : {}),
      ...(requestedAt ? { requestedAt } : {}),
    }, q.take, q.order)
    const [names, students] = await Promise.all([
      lookupNames(rows.flatMap((r) => [r.requestedByUid, r.decidedByUid])),
      studentNames(rows.map((r) => r.invoice.studentId)),
    ])
    return rows.map((r) => adjustmentItem(r, names, students))
  },

  async counts(requesterUid) {
    const rows = await prisma.invoiceAdjustmentRequest.groupBy({
      by: ['status'], where: requesterUid ? { requestedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, REQUEST_STATUS) : emptyCounts()
  },

  async get(id) {
    const [r] = await loadAdjustments({ id }, 1)
    if (!r) return null
    const [names, students] = await Promise.all([
      lookupNames([r.requestedByUid, r.decidedByUid]),
      studentNames([r.invoice.studentId]),
    ])
    return adjustmentItem(r, names, students)
  },

  async approve(id, actor, input) {
    await reversals.approveInvoiceAdjustment(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await reversals.rejectInvoiceAdjustment(id, actor.uid, actor.role, input.notes)
  },
  async cancel(id, actor) {
    await reversals.cancelInvoiceAdjustment(id, actor.uid, actor.role)
  },
}

// ─── REFUND [P3-07] ───────────────────────────────────────

type RefundStatusValue = 'REQUESTED' | 'APPROVED' | 'PAID' | 'REJECTED' | 'CANCELLED'

/** In the hub a refund counts as approved once it is approved or paid; whether it was paid shows in the details. */
const REFUND_STATUS: Record<ApprovalStatus, readonly RefundStatusValue[]> = {
  PENDING: ['REQUESTED'],
  APPROVED: ['APPROVED', 'PAID'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}
const unifiedRefund = (s: RefundStatusValue): ApprovalStatus =>
  s === 'REQUESTED' ? 'PENDING' : s === 'PAID' ? 'APPROVED' : s

type RefundRow = Awaited<ReturnType<typeof loadRefunds>>[number]

function loadRefunds(where: Record<string, unknown>, take?: number, order: 'asc' | 'desc' = 'desc') {
  return prisma.refund.findMany({
    where, orderBy: { requestedAt: order }, ...(take ? { take } : {}),
    include: { financialAccount: { select: { displayName: true } } },
  })
}

function refundItem(r: RefundRow, names: Map<string, string>, students: Map<string, string>): AdapterItem {
  return makeItem('refund', {
    sourceId: r.id,
    title: `Refund ${r.refundNumber} — ${money(r.amount)}`,
    summary: r.reason,
    status: unifiedRefund(r.status as RefundStatusValue),
    sourceStatus: r.status,
    requester: person(r.requestedByUid, names.get(r.requestedByUid) ?? ''),
    amount: Number(r.amount),
    details: detailList([
      ['Refund', r.refundNumber],
      ['Student', students.get(r.studentId) ?? ''],
      ['Amount', money(r.amount)],
      ['Pay by', humanize(r.method)],
      ['From account', r.financialAccount.displayName],
      ['Reason', r.reason],
      ['Progress', r.status === 'PAID' ? `Paid on ${shortDate(r.paidAt)}` : r.status === 'APPROVED' ? 'Approved, waiting to be paid' : null],
    ]),
    createdAt: r.requestedAt,
    decidedAt: r.approvedAt ?? r.decidedAt,
    decidedBy: r.approvedByUid ?? r.decidedByUid
      ? person((r.approvedByUid ?? r.decidedByUid) as string, names.get((r.approvedByUid ?? r.decidedByUid) as string) ?? '')
      : null,
    decisionNotes: r.decisionNotes,
  })
}

export const refundAdapter: ApprovalAdapter = {
  source: 'refund',

  async list(q) {
    const statuses = expandStatuses(q.statuses, REFUND_STATUS)
    if (statuses.length === 0) return []
    const requestedAt = dateFilter(q)
    const rows = await loadRefunds({
      status: { in: statuses },
      ...(q.requesterUid ? { requestedByUid: q.requesterUid } : {}),
      ...(requestedAt ? { requestedAt } : {}),
    }, q.take, q.order)
    const [names, students] = await Promise.all([
      lookupNames(rows.flatMap((r) => [r.requestedByUid, r.approvedByUid, r.decidedByUid])),
      studentNames(rows.map((r) => r.studentId)),
    ])
    return rows.map((r) => refundItem(r, names, students))
  },

  async counts(requesterUid) {
    const rows = await prisma.refund.groupBy({
      by: ['status'], where: requesterUid ? { requestedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, REFUND_STATUS) : emptyCounts()
  },

  async get(id) {
    const [r] = await loadRefunds({ id }, 1)
    if (!r) return null
    const [names, students] = await Promise.all([
      lookupNames([r.requestedByUid, r.approvedByUid, r.decidedByUid]),
      studentNames([r.studentId]),
    ])
    return refundItem(r, names, students)
  },

  async approve(id, actor, input) {
    await refunds.approveRefund(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await refunds.rejectRefund(id, actor.uid, actor.role, input.notes)
  },
  async cancel(id, actor) {
    await refunds.cancelRefund(id, actor.uid, actor.role)
  },
}

// ─── SCHOLARSHIP (P3-08) ──────────────────────────────────

type AwardStatusValue = 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED'
// A draft is the preparer's own working copy and is not in the hub. A withdrawn award is stored as REJECTED, so it shows as Rejected here.
const AWARD_STATUS: Record<ApprovalStatus, readonly AwardStatusValue[]> = {
  PENDING: ['PENDING'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  CANCELLED: [],
  EXPIRED: [],
}

type AwardRow = Awaited<ReturnType<typeof loadAwards>>[number]

function loadAwards(where: Record<string, unknown>, take?: number, order: 'asc' | 'desc' = 'desc') {
  return prisma.scholarship.findMany({
    where, orderBy: { createdAt: order }, ...(take ? { take } : {}),
    include: { sponsor: { select: { name: true } } },
  })
}

function awardValue(r: AwardRow): string {
  return r.discountType === 'PERCENTAGE' ? `${Number(r.value)}% off` : `${money(r.value)} off`
}

function awardItem(r: AwardRow, names: Map<string, string>, students: Map<string, string>): AdapterItem {
  const decider = r.approvedByUid ?? r.rejectedByUid
  return makeItem('scholarship', {
    sourceId: r.id,
    title: `${r.name} — ${students.get(r.studentId) ?? 'student'} (${awardValue(r)})`,
    summary: r.fundingType === 'SPONSOR' ? `Paid for by ${r.sponsor?.name ?? 'a sponsor'}` : 'Paid for by the school',
    status: (r.approvalStatus === 'DRAFT' ? 'PENDING' : r.approvalStatus) as ApprovalStatus,
    sourceStatus: r.approvalStatus,
    requester: person(r.createdByUid ?? '', r.createdByUid ? names.get(r.createdByUid) ?? '' : ''),
    amount: r.discountType === 'FIXED_AMOUNT' ? Number(r.value) : null,
    details: detailList([
      ['Award', r.name],
      ['Student', students.get(r.studentId) ?? ''],
      ['Discount', awardValue(r)],
      ['Academic year', r.academicYear],
      ['Paid by', r.fundingType === 'SPONSOR' ? `Sponsor: ${r.sponsor?.name ?? ''}` : 'The school'],
      ['Sponsor agreement', r.fundingType === 'SPONSOR' ? 'On file (see the Scholarships screen)' : null],
    ]),
    createdAt: r.submittedAt ?? r.createdAt,
    decidedAt: r.approvedAt ?? r.rejectedAt,
    decidedBy: decider ? person(decider, names.get(decider) ?? '') : null,
    decisionNotes: r.decisionNotes,
  })
}

export const scholarshipAdapter: ApprovalAdapter = {
  source: 'scholarship',

  async list(q) {
    const statuses = expandStatuses(q.statuses, AWARD_STATUS)
    if (statuses.length === 0) return []
    const createdAt = dateFilter(q)
    const rows = await loadAwards({
      approvalStatus: { in: statuses },
      ...(q.requesterUid ? { createdByUid: q.requesterUid } : {}),
      ...(createdAt ? { submittedAt: createdAt } : {}),
    }, q.take, q.order)
    const [names, students] = await Promise.all([
      lookupNames(rows.flatMap((r) => [r.createdByUid, r.approvedByUid, r.rejectedByUid].filter((x): x is string => !!x))),
      studentNames(rows.map((r) => r.studentId)),
    ])
    return rows.map((r) => awardItem(r, names, students))
  },

  async counts(requesterUid) {
    const rows = await prisma.scholarship.groupBy({
      by: ['approvalStatus'], where: { approvalStatus: { not: 'DRAFT' }, ...(requesterUid ? { createdByUid: requesterUid } : {}) }, _count: { _all: true },
    })
    return rows.length ? tally(rows.map((r) => ({ status: r.approvalStatus, _count: r._count })), AWARD_STATUS) : emptyCounts()
  },

  async get(id) {
    const [r] = await loadAwards({ id, approvalStatus: { not: 'DRAFT' } }, 1)
    if (!r) return null
    const [names, students] = await Promise.all([
      lookupNames([r.createdByUid, r.approvedByUid, r.rejectedByUid].filter((x): x is string => !!x)),
      studentNames([r.studentId]),
    ])
    return awardItem(r, names, students)
  },

  async approve(id, actor, input) {
    await scholarships.approveScholarship(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await scholarships.rejectScholarship(id, actor.uid, actor.role, input.notes ?? '')
  },
  async cancel(id, actor) {
    await scholarships.withdrawScholarship(id, actor.uid, actor.role)
  },
}

// ─── SPONSOR REFUND (P3-F3) ───────────────────────────────

type SponsorRefundRow = Awaited<ReturnType<typeof loadSponsorRefunds>>[number]

function loadSponsorRefunds(where: Record<string, unknown>, take?: number, order: 'asc' | 'desc' = 'desc') {
  return prisma.sponsorRefund.findMany({
    where, orderBy: { requestedAt: order }, ...(take ? { take } : {}),
    include: {
      financialAccount: { select: { displayName: true } },
      sponsor: { select: { name: true } },
      sponsorPayment: { select: { paymentNumber: true } },
    },
  })
}

function sponsorRefundItem(r: SponsorRefundRow, names: Map<string, string>): AdapterItem {
  const decider = r.approvedByUid ?? r.decidedByUid
  return makeItem('sponsor_refund', {
    sourceId: r.id,
    title: `Sponsor refund ${r.refundNumber} — ${money(r.amount)}`,
    summary: r.reason,
    status: unifiedRefund(r.status as RefundStatusValue),
    sourceStatus: r.status,
    requester: person(r.requestedByUid, names.get(r.requestedByUid) ?? ''),
    amount: Number(r.amount),
    details: detailList([
      ['Refund', r.refundNumber],
      ['Sponsor', r.sponsor.name],
      ['Payment', r.sponsorPayment.paymentNumber],
      ['Amount', money(r.amount)],
      ['Pay by', humanize(r.method)],
      ['From account', r.financialAccount.displayName],
      ['Reason', r.reason],
      ['Progress', r.status === 'PAID' ? `Paid on ${shortDate(r.paidAt)}` : r.status === 'APPROVED' ? 'Approved, waiting to be paid' : null],
    ]),
    createdAt: r.requestedAt,
    decidedAt: r.approvedAt ?? r.decidedAt,
    decidedBy: decider ? person(decider, names.get(decider) ?? '') : null,
    decisionNotes: r.decisionNotes,
  })
}

export const sponsorRefundAdapter: ApprovalAdapter = {
  source: 'sponsor_refund',

  async list(q) {
    const statuses = expandStatuses(q.statuses, REFUND_STATUS)
    if (statuses.length === 0) return []
    const requestedAt = dateFilter(q)
    const rows = await loadSponsorRefunds({
      status: { in: statuses },
      ...(q.requesterUid ? { requestedByUid: q.requesterUid } : {}),
      ...(requestedAt ? { requestedAt } : {}),
    }, q.take, q.order)
    const names = await lookupNames(rows.flatMap((r) => [r.requestedByUid, r.approvedByUid, r.decidedByUid]))
    return rows.map((r) => sponsorRefundItem(r, names))
  },

  async counts(requesterUid) {
    const rows = await prisma.sponsorRefund.groupBy({
      by: ['status'], where: requesterUid ? { requestedByUid: requesterUid } : {}, _count: { _all: true },
    })
    return rows.length ? tally(rows, REFUND_STATUS) : emptyCounts()
  },

  async get(id) {
    const [r] = await loadSponsorRefunds({ id }, 1)
    if (!r) return null
    const names = await lookupNames([r.requestedByUid, r.approvedByUid, r.decidedByUid])
    return sponsorRefundItem(r, names)
  },

  async approve(id, actor, input) {
    await sponsorRefunds.approveSponsorRefund(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await sponsorRefunds.rejectSponsorRefund(id, actor.uid, actor.role, input.notes)
  },
  async cancel(id, actor) {
    await sponsorRefunds.cancelSponsorRefund(id, actor.uid, actor.role)
  },
}
