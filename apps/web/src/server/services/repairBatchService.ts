/**
 * apps/web/src/server/services/repairBatchService.ts
 *
 * [CHANGE TYPE]: NEW FILE (kept apart from repairService.ts, which only ever reads)
 * [PLAN]: Finance Hardening Plan P9-02..P9-05 (Part 6 §5.1, §5.5; runbook "backup-and-freeze" §4; SoD-12).
 * [PURPOSE]: A repair batch from dry run to reversal.
 *
 *   prepare  Finance. The planners read every record their rules cover and the result is stored in full: each row that
 *            would change, each entry that would be posted. What a rule cannot decide goes to the manual-review list.
 *   approve  High Rank, never the person who prepared the batch or ran its scan. Reject says why.
 *   apply    Finance, naming the backup taken first. One transaction. Each item has its own savepoint: one that no longer
 *            matches the books is skipped with the reason and the rest go on. The cutover is all or nothing.
 *   verify   After applying or reversing: trial balance, control accounts, legacy cash, audit chain, what is still found.
 *   reverse  High Rank, with a reason. The whole batch or nothing.
 *
 *   The database guards let a batch through only while "finance.repair_batch" is set on its transaction.
 */
import 'server-only'
import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { add, money, sum, ZERO } from '@/lib/money'
import { FILE_PREFIX, assertUploadAllowed, uploadFile } from '@/lib/storage'
import { logger } from '@/lib/logger'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { recordFinancial, verifyFinancialAuditChain } from '@/server/services/auditService'
import { assertCutoverStillHolds, cutoverEffect } from '@/server/services/accrualCutoverPlan'
import { standingCutover } from '@/server/services/cutoverState'
import { controlAccountReport } from '@/server/services/controlAccountService'
import { applyAction, postingsOf, reverseAction, type ActionContext, type ActionResult, type RepairAction } from '@/server/services/repairActions'
import { CLASS_B_PLANNERS } from '@/server/services/repairPlannersB'
import { CLASS_A_PLANNERS, type Plan, type PlanContext, type PlannedItem, type Planner, type ReviewFinding } from '@/server/services/repairPlanners'
import { REPAIR_RULES, innerOf } from '@/server/services/repairRules'
import { canonicalJson, runRule } from '@/server/services/repairService'
import type { PrepareRepairBatchInput, RepairAttestation } from '@shared/schemas/finance-repair'
import {
  ATTESTED_RULES, CLASS_A_RULES, CLASS_B_RULES,
  type RepairBatchClass, type RepairBatchDetail, type RepairBatchList, type RepairBatchRuleId, type RepairBatchStatus,
  type RepairBatchSummary, type RepairItemStatus, type RepairPrepareResult, type RepairReviewList, type RepairVerification,
} from '@shared/types/finance-repair'

export interface RepairActor { uid: string; role?: string }

export interface RepairEvidence { buffer: Buffer; originalname: string; mimetype: string }

export const EVIDENCE_OWNER = 'RepairBatch'
/** One batch holds at most this many items, so that it can be read before it is approved and applied in one transaction. */
export const BATCH_ITEM_CAP = 1000
const VIEW_ITEM_LIMIT = 500
const LIST_LIMIT = 50
const REVIEW_LIMIT = 500
const TX_TIMEOUT_MS = 120_000

export const PLANNERS: Partial<Record<RepairBatchRuleId, Planner>> = { ...CLASS_A_PLANNERS, ...CLASS_B_PLANNERS }

interface StoredChange { summary: string; actions: RepairAction[] }
interface StoredResult { actions?: ActionResult[]; message?: string }

const hashOf = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')

// ─── Manual-review list ───────────────────────────────────────────────────────────────────────────────────────────

/** Adds findings once each. An open row takes the newer wording; a resolved one stays resolved. */
export async function keepForReview(tx: FinancialTx, findings: ReviewFinding[], scanId: string): Promise<number> {
  for (const f of findings) {
    const where = { ruleId_sourceType_sourceId: { ruleId: f.ruleId, sourceType: f.sourceType, sourceId: f.sourceId } }
    const existing = await tx.repairReviewItem.findUnique({ where, select: { status: true } })
    if (!existing) {
      await tx.repairReviewItem.create({
        data: { ruleId: f.ruleId, sourceType: f.sourceType, sourceId: f.sourceId, amount: f.amount, evidence: f.evidence, firstScanId: scanId },
      })
    } else if (existing.status === 'OPEN') {
      await tx.repairReviewItem.update({ where, data: { amount: f.amount, evidence: f.evidence } })
    }
  }
  return findings.length
}

