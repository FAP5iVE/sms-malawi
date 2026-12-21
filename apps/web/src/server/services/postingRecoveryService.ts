/**
 * apps/web/src/server/services/postingRecoveryService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-07 (A1-F3, A2-MC-11; spec Part 3 §4.3, Part 4 §13.2).
 *
 * The queue of financial problems that need a person ("posting exceptions"), and the worker that puts what it can
 * right:
 *
 *   1. Register rows still PENDING_POSTING / POSTING_FAILED that carry a posting plan are posted again, with a
 *      growing wait between failures. After MAX_POSTING_ATTEMPTS the problem is CRITICAL and only "Retry now"
 *      tries again. One row can be posted once: the row is locked, and `markPosted` claims it.
 *   2. Records with no journal entry at all (written before the register existed) are LISTED, never posted. Writing
 *      their entries is a historical repair that needs approval (plan P9, D-05), so automatic retry is off.
 */
import 'server-only'
import { Prisma, type PostingExceptionKind, type PostingExceptionSeverity, type PostingExceptionStatus } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import {
  FinancialError, runFinancialTransaction, runJobOnce, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { postRegistered, type PostingPlan } from '@/server/services/financialRegisterService'
import * as auditService from '@/server/services/auditService'
import type { UserRole } from '@shared/types/roles'

export const MAX_POSTING_ATTEMPTS = 5
/** Minutes to wait after the 1st, 2nd, 3rd and 4th failed attempt. The 5th failure stops automatic retries. */
export const POSTING_BACKOFF_MINUTES = [15, 60, 360, 1440] as const
/** The actor recorded when the scheduled job, not a person, changes the queue. */
export const RECOVERY_ACTOR = 'system:posting-recovery'
export const RECOVERY_JOB = 'posting-recovery'
/** Rows retried per run: the job shares one 60-second function with the other daily tasks. */
export const RETRY_BATCH_SIZE = 25
/** Records listed per check. Beyond this the check is incomplete and nothing is closed on its word. */
export const SCAN_LIMIT = 2000

const UNRESOLVED: PostingExceptionStatus[] = ['OPEN', 'ACKNOWLEDGED']
const WAITING = ['PENDING_POSTING', 'POSTING_FAILED'] as const

export const postingFingerprint = (transactionId: string) => `POSTING:${transactionId}`
export const missingJournalFingerprint = (sourceType: string, sourceId: string) =>
  `MISSING_JOURNAL:${sourceType}:${sourceId}`

// ─────────────────────────────────────────────────────────────────────────────
// THE QUEUE
// ─────────────────────────────────────────────────────────────────────────────

export interface ExceptionInput {
  kind: PostingExceptionKind
  severity: PostingExceptionSeverity
  sourceType: string
  sourceId: string
  fingerprint: string
  detail: Prisma.InputJsonObject
  autoRetry: boolean
}

type Db = Pick<FinancialTx, 'postingException'>

/**
 * List a problem once. A problem a person has ACCEPTED is not listed again; one still unresolved is brought up to
 * date (severity can rise); one that was RESOLVED and has come back is listed anew.
 */
export async function raiseException(input: ExceptionInput, db: Db = prisma): Promise<'created' | 'updated' | 'accepted'> {
  const accepted = await db.postingException.count({ where: { fingerprint: input.fingerprint, status: 'ACCEPTED' } })
  if (accepted > 0) return 'accepted'
  // ON CONFLICT DO NOTHING against the partial unique index, so it is safe inside a transaction.
  const created = await db.postingException.createMany({ data: [input], skipDuplicates: true })
  if (created.count === 1) return 'created'
  await db.postingException.updateMany({
    where: { fingerprint: input.fingerprint, status: { in: UNRESOLVED } },
    data: { severity: input.severity, detail: input.detail, autoRetry: input.autoRetry },
  })
  return 'updated'
}

/** Close unresolved items because a scheduled check found the problem gone. A person's ACCEPTED item is not touched. */
export async function closeBySystem(db: Db, fingerprints: string[], actorUid: string, note: string): Promise<number> {
  if (fingerprints.length === 0) return 0
  const closed = await db.postingException.updateMany({
    where: { fingerprint: { in: fingerprints }, status: { in: UNRESOLVED } },
    data: { status: 'RESOLVED', resolvedByUid: actorUid, resolvedAt: new Date(), resolutionNote: note, autoRetry: false },
  })
  return closed.count
}

export interface ListExceptionsInput {
  /** Omit for the unresolved ones (OPEN and ACKNOWLEDGED). */
  status?: PostingExceptionStatus
  limit?: number
  offset?: number
}

export async function listExceptions(input: ListExceptionsInput = {}) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
  const offset = Math.max(input.offset ?? 0, 0)
  const where: Prisma.PostingExceptionWhereInput = { status: input.status ?? { in: UNRESOLVED } }
  const unresolved: Prisma.PostingExceptionWhereInput = { status: { in: UNRESOLVED } }
  const [items, total, byKind, bySeverity] = await Promise.all([
    prisma.postingException.findMany({
      // Worst first (the enum is declared from INFO to CRITICAL), then oldest first.
      where, orderBy: [{ severity: 'desc' }, { detectedAt: 'asc' }, { id: 'asc' }], take: limit, skip: offset,
    }),
    prisma.postingException.count({ where }),
    prisma.postingException.groupBy({ by: ['kind'], where: unresolved, _count: { _all: true } }),
    prisma.postingException.groupBy({ by: ['severity'], where: unresolved, _count: { _all: true } }),
  ])
  return {
    items,
    total,
    /** Counts of everything unresolved, whatever `status` was asked for: what "needs attention". */
    attention: {
      total: byKind.reduce((n, g) => n + g._count._all, 0),
      byKind: Object.fromEntries(byKind.map((g) => [g.kind, g._count._all])) as Partial<Record<PostingExceptionKind, number>>,
      bySeverity: Object.fromEntries(bySeverity.map((g) => [g.severity, g._count._all])) as Partial<Record<PostingExceptionSeverity, number>>,
    },
  }
}

