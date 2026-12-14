/**
 * apps/web/src/server/services/approvals/cashControlAdapters.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-01 (Part 5 §6: approvals are decided in the Approvals hub, no separate inbox).
 * [PURPOSE]: Hub adapters for cash control.
 *   account_transfer   a transfer between two payment accounts waiting for High Rank
 *   Decisions go to accountTransferService, which repeats the "someone else decides" check and claims the row.
 *   A transfer small enough to need no approval never was a request, so the hub does not list it.
 */

import 'server-only'
import type { AccountTransferStatus, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { ApprovalStatus } from '@shared/constants/approvals'
import * as transfers from '@/server/services/accountTransferService'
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
