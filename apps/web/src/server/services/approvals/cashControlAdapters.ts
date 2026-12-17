/**
 * apps/web/src/server/services/approvals/cashControlAdapters.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-01 (Part 5 §6: approvals are decided in the Approvals hub, no separate inbox).
 * [PURPOSE]: Hub adapters for cash control.
 *   account_transfer   a transfer between two payment accounts waiting for High Rank
 *   Decisions go to accountTransferService, which repeats the "someone else decides" check and claims the row.
 *   A transfer small enough to need no approval never was a request, so the hub does not list it.
 *   reconciliation     [P7-03] a bank reconciliation sent by Finance for High Rank to approve and lock
 *   Decisions go to reconciliationSignOffService, which repeats the "someone else decides" check (SoD-09) and claims the row.
 *   cash_count         [P7-04] a cash count that did not agree with the books, waiting for High Rank
 *   Decisions go to cashCountService. A count that agreed never was a request, so the hub does not list it.
 */

import 'server-only'
import type { AccountTransferStatus, CashCountStatus, Prisma, ReconciliationStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ApprovalStatus } from '@shared/constants/approvals'
import * as transfers from '@/server/services/accountTransferService'
import * as signOff from '@/server/services/reconciliationSignOffService'
import * as cashCounts from '@/server/services/cashCountService'
import type { AdapterItem, ApprovalAdapter } from './types'
import {
  dateFilter, detailList, emptyCounts, expandStatuses, lookupNames, makeItem, money, person, shortDate, tally,
} from './helpers'

const TRANSFER_STATUS: Record<ApprovalStatus, readonly AccountTransferStatus[]> = {
  PENDING: ['PENDING_APPROVAL'],
  APPROVED: ['APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REVERSED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}

function unified(status: AccountTransferStatus): ApprovalStatus {
  if (status === 'PENDING_APPROVAL') return 'PENDING'
  if (status === 'REJECTED' || status === 'CANCELLED') return status
  return 'APPROVED'
}

/** Rows that were a request: not those approved by the threshold alone (approved, with no approver). */
const WAS_A_REQUEST: Prisma.AccountTransferWhereInput = {
  NOT: { AND: [{ approvedByUid: null }, { approvedAt: { not: null } }] },
}

const PROGRESS: Partial<Record<AccountTransferStatus, string>> = {
  APPROVED: 'Approved, waiting to be sent',
  IN_TRANSIT: 'Sent, waiting to arrive',
  COMPLETED: 'Completed',
  REVERSED: 'Reversed',
}

const INCLUDE = {
  fromAccount: { select: { displayName: true } },
  toAccount: { select: { displayName: true } },
} satisfies Prisma.AccountTransferInclude

type Row = Prisma.AccountTransferGetPayload<{ include: typeof INCLUDE }>

function load(where: Prisma.AccountTransferWhereInput, take?: number, order: 'asc' | 'desc' = 'desc'): Promise<Row[]> {
  return prisma.accountTransfer.findMany({ where, include: INCLUDE, orderBy: { initiatedAt: order }, ...(take ? { take } : {}) })
}

function decision(r: Row): { uid: string | null; at: Date | null; notes: string | null } {
  if (r.status === 'REJECTED' || r.status === 'CANCELLED') return { uid: r.closedByUid, at: r.closedAt, notes: r.closedReason }
  return { uid: r.approvedByUid, at: r.approvedAt, notes: r.approvalNote }
}

function item(r: Row, names: Map<string, string>): AdapterItem {
  const decided = decision(r)
  const route = `${r.fromAccount.displayName} to ${r.toAccount.displayName}`
  return makeItem('account_transfer', {
    sourceId: r.id,
    title: `Transfer ${r.transferNumber} — ${money(r.amountSent)}`,
    summary: route,
    status: unified(r.status),
    sourceStatus: r.status,
    requester: person(r.initiatedByUid, names.get(r.initiatedByUid) ?? ''),
    amount: Number(r.amountSent),
    details: detailList([
      ['Transfer', r.transferNumber],
      ['From', r.fromAccount.displayName],
      ['To', r.toAccount.displayName],
      ['Amount', money(r.amountSent)],
      ['Expected charge', money(r.expectedFeeAmount)],
      ['Arrives', r.inTransit ? 'Later, after it is sent' : 'As soon as it is sent'],
      ['Reference', r.sentReference],
      ['Note', r.note],
      ['Started on', shortDate(r.initiatedAt)],
      ['Progress', PROGRESS[r.status]],
    ]),
    createdAt: r.initiatedAt,
    decidedAt: decided.at,
    decidedBy: decided.uid ? person(decided.uid, names.get(decided.uid) ?? '') : null,
    decisionNotes: decided.notes,
  })
}

async function toItems(rows: Row[]): Promise<AdapterItem[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.initiatedByUid, r.approvedByUid, r.closedByUid]))
  return rows.map((r) => item(r, names))
}