async function stateConflict(id: string, db: Db = prisma): Promise<never> {
  const row = await db.postingException.findUnique({ where: { id }, select: { status: true } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'This item was not found.')
  throw new FinancialError(
    'STATE_CONFLICT', 409, `This item is already ${row.status.toLowerCase()}.`, { status: row.status },
  )
}

async function auditQueueAction(
  action: string, row: { id: string; kind: string; sourceType: string; sourceId: string; status: string },
  actorUid: string, actorRole: UserRole, note?: string,
): Promise<void> {
  await auditService.logAfterCommit({
    action, entityType: 'PostingException', entityId: row.id, actorUid, actorRole,
    metadata: { context: { kind: row.kind, sourceType: row.sourceType, sourceId: row.sourceId, status: row.status, note: note ?? null } },
  })
}

/** OPEN → ACKNOWLEDGED, once: someone has seen it. It still counts as needing attention. */
export async function acknowledgeException(id: string, actorUid: string, actorRole: UserRole) {
  const row = await prisma.$transaction(async (tx) => {
    const claim = await tx.postingException.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'ACKNOWLEDGED', acknowledgedByUid: actorUid, acknowledgedAt: new Date() },
    })
    if (claim.count !== 1) await stateConflict(id, tx)
    const saved = await tx.postingException.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action: 'finance.exception_acknowledged', entityType: 'PostingException', entityId: id, actorUid, actorRole,
      before: { status: 'OPEN' }, after: { status: saved.status, kind: saved.kind, sourceId: saved.sourceId },
    })
    return saved
  })
  await auditQueueAction('finance.exception_acknowledged', row, actorUid, actorRole)
  return row
}

/**
 * Close an unresolved problem with a note. `accept` leaves it as it is for good: later checks do not list it again.
 * Without `accept`, a problem that is still there is listed again by the next check.
 */