/** Every record the Class C rules find (not the page a scan lists), put on the manual-review list. */
export async function syncReviewFromRules(scanId: string, actor: RepairActor): Promise<{ added: number; found: number }> {
  await requireScan(scanId)
  const findings: ReviewFinding[] = []
  for (const rule of REPAIR_RULES) {
    if (rule.class !== 'C') continue
    if (rule.kind === 'sql') {
      const inner = innerOf.get(rule.query)!
      const rows = await prisma.$queryRaw<Array<{ sourceType: string; sourceId: string; amount: string | null; evidence: unknown }>>(Prisma.sql`
        WITH q ("sourceType", "sourceId", "amount", "occurredAt", "evidence") AS (${inner})
        SELECT q."sourceType", q."sourceId", q."amount"::text AS "amount", q."evidence" FROM q LIMIT 2000`)
      for (const r of rows) {
        findings.push({ ruleId: rule.id, sourceType: r.sourceType, sourceId: r.sourceId, amount: r.amount ?? '0.00', evidence: `${rule.title}: ${JSON.stringify(r.evidence ?? {})}` })
      }
    } else {
      const result = await prisma.$transaction((db) => runRule(db, rule))
      for (const item of result.items) {
        findings.push({ ruleId: rule.id, sourceType: item.sourceType, sourceId: item.sourceId, amount: item.amount ?? '0.00', evidence: `${rule.title}: ${JSON.stringify(item.evidence)}` })
      }
    }
  }
  return runFinancialTransaction({ actorUid: actor.uid, timeoutMs: TX_TIMEOUT_MS }, async (tx) => {
    const before = await tx.repairReviewItem.count()
    await keepForReview(tx, findings, scanId)
    const added = (await tx.repairReviewItem.count()) - before
    await recordFinancial(tx, {
      action: 'finance.repair_review_listed', entityType: 'RepairScanReport', entityId: scanId, actorUid: actor.uid,
      after: { found: findings.length, added },
    })
    return { added, found: findings.length }
  })
}

// ─── Prepare ──────────────────────────────────────────────────────────────────────────────────────────────────────

async function requireScan(scanId: string) {
  const scan = await prisma.repairScanReport.findUnique({ where: { id: scanId }, select: { id: true, createdByUid: true } })
  if (!scan) throw new FinancialError('NOT_FOUND', 404, 'That repair scan does not exist.')
  return scan
}

const itemKey = (i: { ruleId: string; sourceType: string; sourceId: string }) => `${i.ruleId}|${i.sourceType}|${i.sourceId}`

/** Records already planned in a waiting or approved batch, or repaired by an applied one. */
async function takenKeys(db: Pick<Prisma.TransactionClient, 'repairBatchItem'>, ruleIds: string[]): Promise<Set<string>> {
  const rows = await db.repairBatchItem.findMany({
    where: {
      ruleId: { in: ruleIds },
      OR: [{ status: 'APPLIED' }, { status: 'PLANNED', batch: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] } } }],
    },
    select: { ruleId: true, sourceType: true, sourceId: true },
  })
  return new Set(rows.map(itemKey))
}

export interface NewBatch {
  scanId: string
  repairClass: RepairBatchClass
  ruleIds: RepairBatchRuleId[]
  cutoverDate: string | null
  plan: Plan
  evidence?: RepairEvidence
  actor: RepairActor
  /** [P9-04] The cutover is stored whole (its own size limit is checked before), even when nothing needs converting. */
  whole?: boolean
}