export const accountTransferAdapter: ApprovalAdapter = {
  source: 'account_transfer',

  async list(q) {
    const statuses = expandStatuses(q.statuses, TRANSFER_STATUS)
    if (statuses.length === 0) return []
    const initiatedAt = dateFilter(q)
    return toItems(await load({
      ...WAS_A_REQUEST,
      status: { in: statuses },
      ...(q.requesterUid ? { initiatedByUid: q.requesterUid } : {}),
      ...(initiatedAt ? { initiatedAt } : {}),
    }, q.take, q.order))
  },

  async counts(requesterUid) {
    const rows = await prisma.accountTransfer.groupBy({
      by: ['status'],
      where: { ...WAS_A_REQUEST, ...(requesterUid ? { initiatedByUid: requesterUid } : {}) },
      _count: { _all: true },
    })
    return rows.length ? tally(rows, TRANSFER_STATUS) : emptyCounts()
  },

  async get(id) {
    const rows = await load({ ...WAS_A_REQUEST, id }, 1)
    return rows[0] ? (await toItems([rows[0]]))[0]! : null
  },

  async approve(id, actor, input) {
    await transfers.approveTransfer(id, actor.uid, actor.role, input.notes)
  },
  async reject(id, actor, input) {
    await transfers.rejectTransfer(id, input.notes, actor.uid, actor.role)
  },
  async cancel(id, actor) {
    await transfers.cancelTransfer(id, 'Withdrawn in the Approvals inbox.', actor.uid, actor.role)
  },
}

// ─── [P7-03] Bank reconciliation sign-off ────────────────────────────────────

