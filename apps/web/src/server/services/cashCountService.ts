/**
 * apps/web/src/server/services/cashCountService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-04 (Part 3 §13 CashCount; Part 4 §11.5; Part 5 §4.12; PR-30; A2-MC-02).
 * [PURPOSE]: Checking a cash box by counting it.
 *
 *   record    Finance counts the box today, names the person who watched, and types what was in it. The books' balance for
 *             the box is read in the same step. If the two agree the count is kept as it is; if not, a reason is needed and
 *             the count waits for High Rank.
 *   approve   High Rank, neither the counter nor the witness. The books are read again; if they changed since the count it
 *             is refused. The variance is posted against Reconciliation Differences (PR-30), after which the books hold what
 *             was counted.
 *   reject    High Rank, with a reason. Nothing is posted.   cancel  the person who counted withdraws it, with a reason.
 *
 * Every change is a claim on the expected status inside one transaction; the financial audit row is written last.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { maskAccountNumber } from '@/server/lib/fieldCrypto'
import { assertSegregation, isSamePerson, resolvePerson } from '@/server/lib/selfReview'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { assertCashControlOn } from '@/server/services/accountTransferService'
import { lookupNames } from '@/server/services/approvals/helpers'
import * as auditService from '@/server/services/auditService'
import { ledgerBalanceAt } from '@/server/services/cashbookService'
import * as register from '@/server/services/financialRegisterService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { lockReconciliation } from '@/server/services/reconciliationService'
import { schoolDayOf } from '@shared/utils/assignment'
import type { CashCountStatus, RecordCashCountInput } from '@shared/schemas/finance'

export const CASH_COUNT_COUNTER_KEY = 'CC'
type Db = FinancialTx | typeof prisma
type Opts = { idempotency?: IdempotencyContext; now?: Date }

/** CC-{YYYY}-{000}. */
export function formatCountNumber(year: number, sequence: number): string {
  return `CC-${year}-${String(sequence).padStart(3, '0')}`
}

const amountText = (value: Prisma.Decimal | string | number): string => money(value).toFixed(2)
const dayText = (date: Date): string => date.toISOString().slice(0, 10)

// ─── VIEW ────────────────────────────────────────────────────────────────────

export interface CashCountView {
  id: string
  countNumber: string
  financialAccountId: string
  accountName: string
  countDate: string
  countedAt: string
  countedAmount: string
  ledgerBalance: string
  /** Counted less books: below zero is cash missing, above zero is cash over. */
  variance: string
  varianceReason: string | null
  status: CashCountStatus
  countedByUid: string
  countedByName: string | null
  witnessUid: string
  witnessName: string | null
  approvedByUid: string | null
  approvedByName: string | null
  approvedAt: string | null
  approvalNote: string | null
  closedByUid: string | null
  closedByName: string | null
  closedAt: string | null
  closedReason: string | null
  version: number
}

const INCLUDE = { financialAccount: { select: { displayName: true } } } satisfies Prisma.CashCountInclude
type Row = Prisma.CashCountGetPayload<{ include: typeof INCLUDE }>

function toView(row: Row, names: Map<string, string>): CashCountView {
  const name = (uid: string | null) => (uid ? names.get(uid) ?? null : null)
  return {
    id: row.id,
    countNumber: row.countNumber,
    financialAccountId: row.financialAccountId,
    accountName: row.financialAccount.displayName,
    countDate: dayText(row.countDate),
    countedAt: row.countedAt.toISOString(),
    countedAmount: amountText(row.countedAmount),
    ledgerBalance: amountText(row.ledgerBalance),
    variance: amountText(row.variance),
    varianceReason: row.varianceReason,
    status: row.status,
    countedByUid: row.countedByUid,
    countedByName: name(row.countedByUid),
    witnessUid: row.witnessUid,
    witnessName: name(row.witnessUid),
    approvedByUid: row.approvedByUid,
    approvedByName: name(row.approvedByUid),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    approvalNote: row.approvalNote,
    closedByUid: row.closedByUid,
    closedByName: name(row.closedByUid),
    closedAt: row.closedAt?.toISOString() ?? null,
    closedReason: row.closedReason,
    version: row.version,
  }
}

