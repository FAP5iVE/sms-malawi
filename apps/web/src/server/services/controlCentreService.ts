/**
 * apps/web/src/server/services/controlCentreService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14, §4.15; INV-27, INV-28, INV-29).
 * [PURPOSE]: The numbers behind the Control Centre cards, the audit chain check, and the financial audit trail.
 *   Nothing here writes. The exception list itself is postingRecoveryService.listExceptions.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { todayInSchool } from '@shared/utils/assignment'
import { INTEGRITY_JOB } from '@/server/services/integrityMonitorService'
import { verifyFinancialAuditChain } from '@/server/services/auditService'
import { controlAccountReport } from '@/server/services/controlAccountService'
import { balanceSheet, trialBalance } from '@/server/services/ledgerStatementService'
import { listExceptions } from '@/server/services/postingRecoveryService'
import type { AuditChainVerdict, AuditTrailPage, ControlCentreSummary } from '@shared/types/finance-control'

const TRAIL_PAGE = 50

export async function controlCentreSummary(now: Date = new Date()): Promise<ControlCentreSummary> {
  const today = todayInSchool(now)
  const day = new Date(`${today}T00:00:00Z`)
  const [queue, lastRun, tb, bs, controls, current, overdue] = await Promise.all([
    listExceptions({ limit: 1 }),
    prisma.jobRun.findFirst({ where: { jobName: INTEGRITY_JOB, finishedAt: { not: null } }, orderBy: { finishedAt: 'desc' }, select: { finishedAt: true, summary: true } }),
    trialBalance({ asAt: today }),
    balanceSheet({ asAt: today }),
    controlAccountReport(now),
    prisma.financialPeriod.findFirst({ where: { startDate: { lte: day }, endDate: { gte: day } }, select: { id: true, startDate: true, status: true } }),
    prisma.financialPeriod.count({ where: { endDate: { lt: day }, status: { not: 'CLOSED' } } }),
  ])
  const result = (lastRun?.summary ?? null) as null | { found?: Record<string, number> }
  return {
    generatedAt: now.toISOString(),
    exceptions: { total: queue.attention.total, bySeverity: queue.attention.bySeverity },
    integrity: {
      lastRunAt: lastRun?.finishedAt?.toISOString() ?? null,
      problemsFound: result?.found ? Object.values(result.found).reduce((n, c) => n + c, 0) : null,
    },
    ledger: { trialBalanced: tb.balanced, trialDifference: tb.difference, balanceSheetBalanced: bs.balanced, balanceSheetDifference: bs.difference },
    controlAccounts: {
      cutoverApplied: controls.cutoverApplied,
      checked: controls.ties.filter((t) => t.status !== 'NOT_CHECKED').length,
      differing: controls.ties.filter((t) => t.status === 'DIFFERS').length,
      notChecked: controls.ties.filter((t) => t.status === 'NOT_CHECKED').length,
    },
    periods: {
      current: current ? { id: current.id, startDate: current.startDate.toISOString().slice(0, 10), status: current.status } : null,
      overdueToClose: overdue,
    },
  }
}

export async function auditChainVerdict(now: Date = new Date()): Promise<AuditChainVerdict> {
  const verdict = await verifyFinancialAuditChain()
  return { ...verdict, verifiedAt: now.toISOString() }
}

export interface AuditTrailQuery {
  entityType?: string
  entityId?: string
  actorUid?: string
  action?: string
  from?: Date
  to?: Date
  beforeSeq?: number
}

export async function auditTrail(query: AuditTrailQuery = {}): Promise<AuditTrailPage> {
  const rows = await prisma.financialAuditLog.findMany({
    where: {
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.actorUid ? { actorUid: query.actorUid } : {}),
      ...(query.action ? { action: { startsWith: query.action } } : {}),
      ...(query.from || query.to ? { occurredAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lt: query.to } : {}) } } : {}),
      ...(query.beforeSeq ? { seq: { lt: query.beforeSeq } } : {}),
    },
    orderBy: { seq: 'desc' },
    take: TRAIL_PAGE + 1,
  })
  const page = rows.slice(0, TRAIL_PAGE)
  const names = new Map(
    (await prisma.staffProfile.findMany({ where: { uid: { in: [...new Set(page.map((r) => r.actorUid))] } }, select: { uid: true, firstName: true, lastName: true } }))
      .map((u) => [u.uid, `${u.firstName} ${u.lastName}`.trim()]),
  )
  return {
    rows: page.map((r) => ({
      seq: r.seq, occurredAt: r.occurredAt.toISOString(), actorUid: r.actorUid, actorName: names.get(r.actorUid) ?? null,
      actorRole: r.actorRole, action: r.action, entityType: r.entityType, entityId: r.entityId, reason: r.reason,
      before: r.before, after: r.after,
    })),
    nextBeforeSeq: rows.length > TRAIL_PAGE ? page[page.length - 1]!.seq : null,
  }
}
