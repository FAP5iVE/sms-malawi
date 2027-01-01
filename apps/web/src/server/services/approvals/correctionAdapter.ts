/**
 * apps/web/src/server/services/approvals/correctionAdapter.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-07.
 * [PURPOSE]: finance_correction — a reversal or manual journal waiting for High Rank. Decisions go through
 *   financeCorrectionService, which keeps SoD-01 (not the person who asked).
 */
import 'server-only'
import type { FinanceCorrection, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as corrections from '@/server/services/financeCorrectionService'
import type { ApprovalStatus } from '@shared/constants/approvals'
import { CORRECTION_KIND_LABELS, type CorrectionKind } from '@shared/types/finance-control'
import { dateFilter, detailList, emptyCounts, expandStatuses, lookupNames, makeItem, money, person, tally } from './helpers'
import type { AdapterItem, ApprovalAdapter } from './types'

type RequestStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

const STATUS: Record<ApprovalStatus, readonly RequestStatus[]> = {
  PENDING: ['REQUESTED'],
  APPROVED: ['APPROVED'],
  REJECTED: ['REJECTED'],
  CANCELLED: ['CANCELLED'],
  EXPIRED: [],
}

const unified = (status: string): ApprovalStatus => (status === 'REQUESTED' ? 'PENDING' : status as ApprovalStatus)

const load = (where: Prisma.FinanceCorrectionWhereInput, take: number, order: 'asc' | 'desc' = 'desc') =>
  prisma.financeCorrection.findMany({ where, orderBy: { requestedAt: order }, take })

async function items(rows: FinanceCorrection[]): Promise<AdapterItem[]> {
  const [names, views] = await Promise.all([
    lookupNames(rows.flatMap((r) => [r.requestedByUid, r.decidedByUid])),
    corrections.toViews(rows),
  ])
  const byId = new Map(views.map((v) => [v.id, v]))
  return rows.map((r) => {
    const view = byId.get(r.id)!
    const kind = CORRECTION_KIND_LABELS[r.kind as CorrectionKind]
    return makeItem('finance_correction', {
      sourceId: r.id,
      title: `${kind} — ${r.title}`,
      summary: r.reason,
      status: unified(r.status),
      sourceStatus: r.status,
      requester: person(r.requestedByUid, names.get(r.requestedByUid) ?? ''),
      amount: Number(r.amount),
      details: detailList([
        ['Kind', kind],
        ['Amount', money(r.amount)],
        ['Reason', r.reason],
        ['Date', view.entryDate ?? undefined],
        ...view.lines.map((l, i): [string, string] => [
          `Line ${i + 1}`,
          `${l.accountCode} ${l.accountName}: ${l.debit > 0 ? `debit ${money(l.debit)}` : `credit ${money(l.credit)}`}`,
        ]),
      ]),
      createdAt: r.requestedAt,
      decidedAt: r.decidedAt,
      decidedBy: r.decidedByUid ? person(r.decidedByUid, names.get(r.decidedByUid) ?? '') : null,
      decisionNotes: r.decisionNotes,
    })
  })
}

export const financeCorrectionAdapter: ApprovalAdapter = {
  source: 'finance_correction',

  async list(q) {
    const statuses = expandStatuses(q.statuses, STATUS)
    if (statuses.length === 0) return []
    const requestedAt = dateFilter(q)
    return items(await load({
      status: { in: [...statuses] },
      ...(q.requesterUid ? { requestedByUid: q.requesterUid } : {}),
      ...(requestedAt ? { requestedAt } : {}),
    }, q.take, q.order))
  },

  async counts(requesterUid) {
    const rows = await prisma.financeCorrection.groupBy({
      by: ['status'],
      where: requesterUid ? { requestedByUid: requesterUid } : {},
      _count: { _all: true },
    })
    return rows.length ? tally(rows as unknown as Array<{ status: RequestStatus; _count: { _all: number } }>, STATUS) : emptyCounts()
  },

  async get(id) {
    const rows = await load({ id }, 1)
    return rows[0] ? (await items(rows))[0]! : null
  },

  async approve(id, actor, input) {
    await corrections.approveCorrection(id, { uid: actor.uid, role: actor.role }, { notes: input.notes })
  },
  async reject(id, actor, input) {
    await corrections.rejectCorrection(id, input.notes, { uid: actor.uid, role: actor.role })
  },
  async cancel(id, actor) {
    await corrections.cancelCorrection(id, { uid: actor.uid, role: actor.role })
  },
}