async function views(rows: Row[]): Promise<CashCountView[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.countedByUid, r.witnessUid, r.approvedByUid, r.closedByUid]))
  return rows.map((r) => toView(r, names))
}

export async function getCashCount(id: string, db: Db = prisma): Promise<CashCountView> {
  const row = await db.cashCount.findUnique({ where: { id }, include: INCLUDE })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That cash count does not exist.')
  return (await views([row]))[0]!
}

export async function listCashCounts(
  q: { status?: CashCountStatus; accountId?: string; page: number; pageSize: number },
): Promise<{ rows: CashCountView[]; total: number; page: number; pageSize: number }> {
  const where: Prisma.CashCountWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.accountId ? { financialAccountId: q.accountId } : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.cashCount.findMany({
      where, include: INCLUDE, orderBy: [{ countedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
    prisma.cashCount.count({ where }),
  ])
  return { rows: await views(rows), total, page: q.page, pageSize: q.pageSize }
}

export interface CashCountOptions {
  accounts: Array<{ id: string; displayName: string; accountNumberMasked: string | null; bookBalance: string }>
  witnesses: Array<{ uid: string; name: string }>
}

/** What the count form needs: the cash boxes with what the books say they hold today, and who can be named as witness. */
export async function cashCountOptions(actorUid: string, now: Date = new Date()): Promise<CashCountOptions> {
  const day = schoolDayOf(now)
  const [accounts, staff] = await Promise.all([
    prisma.financialAccount.findMany({
      where: { category: 'CASH', status: { in: ['ACTIVE', 'INACTIVE'] } },
      select: { id: true, displayName: true, accountNumberLast4: true, ledgerAccountId: true },
      orderBy: { displayName: 'asc' },
    }),
    prisma.staffProfile.findMany({
      where: { status: 'ACTIVE', uid: { not: actorUid } },
      select: { uid: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
  ])
  return {
    accounts: await Promise.all(accounts.map(async (a) => ({
      id: a.id, displayName: a.displayName, accountNumberMasked: maskAccountNumber(a.accountNumberLast4),
      bookBalance: await ledgerBalanceAt(prisma, a.ledgerAccountId, day),
    }))),
    witnesses: staff.map((s) => ({ uid: s.uid, name: `${s.firstName} ${s.lastName}`.trim() })),
  }
}

// ─── RECORD ──────────────────────────────────────────────────────────────────

export async function recordCashCount(
  input: RecordCashCountInput,
  actorUid: string,
  actorRole: string,
  opts: Opts = {},
): Promise<CashCountView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const day = schoolDayOf(now)
  const id = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    await lockReconciliation(tx, input.financialAccountId)
    const account = await tx.financialAccount.findUnique({
      where: { id: input.financialAccountId },
      select: { id: true, displayName: true, category: true, status: true, ledgerAccountId: true },
    })
    if (!account) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
    if (account.category !== 'CASH') {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not a cash box. A bank or mobile money account is checked against its statement.`)
    }
    if (account.status !== 'ACTIVE' && account.status !== 'INACTIVE') {
      throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not in use, so there is nothing to count.`)
    }
    const witnessProfile = await tx.staffProfile.findFirst({
      where: { uid: input.witnessUid, status: 'ACTIVE' }, select: { id: true },
    })
    if (!witnessProfile) throw new FinancialError('VALIDATION_ERROR', 422, 'Choose a member of staff who is working at the school now as the witness.')
    const counter = await resolvePerson(tx, actorUid)
    if (isSamePerson(counter, { uid: input.witnessUid, staffId: witnessProfile.id })) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'The witness must be someone other than you.')
    }
    const waiting = await tx.cashCount.findFirst({
      where: { financialAccountId: account.id, status: 'IN_REVIEW' }, select: { countNumber: true },
    })
    if (waiting) {
      throw new FinancialError('STATE_CONFLICT', 409, `${waiting.countNumber} for ${account.displayName} is still waiting for High Rank. It has to be decided or withdrawn before the box is counted again.`)
    }
    const books = await ledgerBalanceAt(tx, account.ledgerAccountId, day)
    const counted = money(input.countedAmount)
    const variance = counted.minus(money(books))
    const agrees = variance.isZero()
    const reason = input.varianceReason?.trim() ?? ''
    if (!agrees && reason.length < 3) {
      throw new FinancialError(
        'VALIDATION_ERROR', 422,
        `The books say ${account.displayName} should hold ${books}, which is ${variance.abs().toFixed(2)} ${variance.isNegative() ? 'more' : 'less'} than you counted. Count again, or say why they differ.`,
      )
    }
    const year = Number(day.slice(0, 4))
    const created = await tx.cashCount.create({
      data: {
        countNumber: formatCountNumber(year, await nextNumber(tx, CASH_COUNT_COUNTER_KEY, year)),
        financialAccountId: account.id,
        countDate: new Date(`${day}T00:00:00.000Z`),
        countedAt: now,
        countedAmount: counted.toFixed(2),
        ledgerBalance: books,
        variance: variance.toFixed(2),
        varianceReason: agrees ? null : reason,
        status: agrees ? 'BALANCED' : 'IN_REVIEW',
        countedByUid: actorUid,
        witnessUid: input.witnessUid,
      },
      select: { id: true, countNumber: true },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.cash_count_recorded', entityType: 'CashCount', entityId: created.id, actorUid, actorRole,
      after: {
        countNumber: created.countNumber, account: account.displayName, counted: counted.toFixed(2), books,
        variance: variance.toFixed(2), witnessUid: input.witnessUid,
      },
      reason: agrees ? undefined : reason,
    })
    return created.id
  })
  return getCashCount(id)
}

