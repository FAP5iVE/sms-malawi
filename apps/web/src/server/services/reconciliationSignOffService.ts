/**
 * apps/web/src/server/services/reconciliationSignOffService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-03 (Part 3 SM-17, UQ-27, SoD-09, PR-30; Part 4 §11.4; A1-§10F, A2-MC-01).
 * [PURPOSE]: A statement worked through in P7-02 is signed off here.
 *
 *   send      Finance sends a statement for review. Every line must be matched, booked or excluded, and the two sides of the
 *             reconciliation must agree, or the difference is given a reason (it is written off only when High Rank approves).
 *             The figures are saved with it, so the sign-off says what was approved.
 *   approve   High Rank, never the person who prepared it. The figures are read again first; if anything moved since it was
 *             sent it is refused. A stated difference is written off to Reconciliation Differences (PR-30). Approving locks
 *             the statement in the same step (SM-17: APPROVED and LOCKED are one step here, see I-531).
 *   reject    High Rank, with a reason.   cancel  Finance withdraws it.
 *   reopen    High Rank, with a reason, only while the financial period of the statement is not closed. The statement can be
 *             worked on again and a new sign-off sent. A difference already written off stays posted.
 *   readiness Which accounts are reconciled up to a day (the period close checklist reads this).
 *
 * While a reconciliation is in review or locked the statement behind it does not change (reconciliationService checks;
 * triggers refuse the locked case), and a movement a locked statement counts on cannot be reversed.
 * Every change is a claim on the expected status inside one transaction; the financial audit row is written last.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { paidAtInstant } from '@/lib/businessDay'
import { prisma } from '@/lib/prisma'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { maskAccountNumber } from '@/server/lib/fieldCrypto'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { centsText } from '@/server/lib/statementFile'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { assertCashControlOn } from '@/server/services/accountTransferService'
import { lookupNames } from '@/server/services/approvals/helpers'
import * as auditService from '@/server/services/auditService'
import * as register from '@/server/services/financialRegisterService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import {
  assertStatementOpen, lockReconciliation, reconciliationSummary, STATEMENT_ACCOUNT_CATEGORIES, type ReconciliationSummary,
} from '@/server/services/reconciliationService'
import type { ReconciliationStatus, SendReconciliationInput } from '@shared/schemas/finance'

export const RECONCILIATION_COUNTER_KEY = 'REC'
type Db = FinancialTx | typeof prisma

/** REC-{YYYY}-{000} (Part 3 §2). */
export function formatReconciliationNumber(year: number, sequence: number): string {
  return `REC-${year}-${String(sequence).padStart(3, '0')}`
}

const cents = (value: Prisma.Decimal | string | number): number => Math.round(Number(value) * 100)
const dayText = (date: Date): string => date.toISOString().slice(0, 10)

/** The figures that must be the same when High Rank approves as when Finance sent it. */
const SNAPSHOT_KEYS = [
  'statementBalance', 'depositsNotOnStatement', 'paymentsNotOnStatement', 'bookBalance', 'unrecordedIn', 'unrecordedOut',
  'excludedNet', 'recordedLaterNet', 'difference',
] as const satisfies ReadonlyArray<keyof ReconciliationSummary>

/** What is left to do on a statement before it can be sent: lines not matched, booked or excluded. */
export function openLineCount(counts: { UNMATCHED: number; SUGGESTED: number }): number {
  return counts.UNMATCHED + counts.SUGGESTED
}

// ─── VIEW ────────────────────────────────────────────────────────────────────

export interface ReconciliationView {
  id: string
  reconciliationNumber: string
  statementImportId: string
  financialAccountId: string
  accountName: string
  accountNumberMasked: string | null
  periodStart: string
  periodEnd: string
  fileName: string
  status: ReconciliationStatus
  statementClosingBalance: string
  ledgerBalance: string
  outstandingReceipts: string
  outstandingPayments: string
  /** What the two sides differed by when it was sent. Zero, or written off with a reason when approved. */
  adjustedDifference: string
  differenceReason: string | null
  differenceWrittenOff: boolean
  summary: ReconciliationSummary
  preparedByUid: string
  preparedByName: string | null
  preparedAt: string
  reviewedByUid: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  reviewNote: string | null
  lockedAt: string | null
  closedByUid: string | null
  closedByName: string | null
  closedAt: string | null
  closedReason: string | null
  version: number
}