/** Writes a planned batch with its items, evidence and review findings, as one transaction. */
export async function storeBatch(input: NewBatch): Promise<RepairPrepareResult> {
  const { plan, actor } = input
  let stored: { fileId: string } | null = null
  if (input.evidence && plan.items.length > 0) {
    assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: input.evidence.originalname, mimeType: input.evidence.mimetype, sizeBytes: input.evidence.buffer.length })
    stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, input.evidence.buffer, input.evidence.originalname, input.evidence.mimetype)
  }
  return runFinancialTransaction({ actorUid: actor.uid, timeoutMs: TX_TIMEOUT_MS }, async (tx) => {
    // Two people preparing at once must not both plan the same record.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('finance.repair_prepare'))`
    const taken = await takenKeys(tx, input.ruleIds)
    const items: PlannedItem[] = input.whole ? plan.items : plan.items.filter((i) => !taken.has(itemKey(i))).slice(0, BATCH_ITEM_CAP)
    const reviewCount = await keepForReview(tx, plan.review, input.scanId)
    if (items.length === 0 && !input.whole) {
      if (reviewCount > 0) {
        await recordFinancial(tx, {
          action: 'finance.repair_review_listed', entityType: 'RepairScanReport', entityId: input.scanId, actorUid: actor.uid,
          after: { found: reviewCount, rules: input.ruleIds },
        })
      }
      return { batchId: null, itemCount: 0, reviewCount }
    }
    const rows = items.map((item, i) => ({
      seq: i + 1, ruleId: item.ruleId, sourceType: item.sourceType, sourceId: item.sourceId, amount: item.amount,
      change: { summary: item.summary, actions: item.actions } as unknown as Prisma.InputJsonValue,
    }))
    const total = sum(items.map((i) => i.amount)).toFixed(2)
    const planHash = hashOf(rows)
    const batch = await tx.repairBatch.create({
      data: {
        scanId: input.scanId, repairClass: input.repairClass, ruleIds: input.ruleIds,
        cutoverDate: input.cutoverDate ? new Date(`${input.cutoverDate}T00:00:00.000Z`) : null,
        planHash, itemCount: rows.length, totalAmount: total, preparedByUid: actor.uid,
      },
      select: { id: true, batchNumber: true },
    })
    await tx.repairBatchItem.createMany({ data: rows.map((r) => ({ ...r, batchId: batch.id })) })
    let evidenceSha256: string | null = null
    if (stored && input.evidence) {
      evidenceSha256 = createHash('sha256').update(input.evidence.buffer).digest('hex')
      await tx.financialEvidence.create({
        data: {
          ownerType: EVIDENCE_OWNER, ownerId: batch.id, kind: 'STATEMENT', fileKey: stored.fileId,
          fileName: input.evidence.originalname, mimeType: input.evidence.mimetype, sizeBytes: input.evidence.buffer.length,
          sha256: evidenceSha256, uploadedByUid: actor.uid,
        },
      })
    }
    await recordFinancial(tx, {
      action: 'finance.repair_batch_prepared', entityType: EVIDENCE_OWNER, entityId: batch.id, actorUid: actor.uid, actorRole: actor.role,
      after: {
        batchNumber: batch.batchNumber, repairClass: input.repairClass, rules: input.ruleIds, items: rows.length, total, planHash,
        ...(input.cutoverDate ? { cutoverDate: input.cutoverDate } : {}), ...(evidenceSha256 ? { evidenceSha256 } : {}),
      },
    })
    return { batchId: batch.id, itemCount: rows.length, reviewCount }
  })
}

export async function prepareRepairBatch(
  input: PrepareRepairBatchInput, actor: RepairActor, evidence?: RepairEvidence, now: Date = new Date(),
): Promise<RepairPrepareResult> {
  await requireScan(input.scanId)
  const allowed = input.repairClass === 'A' ? CLASS_A_RULES : CLASS_B_RULES
  const wrong = input.ruleIds.filter((r) => !allowed.includes(r))
  if (wrong.length > 0) throw new FinancialError('VALIDATION_ERROR', 400, `${wrong.join(', ')} is not a class ${input.repairClass} rule.`)
  const ruleIds = allowed.filter((r) => (input.ruleIds as string[]).includes(r))

  const attestations: RepairAttestation[] = input.attestations ?? []
  const attested = ruleIds.filter((r) => ATTESTED_RULES.includes(r))
  if (attested.length > 0) {
    if (!evidence) throw new FinancialError('EVIDENCE_REQUIRED', 422, 'Attach the statement or voucher that shows these payments.')
    for (const rule of attested) {
      if (!attestations.some((a) => a.ruleId === rule)) {
        throw new FinancialError('VALIDATION_ERROR', 400, `${rule} posts only what you attest: add at least one line for it.`)
      }
    }
  }

  const ctx: PlanContext = { now, attestations }
  const plan = await prisma.$transaction(async (db) => {
    const all: Plan = { items: [], review: [] }
    for (const rule of ruleIds) {
      const planner = PLANNERS[rule]
      if (!planner) throw new FinancialError('VALIDATION_ERROR', 400, `${rule} cannot be prepared.`)
      const part = await planner(db, ctx)
      all.items.push(...part.items)
      all.review.push(...part.review)
    }
    return all
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TX_TIMEOUT_MS, maxWait: 10_000 })

  return storeBatch({
    scanId: input.scanId, repairClass: input.repairClass, ruleIds, cutoverDate: null, plan,
    evidence: attested.length > 0 ? evidence : undefined, actor,
  })
}