const RECONCILIATION_STATUS: Record<ApprovalStatus, readonly ReconciliationStatus[]> = {
  PENDING: ['IN_REVIEW'],
  APPROVED: ['APPROVED', 'LOCKED', 'REOPENED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}

function reconciliationUnified(status: ReconciliationStatus): ApprovalStatus {
  if (status === 'IN_REVIEW' || status === 'DRAFT') return 'PENDING'
  if (status === 'REJECTED' || status === 'CANCELLED') return status
  return 'APPROVED'
}

const RECONCILIATION_PROGRESS: Partial<Record<ReconciliationStatus, string>> = {
  IN_REVIEW: 'Waiting for approval',
  APPROVED: 'Approved',
  LOCKED: 'Approved and locked',
  REOPENED: 'Reopened after approval',
}

const RECONCILIATION_INCLUDE = {
  financialAccount: { select: { displayName: true } },
  statementImport: { select: { fileName: true } },
} satisfies Prisma.ReconciliationInclude

type ReconciliationRow = Prisma.ReconciliationGetPayload<{ include: typeof RECONCILIATION_INCLUDE }>

function loadReconciliations(where: Prisma.ReconciliationWhereInput, take?: number, order: 'asc' | 'desc' = 'desc'): Promise<ReconciliationRow[]> {
  return prisma.reconciliation.findMany({ where, include: RECONCILIATION_INCLUDE, orderBy: { preparedAt: order }, ...(take ? { take } : {}) })
}

function reconciliationDecision(r: ReconciliationRow): { uid: string | null; at: Date | null; notes: string | null } {
  if (r.status === 'CANCELLED') return { uid: r.closedByUid, at: r.closedAt, notes: r.closedReason }
  return { uid: r.reviewedByUid, at: r.reviewedAt, notes: r.reviewNote }
}

function reconciliationItem(r: ReconciliationRow, names: Map<string, string>): AdapterItem {
  const decided = reconciliationDecision(r)
  const difference = Number(r.adjustedDifference)
  return makeItem('reconciliation', {
    sourceId: r.id,
    title: `Reconciliation ${r.reconciliationNumber} — ${r.financialAccount.displayName}`,
    summary: difference === 0 ? 'Statement and books agree' : `Difference of ${money(r.adjustedDifference)} to write off`,
    status: reconciliationUnified(r.status),
    sourceStatus: r.status,
    requester: person(r.preparedByUid, names.get(r.preparedByUid) ?? ''),
    amount: Math.abs(difference),
    details: detailList([
      ['Reconciliation', r.reconciliationNumber],
      ['Account', r.financialAccount.displayName],
      ['Statement', r.statementImport.fileName],
      ['Statement ends', shortDate(r.periodEnd)],
      ['Statement balance', money(r.statementClosingBalance)],
      ['Books balance', money(r.ledgerBalance)],
      ['Difference', money(r.adjustedDifference)],
      ['Reason for the difference', r.differenceReason],
      ['Sent on', shortDate(r.preparedAt)],
      ['Progress', RECONCILIATION_PROGRESS[r.status]],
    ]),
    createdAt: r.preparedAt,
    decidedAt: decided.at,
    decidedBy: decided.uid ? person(decided.uid, names.get(decided.uid) ?? '') : null,
    decisionNotes: decided.notes,
  })
}

async function reconciliationItems(rows: ReconciliationRow[]): Promise<AdapterItem[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.preparedByUid, r.reviewedByUid, r.closedByUid]))
  return rows.map((r) => reconciliationItem(r, names))
}

export const reconciliationAdapter: ApprovalAdapter = {
  source: 'reconciliation',

  async list(q) {
    const statuses = expandStatuses(q.statuses, RECONCILIATION_STATUS)
    if (statuses.length === 0) return []
    const preparedAt = dateFilter(q)
    return reconciliationItems(await loadReconciliations({
      status: { in: statuses },
      ...(q.requesterUid ? { preparedByUid: q.requesterUid } : {}),
      ...(preparedAt ? { preparedAt } : {}),
    }, q.take, q.order))
  },

  async counts(requesterUid) {
    const rows = await prisma.reconciliation.groupBy({
      by: ['status'],
      where: requesterUid ? { preparedByUid: requesterUid } : {},
      _count: { _all: true },
    })
    return rows.length ? tally(rows, RECONCILIATION_STATUS) : emptyCounts()
  },

  async get(id) {
    const rows = await loadReconciliations({ id }, 1)
    return rows[0] ? (await reconciliationItems([rows[0]]))[0]! : null
  },

  async approve(id, actor, input) {
    await signOff.approveReconciliation(id, input.notes, actor.uid, actor.role)
  },
  async reject(id, actor, input) {
    await signOff.rejectReconciliation(id, input.notes, actor.uid, actor.role)
  },
  async cancel(id, actor) {
    await signOff.cancelReconciliation(id, 'Withdrawn in the Approvals inbox.', actor.uid, actor.role)
  },
}

// ─── [P7-04] Cash count with a difference ────────────────────────────────────