const INCLUDE = {
  financialAccount: { select: { displayName: true, accountNumberLast4: true } },
  statementImport: { select: { periodStart: true, fileName: true } },
} satisfies Prisma.ReconciliationInclude

type Row = Prisma.ReconciliationGetPayload<{ include: typeof INCLUDE }>

function toView(row: Row, names: Map<string, string>): ReconciliationView {
  const name = (uid: string | null) => (uid ? names.get(uid) ?? null : null)
  return {
    id: row.id,
    reconciliationNumber: row.reconciliationNumber,
    statementImportId: row.statementImportId,
    financialAccountId: row.financialAccountId,
    accountName: row.financialAccount.displayName,
    accountNumberMasked: maskAccountNumber(row.financialAccount.accountNumberLast4),
    periodStart: dayText(row.statementImport.periodStart),
    periodEnd: dayText(row.periodEnd),
    fileName: row.statementImport.fileName,
    status: row.status,
    statementClosingBalance: centsText(cents(row.statementClosingBalance)),
    ledgerBalance: centsText(cents(row.ledgerBalance)),
    outstandingReceipts: centsText(cents(row.outstandingReceipts)),
    outstandingPayments: centsText(cents(row.outstandingPayments)),
    adjustedDifference: centsText(cents(row.adjustedDifference)),
    differenceReason: row.differenceReason,
    differenceWrittenOff: row.differenceTransactionId !== null,
    summary: row.summary as unknown as ReconciliationSummary,
    preparedByUid: row.preparedByUid,
    preparedByName: name(row.preparedByUid),
    preparedAt: row.preparedAt.toISOString(),
    reviewedByUid: row.reviewedByUid,
    reviewedByName: name(row.reviewedByUid),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewNote: row.reviewNote,
    lockedAt: row.lockedAt?.toISOString() ?? null,
    closedByUid: row.closedByUid,
    closedByName: name(row.closedByUid),
    closedAt: row.closedAt?.toISOString() ?? null,
    closedReason: row.closedReason,
    version: row.version,
  }
}

async function views(rows: Row[]): Promise<ReconciliationView[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.preparedByUid, r.reviewedByUid, r.closedByUid]))
  return rows.map((r) => toView(r, names))
}

export async function getReconciliation(id: string, db: Db = prisma): Promise<ReconciliationView> {
  const row = await db.reconciliation.findUnique({ where: { id }, include: INCLUDE })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That reconciliation does not exist.')
  return (await views([row]))[0]!
}

