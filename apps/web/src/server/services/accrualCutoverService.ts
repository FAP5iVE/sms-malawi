/**
 * apps/web/src/server/services/accrualCutoverService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-04 (D-01a; Part 6 §5.3 RB-9; Part 5 §4.16 cutover step).
 * [PURPOSE]: The two things the Repair console asks of the cutover before there is a batch: may it run, and prepare it.
 *   Approving, applying and reversing are those of any repair batch (repairBatchService.ts). What the cutover does is in
 *   accrualCutoverPlan.ts.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import {
  assertChecksPass, CUTOVER_ITEM_CAP, CUTOVER_RULE, cutoverChecks, planCutover,
} from '@/server/services/accrualCutoverPlan'
import { standingCutover } from '@/server/services/cutoverState'
import { keepForReview, storeBatch, type RepairActor } from '@/server/services/repairBatchService'
import * as settingsService from '@/server/services/settingsService'
import type { PrepareCutoverInput } from '@shared/schemas/finance-repair'
import type { CutoverStatus, RepairBatchStatus, RepairPrepareResult } from '@shared/types/finance-repair'
import { todayInSchool } from '@shared/utils/assignment'

const TX_TIMEOUT_MS = 120_000
const BLOCKER_LIMIT = 50
const READ = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TX_TIMEOUT_MS, maxWait: 10_000 }

/** The first day of the current term, when it has come; otherwise today. */
export async function defaultCutoverDate(now: Date = new Date()): Promise<string> {
  const today = todayInSchool(now)
  const [period, terms] = await Promise.all([settingsService.getCurrentPeriod(), settingsService.getTermDates()])
  const start = [terms.term1, terms.term2, terms.term3][period.term - 1]?.start
  return start && /^\d{4}-\d{2}-\d{2}$/.test(start) && start <= today ? start : today
}

const openCutover = () => prisma.repairBatch.findFirst({
  where: { repairClass: 'CUTOVER', status: { in: ['PENDING_APPROVAL', 'APPROVED'] } },
  select: { id: true, batchNumber: true, status: true },
})

export async function getCutoverStatus(date: string | undefined, now: Date = new Date()): Promise<CutoverStatus> {
  const day = date ?? await defaultCutoverDate(now)
  const open = await openCutover()
  const read = await prisma.$transaction(async (db) => {
    const standing = await standingCutover(db)
    // Once applied there is nothing left to check.
    if (standing) return { standing, checks: [], blockers: [] }
    const checks = await cutoverChecks(db, day, now)
    const { blockers } = await planCutover(db, day)
    return { standing, checks, blockers }
  }, READ)
  return {
    date: day,
    checks: read.checks,
    blockers: read.blockers.slice(0, BLOCKER_LIMIT).map((b) => ({ sourceId: b.sourceId, evidence: b.evidence })),
    blockerCount: read.blockers.length,
    applied: read.standing ? { batchNumber: read.standing.batchNumber, cutoverDate: read.standing.cutoverDate } : null,
    openBatch: open ? { id: open.id, batchNumber: open.batchNumber, status: open.status as RepairBatchStatus } : null,
  }
}

const alreadyThere = () => new FinancialError(
  'STATE_CONFLICT', 409, 'A cutover batch is already waiting or applied. Cancel it before preparing another.',
)

export async function prepareCutover(input: PrepareCutoverInput, actor: RepairActor, now: Date = new Date()): Promise<RepairPrepareResult> {
  const scan = await prisma.repairScanReport.findUnique({ where: { id: input.scanId }, select: { id: true } })
  if (!scan) throw new FinancialError('NOT_FOUND', 404, 'That repair scan does not exist.')
  if (await openCutover() || await standingCutover(prisma)) throw alreadyThere()

  const plan = await prisma.$transaction(async (db) => {
    assertChecksPass(await cutoverChecks(db, input.cutoverDate, now))
    return planCutover(db, input.cutoverDate)
  }, READ)

  if (plan.blockers.length > 0) {
    await runFinancialTransaction({ actorUid: actor.uid, timeoutMs: TX_TIMEOUT_MS }, (tx) =>
      keepForReview(tx, [...plan.blockers, ...plan.review], input.scanId))
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      `${plan.blockers.length} invoice(s) have figures that do not add up. They are on the manual-review list; put them right, then prepare again.`,
    )
  }
  if (plan.items.length > CUTOVER_ITEM_CAP) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      `The cutover has ${plan.items.length} items, more than the ${CUTOVER_ITEM_CAP} that can be applied in one step. Ask for the limit to be raised.`,
    )
  }

  try {
    return await storeBatch({
      scanId: input.scanId, repairClass: 'CUTOVER', ruleIds: [CUTOVER_RULE], cutoverDate: input.cutoverDate,
      plan: { items: plan.items, review: plan.review }, actor, whole: true,
    })
  } catch (err) {
    // The database allows one open or applied cutover: two people preparing at once end here.
    if ((err as { code?: string }).code === 'P2002') throw alreadyThere()
    throw err
  }
}