// ─── Read ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function namesOf(uids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(uids.filter((u): u is string => Boolean(u)))]
  if (wanted.length === 0) return new Map()
  const people = await prisma.staffProfile.findMany({ where: { uid: { in: wanted } }, select: { uid: true, firstName: true, lastName: true } })
  return new Map(people.map((p) => [p.uid, `${p.firstName} ${p.lastName}`.trim()]))
}

const BATCH_SELECT = {
  id: true, batchNumber: true, scanId: true, repairClass: true, ruleIds: true, status: true, cutoverDate: true, itemCount: true,
  totalAmount: true, preparedByUid: true, preparedAt: true, decidedByUid: true, decidedAt: true, decisionNote: true,
  appliedByUid: true, appliedAt: true, backupReference: true, reversedByUid: true, reversedAt: true, reversalReason: true,
  scan: { select: { scanNumber: true } },
} as const

type BatchRow = Prisma.RepairBatchGetPayload<{ select: typeof BATCH_SELECT }>

const summaryOf = (b: BatchRow, names: Map<string, string>): RepairBatchSummary => ({
  id: b.id, batchNumber: b.batchNumber, scanId: b.scanId, scanNumber: b.scan.scanNumber,
  repairClass: b.repairClass as RepairBatchClass, ruleIds: b.ruleIds as RepairBatchRuleId[], status: b.status as RepairBatchStatus,
  cutoverDate: b.cutoverDate ? b.cutoverDate.toISOString().slice(0, 10) : null,
  itemCount: b.itemCount, totalAmount: money(b.totalAmount).toFixed(2),
  preparedByUid: b.preparedByUid, preparedByName: names.get(b.preparedByUid) ?? null, preparedAt: b.preparedAt.toISOString(),
  decidedByName: b.decidedByUid ? names.get(b.decidedByUid) ?? null : null, decidedAt: b.decidedAt?.toISOString() ?? null,
  decisionNote: b.decisionNote,
  appliedByName: b.appliedByUid ? names.get(b.appliedByUid) ?? null : null, appliedAt: b.appliedAt?.toISOString() ?? null,
  backupReference: b.backupReference,
  reversedByName: b.reversedByUid ? names.get(b.reversedByUid) ?? null : null, reversedAt: b.reversedAt?.toISOString() ?? null,
  reversalReason: b.reversalReason,
})

const uidsOf = (b: BatchRow) => [b.preparedByUid, b.decidedByUid, b.appliedByUid, b.reversedByUid]

export async function listRepairBatches(): Promise<RepairBatchList> {
  const rows = await prisma.repairBatch.findMany({ orderBy: { batchNumber: 'desc' }, take: LIST_LIMIT, select: BATCH_SELECT })
  const names = await namesOf(rows.flatMap(uidsOf))
  return { batches: rows.map((r) => summaryOf(r, names)) }
}

