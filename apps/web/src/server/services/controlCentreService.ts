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
import { waitingWork } from '@/server/services/controlCentreWorkService'
import type { AuditChainVerdict, AuditTrailOptions, AuditTrailPage, ControlCentreSummary } from '@shared/types/finance-control'

const TRAIL_PAGE = 50

export async function controlCentreSummary(now: Date = new Date()): Promise<ControlCentreSummary> {
  const today = todayInSchool(now)
  const day = new Date(`${today}T00:00:00Z`)
  const [queue, lastRun, tb, bs, controls, current, overdue, waiting] = await Promise.all([
    listExceptions({ limit: 1 }),
    prisma.jobRun.findFirst({ where: { jobName: INTEGRITY_JOB, finishedAt: { not: null } }, orderBy: { finishedAt: 'desc' }, select: { finishedAt: true, summary: true } }),
    trialBalance({ asAt: today }),
    balanceSheet({ asAt: today }),
    controlAccountReport(now),
    prisma.financialPeriod.findFirst({ where: { startDate: { lte: day }, endDate: { gte: day } }, select: { id: true, startDate: true, status: true } }),
    prisma.financialPeriod.count({ where: { endDate: { lt: day }, status: { not: 'CLOSED' } } }),
    waitingWork(now),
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
      accruing: controls.accruing,
      checked: controls.ties.filter((t) => t.status !== 'NOT_CHECKED').length,
      differing: controls.ties.filter((t) => t.status === 'DIFFERS').length,
      notChecked: controls.ties.filter((t) => t.status === 'NOT_CHECKED').length,
    },
    periods: {
      current: current ? { id: current.id, startDate: current.startDate.toISOString().slice(0, 10), status: current.status } : null,
      overdueToClose: overdue,
    },
    waiting,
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
  documentNumber?: string
  from?: Date
  to?: Date
  beforeSeq?: number
}

/** The ids of every record printed under this number. Numbers are matched whole, ignoring case. */
async function recordsNumbered(number: string): Promise<string[]> {
  const equals = { equals: number, mode: 'insensitive' as const }
  const select = { id: true } as const
  const found = await Promise.all([
    prisma.invoice.findMany({ where: { invoiceNumber: equals }, select }),
    prisma.payment.findMany({ where: { OR: [{ receiptNumber: equals }, { paymentNumber: equals }] }, select }),
    prisma.financialTransaction.findMany({ where: { transactionNumber: equals }, select: { id: true, sourceId: true } }),
    prisma.journalEntry.findMany({ where: { entryNumber: equals }, select }),
    prisma.expensePayment.findMany({ where: { voucherNumber: equals }, select }),
    prisma.supplierInvoice.findMany({ where: { invoiceNumber: equals }, select }),
    prisma.purchaseOrder.findMany({ where: { poNumber: equals }, select }),
    prisma.purchaseRequisition.findMany({ where: { requisitionNumber: equals }, select }),
    prisma.goodsReceipt.findMany({ where: { receiptNumber: equals }, select }),
    prisma.refund.findMany({ where: { refundNumber: equals }, select }),
    prisma.sponsorPayment.findMany({ where: { paymentNumber: equals }, select }),
    prisma.sponsorRefund.findMany({ where: { refundNumber: equals }, select }),
    prisma.libraryFine.findMany({ where: { fineNumber: equals }, select }),
    prisma.libraryFinePayment.findMany({ where: { paymentNumber: equals }, select }),
    prisma.payrollDisbursement.findMany({ where: { disbursementNumber: equals }, select }),
    prisma.statutoryRemittance.findMany({ where: { remittanceNumber: equals }, select }),
    prisma.accountTransfer.findMany({ where: { transferNumber: equals }, select }),
    prisma.reconciliation.findMany({ where: { reconciliationNumber: equals }, select }),
    prisma.cashCount.findMany({ where: { countNumber: equals }, select }),
  ])
  return [...new Set(found.flat().flatMap((row) => ('sourceId' in row ? [row.id, row.sourceId as string] : [row.id])))]
}

/** Everything on the trail about these records, including entries filed against their register rows. */
async function aboutRecords(ids: string[]) {
  const register = await prisma.financialTransaction.findMany({ where: { sourceId: { in: ids } }, select: { id: true } })
  const all = [...new Set([...ids, ...register.map((r) => r.id)])]
  return { OR: [{ entityId: { in: all } }, { financialTransactionId: { in: all } }] }
}

export async function auditTrailOptions(): Promise<AuditTrailOptions> {
  const [actors, types] = await Promise.all([
    prisma.financialAuditLog.groupBy({ by: ['actorUid'] }),
    prisma.financialAuditLog.groupBy({ by: ['entityType'], orderBy: { entityType: 'asc' } }),
  ])
  const staff = await prisma.staffProfile.findMany({
    where: { uid: { in: actors.map((a) => a.actorUid) } }, select: { uid: true, firstName: true, lastName: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  })
  return {
    people: staff.flatMap((s) => (s.uid ? [{ uid: s.uid, name: `${s.firstName} ${s.lastName}`.trim() }] : [])),
    recordTypes: types.map((t) => t.entityType),
  }
}

export async function auditTrail(query: AuditTrailQuery = {}): Promise<AuditTrailPage> {
  const document = query.documentNumber ? await aboutRecords(await recordsNumbered(query.documentNumber)) : null
  const rows = await prisma.financialAuditLog.findMany({
    where: {
      ...(document ? { AND: [document] } : {}),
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