// ─── DECIDE ──────────────────────────────────────────────────────────────────

async function lockRow(tx: FinancialTx, id: string): Promise<Prisma.CashCountGetPayload<object>> {
  await tx.$queryRaw`SELECT "id" FROM "cash_counts" WHERE "id" = ${id} FOR UPDATE`
  const row = await tx.cashCount.findUnique({ where: { id } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That cash count does not exist.')
  return row
}

function claimed(count: number): void {
  if (count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This cash count was changed by someone else. Reload it and try again.')
}

const STATE_WORDS: Record<CashCountStatus, string> = {
  BALANCED: 'agreed with the books', IN_REVIEW: 'waiting for approval', APPROVED: 'already approved', REJECTED: 'rejected', CANCELLED: 'withdrawn',
}

function wrongState(status: CashCountStatus, doing: string): FinancialError {
  return new FinancialError('STATE_CONFLICT', 409, `This cash count is ${STATE_WORDS[status]}, so it cannot be ${doing}.`)
}

async function accountIdOf(id: string): Promise<string> {
  const head = await prisma.cashCount.findUnique({ where: { id }, select: { financialAccountId: true } })
  if (!head) throw new FinancialError('NOT_FOUND', 404, 'That cash count does not exist.')
  return head.financialAccountId
}

export async function approveCashCount(
  id: string,
  notes: string | undefined,
  actorUid: string,
  actorRole: string,
  opts: Opts = {},
): Promise<CashCountView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const accountId = await accountIdOf(id)
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    await lockReconciliation(tx, accountId)
    const count = await lockRow(tx, id)
    const [actor, counter, witness] = await Promise.all([
      resolvePerson(tx, actorUid), resolvePerson(tx, count.countedByUid), resolvePerson(tx, count.witnessUid),
    ])
    assertSegregation('SoD-01', actor, counter, 'You counted this cash, so someone else must approve the difference.')
    assertSegregation('SoD-01', actor, witness, 'You witnessed this count, so someone else must approve the difference.')
    if (count.status !== 'IN_REVIEW') throw wrongState(count.status, 'approved')

    const account = await tx.financialAccount.findUniqueOrThrow({
      where: { id: count.financialAccountId },
      select: { id: true, displayName: true, ledgerAccountId: true, ledgerAccount: { select: { code: true } } },
    })
    const day = dayText(count.countDate)
    const books = await ledgerBalanceAt(tx, account.ledgerAccountId, day)
    if (books !== amountText(count.ledgerBalance)) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `The books for ${account.displayName} have changed since the count: they said ${amountText(count.ledgerBalance)} then and say ${books} now. Ask Finance to withdraw this count and count again.`,
      )
    }

    const variance = money(count.variance)
    const over = !variance.isNegative()
    const amount = variance.abs().toFixed(2)
    const value = Number(amount)
    const description = `Cash ${over ? 'over' : 'short'} at count ${count.countNumber}, ${account.displayName}, ${day}`.slice(0, 300)
    const box = { accountCode: account.ledgerAccount.code, financialAccountId: account.id, memo: description }
    const other = { accountCode: await createMappingResolver(tx).code('EXPENSE.RECON_DIFF'), memo: description }
    const posted = await register.recordAndPost(
      tx,
      {
        type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'CASH_COUNT', sourceId: count.id, eventKey: 'VARIANCE',
        direction: over ? 'IN' : 'OUT', amount, occurredAt: count.countedAt, actorUid, actorRole,
        financialAccountId: account.id, idempotency: opts.idempotency,
      },
      {
        reference: count.countNumber,
        description,
        lines: over ? [{ ...box, debit: value }, { ...other, credit: value }] : [{ ...other, debit: value }, { ...box, credit: value }],
      },
    )

    const claim = await tx.cashCount.updateMany({
      where: { id, status: 'IN_REVIEW', version: count.version },
      data: {
        status: 'APPROVED', approvedByUid: actorUid, approvedAt: now, approvalNote: notes?.trim() || null,
        varianceTransactionId: posted.transactionId, version: { increment: 1 },
      },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.cash_count_approved', entityType: 'CashCount', entityId: id, actorUid, actorRole,
      financialTransactionId: posted.transactionId,
      before: { status: 'IN_REVIEW' },
      after: { status: 'APPROVED', countNumber: count.countNumber, variance: amountText(count.variance), countedByUid: count.countedByUid },
      reason: notes?.trim() || count.varianceReason || undefined,
    })
  })
  return getCashCount(id)
}

