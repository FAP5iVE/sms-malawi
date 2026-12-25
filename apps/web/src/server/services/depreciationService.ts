/**
 * apps/web/src/server/services/depreciationService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 (fixed assets).
 *
 * Monthly depreciation: preview, post, reverse.
 *
 *  - One run per financial month. A run may only be posted for a month that has ended and is still OPEN, and only after every
 *    earlier month that had something to depreciate has its run (so the accumulated figures never skip a month).
 *  - A run posts ONE journal entry: Dr Depreciation expense / Cr Accumulated depreciation, dated the last day of the month,
 *    and writes one line per asset, so each asset's share can always be traced.
 *  - Finance posts; High Rank may reverse, never the person who posted (SoD-01), and only the latest run, and only while
 *    none of its assets has been disposed of since (the disposal entry used the accumulated figure the run produced).
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ZERO, gt, money, sub, toNumber } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { createMappingResolver } from '@/server/services/accountMappingService'
import * as auditService from '@/server/services/auditService'
import * as register from '@/server/services/financialRegisterService'
import { isFullyDepreciated, monthlyDepreciation } from '@/server/services/depreciationMath'
import type { DepreciationPreview, DepreciationRunView } from '@shared/types/finance-assets'
import type { Decimal } from '@prisma/client/runtime/library'

const amountText = (value: Prisma.Decimal | Decimal | string | number): string => money(value).toFixed(2)
const dateText = (value: Date): string => value.toISOString().slice(0, 10)
const monthName = (d: Date): string => d.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DAY_MS = 86_400_000

/** A period's endDate is a calendar date (midnight UTC of its LAST day), so the month is over only once that whole day has passed. */
const hasEnded = (period: { endDate: Date }, now = Date.now()): boolean => period.endDate.getTime() + DAY_MS <= now

/** Serialises runs: two people posting the same month, or two months, wait for each other. */
const RUN_LOCK = 'finance.depreciation.run'

const runView = (r: Prisma.DepreciationRunGetPayload<object>): DepreciationRunView => ({
  id: r.id, runNumber: r.runNumber, periodId: r.periodId, periodEnd: dateText(r.periodEnd), status: r.status as DepreciationRunView['status'],
  assetCount: r.assetCount, totalAmount: amountText(r.totalAmount), policyRevision: r.policyRevision, postedByUid: r.postedByUid,
  postedAt: r.postedAt.toISOString(), reversedAt: r.reversedAt?.toISOString() ?? null, reversalReason: r.reversalReason,
})

export async function listRuns(): Promise<DepreciationRunView[]> {
  const rows = await prisma.depreciationRun.findMany({ orderBy: { periodEnd: 'desc' }, take: 120 })
  return rows.map(runView)
}

export async function getRun(id: string) {
  const run = await prisma.depreciationRun.findUnique({
    where: { id },
    include: { lines: { include: { record: { select: { asset: { select: { name: true, assetTag: true } } } } }, orderBy: { amount: 'desc' } } },
  })
  if (!run) throw new FinancialError('NOT_FOUND', 404, 'Depreciation run not found.')
  return {
    ...runView(run),
    lines: run.lines.map((l) => ({
      recordId: l.recordId, assetName: l.record.asset.name, assetTag: l.record.asset.assetTag, amount: amountText(l.amount),
      openingAccumulated: amountText(l.openingAccumulated), closingAccumulated: amountText(l.closingAccumulated),
    })),
  }
}

type Tx = Prisma.TransactionClient

/** The months that have ended and can be depreciated, with whether each already has a posted run. Most recent first. */
export async function listRunnablePeriods(): Promise<Array<{ periodId: string; label: string; endDate: string; status: string; posted: boolean }>> {
  const startOfToday = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
  const periods = await prisma.financialPeriod.findMany({
    where: { endDate: { lt: startOfToday } }, orderBy: { startDate: 'desc' }, take: 24,
    select: { id: true, startDate: true, endDate: true, status: true, depreciationRuns: { where: { status: 'POSTED' }, select: { id: true } } },
  })
  return periods.map((p) => ({ periodId: p.id, label: monthName(p.startDate), endDate: dateText(p.endDate), status: p.status, posted: p.depreciationRuns.length > 0 }))
}