export async function resolveException(
  id: string, actorUid: string, actorRole: UserRole, input: { note: string; accept?: boolean },
) {
  const note = input.note.trim()
  if (!note) throw new FinancialError('VALIDATION_ERROR', 400, 'Say what was done about this item.')
  const action = input.accept ? 'finance.exception_accepted' : 'finance.exception_resolved'
  const row = await prisma.$transaction(async (tx) => {
    const claim = await tx.postingException.updateMany({
      where: { id, status: { in: UNRESOLVED } },
      data: {
        status: input.accept ? 'ACCEPTED' : 'RESOLVED',
        resolvedByUid: actorUid, resolvedAt: new Date(), resolutionNote: note, autoRetry: false,
      },
    })
    if (claim.count !== 1) await stateConflict(id, tx)
    const saved = await tx.postingException.findUniqueOrThrow({ where: { id } })
    await auditService.recordFinancial(tx, {
      action, entityType: 'PostingException', entityId: id, actorUid, actorRole, reason: note,
      after: { status: saved.status, kind: saved.kind, sourceId: saved.sourceId },
    })
    return saved
  })
  await auditQueueAction(action, row, actorUid, actorRole, note)
  return row
}

// ─────────────────────────────────────────────────────────────────────────────
// RETRYING A REGISTER ROW
// ─────────────────────────────────────────────────────────────────────────────

const lineSchema = z.object({
  accountCode: z.string().min(1),
  debit: z.union([z.number(), z.string()]).optional(),
  credit: z.union([z.number(), z.string()]).optional(),
}).passthrough()
const planSchema = z.object({
  reference: z.string().min(1),
  description: z.string().min(1),
  lines: z.array(lineSchema).min(2),
})

export function readPostingPlan(value: unknown): PostingPlan | null {
  const parsed = planSchema.safeParse(value)
  return parsed.success ? (parsed.data as unknown as PostingPlan) : null
}

/** Text that is safe to show to finance staff: database errors carry table and query text, so only their code. */
function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return 'Unknown error.'
  if (err.name.startsWith('PrismaClient')) {
    const code = (err as Error & { code?: string }).code
    return code ? `Database error (${code}).` : 'Database error.'
  }
  return err.message.slice(0, 500)
}