async function close(
  id: string,
  how: 'REJECTED' | 'CANCELLED',
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: Opts,
): Promise<CashCountView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  const accountId = await accountIdOf(id)
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    await lockReconciliation(tx, accountId)
    const count = await lockRow(tx, id)
    const [actor, counter] = await Promise.all([resolvePerson(tx, actorUid), resolvePerson(tx, count.countedByUid)])
    if (how === 'REJECTED') {
      assertSegregation('SoD-01', actor, counter, 'You counted this cash. Withdraw the count instead of rejecting it.')
    } else if (!isSamePerson(actor, counter)) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'Only the person who counted this cash can withdraw the count. High Rank can reject it.')
    }
    if (count.status !== 'IN_REVIEW') throw wrongState(count.status, how === 'REJECTED' ? 'rejected' : 'withdrawn')
    const claim = await tx.cashCount.updateMany({
      where: { id, status: 'IN_REVIEW', version: count.version },
      data: { status: how, closedByUid: actorUid, closedAt: now, closedReason: why, version: { increment: 1 } },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: `finance.cash_count_${how.toLowerCase()}`, entityType: 'CashCount', entityId: id, actorUid, actorRole,
      before: { status: 'IN_REVIEW' }, after: { status: how, countNumber: count.countNumber }, reason: why,
    })
  })
  return getCashCount(id)
}

export const rejectCashCount = (id: string, reason: string, uid: string, role: string, o: Opts = {}) => close(id, 'REJECTED', reason, uid, role, o)
export const cancelCashCount = (id: string, reason: string, uid: string, role: string, o: Opts = {}) => close(id, 'CANCELLED', reason, uid, role, o)