async function loadPeriodForRun(db: Tx | typeof prisma, periodId: string) {
  const period = await db.financialPeriod.findUnique({ where: { id: periodId } })
  if (!period) throw new FinancialError('NOT_FOUND', 404, 'Financial month not found.')
  if (!hasEnded(period)) {
    throw new FinancialError('PERIOD_NOT_ENDED', 409, `${monthName(period.startDate)} has not ended yet. Depreciation is posted after the month is over.`)
  }
  if (period.status !== 'OPEN') {
    throw new FinancialError('PERIOD_CLOSED', 409, `${monthName(period.startDate)} is ${period.status.toLowerCase().replace('_', ' ')}. Ask High Rank to reopen it first.`)
  }
  return period
}

/** An earlier ended month that still has depreciation to post, if any. */
async function earlierMonthWithoutRun(db: Tx | typeof prisma, startDate: Date): Promise<Date | null> {
  const periods = await db.financialPeriod.findMany({
    where: { endDate: { lt: startDate } }, orderBy: { startDate: 'asc' },
    select: { startDate: true, depreciationRuns: { where: { status: 'POSTED' }, select: { id: true } } },
  })
  for (const p of periods) {
    if (p.depreciationRuns.length > 0) continue
    const due = await db.fixedAssetRecord.count({ where: { status: 'ACTIVE', depreciateFrom: { lte: p.startDate } } })
    if (due > 0) return p.startDate
  }
  return null
}

async function computeLines(db: Tx | typeof prisma, periodStart: Date) {
  const records = await db.fixedAssetRecord.findMany({
    where: { status: 'ACTIVE', depreciateFrom: { lte: periodStart } },
    include: { asset: { select: { name: true, assetTag: true } } }, orderBy: { createdAt: 'asc' },
  })
  const lines = []
  for (const r of records) {
    const amount = monthlyDepreciation({
      method: r.method as 'STRAIGHT_LINE' | 'REDUCING_BALANCE', usefulLifeMonths: r.usefulLifeMonths, annualRatePercent: r.annualRatePercent,
      cost: r.cost, residualValue: r.residualValue, openingAccumulated: r.openingAccumulated,
      accumulatedDepreciation: r.accumulatedDepreciation, depreciateFrom: r.depreciateFrom,
    }, periodStart)
    if (!gt(amount, ZERO)) continue
    lines.push({ record: r, amount, closing: money(r.accumulatedDepreciation).plus(amount) })
  }
  return lines
}

export async function previewRun(periodId: string): Promise<DepreciationPreview> {
  const period = await loadPeriodForRun(prisma, periodId)
  const posted = await prisma.depreciationRun.findFirst({ where: { periodId, status: 'POSTED' }, select: { runNumber: true } })
  if (posted) throw new FinancialError('ALREADY_POSTED', 409, `${monthName(period.startDate)} already has depreciation run ${posted.runNumber}.`)
  const blocker = await earlierMonthWithoutRun(prisma, period.startDate)
  if (blocker) throw new FinancialError('STATE_CONFLICT', 409, `Post depreciation for ${monthName(blocker)} first.`)
  const lines = await computeLines(prisma, period.startDate)
  const policy = await prisma.fixedAssetPolicy.findFirst({ where: { status: 'ACTIVE' }, select: { revision: true } })
  let total = ZERO
  for (const l of lines) total = total.plus(l.amount)
  return {
    periodId, periodEnd: dateText(period.endDate), assetCount: lines.length, totalAmount: amountText(total), policyRevision: policy?.revision ?? 0,
    lines: lines.map((l) => ({
      recordId: l.record.id, assetName: l.record.asset.name, assetTag: l.record.asset.assetTag, amount: amountText(l.amount),
      accumulatedAfter: amountText(l.closing), carryingAfter: amountText(sub(l.record.cost, l.closing)),
    })),
  }
}