export async function getRepairBatch(id: string): Promise<RepairBatchDetail> {
  const row = await prisma.repairBatch.findUnique({ where: { id }, select: { ...BATCH_SELECT, verification: true } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That repair batch does not exist.')
  const [items, names] = await Promise.all([
    prisma.repairBatchItem.findMany({ where: { batchId: id }, orderBy: { seq: 'asc' }, take: VIEW_ITEM_LIMIT }),
    namesOf(uidsOf(row)),
  ])
  const open = row.repairClass === 'CUTOVER' && (row.status === 'PENDING_APPROVAL' || row.status === 'APPROVED')
  // Every item, not only the listed ones: the totals an approver reads are of the whole batch.
  const changes = !open ? [] : row.itemCount <= items.length
    ? items.map((i) => i.change as unknown as StoredChange)
    : (await prisma.repairBatchItem.findMany({ where: { batchId: id }, select: { change: true } })).map((i) => i.change as unknown as StoredChange)
  return {
    ...summaryOf(row, names),
    cutoverEffect: open ? await cutoverEffect(changes) : null,
    verification: (row.verification as unknown as RepairVerification | null) ?? null,
    itemsTruncated: row.itemCount > items.length,
    items: items.map((i) => {
      const change = i.change as unknown as StoredChange
      return {
        id: i.id, seq: i.seq, ruleId: i.ruleId as RepairBatchRuleId, sourceType: i.sourceType, sourceId: i.sourceId,
        amount: money(i.amount).toFixed(2), summary: change.summary, postings: postingsOf(change.actions),
        status: i.status as RepairItemStatus, message: (i.result as StoredResult | null)?.message ?? null,
      }
    }),
  }
}

// ─── Decide ───────────────────────────────────────────────────────────────────────────────────────────────────────

const moved = () => new FinancialError('STATE_CONFLICT', 409, 'This batch has changed. Reload it and try again.')

async function claim(tx: FinancialTx, id: string, from: RepairBatchStatus[], data: Prisma.RepairBatchUpdateManyMutationInput) {
  const batch = await tx.repairBatch.findUnique({
    where: { id },
    select: { id: true, batchNumber: true, status: true, version: true, preparedByUid: true, repairClass: true, scanId: true, planHash: true, cutoverDate: true, ruleIds: true },
  })
  if (!batch) throw new FinancialError('NOT_FOUND', 404, 'That repair batch does not exist.')
  if (!from.includes(batch.status as RepairBatchStatus)) {
    throw new FinancialError('STATE_CONFLICT', 409, `Batch ${batch.batchNumber} is ${batch.status.toLowerCase().replace('_', ' ')}.`)
  }
  const done = await tx.repairBatch.updateMany({ where: { id, version: batch.version }, data: { ...data, version: { increment: 1 } } })
  if (done.count !== 1) throw moved()
  return batch
}

export async function approveRepairBatch(id: string, note: string | undefined, actor: RepairActor, now: Date = new Date()) {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    // Checked before the claim: the database also refuses a decider who prepared the batch, with a message no one can read.
    const found = await tx.repairBatch.findUnique({ where: { id }, select: { preparedByUid: true, scan: { select: { createdByUid: true } } } })
    if (found) {
      const approver = await resolvePerson(tx, actor.uid)
      assertSegregation('SoD-12', approver, await resolvePerson(tx, found.preparedByUid), 'You prepared this batch, so someone else approves it.')
      assertSegregation('SoD-12', approver, await resolvePerson(tx, found.scan.createdByUid))
    }
    const batch = await claim(tx, id, ['PENDING_APPROVAL'], { status: 'APPROVED', decidedByUid: actor.uid, decidedAt: now, decisionNote: note || null })
    await recordFinancial(tx, {
      action: 'finance.repair_batch_approved', entityType: EVIDENCE_OWNER, entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { batchNumber: batch.batchNumber, planHash: batch.planHash }, reason: note || undefined,
    })
  })
  return getRepairBatch(id)
}

export async function rejectRepairBatch(id: string, reason: string, actor: RepairActor, now: Date = new Date()) {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const found = await tx.repairBatch.findUnique({ where: { id }, select: { preparedByUid: true } })
    if (found) {
      assertSegregation('SoD-12', await resolvePerson(tx, actor.uid), await resolvePerson(tx, found.preparedByUid), 'You prepared this batch. Cancel it instead of rejecting it.')
    }
    const batch = await claim(tx, id, ['PENDING_APPROVAL'], { status: 'REJECTED', decidedByUid: actor.uid, decidedAt: now, decisionNote: reason })
    await recordFinancial(tx, {
      action: 'finance.repair_batch_rejected', entityType: EVIDENCE_OWNER, entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { batchNumber: batch.batchNumber }, reason,
    })
  })
  return getRepairBatch(id)
}