const CASH_COUNT_STATUS: Record<ApprovalStatus, readonly CashCountStatus[]> = {
  PENDING: ['IN_REVIEW'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}

function cashCountUnified(status: CashCountStatus): ApprovalStatus {
  if (status === 'IN_REVIEW') return 'PENDING'
  if (status === 'REJECTED' || status === 'CANCELLED') return status
  return 'APPROVED'
}

const CASH_COUNT_PROGRESS: Partial<Record<CashCountStatus, string>> = {
  IN_REVIEW: 'Waiting for approval',
  APPROVED: 'Approved, difference posted',
}

const CASH_COUNT_INCLUDE = { financialAccount: { select: { displayName: true } } } satisfies Prisma.CashCountInclude

type CashCountRow = Prisma.CashCountGetPayload<{ include: typeof CASH_COUNT_INCLUDE }>

function loadCashCounts(where: Prisma.CashCountWhereInput, take?: number, order: 'asc' | 'desc' = 'desc'): Promise<CashCountRow[]> {
  return prisma.cashCount.findMany({ where, include: CASH_COUNT_INCLUDE, orderBy: { countedAt: order }, ...(take ? { take } : {}) })
}

function cashCountItem(r: CashCountRow, names: Map<string, string>): AdapterItem {
  const closed = r.status === 'REJECTED' || r.status === 'CANCELLED'
  const decidedBy = closed ? r.closedByUid : r.approvedByUid
  const variance = Number(r.variance)
  const size = money(Math.abs(variance))
  return makeItem('cash_count', {
    sourceId: r.id,
    title: `Cash count ${r.countNumber} — ${r.financialAccount.displayName}`,
    summary: variance < 0 ? `${size} less in the box than the books say` : `${size} more in the box than the books say`,
    status: cashCountUnified(r.status),
    sourceStatus: r.status,
    requester: person(r.countedByUid, names.get(r.countedByUid) ?? ''),
    amount: Math.abs(variance),
    details: detailList([
      ['Count', r.countNumber],
      ['Cash box', r.financialAccount.displayName],
      ['Counted on', shortDate(r.countDate)],
      ['Counted', money(r.countedAmount)],
      ['Books balance', money(r.ledgerBalance)],
      ['Difference', money(r.variance)],
      ['Reason for the difference', r.varianceReason],
      ['Witness', names.get(r.witnessUid)],
      ['Progress', CASH_COUNT_PROGRESS[r.status]],
    ]),
    createdAt: r.countedAt,
    decidedAt: closed ? r.closedAt : r.approvedAt,
    decidedBy: decidedBy ? person(decidedBy, names.get(decidedBy) ?? '') : null,
    decisionNotes: closed ? r.closedReason : r.approvalNote,
  })
}

async function cashCountItems(rows: CashCountRow[]): Promise<AdapterItem[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.countedByUid, r.witnessUid, r.approvedByUid, r.closedByUid]))
  return rows.map((r) => cashCountItem(r, names))
}

export const cashCountAdapter: ApprovalAdapter = {
  source: 'cash_count',

  async list(q) {
    const statuses = expandStatuses(q.statuses, CASH_COUNT_STATUS)
    if (statuses.length === 0) return []
    const countedAt = dateFilter(q)
    return cashCountItems(await loadCashCounts({
      status: { in: statuses },
      ...(q.requesterUid ? { countedByUid: q.requesterUid } : {}),
      ...(countedAt ? { countedAt } : {}),
    }, q.take, q.order))
  },

  async counts(requesterUid) {
    const rows = await prisma.cashCount.groupBy({
      by: ['status'],
      where: { status: { not: 'BALANCED' }, ...(requesterUid ? { countedByUid: requesterUid } : {}) },
      _count: { _all: true },
    })
    return rows.length ? tally(rows, CASH_COUNT_STATUS) : emptyCounts()
  },

  async get(id) {
    const rows = await loadCashCounts({ id, status: { not: 'BALANCED' } }, 1)
    return rows[0] ? (await cashCountItems([rows[0]]))[0]! : null
  },

  async approve(id, actor, input) {
    await cashCounts.approveCashCount(id, input.notes, actor.uid, actor.role)
  },
  async reject(id, actor, input) {
    await cashCounts.rejectCashCount(id, input.notes, actor.uid, actor.role)
  },
  async cancel(id, actor) {
    await cashCounts.cancelCashCount(id, 'Withdrawn in the Approvals inbox.', actor.uid, actor.role)
  },
}