export async function listReconciliations(
  q: { status?: ReconciliationStatus; accountId?: string; page: number; pageSize: number },
): Promise<{ rows: ReconciliationView[]; total: number; page: number; pageSize: number }> {
  const where: Prisma.ReconciliationWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.accountId ? { financialAccountId: q.accountId } : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.reconciliation.findMany({
      where, include: INCLUDE, orderBy: [{ preparedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.reconciliation.count({ where }),
  ])
  return { rows: await views(rows), total, page: q.page, pageSize: q.pageSize }
}

/** The sign-off a statement is under now (in review or locked), if any: the statement screen shows it. */
export async function currentForStatement(importId: string): Promise<ReconciliationView | null> {
  const row = await prisma.reconciliation.findFirst({
    where: { statementImportId: importId, status: { in: ['IN_REVIEW', 'LOCKED'] } }, include: INCLUDE,
  })
  return row ? (await views([row]))[0]! : null
}

// ─── SEND ────────────────────────────────────────────────────────────────────

export async function sendForReview(
  input: SendReconciliationInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<ReconciliationView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const found = await prisma.statementImport.findUnique({ where: { id: input.statementImportId }, select: { financialAccountId: true } })
  if (!found) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  const id = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency, timeoutMs: 60_000 }, async (tx) => {
    await lockReconciliation(tx, found.financialAccountId)
    const statement = await tx.statementImport.findUniqueOrThrow({ where: { id: input.statementImportId } })
    if (statement.status !== 'IMPORTED') throw new FinancialError('STATE_CONFLICT', 409, 'This statement was removed.')
    await assertStatementOpen(tx, statement.id)
    const account = await tx.financialAccount.findUniqueOrThrow({
      where: { id: statement.financialAccountId }, select: { id: true, displayName: true, category: true },
    })
    if (!STATEMENT_ACCOUNT_CATEGORIES.includes(account.category)) {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not a bank or mobile money account.`)
    }
    const taken = await tx.reconciliation.findFirst({
      where: { financialAccountId: account.id, periodEnd: statement.periodEnd, status: { notIn: ['REJECTED', 'CANCELLED', 'REOPENED'] } },
      select: { reconciliationNumber: true },
    })
    if (taken) {
      throw new FinancialError('DUPLICATE', 409, `${account.displayName} already has a reconciliation for ${dayText(statement.periodEnd)}: ${taken.reconciliationNumber}.`)
    }
    const open = await tx.statementLine.count({
      where: { importId: statement.id, isSplit: false, matchStatus: { in: ['UNMATCHED', 'SUGGESTED'] } },
    })
    if (open > 0) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `${open} ${open === 1 ? 'line is' : 'lines are'} not matched, booked or excluded yet. Deal with ${open === 1 ? 'it' : 'them'} before sending the reconciliation.`,
      )
    }
    const summary = await reconciliationSummary(statement.id, tx)
    const difference = cents(summary.difference)
    const reason = input.differenceReason?.trim() ?? ''
    if (difference !== 0 && reason.length < 3) {
      throw new FinancialError(
        'VALIDATION_ERROR', 422,
        `The statement and the books differ by ${summary.difference}. Find the cause, or give a reason so High Rank can decide to write it off.`,
      )
    }
    const year = Number(dayText(now).slice(0, 4))
    const created = await tx.reconciliation.create({
      data: {
        reconciliationNumber: formatReconciliationNumber(year, await nextNumber(tx, RECONCILIATION_COUNTER_KEY, year)),
        statementImportId: statement.id,
        financialAccountId: account.id,
        periodEnd: statement.periodEnd,
        statementClosingBalance: summary.statementBalance,
        ledgerBalance: summary.bookBalance,
        outstandingReceipts: summary.depositsNotOnStatement,
        outstandingPayments: summary.paymentsNotOnStatement,
        adjustedDifference: summary.difference,
        differenceReason: difference !== 0 ? reason : null,
        summary: summary as unknown as Prisma.InputJsonValue,
        status: 'IN_REVIEW',
        preparedByUid: actorUid,
        preparedAt: now,
      },
      select: { id: true, reconciliationNumber: true },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.reconciliation_sent', entityType: 'Reconciliation', entityId: created.id, actorUid, actorRole,
      after: {
        reconciliationNumber: created.reconciliationNumber, account: account.displayName, periodEnd: dayText(statement.periodEnd),
        statementBalance: summary.statementBalance, bookBalance: summary.bookBalance, difference: summary.difference,
      },
      reason: difference !== 0 ? reason : undefined,
    })
    return created.id
  })
  return getReconciliation(id)
}

// ─── APPROVE (AND LOCK) ──────────────────────────────────────────────────────

async function lockRow(tx: FinancialTx, id: string): Promise<Prisma.ReconciliationGetPayload<object>> {
  await tx.$queryRaw`SELECT "id" FROM "reconciliations" WHERE "id" = ${id} FOR UPDATE`
  const row = await tx.reconciliation.findUnique({ where: { id } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That reconciliation does not exist.')
  return row
}

function claimed(count: number): void {
  if (count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This reconciliation was changed by someone else. Reload it and try again.')
}

function wrongState(status: string, doing: string): FinancialError {
  return new FinancialError('STATE_CONFLICT', 409, `This reconciliation is ${status.toLowerCase().replace('_', ' ')}, so it cannot be ${doing}.`)
}

export async function approveReconciliation(
  id: string,
  notes: string | undefined,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<ReconciliationView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const head = await prisma.reconciliation.findUnique({ where: { id }, select: { financialAccountId: true } })
  if (!head) throw new FinancialError('NOT_FOUND', 404, 'That reconciliation does not exist.')
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency, timeoutMs: 60_000 }, async (tx) => {
    await lockReconciliation(tx, head.financialAccountId)
    const rec = await lockRow(tx, id)
    const [actor, preparer] = await Promise.all([resolvePerson(tx, actorUid), resolvePerson(tx, rec.preparedByUid)])
    assertSegregation('SoD-09', actor, preparer, 'You prepared this reconciliation, so someone else must approve it.')
    if (rec.status !== 'IN_REVIEW') throw wrongState(rec.status, 'approved')

    const statement = await tx.statementImport.findUniqueOrThrow({ where: { id: rec.statementImportId } })
    if (statement.status !== 'IMPORTED') throw new FinancialError('STATE_CONFLICT', 409, 'The statement was removed. Reject this reconciliation.')
    const open = await tx.statementLine.count({
      where: { importId: statement.id, isSplit: false, matchStatus: { in: ['UNMATCHED', 'SUGGESTED'] } },
    })
    const live = await reconciliationSummary(statement.id, tx)
    const saved = rec.summary as unknown as ReconciliationSummary
    if (open > 0 || SNAPSHOT_KEYS.some((key) => cents(live[key]) !== cents(saved[key]))) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'The figures have moved since this was sent: a payment, a line or a booking changed. Ask Finance to withdraw it and send it again.',
      )
    }

    let differenceTransactionId: string | null = null
    const difference = cents(rec.adjustedDifference)
    if (difference !== 0) {
      const account = await tx.financialAccount.findUniqueOrThrow({
        where: { id: rec.financialAccountId }, select: { id: true, displayName: true, ledgerAccount: { select: { code: true } } },
      })
      if (!account.ledgerAccount) throw new FinancialError('NOT_CONFIGURED', 422, 'This account has no ledger account.')
      const otherCode = await createMappingResolver(tx).code('EXPENSE.RECON_DIFF')
      // The statement shows more than the books explain (positive): the account gains, the difference account is credited.
      const gain = difference > 0
      const amount = centsText(Math.abs(difference))
      const value = Number(amount)
      const day = dayText(rec.periodEnd)
      const description = `Reconciliation difference ${rec.reconciliationNumber} on ${account.displayName}, ${day}`.slice(0, 300)
      const bank = { accountCode: account.ledgerAccount.code, financialAccountId: account.id, memo: description }
      const other = { accountCode: otherCode, memo: description }
      const posted = await register.recordAndPost(
        tx,
        {
          type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'RECONCILIATION', sourceId: rec.id, eventKey: 'DIFFERENCE',
          direction: gain ? 'IN' : 'OUT', amount, occurredAt: paidAtInstant(day, now), actorUid, actorRole,
          financialAccountId: account.id, idempotency: opts.idempotency,
        },
        {
          reference: rec.reconciliationNumber,
          description,
          lines: gain ? [{ ...bank, debit: value }, { ...other, credit: value }] : [{ ...other, debit: value }, { ...bank, credit: value }],
        },
      )
      differenceTransactionId = posted.transactionId
      await tx.reconciliationAdjustment.create({
        data: {
          kind: 'DIFFERENCE', financialAccountId: account.id, statementLineId: null, amount, adjustmentDate: rec.periodEnd,
          reason: rec.differenceReason ?? '', financialTransactionId: posted.transactionId, createdByUid: actorUid, createdAt: now,
        },
      })
      const after = await reconciliationSummary(statement.id, tx)
      if (cents(after.difference) !== 0) {
        throw new FinancialError('STATE_CONFLICT', 409, `Writing the difference off left ${after.difference} unexplained. Nothing was changed.`)
      }
    }

    const claim = await tx.reconciliation.updateMany({
      where: { id, status: 'IN_REVIEW', version: rec.version },
      data: {
        status: 'LOCKED', reviewedByUid: actorUid, reviewedAt: now, reviewNote: notes?.trim() || null, lockedAt: now,
        ...(differenceTransactionId ? { differenceTransactionId } : {}), version: { increment: 1 },
      },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.reconciliation_approved', entityType: 'Reconciliation', entityId: id, actorUid, actorRole,
      financialTransactionId: differenceTransactionId ?? undefined,
      before: { status: 'IN_REVIEW' },
      after: {
        status: 'LOCKED', reconciliationNumber: rec.reconciliationNumber, preparedByUid: rec.preparedByUid,
        differenceWrittenOff: differenceTransactionId ? centsText(Math.abs(difference)) : null,
      },
      reason: notes?.trim() || rec.differenceReason || undefined,
    })
  })
  return getReconciliation(id)
}

// ─── REJECT, WITHDRAW, REOPEN ────────────────────────────────────────────────

async function close(
  id: string,
  how: 'REJECTED' | 'CANCELLED' | 'REOPENED',
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date },
): Promise<ReconciliationView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  const head = await prisma.reconciliation.findUnique({ where: { id }, select: { financialAccountId: true } })
  if (!head) throw new FinancialError('NOT_FOUND', 404, 'That reconciliation does not exist.')
  const from = how === 'REOPENED' ? 'LOCKED' : 'IN_REVIEW'
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    await lockReconciliation(tx, head.financialAccountId)
    const rec = await lockRow(tx, id)
    if (how === 'REJECTED' && rec.preparedByUid === actorUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You prepared this reconciliation. Withdraw it instead of rejecting it.')
    }
    // I-533: a withdrawal is by the person who sent it. Anyone else with the prepare gate rejects or asks High Rank to.
    if (how === 'CANCELLED' && rec.preparedByUid !== actorUid) {
      throw new FinancialError('FORBIDDEN', 403, 'Only the person who sent this reconciliation for approval can withdraw it.')
    }
    if (rec.status !== from) {
      throw wrongState(rec.status, how === 'REJECTED' ? 'rejected' : how === 'CANCELLED' ? 'withdrawn' : 'reopened')
    }
    if (how === 'REOPENED') {
      const period = await tx.financialPeriod.findFirst({
        where: { startDate: { lte: rec.periodEnd }, endDate: { gte: rec.periodEnd } }, select: { status: true },
      })
      if (period && period.status !== 'OPEN') {
        throw new FinancialError(
          'PERIOD_CLOSED', 422,
          'The financial period of this statement is closed or being closed. Reopen the period first, then the reconciliation.',
        )
      }
    }
    const claim = await tx.reconciliation.updateMany({
      where: { id, status: from, version: rec.version },
      data: { status: how, closedByUid: actorUid, closedAt: now, closedReason: why, version: { increment: 1 } },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: `finance.reconciliation_${how.toLowerCase()}`, entityType: 'Reconciliation', entityId: id, actorUid, actorRole,
      before: { status: from }, after: { status: how, reconciliationNumber: rec.reconciliationNumber }, reason: why,
    })
  })
  return getReconciliation(id)
}

type Opts = { idempotency?: IdempotencyContext; now?: Date }
export const rejectReconciliation = (id: string, reason: string, uid: string, role: string, o: Opts = {}) => close(id, 'REJECTED', reason, uid, role, o)
export const cancelReconciliation = (id: string, reason: string, uid: string, role: string, o: Opts = {}) => close(id, 'CANCELLED', reason, uid, role, o)
export const reopenReconciliation = (id: string, reason: string, uid: string, role: string, o: Opts = {}) => close(id, 'REOPENED', reason, uid, role, o)

// ─── PERIOD CLOSE INPUT ──────────────────────────────────────────────────────

export interface ReconciliationReadiness {
  periodEnd: string
  allReconciled: boolean
  accounts: Array<{
    accountId: string
    displayName: string
    reconciled: boolean
    /** The end of the latest statement that is signed off and locked. */
    reconciledThrough: string | null
    reconciliationNumber: string | null
    /** A reconciliation waiting for High Rank for this account. */
    inReview: boolean
  }>
}

/**
 * Which bank and mobile money accounts are reconciled up to a day. An account that does not need reconciling, or that was
 * not yet open that day, is left out. Reconciled means a signed-off statement that ends on or after that day.
 */
export async function reconciliationReadiness(periodEnd: string, db: Db = prisma): Promise<ReconciliationReadiness> {
  const end = new Date(`${periodEnd}T00:00:00.000Z`)
  const accounts = await db.financialAccount.findMany({
    where: {
      requiresReconciliation: true, status: { in: ['ACTIVE', 'INACTIVE'] },
      category: { in: [...STATEMENT_ACCOUNT_CATEGORIES] }, createdAt: { lte: new Date(end.getTime() + 86_400_000) },
    },
    select: { id: true, displayName: true },
    orderBy: { displayName: 'asc' },
  })
  const recs = await db.reconciliation.findMany({
    where: { financialAccountId: { in: accounts.map((a) => a.id) }, status: { in: ['LOCKED', 'IN_REVIEW'] } },
    select: { financialAccountId: true, status: true, periodEnd: true, reconciliationNumber: true },
    orderBy: { periodEnd: 'desc' },
  })
  const rows = accounts.map((account) => {
    const mine = recs.filter((r) => r.financialAccountId === account.id)
    const locked = mine.find((r) => r.status === 'LOCKED')
    const reconciledThrough = locked ? dayText(locked.periodEnd) : null
    return {
      accountId: account.id,
      displayName: account.displayName,
      reconciled: reconciledThrough !== null && reconciledThrough >= periodEnd,
      reconciledThrough,
      reconciliationNumber: locked?.reconciliationNumber ?? null,
      inReview: mine.some((r) => r.status === 'IN_REVIEW'),
    }
  })
  return { periodEnd, allReconciled: rows.every((r) => r.reconciled), accounts: rows }
}