export async function cancelRepairBatch(id: string, actor: RepairActor) {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const batch = await claim(tx, id, ['PENDING_APPROVAL', 'APPROVED'], { status: 'CANCELLED' })
    await recordFinancial(tx, {
      action: 'finance.repair_batch_cancelled', entityType: EVIDENCE_OWNER, entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { batchNumber: batch.batchNumber },
    })
  })
  return getRepairBatch(id)
}

// ─── Apply ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Lets the guards know which batch is writing. SET LOCAL: it ends with the transaction. */
const openRepair = (tx: FinancialTx, batchId: string) => tx.$executeRaw`SELECT set_config('finance.repair_batch', ${batchId}, true)`

const isRetryable = (err: unknown) => {
  const code = (err as { code?: string; meta?: { code?: string } }).code
  const dbCode = (err as { meta?: { code?: string } }).meta?.code
  return code === 'P2034' || dbCode === '40001' || dbCode === '40P01'
}

/** Why an item could not be applied, without internals. */
function reasonOf(err: unknown): string {
  if (err instanceof FinancialError || (err as { name?: string }).name === 'LedgerError') return (err as Error).message
  const textOf = err instanceof Error ? err.message : String(err)
  const named = /(?:[A-Z]+_[A-Z_]+): [^\n"]+/.exec(textOf)?.[0]
  logger.error({ event: 'repair.item_failed', err })
  return named ?? 'The database refused this change. The details are in the server log.'
}

export async function applyRepairBatch(
  id: string, backupReference: string, actor: RepairActor, now: Date = new Date(),
) {
  await runFinancialTransaction({ actorUid: actor.uid, timeoutMs: TX_TIMEOUT_MS }, async (tx) => {
    const batch = await claim(tx, id, ['APPROVED'], { status: 'APPLIED', appliedByUid: actor.uid, appliedAt: now, backupReference })
    const decided = await tx.repairBatch.findUniqueOrThrow({ where: { id }, select: { decidedByUid: true } })
    await openRepair(tx, id)

    const items = await tx.repairBatchItem.findMany({ where: { batchId: id }, orderBy: { seq: 'asc' } })
    // What High Rank approved is what runs.
    const stored = items.map((i) => ({
      seq: i.seq, ruleId: i.ruleId, sourceType: i.sourceType, sourceId: i.sourceId, amount: money(i.amount).toFixed(2), change: i.change,
    }))
    if (hashOf(stored) !== batch.planHash) throw new FinancialError('STATE_CONFLICT', 409, 'The stored items no longer match what was approved.')
    // [P9-04] The cutover also proves that its conditions still hold and that the books still give this same plan.
    if (batch.repairClass === 'CUTOVER') {
      await assertCutoverStillHolds(tx, { id, cutoverDate: batch.cutoverDate }, now, stored.map(({ seq: _seq, ...rest }) => rest))
    }

    let applied = 0
    const skipped: Array<{ seq: number; message: string }> = []
    for (const item of items) {
      const change = item.change as unknown as StoredChange
      await tx.$executeRawUnsafe('SAVEPOINT repair_item')
      try {
        const results: ActionResult[] = []
        for (const [index, action] of change.actions.entries()) {
          const ctx: ActionContext = {
            batchId: id, batchNumber: batch.batchNumber, itemId: item.id, index, actorUid: actor.uid, actorRole: actor.role,
            approvedByUid: decided.decidedByUid, now,
          }
          results.push(await applyAction(tx, action, ctx))
        }
        await tx.repairBatchItem.update({
          where: { id: item.id }, data: { status: 'APPLIED', result: { actions: results } as unknown as Prisma.InputJsonValue },
        })
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT repair_item')
        applied += 1
      } catch (err) {
        if (isRetryable(err)) throw err
        // The cutover is one opening position: half of it would be worse than none.
        if (batch.repairClass === 'CUTOVER') {
          throw new FinancialError('STATE_CONFLICT', 409, `Item ${item.seq} could not be applied, so nothing was: ${reasonOf(err)}`)
        }
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT repair_item')
        const message = reasonOf(err)
        await tx.repairBatchItem.update({ where: { id: item.id }, data: { status: 'SKIPPED', result: { message } } })
        skipped.push({ seq: item.seq, message })
      }
    }
    await recordFinancial(tx, {
      action: 'finance.repair_batch_applied', entityType: EVIDENCE_OWNER, entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { batchNumber: batch.batchNumber, planHash: batch.planHash, backupReference, applied, skipped: skipped.length, skippedItems: skipped.slice(0, 50) },
    })
  })
  await keepVerification(id, now)
  return getRepairBatch(id)
}

// ─── Reverse ──────────────────────────────────────────────────────────────────────────────────────────────────────

export async function reverseRepairBatch(id: string, reason: string, actor: RepairActor, now: Date = new Date()) {
  await runFinancialTransaction({ actorUid: actor.uid, timeoutMs: TX_TIMEOUT_MS }, async (tx) => {
    const batch = await claim(tx, id, ['APPLIED'], { status: 'REVERSED', reversedByUid: actor.uid, reversedAt: now, reversalReason: reason })
    // [P9-04] The opening balances were read from books these repairs had already put right.
    if (batch.repairClass !== 'CUTOVER') {
      const cutover = await standingCutover(tx)
      const own = await tx.repairBatch.findUniqueOrThrow({ where: { id }, select: { appliedAt: true } })
      if (cutover && own.appliedAt! <= cutover.appliedAt) {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          `The accrual cutover (batch ${cutover.batchNumber}) was built on this repair. Reverse the cutover first, if it can still be reversed.`,
        )
      }
    }
    await openRepair(tx, id)
    const items = await tx.repairBatchItem.findMany({ where: { batchId: id, status: 'APPLIED' }, orderBy: { seq: 'desc' } })
    for (const item of items) {
      const change = item.change as unknown as StoredChange
      const results = (item.result as StoredResult).actions ?? []
      try {
        for (let index = change.actions.length - 1; index >= 0; index -= 1) {
          await reverseAction(tx, change.actions[index]!, results[index] ?? {}, {
            batchId: id, batchNumber: batch.batchNumber, itemId: item.id, index, actorUid: actor.uid, actorRole: actor.role,
            approvedByUid: actor.uid, now,
          }, reason)
        }
      } catch (err) {
        if (isRetryable(err)) throw err
        throw new FinancialError('STATE_CONFLICT', 409, `Batch ${batch.batchNumber} was not reversed. Item ${item.seq}: ${reasonOf(err)}`)
      }
      await tx.repairBatchItem.update({ where: { id: item.id }, data: { status: 'REVERSED' } })
    }
    // A backfilled entry that is reversed leaves its record in the register, so no scan lists it again.
    const orphaned = items.filter((i) => i.ruleId === 'RB-1').map((i): ReviewFinding => ({
      ruleId: 'RB-1', sourceType: i.sourceType, sourceId: i.sourceId, amount: money(i.amount).toFixed(2),
      evidence: `The entry posted by repair batch ${batch.batchNumber} was reversed: ${reason}. Post this record by hand.`,
    }))
    await keepForReview(tx, orphaned, batch.scanId)
    await recordFinancial(tx, {
      action: 'finance.repair_batch_reversed', entityType: EVIDENCE_OWNER, entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { batchNumber: batch.batchNumber, items: items.length }, reason,
    })
  })
  await keepVerification(id, now)
  return getRepairBatch(id)
}

