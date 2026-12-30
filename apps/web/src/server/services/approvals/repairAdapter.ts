/**
 * [CHANGE TYPE]: NEW FILE
 * [FILE]: apps/web/src/server/services/approvals/repairAdapter.ts
 * [PLAN]: Finance Hardening Plan P9-02 (04: repair approvals go in the Approvals hub).
 * [PURPOSE]:
 *   repair_batch   a prepared historical repair waiting for High Rank. Decisions go through repairBatchService, which
 *                  keeps SoD-12 (not the preparer, not the person who ran the scan).
 */

import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as repairBatches from '@/server/services/repairBatchService'
import type { ApprovalStatus } from '@shared/constants/approvals'
import { dateFilter, detailList, emptyCounts, expandStatuses, lookupNames, makeItem, money, person, shortDate, tally } from './helpers'
import type { AdapterItem, ApprovalAdapter } from './types'

type BatchStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'APPLIED' | 'REJECTED' | 'CANCELLED' | 'REVERSED'

const STATUS: Record<ApprovalStatus, readonly BatchStatus[]> = {
  PENDING: ['PENDING_APPROVAL'],
  APPROVED: ['APPROVED', 'APPLIED', 'REVERSED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}

const PROGRESS: Record<BatchStatus, string> = {
  PENDING_APPROVAL: 'Waiting for approval',
  APPROVED: 'Approved, waiting for Finance to apply it',
  APPLIED: 'Applied',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  REVERSED: 'Applied, then reversed',
}

const unified = (status: string): ApprovalStatus =>
  status === 'PENDING_APPROVAL' ? 'PENDING' : status === 'REJECTED' || status === 'CANCELLED' ? status : 'APPROVED'

const CLASS_LABEL: Record<string, string> = { A: 'Backfills', B: 'Adjusting entries', CUTOVER: 'Accrual cutover' }

const SELECT = {
  id: true, batchNumber: true, repairClass: true, ruleIds: true, status: true, itemCount: true, totalAmount: true, cutoverDate: true,
  preparedByUid: true, preparedAt: true, decidedByUid: true, decidedAt: true, decisionNote: true,
} satisfies Prisma.RepairBatchSelect

type Row = Prisma.RepairBatchGetPayload<{ select: typeof SELECT }>

const load = (where: Prisma.RepairBatchWhereInput, take: number, order: 'asc' | 'desc' = 'desc') =>
  prisma.repairBatch.findMany({ where, select: SELECT, orderBy: { preparedAt: order }, take })

async function items(rows: Row[]): Promise<AdapterItem[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.preparedByUid, r.decidedByUid]))
  return rows.map((r) => makeItem('repair_batch', {
    sourceId: r.id,
    title: `Repair batch ${r.batchNumber} — ${CLASS_LABEL[r.repairClass] ?? r.repairClass}`,
    summary: `${r.itemCount} item(s), ${r.ruleIds.join(', ')}`,
    status: unified(r.status),
    sourceStatus: r.status,
    requester: person(r.preparedByUid, names.get(r.preparedByUid) ?? ''),
    amount: Number(r.totalAmount),
    details: detailList([
      ['Batch', String(r.batchNumber)],
      ['Items', String(r.itemCount)],
      ['Rules', r.ruleIds.join(', ')],
      ['Total of the records', money(r.totalAmount)],
      ['Cutover date', shortDate(r.cutoverDate)],
      ['Progress', PROGRESS[r.status as BatchStatus]],
    ]),
    createdAt: r.preparedAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedByUid ? person(r.decidedByUid, names.get(r.decidedByUid) ?? '') : null,
    decisionNotes: r.decisionNote,
  }))
}

export const repairBatchAdapter: ApprovalAdapter = {
  source: 'repair_batch',

  async list(q) {
    const statuses = expandStatuses(q.statuses, STATUS)
    if (statuses.length === 0) return []
    const preparedAt = dateFilter(q)
    return items(await load({
      status: { in: statuses },
      ...(q.requesterUid ? { preparedByUid: q.requesterUid } : {}),
      ...(preparedAt ? { preparedAt } : {}),
    }, q.take, q.order))
  },

  async counts(requesterUid) {
    const rows = await prisma.repairBatch.groupBy({
      by: ['status'],
      where: requesterUid ? { preparedByUid: requesterUid } : {},
      _count: { _all: true },
    })
    return rows.length ? tally(rows as Array<{ status: BatchStatus; _count: { _all: number } }>, STATUS) : emptyCounts()
  },

  async get(id) {
    const rows = await load({ id }, 1)
    return rows[0] ? (await items(rows))[0]! : null
  },

  async approve(id, actor, input) {
    await repairBatches.approveRepairBatch(id, input.notes, { uid: actor.uid, role: actor.role })
  },
  async reject(id, actor, input) {
    await repairBatches.rejectRepairBatch(id, input.notes, { uid: actor.uid, role: actor.role })
  },
  async cancel(id, actor) {
    await repairBatches.cancelRepairBatch(id, { uid: actor.uid, role: actor.role })
  },
}