async function lockRegisterRow(tx: FinancialTx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "financial_transactions" WHERE "id" = ${id} FOR UPDATE`
  return tx.financialTransaction.findUnique({ where: { id } })
}

export type RetryResult =
  | { posted: true; transactionId: string; transactionNumber: string; journalEntryId: string }
  | {
      posted: false; transactionId: string; transactionNumber: string
      attempts: number; error: string; critical: boolean; nextRetryAt: string | null
    }

/**
 * Post one waiting register row now. A posting failure is not thrown: it is recorded on the row and in the queue and
 * returned as `posted: false`. A repeat, or a race with another retry, gets ALREADY_POSTED.
 */
export async function retryPosting(
  transactionId: string,
  context: { actorUid: string; actorRole?: UserRole; idempotency?: IdempotencyContext; now?: Date },
): Promise<RetryResult> {
  const result = await attemptPosting(transactionId, context)
  // A person's "Retry now" is on the audit trail; the scheduled worker writes to the log. A replay is not a new act.
  if (context.actorRole && !context.idempotency?.replayed) {
    await auditService.logAfterCommit({
      action: 'finance.posting_retried', entityType: 'FinancialTransaction', entityId: transactionId,
      actorUid: context.actorUid, actorRole: context.actorRole,
      metadata: {
        context: { posted: result.posted, transactionNumber: result.transactionNumber, error: result.posted ? null : result.error },
      },
    })
  }
  return result
}

async function attemptPosting(
  transactionId: string,
  context: { actorUid: string; actorRole?: UserRole; idempotency?: IdempotencyContext; now?: Date },
): Promise<RetryResult> {
  try {
    return await runFinancialTransaction<RetryResult>(
      { actorUid: context.actorUid, idempotency: context.idempotency },
      async (tx) => {
        const row = await lockRegisterRow(tx, transactionId)
        if (!row) throw new FinancialError('NOT_FOUND', 404, 'This transaction was not found.')
        if (row.status === 'POSTED') throw new FinancialError('ALREADY_POSTED', 409, 'This transaction is already posted.')
        if (row.status === 'REVERSED') {
          throw new FinancialError('STATE_CONFLICT', 409, 'This transaction was reversed. There is nothing to post.')
        }
        const plan = readPostingPlan(row.postingPlan)
        if (!plan) {
          throw new FinancialError(
            'STATE_CONFLICT', 409,
            'This transaction has no stored posting plan, so it cannot be posted automatically.',
          )
        }
        // The entry belongs to the person who recorded the money; who retried it is on the queue item.
        const journalEntryId = await postRegistered(
          tx, row.id,
          { sourceType: row.sourceType, sourceId: row.sourceId, occurredAt: row.occurredAt, actorUid: row.actorUid },
          plan,
        )
        await closeBySystem(tx, [postingFingerprint(row.id)], context.actorUid, 'Posted on retry.')
        await auditService.recordFinancial(tx, {
          action: 'finance.posting_retried', entityType: 'FinancialTransaction', entityId: row.id,
          actorUid: context.actorUid, actorRole: context.actorRole, financialTransactionId: row.id,
          before: { status: row.status }, after: { status: 'POSTED', journalEntryId, amount: row.amount },
        })
        return { posted: true, transactionId: row.id, transactionNumber: row.transactionNumber, journalEntryId }
      },
    )
  } catch (err) {
    // A rule about the row's state, a request in progress, or an unconfirmed database: nothing to record.
    if (err instanceof FinancialError) throw err
    return recordFailure(transactionId, err, context)
  }
}

/** The posting rolled back. Count the attempt, say when to try again, and list it. */
async function recordFailure(
  transactionId: string,
  err: unknown,
  context: { actorUid: string; actorRole?: UserRole; now?: Date },
): Promise<RetryResult> {
  const now = context.now ?? new Date()
  const error = describeFailure(err)
  logger.warn({ event: 'register.retry_failed', transactionId, error })
  return prisma.$transaction(async (tx) => {
    const row = await lockRegisterRow(tx, transactionId)
    if (!row || !(WAITING as readonly string[]).includes(row.status)) {
      throw new FinancialError('ALREADY_POSTED', 409, 'This transaction is already posted.')
    }
    const attempts = row.postingAttempts + 1
    const critical = attempts >= MAX_POSTING_ATTEMPTS
    const wait = POSTING_BACKOFF_MINUTES[Math.min(attempts, POSTING_BACKOFF_MINUTES.length) - 1]!
    const nextRetryAt = critical ? null : new Date(now.getTime() + wait * 60_000)
    await tx.financialTransaction.update({
      where: { id: row.id },
      data: { status: 'POSTING_FAILED', postingAttempts: attempts, lastError: error, nextRetryAt },
    })
    await raiseException({
      kind: 'POSTING_FAILED',
      severity: critical ? 'CRITICAL' : 'ERROR',
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      fingerprint: postingFingerprint(row.id),
      autoRetry: !critical,
      detail: {
        transactionId: row.id, transactionNumber: row.transactionNumber, amount: row.amount.toFixed(2),
        occurredAt: row.occurredAt.toISOString(), attempts, error,
        nextRetryAt: nextRetryAt?.toISOString() ?? null,
      },
    }, tx)
    await auditService.recordFinancial(tx, {
      action: 'finance.posting_failed', entityType: 'FinancialTransaction', entityId: row.id,
      actorUid: context.actorUid, actorRole: context.actorRole, financialTransactionId: row.id,
      before: { status: row.status }, after: { status: 'POSTING_FAILED', attempts, error },
    })
    return {
      posted: false, transactionId: row.id, transactionNumber: row.transactionNumber,
      attempts, error, critical, nextRetryAt: nextRetryAt?.toISOString() ?? null,
    }
  })
}

export interface RetrySummary { posted: number; failed: number; skipped: number; stuck: number; closed: number }

/** Everything the scheduled run does to register rows that are not posted yet. */
export async function retryDuePostings(now: Date = new Date()): Promise<RetrySummary> {
  const summary: RetrySummary = { posted: 0, failed: 0, skipped: 0, stuck: 0, closed: 0 }

  // A person who accepted a problem has said: leave it.
  const accepted = await prisma.postingException.findMany({
    where: { status: 'ACCEPTED', fingerprint: { startsWith: 'POSTING:' } }, select: { fingerprint: true },
  })
  const leave = accepted.map((e) => e.fingerprint.slice('POSTING:'.length))

  const due = await prisma.financialTransaction.findMany({
    where: {
      status: { in: [...WAITING] },
      postingAttempts: { lt: MAX_POSTING_ATTEMPTS },
      postingPlan: { not: Prisma.DbNull },
      id: { notIn: leave },
      OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
    },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    take: RETRY_BATCH_SIZE,
    select: { id: true },
  })
  for (const { id } of due) {
    try {
      const result = await retryPosting(id, { actorUid: RECOVERY_ACTOR, now })
      if (result.posted) summary.posted += 1
      else summary.failed += 1
    } catch (err) {
      // Posted by someone else meanwhile, or the database did not answer: the next run looks again.
      summary.skipped += 1
      logger.warn({ event: 'register.retry_skipped', transactionId: id, error: describeFailure(err) })
    }
  }

  // Rows the worker will never post by itself must be visible.
  const stuck = await prisma.financialTransaction.findMany({
    where: {
      status: { in: [...WAITING] },
      id: { notIn: leave },
      OR: [{ postingAttempts: { gte: MAX_POSTING_ATTEMPTS } }, { postingPlan: { equals: Prisma.DbNull } }],
    },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    take: SCAN_LIMIT,
  })
  for (const row of stuck) {
    await raiseException({
      kind: 'POSTING_FAILED',
      severity: 'CRITICAL',
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      fingerprint: postingFingerprint(row.id),
      autoRetry: false,
      detail: {
        transactionId: row.id, transactionNumber: row.transactionNumber, amount: row.amount.toFixed(2),
        occurredAt: row.occurredAt.toISOString(), attempts: row.postingAttempts,
        error: row.lastError ?? (row.postingPlan === null ? 'No stored posting plan.' : 'Automatic retries are used up.'),
        nextRetryAt: null,
      },
    })
    summary.stuck += 1
  }

  // Close the items whose row has been posted (or reversed) by any route.
  const open = await prisma.postingException.findMany({
    where: { status: { in: UNRESOLVED }, fingerprint: { startsWith: 'POSTING:' } }, select: { fingerprint: true },
  })
  if (open.length > 0) {
    const done = await prisma.financialTransaction.findMany({
      where: { id: { in: open.map((e) => e.fingerprint.slice('POSTING:'.length)) }, status: { in: ['POSTED', 'REVERSED'] } },
      select: { id: true },
    })
    summary.closed = await closeBySystem(
      prisma, done.map((r) => postingFingerprint(r.id)), RECOVERY_ACTOR, 'The transaction is posted.',
    )
  }
  return summary
}

// ─────────────────────────────────────────────────────────────────────────────
// RECORDS WITH NO JOURNAL ENTRY (listed only)
// ─────────────────────────────────────────────────────────────────────────────

export type MissingSource = 'PAYMENT' | 'EXPENSE' | 'EXPENSE_PAYMENT' | 'LIBRARY_FINE' | 'PAYROLL_RUN'

export interface MissingRow {
  sourceId: string
  amount: string
  /** When the money event happened, if the record says. */
  happenedAt: Date | null
  /** The journal reference the record's entry would carry. */
  reference: string
}

const MISSING_DESCRIPTION: Record<MissingSource, string> = {
  PAYMENT: 'Fee payment with no journal entry',
  EXPENSE: 'Approved expense with no journal entry',
  EXPENSE_PAYMENT: 'Paid supplier expense with no settlement journal entry',
  LIBRARY_FINE: 'Paid library fine with no journal entry',
  PAYROLL_RUN: 'Locked payroll run with no journal entry',
}

// A record is covered when the register knows it (those rows are handled above) or when a posted entry matches it.
// Entries written before the register are matched by the reference the code built then (Part 1 §3.3), and for fee
// payments also by amount, because every payment on one invoice shares one reference.
export const MISSING_QUERIES: Record<MissingSource, () => Prisma.Sql> = {
  PAYMENT: () => Prisma.sql`
    WITH pay AS (
      SELECT p."id", p."amount", p."paidAt",
             'PAY-' || upper(right(p."invoiceId", 8)) AS ref,
             row_number() OVER (PARTITION BY 'PAY-' || upper(right(p."invoiceId", 8)), p."amount"
                                ORDER BY p."paidAt", p."id") AS nth
      FROM "payments" p
      WHERE NOT EXISTS (SELECT 1 FROM "financial_transactions" t
                        WHERE t."sourceType" = 'PAYMENT' AND t."sourceId" = p."id")
    ), entries AS (
      SELECT je."reference" AS ref, jl."debit" AS amount, COUNT(*) AS n
      FROM "journal_entries" je
      JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
      JOIN "chart_of_accounts" a ON a."id" = jl."accountId"
      WHERE je."isPosted" = true AND je."financialTransactionId" IS NULL AND a."code" = '1000' AND jl."debit" > 0
        AND je."reference" ~ '^PAY-[0-9A-Z]{8}$'
      GROUP BY je."reference", jl."debit"
    )
    SELECT pay."id" AS "sourceId", pay."amount"::text AS "amount", pay."paidAt" AS "happenedAt", pay.ref AS "reference"
    FROM pay LEFT JOIN entries e ON e.ref = pay.ref AND e.amount = pay."amount"
    WHERE pay.nth > COALESCE(e.n, 0) AND pay."amount" > 0
    ORDER BY pay."paidAt", pay."id" LIMIT ${SCAN_LIMIT + 1}`,

  EXPENSE: () => Prisma.sql`
    SELECT x."id" AS "sourceId", x."amount"::text AS "amount", x."approvedAt" AS "happenedAt",
           'EXP-' || upper(right(x."id", 8)) AS "reference"
    FROM "expenses" x
    WHERE x."status" = 'APPROVED' AND x."amount" > 0
      AND NOT EXISTS (SELECT 1 FROM "financial_transactions" t
                      WHERE t."sourceType" = 'EXPENSE' AND t."sourceId" = x."id")
      AND NOT EXISTS (SELECT 1 FROM "journal_entries" je
                      WHERE je."isPosted" = true AND je."reference" = 'EXP-' || upper(right(x."id", 8)))
    ORDER BY x."approvedAt", x."id" LIMIT ${SCAN_LIMIT + 1}`,

  // Only a payable (its approval entry credits 2000) needs a second entry when it is paid.
  EXPENSE_PAYMENT: () => Prisma.sql`
    SELECT x."id" AS "sourceId", x."amount"::text AS "amount", x."paidAt" AS "happenedAt",
           'EXP-PAY-' || upper(right(x."id", 8)) AS "reference"
    FROM "expenses" x
    WHERE x."status" = 'APPROVED' AND x."paidAt" IS NOT NULL AND x."amount" > 0
      AND NOT EXISTS (SELECT 1 FROM "financial_transactions" t
                      WHERE t."sourceType" = 'EXPENSE_PAYMENT' AND t."sourceId" = x."id")
      AND NOT EXISTS (SELECT 1 FROM "journal_entries" je
                      WHERE je."isPosted" = true AND je."reference" = 'EXP-PAY-' || upper(right(x."id", 8)))
      AND EXISTS (SELECT 1 FROM "journal_entries" je
                  JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
                  JOIN "chart_of_accounts" a ON a."id" = jl."accountId"
                  WHERE je."isPosted" = true AND je."reference" = 'EXP-' || upper(right(x."id", 8))
                    AND a."code" = '2000' AND jl."credit" > 0)
    ORDER BY x."paidAt", x."id" LIMIT ${SCAN_LIMIT + 1}`,

  LIBRARY_FINE: () => Prisma.sql`
    SELECT f."id" AS "sourceId", f."amount"::text AS "amount", f."paidAt" AS "happenedAt",
           'LIB-' || upper(right(f."id", 8)) AS "reference"
    FROM "library_fines" f
    WHERE f."status" = 'PAID' AND f."amount" > 0
      AND NOT EXISTS (SELECT 1 FROM "financial_transactions" t
                      WHERE t."sourceType" = 'LIBRARY_FINE' AND t."sourceId" = f."id"
                        AND t."type" = 'LIBRARY_FINE_PAYMENT')
      AND NOT EXISTS (SELECT 1 FROM "journal_entries" je
                      WHERE je."isPosted" = true AND je."reference" = 'LIB-' || upper(right(f."id", 8)))
    ORDER BY f."paidAt", f."id" LIMIT ${SCAN_LIMIT + 1}`,

  // A locked run needs one more entry under its reference than there are reversals of it. A run that has its recognition row
  // in the register is accounted for (P5 books it there); a disbursement or remittance row of the same run is not enough,
  // because those are booked later and would hide a run whose own entry is missing (P7 closing item).
  PAYROLL_RUN: () => Prisma.sql`
    SELECT r."id" AS "sourceId", r."totalGross"::text AS "amount", r."approvedAt" AS "happenedAt", k.ref AS "reference"
    FROM "payroll_runs" r
    CROSS JOIN LATERAL (SELECT 'PAY-' || r."year"::text || '-' || lpad(r."month"::text, 2, '0') AS ref) k
    WHERE r."status" = 'LOCKED' AND NOT (r."totalGross" = 0 AND r."totalNet" = 0)
      AND NOT EXISTS (SELECT 1 FROM "financial_transactions" t
                      WHERE t."sourceType" = 'PAYROLL_RUN' AND t."sourceId" = r."id"
                        AND t."type" = 'PAYROLL_RECOGNITION')
      AND (SELECT COUNT(*) FILTER (WHERE je."reference" = k.ref) - COUNT(*) FILTER (WHERE je."reference" <> k.ref)
           FROM "journal_entries" je
           WHERE je."isPosted" = true AND je."reference" IN (k.ref, 'VOID-' || k.ref)) < 1
    ORDER BY r."year", r."month", r."id" LIMIT ${SCAN_LIMIT + 1}`,
}

export interface ScanSummary { found: number; listed: number; closed: number; incomplete: MissingSource[] }

/** List every money record that has no journal entry; close the items for records that now have one. Posts nothing. */
export async function scanForMissingJournals(): Promise<ScanSummary> {
  const summary: ScanSummary = { found: 0, listed: 0, closed: 0, incomplete: [] }
  for (const sourceType of Object.keys(MISSING_QUERIES) as MissingSource[]) {
    const rows = await prisma.$queryRaw<MissingRow[]>(MISSING_QUERIES[sourceType]())
    const complete = rows.length <= SCAN_LIMIT
    if (!complete) summary.incomplete.push(sourceType)
    const found = rows.slice(0, SCAN_LIMIT)
    summary.found += found.length

    const known = await prisma.postingException.findMany({
      where: { kind: 'MISSING_JOURNAL', sourceType, status: { in: [...UNRESOLVED, 'ACCEPTED'] } },
      select: { fingerprint: true, status: true },
    })
    const listed = new Set(known.map((k) => k.fingerprint))
    const fresh = found.filter((r) => !listed.has(missingJournalFingerprint(sourceType, r.sourceId)))
    if (fresh.length > 0) {
      const created = await prisma.postingException.createMany({
        data: fresh.map((r) => ({
          kind: 'MISSING_JOURNAL' as const,
          severity: 'ERROR' as const,
          sourceType,
          sourceId: r.sourceId,
          fingerprint: missingJournalFingerprint(sourceType, r.sourceId),
          autoRetry: false,
          detail: {
            description: MISSING_DESCRIPTION[sourceType],
            amount: r.amount,
            occurredAt: r.happenedAt?.toISOString() ?? null,
            expectedReference: r.reference,
          },
        })),
        skipDuplicates: true,
      })
      summary.listed += created.count
    }

    if (complete) {
      const still = new Set(found.map((r) => missingJournalFingerprint(sourceType, r.sourceId)))
      const gone = known.filter((k) => k.status !== 'ACCEPTED' && !still.has(k.fingerprint)).map((k) => k.fingerprint)
      summary.closed += await closeBySystem(
        prisma, gone, RECOVERY_ACTOR, 'The check no longer finds this record without a journal entry.',
      )
    }
  }
  return summary
}

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULED RUN
// ─────────────────────────────────────────────────────────────────────────────

/** One run of the daily tasks. The window is the hour: a repeated or overlapping call within it does nothing. */
export async function runPostingRecovery(now: Date = new Date()) {
  const outcome = await runJobOnce(RECOVERY_JOB, now.toISOString().slice(0, 13), async () => {
    const retries = await retryDuePostings(now)
    const missing = await scanForMissingJournals()
    logger.info({ event: 'posting_recovery.run', retries, missing })
    return { retries, missing }
  })
  return outcome.ran ? outcome.result : { skipped: 'Another run covers this hour.' }
}