// ─── Verify (Part 6 §5.5) ─────────────────────────────────────────────────────────────────────────────────────────

export async function verifyBooks(ruleIds: readonly string[], counts: { applied: number; skipped: number }, now: Date = new Date()): Promise<RepairVerification> {
  const [totals, legacy, controls, chain] = await Promise.all([
    prisma.$queryRaw<Array<{ debit: string; credit: string }>>`
      SELECT COALESCE(SUM(jl."debit"), 0)::text AS "debit", COALESCE(SUM(jl."credit"), 0)::text AS "credit"
      FROM "journal_lines" jl JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted" = true`,
    prisma.$queryRaw<Array<{ balance: string }>>`
      SELECT COALESCE(SUM(jl."debit") - SUM(jl."credit"), 0)::text AS "balance"
      FROM "journal_lines" jl JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted" = true
      JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '1000'`,
    controlAccountReport(now),
    verifyFinancialAuditChain(),
  ])
  const wanted = REPAIR_RULES.filter((r) => ruleIds.includes(r.id))
  const remaining = await prisma.$transaction(async (db) => {
    const found: RepairVerification['remaining'] = []
    for (const rule of wanted) {
      const result = await runRule(db, rule)
      found.push({ ruleId: rule.id, count: result.count, failed: result.failed })
    }
    return found
  }, { timeout: TX_TIMEOUT_MS, maxWait: 10_000 })
  const debit = money(totals[0]?.debit ?? ZERO).toFixed(2)
  const credit = money(totals[0]?.credit ?? ZERO).toFixed(2)
  return {
    checkedAt: now.toISOString(),
    ...counts,
    trialBalance: { debit, credit, balanced: debit === credit },
    controlAccounts: controls.ties.map((t) => ({ account: t.accountCode, label: t.accountName, status: t.status, difference: t.difference })),
    cutoverApplied: controls.cutoverApplied,
    legacyCashBalance: add(legacy[0]?.balance ?? '0', ZERO).toFixed(2),
    auditChain: { ok: chain.ok, checked: chain.checked, reason: chain.ok ? null : chain.reason },
    remaining,
  }
}