async function lockRuns(tx: FinancialTx): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${RUN_LOCK}, 0))) AS "lock"`
}

export async function postRun(periodId: string, actorUid: string, actorRole: string): Promise<DepreciationRunView> {
  return runFinancialTransaction({ actorUid }, async (tx) => {
    await lockRuns(tx)
    const period = await loadPeriodForRun(tx, periodId)
    const existing = await tx.depreciationRun.findFirst({ where: { periodId, status: 'POSTED' }, select: { runNumber: true } })
    if (existing) throw new FinancialError('ALREADY_POSTED', 409, `${monthName(period.startDate)} already has depreciation run ${existing.runNumber}.`)
    const blocker = await earlierMonthWithoutRun(tx, period.startDate)
    if (blocker) throw new FinancialError('STATE_CONFLICT', 409, `Post depreciation for ${monthName(blocker)} first.`)

    // Lock the assets of the run so a disposal approved at the same moment waits and then sees the new figure.
    await tx.$queryRaw`SELECT "id" FROM "fixed_asset_records" WHERE "status" = 'ACTIVE' AND "depreciateFrom" <= ${period.startDate} FOR UPDATE`
    const lines = await computeLines(tx, period.startDate)
    if (lines.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, `There is no depreciation to post for ${monthName(period.startDate)}.`)
    let total = ZERO
    for (const l of lines) total = total.plus(l.amount)
    const policy = await tx.fixedAssetPolicy.findFirst({ where: { status: 'ACTIVE' }, select: { revision: true } })

    const run = await tx.depreciationRun.create({
      data: {
        periodId, periodEnd: period.endDate, status: 'POSTED', assetCount: lines.length, totalAmount: total,
        policyRevision: policy?.revision ?? 0, postedByUid: actorUid,
      },
    })
    const accounts = createMappingResolver(tx)
    const description = `Depreciation, ${monthName(period.startDate)} (${lines.length} asset${lines.length === 1 ? '' : 's'})`
    const posted = await register.recordAndPost(
      tx,
      {
        type: 'ASSET_DEPRECIATION', sourceType: 'DEPRECIATION_RUN', sourceId: run.id, eventKey: 'RUN', direction: 'NONE',
        amount: total, occurredAt: period.endDate, actorUid, actorRole, approvedByUid: actorUid,
      },
      {
        reference: `DEP-${period.startDate.toISOString().slice(0, 7)}`, description,
        lines: [
          { accountCode: await accounts.code('EXPENSE.DEPRECIATION'), debit: toNumber(total), description },
          { accountCode: await accounts.code('ASSET.ACCUM_DEPRECIATION'), credit: toNumber(total), description },
        ],
      },
    )
    await tx.depreciationLine.createMany({
      data: lines.map((l) => ({
        runId: run.id, recordId: l.record.id, amount: l.amount, openingAccumulated: l.record.accumulatedDepreciation, closingAccumulated: l.closing,
      })),
    })
    for (const l of lines) {
      const done = isFullyDepreciated({ cost: l.record.cost, residualValue: l.record.residualValue, accumulatedDepreciation: l.closing })
      const claim = await tx.fixedAssetRecord.updateMany({
        where: { id: l.record.id, status: 'ACTIVE', accumulatedDepreciation: l.record.accumulatedDepreciation },
        data: { accumulatedDepreciation: l.closing, ...(done ? { status: 'FULLY_DEPRECIATED' } : {}) },
      })
      if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'An asset changed while depreciation was being posted. Try again.')
    }
    const saved = await tx.depreciationRun.update({ where: { id: run.id }, data: { financialTransactionId: posted.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.depreciation_posted', entityType: 'DepreciationRun', entityId: run.id, actorUid, actorRole,
      financialTransactionId: posted.transactionId,
      after: { runNumber: run.runNumber, period: dateText(period.endDate), assets: lines.length, total: amountText(total), policyRevision: policy?.revision ?? 0 },
    })
    return runView(saved)
  })
}

export async function reverseRun(runId: string, reason: string, actorUid: string, actorRole: string): Promise<DepreciationRunView> {
  const why = reason?.trim()
  if (!why) throw new FinancialError('REASON_REQUIRED', 400, 'Say why this depreciation run is being reversed.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    await lockRuns(tx)
    const run = await tx.depreciationRun.findUnique({ where: { id: runId }, include: { lines: true } })
    if (!run) throw new FinancialError('NOT_FOUND', 404, 'Depreciation run not found.')
    if (run.status !== 'POSTED') throw new FinancialError('ALREADY_REVERSED', 409, 'This run has already been reversed.')
    assertSegregation('SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, run.postedByUid),
      'You posted this run, so another approver must reverse it.')
    const later = await tx.depreciationRun.findFirst({ where: { status: 'POSTED', periodEnd: { gt: run.periodEnd } }, select: { runNumber: true } })
    if (later) throw new FinancialError('STATE_CONFLICT', 409, `Reverse run ${later.runNumber} first: only the latest run can be reversed.`)

    const ids = run.lines.map((l) => l.recordId)
    await tx.$queryRaw`SELECT "id" FROM "fixed_asset_records" WHERE "id" IN (${Prisma.join(ids)}) FOR UPDATE`
    const records = await tx.fixedAssetRecord.findMany({ where: { id: { in: ids } }, include: { asset: { select: { name: true } } } })
    const disposed = records.filter((r) => r.status === 'DISPOSED')
    if (disposed.length > 0) {
      throw new FinancialError('STATE_CONFLICT', 409,
        `${disposed[0]!.asset.name}${disposed.length > 1 ? ` and ${disposed.length - 1} more` : ''} was disposed of after this run, so the run cannot be reversed.`)
    }
    if (!run.financialTransactionId) throw new FinancialError('STATE_CONFLICT', 409, 'This run has no ledger entry to reverse.')
    const original = await tx.financialTransaction.findUniqueOrThrow({ where: { id: run.financialTransactionId }, select: { journalEntryId: true } })
    if (!original.journalEntryId) throw new FinancialError('STATE_CONFLICT', 409, 'This run has not reached the ledger yet. Try again once it is posted.')

    const now = new Date()
    const reversal = await register.reverseAndPost(tx, {
      originalTransactionId: run.financialTransactionId, journalEntryId: original.journalEntryId, reason: why,
      event: {
        type: 'ASSET_DEPRECIATION', sourceType: 'DEPRECIATION_RUN', sourceId: run.id, eventKey: 'REVERSAL', direction: 'NONE',
        amount: run.totalAmount, occurredAt: now, actorUid, actorRole, approvedByUid: actorUid,
      },
    })
    for (const line of run.lines) {
      const record = records.find((r) => r.id === line.recordId)!
      const after = sub(record.accumulatedDepreciation, line.amount)
      const claim = await tx.fixedAssetRecord.updateMany({
        where: { id: record.id, accumulatedDepreciation: record.accumulatedDepreciation },
        data: { accumulatedDepreciation: after, status: 'ACTIVE' },
      })
      if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'An asset changed while the run was being reversed. Try again.')
    }
    const claim = await tx.depreciationRun.updateMany({
      where: { id: runId, status: 'POSTED' },
      data: { status: 'REVERSED', reversedByUid: actorUid, reversedAt: now, reversalReason: why, reversalTransactionId: reversal.transactionId },
    })
    if (claim.count !== 1) throw new FinancialError('ALREADY_REVERSED', 409, 'This run has already been reversed.')
    await auditService.recordFinancial(tx, {
      action: 'finance.depreciation_reversed', entityType: 'DepreciationRun', entityId: runId, actorUid, actorRole,
      financialTransactionId: reversal.transactionId, before: { status: 'POSTED' },
      after: { status: 'REVERSED', runNumber: run.runNumber, total: amountText(run.totalAmount) }, reason: why,
    })
    return runView(await tx.depreciationRun.findUniqueOrThrow({ where: { id: runId } }))
  })
}
