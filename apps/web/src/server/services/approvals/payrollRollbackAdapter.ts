/**
 * apps/web/src/server/services/approvals/payrollRollbackAdapter.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-03 (A1-OP-15; SoD-06).
 * [PURPOSE]: A request to roll back a LOCKED payroll run, as an item in the Approvals hub. The request is kept on the run
 *   (payroll_runs.rollbackRequested*). Approving carries the rollback out (payrollApprovalService.rollback); rejecting
 *   closes the request. The person who asked cannot decide it. One item per run: sourceId is the run id.
 *
 * Status mapping: PENDING = locked and an open request; APPROVED = the request was approved (the run is rolled back);
 * REJECTED = the request was rejected.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import * as payrollApprovalService from '@/server/services/payrollApprovalService'
import type { AdapterItem, AdapterQuery, ApprovalAdapter } from './types'
import {
  dateFilter, detailList, emptyCounts, expandStatuses, humanize, lookupNames, makeItem, money, person,
} from './helpers'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
]

const OPEN = { status: 'LOCKED', rollbackRequestedAt: { not: null }, rollbackDecidedAt: null } as const
const APPROVED_WHERE = { rollbackDecision: 'APPROVED' } as const
const REJECTED_WHERE = { rollbackDecision: 'REJECTED' } as const

type Row = Prisma.PayrollRunGetPayload<Record<string, never>>

function item(r: Row, names: Map<string, string>): AdapterItem {
  const period = `${MONTHS[r.month - 1] ?? `Month ${r.month}`} ${r.year}`
  const status = r.rollbackDecision === 'APPROVED' ? 'APPROVED' : r.rollbackDecision === 'REJECTED' ? 'REJECTED' : 'PENDING'
  return makeItem('payroll_rollback', {
    sourceId: r.id,
    title: `Roll back payroll — ${period}`,
    summary: `${r.rollbackRequestReason ?? 'No reason given'}`,
    status,
    sourceStatus: r.status,
    requester: person(r.rollbackRequestedByUid, r.rollbackRequestedByUid ? (names.get(r.rollbackRequestedByUid) ?? '') : 'Finance'),
    amount: Number(r.totalNet),
    details: detailList([
      ['Period', period],
      ['Version', String(r.version)],
      ['Net payroll', money(Number(r.totalNet))],
      ['Run status', humanize(r.status)],
      ['Reason', r.rollbackRequestReason ?? ''],
    ]),
    createdAt: r.rollbackRequestedAt ?? r.createdAt,
    decidedAt: r.rollbackDecidedAt,
    decidedBy: r.rollbackDecidedByUid ? person(r.rollbackDecidedByUid, names.get(r.rollbackDecidedByUid) ?? '') : null,
  })
}

function whereFor(statuses: readonly string[], requesterUid: string | null, createdAt: Prisma.DateTimeFilter | undefined): Prisma.PayrollRunWhereInput {
  const branches: Prisma.PayrollRunWhereInput[] = []
  if (statuses.includes('PENDING')) branches.push(OPEN)
  if (statuses.includes('APPROVED')) branches.push(APPROVED_WHERE)
  if (statuses.includes('REJECTED')) branches.push(REJECTED_WHERE)
  return {
    OR: branches,
    ...(requesterUid ? { rollbackRequestedByUid: requesterUid } : {}),
    ...(createdAt ? { rollbackRequestedAt: createdAt } : {}),
  }
}

export const payrollRollbackAdapter: ApprovalAdapter = {
  source: 'payroll_rollback',

  async list(q: AdapterQuery) {
    const wanted = expandStatuses(q.statuses, { PENDING: ['PENDING'], APPROVED: ['APPROVED'], REJECTED: ['REJECTED'], CANCELLED: [], EXPIRED: [] })
    if (wanted.length === 0) return []
    const rows = await prisma.payrollRun.findMany({
      where: whereFor(wanted, q.requesterUid, dateFilter(q)),
      orderBy: { rollbackRequestedAt: q.order },
      take: q.take,
    })
    const names = await lookupNames(rows.flatMap((r) => [r.rollbackRequestedByUid, r.rollbackDecidedByUid]))
    return rows.map((r) => item(r, names))
  },

  async counts(requesterUid) {
    const counts = emptyCounts()
    const mine = requesterUid ? { rollbackRequestedByUid: requesterUid } : {}
    const [pending, approved, rejected] = await Promise.all([
      prisma.payrollRun.count({ where: { ...OPEN, ...mine } }),
      prisma.payrollRun.count({ where: { ...APPROVED_WHERE, ...mine } }),
      prisma.payrollRun.count({ where: { ...REJECTED_WHERE, ...mine } }),
    ])
    counts.PENDING = pending
    counts.APPROVED = approved
    counts.REJECTED = rejected
    return counts
  },

  async get(id) {
    const r = await prisma.payrollRun.findFirst({ where: { id, rollbackRequestedAt: { not: null } } })
    if (!r) return null
    return item(r, await lookupNames([r.rollbackRequestedByUid, r.rollbackDecidedByUid]))
  },

  async approve(id, actor, input) {
    await payrollApprovalService.rollback(id, input.notes?.trim() || 'Rollback approved', actor.uid, actor.role)
  },

  async reject(id, actor, input) {
    await payrollApprovalService.rejectRollback(id, input.notes, actor.uid, actor.role)
  },
}