/** Checks the books and keeps the result on the batch. A failure here never undoes what was applied. */
export async function keepVerification(id: string, now: Date = new Date()): Promise<void> {
  try {
    const batch = await prisma.repairBatch.findUniqueOrThrow({ where: { id }, select: { ruleIds: true, items: { select: { status: true } } } })
    const counts = {
      applied: batch.items.filter((i) => i.status === 'APPLIED').length,
      skipped: batch.items.filter((i) => i.status === 'SKIPPED').length,
    }
    const report = await verifyBooks(batch.ruleIds, counts, now)
    await prisma.repairBatch.update({ where: { id }, data: { verification: report as unknown as Prisma.InputJsonValue } })
  } catch (err) {
    logger.error({ event: 'repair.verification_failed', batchId: id, err })
  }
}

// ─── Review list: read, assign, resolve ───────────────────────────────────────────────────────────────────────────

export async function listReviewItems(): Promise<RepairReviewList> {
  const [rows, open] = await Promise.all([
    prisma.repairReviewItem.findMany({ orderBy: [{ status: 'asc' }, { ruleId: 'asc' }, { createdAt: 'asc' }], take: REVIEW_LIMIT }),
    prisma.repairReviewItem.count({ where: { status: 'OPEN' } }),
  ])
  const names = await namesOf(rows.flatMap((r) => [r.assigneeUid, r.resolvedByUid]))
  return {
    open,
    items: rows.map((r) => ({
      id: r.id, ruleId: r.ruleId, sourceType: r.sourceType, sourceId: r.sourceId, amount: money(r.amount).toFixed(2),
      evidence: r.evidence, status: r.status as 'OPEN' | 'RESOLVED',
      assigneeUid: r.assigneeUid, assigneeName: r.assigneeUid ? names.get(r.assigneeUid) ?? null : null,
      resolutionNote: r.resolutionNote, resolvedByName: r.resolvedByUid ? names.get(r.resolvedByUid) ?? null : null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
    })),
  }
}

export async function assignReviewItem(id: string, assigneeUid: string | null, actor: RepairActor) {
  if (assigneeUid) {
    const person = await prisma.staffProfile.findUnique({ where: { uid: assigneeUid }, select: { uid: true } })
    if (!person) throw new FinancialError('NOT_FOUND', 404, 'That member of staff does not exist.')
  }
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const done = await tx.repairReviewItem.updateMany({ where: { id, status: 'OPEN' }, data: { assigneeUid } })
    if (done.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This finding is already resolved.')
    await recordFinancial(tx, {
      action: 'finance.repair_review_assigned', entityType: 'RepairReviewItem', entityId: id, actorUid: actor.uid, actorRole: actor.role,
      after: { assigneeUid },
    })
  })
  return { ok: true as const }
}

export async function resolveReviewItem(id: string, note: string, actor: RepairActor, now: Date = new Date()) {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const done = await tx.repairReviewItem.updateMany({
      where: { id, status: 'OPEN' }, data: { status: 'RESOLVED', resolutionNote: note, resolvedByUid: actor.uid, resolvedAt: now },
    })
    if (done.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This finding is already resolved.')
    await recordFinancial(tx, {
      action: 'finance.repair_review_resolved', entityType: 'RepairReviewItem', entityId: id, actorUid: actor.uid, actorRole: actor.role,
      reason: note,
    })
  })
  return { ok: true as const }
}
