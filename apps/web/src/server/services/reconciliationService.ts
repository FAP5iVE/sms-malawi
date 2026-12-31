/**
 * apps/web/src/server/services/reconciliationService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-02 (Part 3 §13; SM-20; PR-27, PR-30; Part 4 §11.2, §11.3; A1-§10F, A2-MC-01).
 * [PURPOSE]: Checking what the books say against what the bank or mobile-money provider says.
 *
 *   import    Finance uploads a CSV or XLSX statement, says which column is which and types the opening and closing
 *             balances. The lines must add up. The same file, or an overlapping period, is refused. Lines that fit
 *             exactly one recorded movement are matched at once.
 *   match     A line against one or more movements, or a movement against several lines, never more than is left of
 *             either. A student payment whose whole amount is matched becomes "matched" (verified).
 *   split     One line into parts that add up to it, each matched on its own.
 *   exclude   A line that will never be in the books, with the reason.
 *   adjust    Book what only the statement knows: a bank charge (PR-27) or an unidentified receipt into suspense
 *             (PR-30). Undone by a reversal, never by deleting.
 *
 * A movement is a row of the finance register that changed the account's ledger balance. Every change takes one lock
 * per payment account, so two people cannot match the same money, and writes the financial audit row last.
 */
import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma, type FinancialAccountCategory } from '@prisma/client'
import { FILE_PREFIX, deleteFile, uploadFile } from '@/lib/storage'
import { paidAtInstant } from '@/lib/businessDay'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import {
  assertStatementAddsUp, centsText, parseStatement, previewStatement, readStatementRows, statementFormatOf,
  statementReference, STATEMENT_MIME, type ParsedStatement,
} from '@/server/lib/statementFile'
import {
  autoMatch, linesWithSuggestions, suggestionsFor, type MatchableLine, type MatchableMovement, type SuggestionReason,
} from '@/server/lib/statementMatching'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { assertCashControlOn } from '@/server/services/accountTransferService'
import { lookupNames } from '@/server/services/approvals/helpers'
import * as auditService from '@/server/services/auditService'
import * as register from '@/server/services/financialRegisterService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import { schoolDayOf } from '@shared/utils/assignment'
import type {
  AdjustStatementLineInput, MatchStatementLineInput, ReconciliationAdjustmentKind, SplitStatementLineInput,
  StatementColumnMapping, StatementImportInput, StatementLineStatus,
} from '@shared/schemas/finance'

/** Accounts a statement is issued for. Cash is checked by counting it; a clearing account is emptied by transfers. */
export const STATEMENT_ACCOUNT_CATEGORIES: readonly FinancialAccountCategory[] = ['BANK', 'MOBILE_MONEY']

/** A large statement writes thousands of lines in one transaction. */
const IMPORT_TIMEOUT_MS = 60_000
const DAY_MS = 86_400_000
const OPEN_LINE: StatementLineStatus[] = ['UNMATCHED', 'SUGGESTED']

type Db = FinancialTx | typeof prisma

// ─── SMALL HELPERS ───────────────────────────────────────────────────────────

/** A stored amount as whole tambala. */
const cents = (value: Prisma.Decimal | string | number): number => Number(money(value).toFixed(2).replace('.', ''))
const amountText = (value: Prisma.Decimal | string | number): string => money(value).toFixed(2)
const dayText = (date: Date): string => date.toISOString().slice(0, 10)
const dayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`)
/** The instant a school day ends (Malawi is UTC+2 all year). */
const endOfSchoolDay = (day: string): Date => new Date(Date.parse(`${day}T00:00:00+02:00`) + DAY_MS)
const addDays = (day: string, count: number): string => dayText(new Date(dayDate(day).getTime() + count * DAY_MS))
const signedCents = (line: { debit: Prisma.Decimal; credit: Prisma.Decimal }) => cents(line.credit) - cents(line.debit)

function changed(count: number, expected = 1): void {
  if (count !== expected) {
    throw new FinancialError('STATE_CONFLICT', 409, 'This statement was changed by someone else. Reload it and try again.')
  }
}

/** One person at a time may change what is matched on an account. Held until the transaction ends. */
export async function lockReconciliation(tx: FinancialTx, accountId: string): Promise<void> {
  const key = `finance.reconciliation:${accountId}`
  await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS "lock"`
}

/**
 * P7-03: a statement that is with High Rank for sign-off, or signed off, does not change. The database refuses the locked case
 * too (triggers); this gives the person the reason in words, and also covers the time the sign-off is waiting.
 */
export async function assertStatementOpen(db: Db, importId: string): Promise<void> {
  const held = await db.reconciliation.findFirst({
    where: { statementImportId: importId, status: { in: ['IN_REVIEW', 'LOCKED'] } },
    select: { reconciliationNumber: true, status: true },
  })
  if (!held) return
  throw new FinancialError(
    'STATE_CONFLICT', 409,
    held.status === 'LOCKED'
      ? `This statement is signed off and locked in ${held.reconciliationNumber}. Ask High Rank to reopen the reconciliation before changing it.`
      : `This statement is waiting for sign-off in ${held.reconciliationNumber}. Withdraw the reconciliation before changing the statement.`,
  )
}

const ACCOUNT_FIELDS = {
  id: true, displayName: true, category: true, status: true, currency: true, statementMapping: true, ledgerAccountId: true,
  ledgerAccount: { select: { code: true } },
} satisfies Prisma.FinancialAccountSelect

type StatementAccount = Prisma.FinancialAccountGetPayload<{ select: typeof ACCOUNT_FIELDS }>

async function loadAccount(db: Db, id: string): Promise<StatementAccount> {
  const account = await db.financialAccount.findUnique({ where: { id }, select: ACCOUNT_FIELDS })
  if (!account) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  if (!STATEMENT_ACCOUNT_CATEGORIES.includes(account.category)) {
    throw new FinancialError(
      'ACCOUNT_INCOMPATIBLE', 422,
      `Statements are imported for bank and mobile money accounts, and ${account.displayName} is neither.`,
    )
  }
  if (account.status !== 'ACTIVE' && account.status !== 'INACTIVE') {
    throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not in use, so it has no statement to check.`)
  }
  return account
}

// ─── MOVEMENTS (THE SYSTEM'S SIDE) ───────────────────────────────────────────

interface Movement {
  id: string
  transactionNumber: string
  type: string
  sourceType: string
  sourceId: string
  eventKey: string
  date: string
  reversed: boolean
  reversal: boolean
  /** Signed tambala: plus is money into the account. */
  net: number
  /** Tambala already tied to statement lines (a positive number). */
  matched: number
  /**
   * [P9-05] Legacy cash carried into this account (PR-29). The bank showed the money long ago, so lines can be matched
   * to it but what is left of it is not an item the bank has yet to show.
   */
  carried: boolean
}

interface MovementRow {
  id: string
  transactionNumber: string
  type: string
  sourceType: string
  sourceId: string
  eventKey: string
  occurredAt: Date
  status: string
  reversalOfId: string | null
  direction: string
  net: Prisma.Decimal
  matched: Prisma.Decimal
}

/**
 * Every register row that changed this account's ledger balance. An opening balance is where the books start, not a
 * movement a statement would show. `asAt` limits both the movements and the matching to that day and before.
 */
async function loadMovements(
  db: Db,
  account: { id: string; ledgerAccountId: string },
  filter: { ids?: string[]; through?: string; matchedThrough?: string } = {},
): Promise<Movement[]> {
  if (filter.ids && filter.ids.length === 0) return []
  const rows = await db.$queryRaw<MovementRow[]>`
    SELECT ft."id", ft."transactionNumber", ft."type"::text AS "type", ft."sourceType"::text AS "sourceType",
           ft."sourceId", ft."eventKey", ft."occurredAt", ft."status"::text AS "status", ft."reversalOfId",
           ft."direction"::text AS "direction", SUM(jl."debit" - jl."credit") AS "net",
           COALESCE((
             SELECT SUM(rm."amount") FROM "reconciliation_matches" rm
             JOIN "statement_lines" sl ON sl."id" = rm."statementLineId"
             WHERE rm."financialTransactionId" = ft."id" AND rm."financialAccountId" = ${account.id}
             ${filter.matchedThrough ? Prisma.sql`AND sl."lineDate" <= ${dayDate(filter.matchedThrough)}` : Prisma.empty}
           ), 0) AS "matched"
    FROM "journal_lines" jl
    JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
    JOIN "financial_transactions" ft ON ft."journalEntryId" = je."id"
    WHERE jl."accountId" = ${account.ledgerAccountId}
      AND je."status" IN ('POSTED', 'REVERSED')
      AND ft."type" <> 'OPENING_BALANCE'
      -- A difference written off at sign-off is a correction of the books, not money the bank will ever show.
      AND NOT (ft."sourceType" = 'RECONCILIATION' AND ft."eventKey" = 'DIFFERENCE')
      ${filter.through ? Prisma.sql`AND ft."occurredAt" < ${endOfSchoolDay(filter.through)}` : Prisma.empty}
      ${filter.ids ? Prisma.sql`AND ft."id" IN (${Prisma.join(filter.ids)})` : Prisma.empty}
    GROUP BY ft."id"
    HAVING SUM(jl."debit" - jl."credit") <> 0
    ORDER BY ft."occurredAt", ft."id"`
  return rows.map((row) => ({
    id: row.id,
    transactionNumber: row.transactionNumber,
    type: row.type,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    eventKey: row.eventKey,
    date: schoolDayOf(row.occurredAt),
    reversed: row.status === 'REVERSED',
    reversal: row.reversalOfId !== null,
    net: cents(row.net),
    matched: cents(row.matched),
    carried: row.sourceType === 'HISTORICAL_REPAIR' && row.direction === 'NONE',
  }))
}

const remainingOf = (movement: Movement): number => Math.sign(movement.net) * Math.max(Math.abs(movement.net) - movement.matched, 0)

interface Detail {
  who: string | null
  /** Bank or mobile-money references first, then the school's own numbers. */
  references: string[]
}

/** The second part of an event key such as `PAYMENT:{id}` or `DISBURSEMENT:{id}:2`. */
const keyId = (eventKey: string) => eventKey.split(':')[1] ?? ''
const keyName = (eventKey: string) => eventKey.split(':')[0] ?? ''

/** What a bank line may quote for each movement, read from the record that made it. One query per kind of record. */
async function describeMovements(db: Db, movements: readonly Movement[], accountId: string): Promise<Map<string, Detail>> {
  const details = new Map<string, Detail>(movements.map((m) => [m.id, { who: null, references: [] }]))
  const of = (sourceType: string, test: (m: Movement) => boolean = () => true) =>
    movements.filter((m) => m.sourceType === sourceType && test(m))
  const put = <R>(list: Movement[], rows: R[], rowKey: (row: R) => string, moveKey: (m: Movement) => string,
    read: (row: R, m: Movement) => { who?: string | null; references: Array<string | null | undefined> }) => {
    const byKey = new Map(rows.map((row) => [rowKey(row), row]))
    for (const movement of list) {
      const row = byKey.get(moveKey(movement))
      if (!row) continue
      const found = read(row, movement)
      details.set(movement.id, { who: found.who ?? null, references: found.references.filter((r): r is string => Boolean(r)) })
    }
  }
  const ids = (list: Movement[], key: (m: Movement) => string) => ({ in: [...new Set(list.map(key))] })
  const source = (m: Movement) => m.sourceId

  const payments = of('PAYMENT')
  if (payments.length) {
    const rows = await db.payment.findMany({
      where: { id: ids(payments, source) }, select: { id: true, reference: true, paymentNumber: true, receiptNumber: true, payerName: true },
    })
    put(payments, rows, (r) => r.id, source, (r) => ({ who: r.payerName, references: [r.reference, r.paymentNumber, r.receiptNumber] }))
  }
  const fines = of('LIBRARY_FINE', (m) => m.eventKey.includes(':'))
  if (fines.length) {
    const rows = await db.libraryFinePayment.findMany({
      where: { id: ids(fines, (m) => keyId(m.eventKey)) }, select: { id: true, reference: true, paymentNumber: true },
    })
    put(fines, rows, (r) => r.id, (m) => keyId(m.eventKey), (r) => ({ references: [r.reference, r.paymentNumber] }))
  }
  const sponsorReceipts = of('SPONSOR_PAYMENT', (m) => !m.eventKey.startsWith('REFUND'))
  if (sponsorReceipts.length) {
    const rows = await db.sponsorPayment.findMany({
      where: { id: ids(sponsorReceipts, source) }, select: { id: true, reference: true, paymentNumber: true, sponsor: { select: { name: true } } },
    })
    put(sponsorReceipts, rows, (r) => r.id, source, (r) => ({ who: r.sponsor.name, references: [r.reference, r.paymentNumber] }))
  }
  const sponsorRefunds = of('SPONSOR_PAYMENT', (m) => m.eventKey.startsWith('REFUND'))
  if (sponsorRefunds.length) {
    const rows = await db.sponsorRefund.findMany({
      where: { id: ids(sponsorRefunds, (m) => keyId(m.eventKey)) }, select: { id: true, reference: true, refundNumber: true, sponsor: { select: { name: true } } },
    })
    put(sponsorRefunds, rows, (r) => r.id, (m) => keyId(m.eventKey), (r) => ({ who: r.sponsor.name, references: [r.reference, r.refundNumber] }))
  }
  const refunds = of('REFUND')
  if (refunds.length) {
    const rows = await db.refund.findMany({
      where: { id: ids(refunds, source) }, select: { id: true, reference: true, refundNumber: true, student: { select: { firstName: true, lastName: true } } },
    })
    put(refunds, rows, (r) => r.id, source, (r) => ({ who: `${r.student.firstName} ${r.student.lastName}`, references: [r.reference, r.refundNumber] }))
  }
  const expenses = of('EXPENSE_PAYMENT')
  if (expenses.length) {
    const rows = await db.expensePayment.findMany({
      where: { id: ids(expenses, source) }, select: { id: true, reference: true, voucherNumber: true, payeeName: true },
    })
    put(expenses, rows, (r) => r.id, source, (r) => ({ who: r.payeeName, references: [r.reference, r.voucherNumber] }))
  }
  const loansOut = of('STAFF_LOAN', (m) => keyName(m.eventKey) === 'DISBURSEMENT' || m.eventKey === 'REVERSAL')
  if (loansOut.length) {
    const rows = await db.staffLoanDisbursement.findMany({ where: { loanId: ids(loansOut, source) }, select: { loanId: true, reference: true } })
    put(loansOut, rows, (r) => r.loanId, source, (r) => ({ references: [r.reference] }))
  }
  const repayments = of('STAFF_LOAN', (m) => m.eventKey.includes('REPAYMENT:'))
  if (repayments.length) {
    const repaymentId = (m: Movement) => m.eventKey.slice(m.eventKey.lastIndexOf(':') + 1)
    const rows = await db.staffLoanRepayment.findMany({ where: { id: ids(repayments, repaymentId) }, select: { id: true, reference: true } })
    put(repayments, rows, (r) => r.id, repaymentId, (r) => ({ references: [r.reference] }))
  }
  const salaries = of('PAYROLL_RUN', (m) => m.eventKey.startsWith('DISBURSEMENT:'))
  if (salaries.length) {
    const rows = await db.payrollDisbursement.findMany({
      where: { id: ids(salaries, (m) => keyId(m.eventKey)) }, select: { id: true, reference: true, disbursementNumber: true },
    })
    put(salaries, rows, (r) => r.id, (m) => keyId(m.eventKey), (r) => ({ references: [r.reference, r.disbursementNumber] }))
  }
  const remittances = of('PAYROLL_RUN', (m) => m.eventKey.startsWith('REMITTANCE:'))
  if (remittances.length) {
    const rows = await db.statutoryRemittancePayment.findMany({
      where: { financialTransactionId: ids(remittances, (m) => m.id) }, select: { financialTransactionId: true, reference: true },
    })
    put(remittances, rows, (r) => r.financialTransactionId, (m) => m.id, (r) => ({ references: [r.reference] }))
  }
  const advances = of('ASSET_ADVANCE', (m) => !m.eventKey.startsWith('RECONCILE:'))
  if (advances.length) {
    const rows = await db.assetAdvance.findMany({ where: { id: ids(advances, source) }, select: { id: true, paymentReference: true } })
    put(advances, rows, (r) => r.id, source, (r) => ({ references: [r.paymentReference] }))
  }
  const returns = of('ASSET_ADVANCE', (m) => m.eventKey.startsWith('RECONCILE:'))
  if (returns.length) {
    const rows = await db.assetAdvanceReconciliation.findMany({
      where: { id: ids(returns, (m) => keyId(m.eventKey)) }, select: { id: true, returnReference: true },
    })
    put(returns, rows, (r) => r.id, (m) => keyId(m.eventKey), (r) => ({ references: [r.returnReference] }))
  }
  const transfers = of('ACCOUNT_TRANSFER')
  if (transfers.length) {
    const rows = await db.accountTransfer.findMany({
      where: { id: ids(transfers, source) },
      select: { id: true, transferNumber: true, sentReference: true, receivedReference: true, toAccountId: true },
    })
    put(transfers, rows, (r) => r.id, source, (r) => ({
      references: [r.toAccountId === accountId ? (r.receivedReference ?? r.sentReference) : r.sentReference, r.transferNumber],
    }))
  }
  return details
}

const TYPE_LABELS: Record<string, string> = {
  STUDENT_PAYMENT: 'Student payment',
  STUDENT_PAYMENT_REVERSAL: 'Student payment reversed',
  STUDENT_REFUND: 'Student refund',
  SPONSOR_PAYMENT: 'Sponsor payment',
  EXPENSE_PAYMENT: 'Expense payment',
  EXPENSE_REVERSAL: 'Expense reversed',
  ADVANCE_PAYMENT: 'Supplier advance',
  ADVANCE_RECONCILIATION: 'Advance accounted for',
  ADVANCE_RETURN: 'Advance returned',
  PAYROLL_DISBURSEMENT: 'Salary payment',
  STATUTORY_REMITTANCE: 'Statutory remittance',
  LOAN_DISBURSEMENT: 'Staff loan paid out',
  LOAN_REPAYMENT: 'Staff loan repayment',
  LIBRARY_FINE_PAYMENT: 'Library fine payment',
  LIBRARY_FINE_PAYMENT_REVERSAL: 'Library fine payment reversed',
  ACCOUNT_TRANSFER: 'Transfer between accounts',
  RECONCILIATION_ADJUSTMENT: 'Booked from a statement',
}

export interface MovementView {
  transactionId: string
  transactionNumber: string
  date: string
  label: string
  who: string | null
  references: string[]
  direction: 'IN' | 'OUT'
  amount: string
  /** What no statement line accounts for yet. */
  remaining: string
}

function movementView(movement: Movement, detail: Detail | undefined): MovementView {
  const base = TYPE_LABELS[movement.type] ?? 'Other movement'
  return {
    transactionId: movement.id,
    transactionNumber: movement.transactionNumber,
    date: movement.date,
    label: movement.reversed ? `${base} (reversed later)` : movement.reversal && !base.endsWith('reversed') ? `${base} (reversal)` : base,
    who: detail?.who ?? null,
    references: detail?.references ?? [],
    direction: movement.net > 0 ? 'IN' : 'OUT',
    amount: centsText(Math.abs(movement.net)),
    remaining: centsText(Math.abs(remainingOf(movement))),
  }
}

function matchable(movement: Movement, detail: Detail | undefined): MatchableMovement {
  return {
    id: movement.id,
    date: movement.date,
    cents: remainingOf(movement),
    references: (detail?.references ?? []).map(statementReference).filter((r): r is string => r !== null),
    reversalPair: movement.reversed || movement.reversal,
  }
}

async function openMovements(db: Db, account: StatementAccount, through?: string) {
  const movements = (await loadMovements(db, account, { through })).filter((m) => remainingOf(m) !== 0)
  const details = await describeMovements(db, movements, account.id)
  return { movements, details, matchables: movements.map((m) => matchable(m, details.get(m.id))) }
}

function matchableLine(line: { id: string; lineDate: Date; debit: Prisma.Decimal; credit: Prisma.Decimal; referenceNormalized: string | null; description: string }): MatchableLine {
  return { id: line.id, date: dayText(line.lineDate), cents: signedCents(line), reference: line.referenceNormalized, description: line.description }
}

/**
 * A student payment is "matched" when statement lines account for all of it, and goes back to "not verified" when they
 * no longer do. A disputed payment is left as the person who disputed it put it.
 */
async function syncVerification(tx: FinancialTx, transactionIds: readonly string[]): Promise<void> {
  if (transactionIds.length === 0) return
  const rows = await tx.financialTransaction.findMany({
    where: { id: { in: [...new Set(transactionIds)] }, sourceType: 'PAYMENT', type: 'STUDENT_PAYMENT' },
    select: { id: true, sourceId: true, amount: true },
  })
  if (rows.length === 0) return
  const sums = await tx.reconciliationMatch.groupBy({
    by: ['financialTransactionId'], where: { financialTransactionId: { in: rows.map((r) => r.id) } }, _sum: { amount: true },
  })
  const total = new Map(sums.map((s) => [s.financialTransactionId, cents(s._sum.amount ?? 0)]))
  const full = rows.filter((r) => (total.get(r.id) ?? 0) >= cents(r.amount)).map((r) => r.sourceId)
  const partial = rows.filter((r) => (total.get(r.id) ?? 0) < cents(r.amount)).map((r) => r.sourceId)
  if (full.length) {
    await tx.payment.updateMany({ where: { id: { in: full }, verificationStatus: 'UNVERIFIED' }, data: { verificationStatus: 'MATCHED' } })
  }
  if (partial.length) {
    await tx.payment.updateMany({ where: { id: { in: partial }, verificationStatus: 'MATCHED' }, data: { verificationStatus: 'UNVERIFIED' } })
  }
}

/**
 * [P7-05] Whether the matched amounts of a payment's register row reach its amount: what a payment is once a dispute on it
 * is cleared (MATCHED when it is, UNVERIFIED when not). A payment with no register row has nothing to match.
 */
export async function paymentMatchedInFull(tx: FinancialTx, paymentId: string): Promise<boolean> {
  const row = await tx.financialTransaction.findFirst({
    where: { sourceType: 'PAYMENT', sourceId: paymentId, type: 'STUDENT_PAYMENT' }, select: { id: true, amount: true },
  })
  if (!row) return false
  const sum = await tx.reconciliationMatch.aggregate({ where: { financialTransactionId: row.id }, _sum: { amount: true } })
  return cents(sum._sum.amount ?? 0) >= cents(row.amount)
}

/** Match what is beyond doubt among an import's open lines, then say which of the rest have something to suggest. */
async function runAutoMatch(
  tx: FinancialTx,
  account: StatementAccount,
  statement: { id: string; periodEnd: string },
  actorUid: string,
  windowDays: number,
): Promise<{ matched: number; suggested: number }> {
  const lines = await tx.statementLine.findMany({
    where: { importId: statement.id, isSplit: false, matchStatus: { in: OPEN_LINE } },
    orderBy: [{ lineDate: 'asc' }, { lineNumber: 'asc' }],
  })
  if (lines.length === 0) return { matched: 0, suggested: 0 }
  const open = await openMovements(tx, account, addDays(statement.periodEnd, windowDays))
  const candidates = lines.map(matchableLine)
  const pairs = autoMatch(candidates, open.matchables, windowDays)
  const byLine = new Map(candidates.map((line) => [line.id, line]))

  if (pairs.length) {
    await tx.reconciliationMatch.createMany({
      data: pairs.map((pair) => ({
        statementLineId: pair.lineId, financialTransactionId: pair.movementId, financialAccountId: account.id,
        amount: centsText(Math.abs(byLine.get(pair.lineId)!.cents)), method: 'AUTO' as const, matchedByUid: actorUid,
      })),
    })
    const claim = await tx.statementLine.updateMany({
      where: { id: { in: pairs.map((p) => p.lineId) }, isSplit: false, matchStatus: { in: OPEN_LINE } },
      data: { matchStatus: 'MATCHED', version: { increment: 1 } },
    })
    changed(claim.count, pairs.length)
    await syncVerification(tx, pairs.map((p) => p.movementId))
  }

  const matchedLines = new Set(pairs.map((p) => p.lineId))
  const used = new Set(pairs.map((p) => p.movementId))
  const rest = candidates.filter((line) => !matchedLines.has(line.id))
  const suggested = linesWithSuggestions(rest, open.matchables.filter((m) => !used.has(m.id)))
  for (const [matchStatus, ids] of [
    ['SUGGESTED', rest.filter((l) => suggested.has(l.id)).map((l) => l.id)],
    ['UNMATCHED', rest.filter((l) => !suggested.has(l.id)).map((l) => l.id)],
  ] as const) {
    if (ids.length) await tx.statementLine.updateMany({ where: { id: { in: ids }, matchStatus: { not: matchStatus } }, data: { matchStatus } })
  }
  return { matched: pairs.length, suggested: suggested.size }
}

const windowDaysNow = () => settingsService.get(SETTING_KEYS.RECONCILIATION_MATCH_DATE_WINDOW_DAYS)

// ─── PREVIEW AND IMPORT ──────────────────────────────────────────────────────

export interface UploadedStatement {
  originalname: string
  buffer: Buffer
}

export async function previewImport(financialAccountId: string, file: UploadedStatement) {
  await assertCashControlOn()
  const account = await loadAccount(prisma, financialAccountId)
  const format = statementFormatOf(file.originalname, file.buffer)
  const preview = previewStatement(await readStatementRows(file.buffer, format))
  return { ...preview, format, savedMapping: (account.statementMapping ?? null) as StatementColumnMapping | null }
}

const FILE_ALREADY = 'This file was already imported for this account.'

/** The same file, or days another statement already covers, would count money twice. */
async function assertNewStatement(db: Db, accountId: string, fileHash: string, start: string, end: string): Promise<void> {
  const same = await db.statementImport.findFirst({
    where: { financialAccountId: accountId, fileHash, status: 'IMPORTED' }, select: { id: true },
  })
  if (same) throw new FinancialError('DUPLICATE', 409, FILE_ALREADY, { importId: same.id })
  const overlap = await db.statementImport.findFirst({
    where: { financialAccountId: accountId, status: 'IMPORTED', periodStart: { lte: dayDate(end) }, periodEnd: { gte: dayDate(start) } },
    select: { id: true, periodStart: true, periodEnd: true },
  })
  if (overlap) {
    throw new FinancialError(
      'DUPLICATE', 409,
      `A statement for ${dayText(overlap.periodStart)} to ${dayText(overlap.periodEnd)} is already imported for this account. `
      + 'Remove it first, or import a period that does not overlap it.',
      { importId: overlap.id },
    )
  }
}

export interface ImportResult extends StatementImportView {
  skippedRows: number
  autoMatched: number
  warnings: string[]
}

export async function importStatement(
  input: StatementImportInput,
  file: UploadedStatement,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<ImportResult> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  if (input.periodEnd > schoolDayOf(now)) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'The period cannot end in the future.')
  }
  const account = await loadAccount(prisma, input.financialAccountId)
  const format = statementFormatOf(file.originalname, file.buffer)
  const parsed: ParsedStatement = parseStatement(
    await readStatementRows(file.buffer, format), input.mapping, { start: input.periodStart, end: input.periodEnd },
  )
  assertStatementAddsUp(parsed, input.openingBalance, input.closingBalance)
  const fileHash = createHash('sha256').update(file.buffer).digest('hex')

  const windowDays = await windowDaysNow()
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, STATEMENT_MIME[format])
  const discard = () => deleteFile(stored.fileId)
    .catch((err: unknown) => logger.warn({ event: 'statement.file.orphaned', fileId: stored.fileId, err: String(err) }))
  let used = false
  let result: { id: string; autoMatched: number; warnings: string[] }
  try {
    result = await runFinancialTransaction(
      { actorUid, idempotency: opts.idempotency, timeoutMs: IMPORT_TIMEOUT_MS },
      async (tx) => {
        await lockReconciliation(tx, account.id)
        const current = await loadAccount(tx, account.id)
        await assertNewStatement(tx, account.id, fileHash, input.periodStart, input.periodEnd)

        const warnings: string[] = []
        const before = await tx.statementImport.findFirst({
          where: { financialAccountId: account.id, status: 'IMPORTED', periodEnd: { lt: dayDate(input.periodStart) } },
          orderBy: { periodEnd: 'desc' },
          select: { periodEnd: true, closingBalance: true },
        })
        if (before) {
          if (cents(before.closingBalance) !== cents(input.openingBalance)) {
            warnings.push(
              `The opening balance is not the closing balance of the statement ending ${dayText(before.periodEnd)} `
              + `(${amountText(before.closingBalance)}).`,
            )
          }
          if (addDays(dayText(before.periodEnd), 1) < input.periodStart) {
            warnings.push(`No statement covers the days between ${dayText(before.periodEnd)} and ${input.periodStart}.`)
          }
        }

        const created = await tx.statementImport.create({
          data: {
            financialAccountId: account.id,
            periodStart: dayDate(input.periodStart),
            periodEnd: dayDate(input.periodEnd),
            openingBalance: amountText(input.openingBalance),
            closingBalance: amountText(input.closingBalance),
            sourceFileKey: stored.fileId,
            fileName: file.originalname.slice(0, 255),
            fileHash,
            format,
            lineCount: parsed.lines.length,
            importedByUid: actorUid,
            importedAt: now,
          },
        }).catch((err: unknown) => {
          if ((err as { code?: unknown } | null)?.code === 'P2002') throw new FinancialError('DUPLICATE', 409, FILE_ALREADY)
          throw err
        })
        await tx.statementLine.createMany({
          data: parsed.lines.map((line) => ({
            importId: created.id,
            financialAccountId: account.id,
            lineNumber: line.lineNumber,
            lineDate: dayDate(line.lineDate),
            description: line.description,
            reference: line.reference,
            referenceNormalized: line.referenceNormalized,
            debit: line.debit,
            credit: line.credit,
            runningBalance: line.runningBalance,
            lineHash: line.lineHash,
          })),
        })
        await tx.financialAccount.update({
          where: { id: account.id }, data: { statementMapping: input.mapping as Prisma.InputJsonValue },
        })
        const auto = await runAutoMatch(tx, current, { id: created.id, periodEnd: input.periodEnd }, actorUid, windowDays)
        await auditService.recordFinancial(tx, {
          action: 'finance.statement_imported', entityType: 'StatementImport', entityId: created.id, actorUid, actorRole,
          after: {
            financialAccountId: account.id, periodStart: input.periodStart, periodEnd: input.periodEnd,
            openingBalance: amountText(input.openingBalance), closingBalance: amountText(input.closingBalance),
            lineCount: parsed.lines.length, autoMatched: auto.matched, fileHash, fileName: file.originalname.slice(0, 255),
          },
        })
        used = true
        return { id: created.id, autoMatched: auto.matched, warnings }
      },
    )
  } catch (err) {
    // A refused import leaves no file behind. An unconfirmed one may have been saved, so its file is kept.
    if (!(err instanceof FinancialError && err.code === 'RETRYABLE')) await discard()
    throw err
  }
  // A repeat of an earlier request answered from what was stored then: this second copy of the file is not needed.
  if (!used) await discard()
  return { ...(await getImport(result.id)), skippedRows: parsed.skippedRows, autoMatched: result.autoMatched, warnings: result.warnings }
}

/** Take a statement out again, for instance when the wrong columns were chosen. Refused once money was booked from it. */
export async function removeImport(
  id: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<StatementImportView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  const found = await prisma.statementImport.findUnique({ where: { id }, select: { financialAccountId: true } })
  if (!found) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency, timeoutMs: IMPORT_TIMEOUT_MS }, async (tx) => {
    await lockReconciliation(tx, found.financialAccountId)
    const statement = await tx.statementImport.findUniqueOrThrow({ where: { id }, include: { lines: { select: { id: true } } } })
    if (statement.status !== 'IMPORTED') throw new FinancialError('STATE_CONFLICT', 409, 'This statement was already removed.')
    await assertStatementOpen(tx, id)
    const lineIds = statement.lines.map((l) => l.id)
    const booked = await tx.reconciliationAdjustment.count({ where: { statementLineId: { in: lineIds }, reversedAt: null } })
    if (booked > 0) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `${booked} ${booked === 1 ? 'entry was' : 'entries were'} booked from this statement. Undo ${booked === 1 ? 'it' : 'them'} first.`,
      )
    }
    const matches = await tx.reconciliationMatch.findMany({ where: { statementLineId: { in: lineIds } }, select: { financialTransactionId: true } })
    await tx.reconciliationMatch.deleteMany({ where: { statementLineId: { in: lineIds } } })
    await tx.statementLine.updateMany({ where: { id: { in: lineIds }, matchStatus: { in: ['MATCHED', 'SUGGESTED'] } }, data: { matchStatus: 'UNMATCHED' } })
    const claim = await tx.statementImport.updateMany({
      where: { id, status: 'IMPORTED' }, data: { status: 'REMOVED', removedByUid: actorUid, removedAt: now, removedReason: why },
    })
    changed(claim.count)
    await syncVerification(tx, matches.map((m) => m.financialTransactionId))
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_removed', entityType: 'StatementImport', entityId: id, actorUid, actorRole,
      before: { status: 'IMPORTED', matches: matches.length }, after: { status: 'REMOVED' }, reason: why,
    })
  })
  return getImport(id)
}

export async function rematchImport(
  id: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<{ matched: number; suggested: number }> {
  await assertCashControlOn()
  const found = await prisma.statementImport.findUnique({ where: { id }, select: { financialAccountId: true } })
  if (!found) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  const windowDays = await windowDaysNow()
  return runFinancialTransaction({ actorUid, idempotency: opts.idempotency, timeoutMs: IMPORT_TIMEOUT_MS }, async (tx) => {
    await lockReconciliation(tx, found.financialAccountId)
    const statement = await tx.statementImport.findUniqueOrThrow({ where: { id } })
    if (statement.status !== 'IMPORTED') throw new FinancialError('STATE_CONFLICT', 409, 'This statement was removed.')
    await assertStatementOpen(tx, id)
    const account = await loadAccount(tx, statement.financialAccountId)
    const auto = await runAutoMatch(tx, account, { id, periodEnd: dayText(statement.periodEnd) }, actorUid, windowDays)
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_rematched', entityType: 'StatementImport', entityId: id, actorUid, actorRole, after: auto,
    })
    return auto
  })
}

// ─── ONE LINE ────────────────────────────────────────────────────────────────

type LineRow = Prisma.StatementLineGetPayload<{ include: { import: true } }>

/** Lock the account, then read the line as it is now. Only a leaf line of a live statement can be worked on. */
async function lockLine(tx: FinancialTx, lineId: string): Promise<LineRow> {
  const found = await tx.statementLine.findUnique({ where: { id: lineId }, select: { financialAccountId: true } })
  if (!found) throw new FinancialError('NOT_FOUND', 404, 'That statement line does not exist.')
  await lockReconciliation(tx, found.financialAccountId)
  const line = await tx.statementLine.findUniqueOrThrow({ where: { id: lineId }, include: { import: true } })
  if (line.import.status !== 'IMPORTED') throw new FinancialError('STATE_CONFLICT', 409, 'This statement was removed.')
  await assertStatementOpen(tx, line.importId)
  if (line.isSplit) throw new FinancialError('STATE_CONFLICT', 409, 'This line was divided. Work on its parts.')
  return line
}

const STATE_WORDS: Record<StatementLineStatus, string> = {
  UNMATCHED: 'not matched', SUGGESTED: 'not matched', MATCHED: 'matched', EXCLUDED: 'excluded', ADJUSTED: 'booked',
}

function assertLineState(line: LineRow, allowed: readonly StatementLineStatus[], doing: string): void {
  if (!allowed.includes(line.matchStatus)) {
    throw new FinancialError('STATE_CONFLICT', 409, `This line is ${STATE_WORDS[line.matchStatus]}, so it cannot be ${doing}.`)
  }
}

async function claimLine(tx: FinancialTx, line: LineRow, data: Prisma.StatementLineUncheckedUpdateManyInput): Promise<void> {
  const claim = await tx.statementLine.updateMany({
    where: { id: line.id, version: line.version, matchStatus: line.matchStatus, isSplit: false },
    data: { ...data, version: { increment: 1 } },
  })
  changed(claim.count)
}

export async function matchLine(
  lineId: string,
  input: MatchStatementLineInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  const ids = input.items.map((item) => item.transactionId)
  if (new Set(ids).size !== ids.length) throw new FinancialError('VALIDATION_ERROR', 422, 'Each movement can be chosen once.')
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, OPEN_LINE, 'matched')
    const account = await loadAccount(tx, line.financialAccountId)
    const movements = new Map((await loadMovements(tx, account, { ids })).map((m) => [m.id, m]))
    const lineCents = signedCents(line)
    let total = 0
    for (const item of input.items) {
      const movement = movements.get(item.transactionId)
      if (!movement) throw new FinancialError('NOT_FOUND', 404, `A chosen movement did not go through ${account.displayName}.`)
      if (Math.sign(movement.net) !== Math.sign(lineCents)) {
        throw new FinancialError(
          'VALIDATION_ERROR', 422,
          `${movement.transactionNumber} is money ${movement.net > 0 ? 'in' : 'out'}, and this line is money ${lineCents > 0 ? 'in' : 'out'}.`,
        )
      }
      const amount = cents(item.amount)
      if (amount <= 0) throw new FinancialError('VALIDATION_ERROR', 422, 'Each amount must be more than zero.')
      if (amount > Math.abs(remainingOf(movement))) {
        throw new FinancialError(
          'OVER_LIMIT', 422,
          `Only ${centsText(Math.abs(remainingOf(movement)))} of ${movement.transactionNumber} is still unmatched.`,
        )
      }
      total += amount
    }
    if (total !== Math.abs(lineCents)) {
      throw new FinancialError(
        'UNBALANCED', 422,
        `The chosen amounts add up to ${centsText(total)}, and this line is ${centsText(Math.abs(lineCents))}. `
        + 'Make them equal, or divide the line first.',
      )
    }
    await claimLine(tx, line, { matchStatus: 'MATCHED' })
    await tx.reconciliationMatch.createMany({
      data: input.items.map((item) => ({
        statementLineId: line.id, financialTransactionId: item.transactionId, financialAccountId: line.financialAccountId,
        amount: amountText(item.amount), method: 'MANUAL' as const, matchedByUid: actorUid,
      })),
    })
    await syncVerification(tx, ids)
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_line_matched', entityType: 'StatementLine', entityId: line.id, actorUid, actorRole,
      before: { matchStatus: line.matchStatus },
      after: { matchStatus: 'MATCHED', items: input.items.map((i) => ({ transactionId: i.transactionId, amount: amountText(i.amount) })) },
    })
  })
  return getLine(lineId)
}

export async function unmatchLine(
  lineId: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, ['MATCHED'], 'unmatched')
    const matches = await tx.reconciliationMatch.findMany({ where: { statementLineId: line.id } })
    await claimLine(tx, line, { matchStatus: 'UNMATCHED' })
    await tx.reconciliationMatch.deleteMany({ where: { statementLineId: line.id } })
    await syncVerification(tx, matches.map((m) => m.financialTransactionId))
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_line_unmatched', entityType: 'StatementLine', entityId: line.id, actorUid, actorRole,
      before: {
        matchStatus: 'MATCHED',
        items: matches.map((m) => ({ transactionId: m.financialTransactionId, amount: amountText(m.amount), method: m.method })),
      },
      after: { matchStatus: 'UNMATCHED' },
    })
  })
  return getLine(lineId)
}

export async function splitLine(
  lineId: string,
  input: SplitStatementLineInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<StatementLineView[]> {
  await assertCashControlOn()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, OPEN_LINE, 'divided')
    const whole = Math.abs(signedCents(line))
    const parts = input.parts.map((part) => cents(part.amount))
    if (parts.some((part) => part <= 0)) throw new FinancialError('VALIDATION_ERROR', 422, 'Each part must be more than zero.')
    const total = parts.reduce((sum, part) => sum + part, 0)
    if (total !== whole) {
      throw new FinancialError('UNBALANCED', 422, `The parts add up to ${centsText(total)}, and the line is ${centsText(whole)}.`)
    }
    await claimLine(tx, line, { isSplit: true, matchStatus: 'UNMATCHED' })
    const moneyIn = signedCents(line) > 0
    await tx.statementLine.createMany({
      data: input.parts.map((part, index) => ({
        importId: line.importId,
        financialAccountId: line.financialAccountId,
        lineNumber: line.lineNumber,
        parentLineId: line.id,
        lineDate: line.lineDate,
        description: `${line.description} (part ${index + 1}${part.note ? `: ${part.note}` : ''})`.trim().slice(0, 500),
        reference: line.reference,
        referenceNormalized: line.referenceNormalized,
        debit: moneyIn ? '0.00' : amountText(part.amount),
        credit: moneyIn ? amountText(part.amount) : '0.00',
        lineHash: createHash('sha256').update(`${line.lineHash}|part|${index}`).digest('hex'),
      })),
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_line_divided', entityType: 'StatementLine', entityId: line.id, actorUid, actorRole,
      after: { parts: input.parts.map((p) => ({ amount: amountText(p.amount), note: p.note ?? null })) },
    })
  })
  const parts = await prisma.statementLine.findMany({ where: { parentLineId: lineId }, select: { id: true }, orderBy: { id: 'asc' } })
  return Promise.all(parts.map((p) => getLine(p.id)))
}

export async function excludeLine(
  lineId: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, OPEN_LINE, 'excluded')
    await claimLine(tx, line, { matchStatus: 'EXCLUDED', excludeReason: why, excludedByUid: actorUid, excludedAt: now })
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_line_excluded', entityType: 'StatementLine', entityId: line.id, actorUid, actorRole,
      before: { matchStatus: line.matchStatus }, after: { matchStatus: 'EXCLUDED' }, reason: why,
    })
  })
  return getLine(lineId)
}

export async function restoreLine(
  lineId: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, ['EXCLUDED'], 'brought back')
    await claimLine(tx, line, { matchStatus: 'UNMATCHED', excludeReason: null, excludedByUid: null, excludedAt: null })
    await auditService.recordFinancial(tx, {
      action: 'finance.statement_line_restored', entityType: 'StatementLine', entityId: line.id, actorUid, actorRole,
      before: { matchStatus: 'EXCLUDED', reason: line.excludeReason }, after: { matchStatus: 'UNMATCHED' },
    })
  })
  return getLine(lineId)
}

// ─── ADJUSTMENTS (PR-27, PR-30) ──────────────────────────────────────────────

/** Book what only the statement knows about, and tie the line to that entry. */
export async function adjustLine(
  lineId: string,
  input: AdjustStatementLineInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = input.reason.trim()
  const kind: ReconciliationAdjustmentKind = input.kind
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, OPEN_LINE, 'booked')
    const lineCents = signedCents(line)
    if (kind === 'BANK_CHARGE' && lineCents > 0) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'A bank charge is money out. This line is money in.')
    }
    if (kind === 'UNIDENTIFIED_RECEIPT' && lineCents < 0) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'An unidentified receipt is money in. This line is money out.')
    }
    const account = await loadAccount(tx, line.financialAccountId)
    if (!account.ledgerAccount) throw new FinancialError('NOT_CONFIGURED', 422, 'This account has no ledger account.')
    const resolver = createMappingResolver(tx)
    const otherCode = await resolver.code(kind === 'BANK_CHARGE' ? 'EXPENSE.BANK_CHARGES' : 'LIAB.SUSPENSE')

    const amount = centsText(Math.abs(lineCents))
    const lineDay = dayText(line.lineDate)
    const occurredAt = paidAtInstant(lineDay, now)
    const adjustmentId = randomUUID()
    const what = kind === 'BANK_CHARGE' ? 'Bank charge' : 'Unidentified receipt'
    const description = `${what} on ${account.displayName}, ${lineDay}: ${line.description}`.slice(0, 300)
    const bank = { accountCode: account.ledgerAccount.code, financialAccountId: account.id, memo: description }
    const other = { accountCode: otherCode, memo: description }
    const value = Number(amount)
    const posted = await register.recordAndPost(
      tx,
      {
        type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'RECONCILIATION', sourceId: adjustmentId, eventKey: 'BOOK',
        direction: kind === 'BANK_CHARGE' ? 'OUT' : 'IN', amount, occurredAt, actorUid, actorRole,
        financialAccountId: account.id, idempotency: opts.idempotency,
      },
      {
        reference: line.reference ?? `STMT-${lineDay}`,
        description,
        lines: kind === 'BANK_CHARGE'
          ? [{ ...other, debit: value }, { ...bank, credit: value }]
          : [{ ...bank, debit: value }, { ...other, credit: value }],
      },
    )
    await claimLine(tx, line, { matchStatus: 'ADJUSTED' })
    await tx.reconciliationAdjustment.create({
      data: {
        id: adjustmentId, kind, financialAccountId: account.id, statementLineId: line.id, amount,
        adjustmentDate: dayDate(lineDay), reason: why, financialTransactionId: posted.transactionId, createdByUid: actorUid, createdAt: now,
      },
    })
    await tx.reconciliationMatch.create({
      data: {
        statementLineId: line.id, financialTransactionId: posted.transactionId, financialAccountId: account.id,
        amount, method: 'MANUAL', matchedByUid: actorUid,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.reconciliation_adjustment_booked', entityType: 'ReconciliationAdjustment', entityId: adjustmentId,
      actorUid, actorRole, financialTransactionId: posted.transactionId,
      after: { kind, amount, statementLineId: line.id, adjustmentDate: lineDay }, reason: why,
    })
  })
  return getLine(lineId)
}

/** Undo a booking: the entry is reversed and the line is open again, for instance to match the receipt once recorded. */
export async function reverseAdjustment(
  lineId: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<StatementLineView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const line = await lockLine(tx, lineId)
    assertLineState(line, ['ADJUSTED'], 'undone')
    const adjustment = await tx.reconciliationAdjustment.findFirst({ where: { statementLineId: line.id, reversedAt: null } })
    if (!adjustment) throw new FinancialError('STATE_CONFLICT', 409, 'This booking was already undone.')
    const original = await tx.financialTransaction.findUniqueOrThrow({
      where: { id: adjustment.financialTransactionId }, select: { journalEntryId: true, direction: true },
    })
    if (!original.journalEntryId) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This booking has not reached the ledger yet. Try again once it is posted.')
    }
    const reversal = await register.reverseAndPost(tx, {
      originalTransactionId: adjustment.financialTransactionId,
      journalEntryId: original.journalEntryId,
      reason: why,
      event: {
        type: 'RECONCILIATION_ADJUSTMENT', sourceType: 'RECONCILIATION', sourceId: adjustment.id, eventKey: 'REVERSAL',
        direction: original.direction === 'OUT' ? 'IN' : 'OUT', amount: adjustment.amount, occurredAt: now, actorUid, actorRole,
        financialAccountId: adjustment.financialAccountId,
      },
    })
    await claimLine(tx, line, { matchStatus: 'UNMATCHED' })
    await tx.reconciliationMatch.deleteMany({ where: { statementLineId: line.id } })
    const claim = await tx.reconciliationAdjustment.updateMany({
      where: { id: adjustment.id, reversedAt: null },
      data: { reversedAt: now, reversedByUid: actorUid, reversalReason: why, reversalTransactionId: reversal.transactionId },
    })
    changed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.reconciliation_adjustment_reversed', entityType: 'ReconciliationAdjustment', entityId: adjustment.id,
      actorUid, actorRole, financialTransactionId: reversal.transactionId,
      before: { kind: adjustment.kind, amount: amountText(adjustment.amount) }, after: { reversed: true }, reason: why,
    })
  })
  return getLine(lineId)
}

// ─── READ ────────────────────────────────────────────────────────────────────

export interface LineCounts {
  UNMATCHED: number
  SUGGESTED: number
  MATCHED: number
  EXCLUDED: number
  ADJUSTED: number
}

export interface StatementImportView {
  id: string
  financialAccountId: string
  accountName: string
  periodStart: string
  periodEnd: string
  openingBalance: string
  closingBalance: string
  fileName: string
  lineCount: number
  status: 'IMPORTED' | 'REMOVED'
  importedByName: string | null
  importedAt: Date
  removedReason: string | null
  counts: LineCounts
}

type ImportRow = Prisma.StatementImportGetPayload<{ include: { financialAccount: { select: { displayName: true } } } }>

async function importViews(rows: ImportRow[]): Promise<StatementImportView[]> {
  if (rows.length === 0) return []
  const [names, groups] = await Promise.all([
    lookupNames(rows.map((r) => r.importedByUid)),
    prisma.statementLine.groupBy({
      by: ['importId', 'matchStatus'], where: { importId: { in: rows.map((r) => r.id) }, isSplit: false }, _count: { _all: true },
    }),
  ])
  return rows.map((r) => {
    const counts: LineCounts = { UNMATCHED: 0, SUGGESTED: 0, MATCHED: 0, EXCLUDED: 0, ADJUSTED: 0 }
    for (const group of groups) if (group.importId === r.id) counts[group.matchStatus] = group._count._all
    return {
      id: r.id,
      financialAccountId: r.financialAccountId,
      accountName: r.financialAccount.displayName,
      periodStart: dayText(r.periodStart),
      periodEnd: dayText(r.periodEnd),
      openingBalance: amountText(r.openingBalance),
      closingBalance: amountText(r.closingBalance),
      fileName: r.fileName,
      lineCount: r.lineCount,
      status: r.status,
      importedByName: names.get(r.importedByUid) || null,
      importedAt: r.importedAt,
      removedReason: r.removedReason,
      counts,
    }
  })
}

const IMPORT_INCLUDE = { financialAccount: { select: { displayName: true } } } satisfies Prisma.StatementImportInclude

export async function getImport(id: string): Promise<StatementImportView> {
  const row = await prisma.statementImport.findUnique({ where: { id }, include: IMPORT_INCLUDE })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  return (await importViews([row]))[0]!
}

export async function listImports(query: { accountId?: string; page: number; pageSize: number }) {
  const where: Prisma.StatementImportWhereInput = {
    status: 'IMPORTED', ...(query.accountId ? { financialAccountId: query.accountId } : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.statementImport.findMany({
      where, include: IMPORT_INCLUDE, orderBy: [{ periodEnd: 'desc' }, { importedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.statementImport.count({ where }),
  ])
  return { rows: await importViews(rows), total, page: query.page, pageSize: query.pageSize }
}

/** The bank and mobile money accounts a statement can be imported for. */
export async function statementAccounts() {
  const rows = await prisma.financialAccount.findMany({
    where: { category: { in: [...STATEMENT_ACCOUNT_CATEGORIES] }, status: { in: ['ACTIVE', 'INACTIVE'] } },
    select: { id: true, displayName: true, category: true, accountNumberLast4: true },
    orderBy: { accountCode: 'asc' },
  })
  return rows.map((a) => ({
    id: a.id, displayName: a.displayName, category: a.category,
    accountNumberMasked: a.accountNumberLast4 ? `****${a.accountNumberLast4}` : null,
  }))
}

export interface StatementLineView {
  id: string
  lineNumber: number
  lineDate: string
  description: string
  reference: string | null
  debit: string
  credit: string
  runningBalance: string | null
  matchStatus: StatementLineStatus
  isPart: boolean
  excludeReason: string | null
  matches: Array<{ transactionId: string; amount: string; method: 'AUTO' | 'MANUAL'; movement: MovementView | null }>
  booked: { kind: 'BANK_CHARGE' | 'UNIDENTIFIED_RECEIPT' | 'DIFFERENCE'; reason: string } | null
}

type LineWithMatches = Prisma.StatementLineGetPayload<{ include: { matches: true } }>

async function lineViews(accountId: string, lines: LineWithMatches[]): Promise<StatementLineView[]> {
  if (lines.length === 0) return []
  const account = await prisma.financialAccount.findUniqueOrThrow({ where: { id: accountId }, select: { id: true, ledgerAccountId: true } })
  const movements = await loadMovements(prisma, account, { ids: lines.flatMap((l) => l.matches.map((m) => m.financialTransactionId)) })
  const [details, booked] = await Promise.all([
    describeMovements(prisma, movements, accountId),
    prisma.reconciliationAdjustment.findMany({
      where: { statementLineId: { in: lines.map((l) => l.id) }, reversedAt: null },
      select: { statementLineId: true, kind: true, reason: true },
    }),
  ])
  const byId = new Map(movements.map((m) => [m.id, m]))
  return lines.map((line) => {
    const adjustment = booked.find((a) => a.statementLineId === line.id)
    return {
      id: line.id,
      lineNumber: line.lineNumber,
      lineDate: dayText(line.lineDate),
      description: line.description,
      reference: line.reference,
      debit: amountText(line.debit),
      credit: amountText(line.credit),
      runningBalance: line.runningBalance === null ? null : amountText(line.runningBalance),
      matchStatus: line.matchStatus,
      isPart: line.parentLineId !== null,
      excludeReason: line.excludeReason,
      matches: line.matches.map((match) => {
        const movement = byId.get(match.financialTransactionId)
        return {
          transactionId: match.financialTransactionId,
          amount: amountText(match.amount),
          method: match.method,
          movement: movement ? movementView(movement, details.get(movement.id)) : null,
        }
      }),
      booked: adjustment ? { kind: adjustment.kind, reason: adjustment.reason } : null,
    }
  })
}

export async function getLine(id: string): Promise<StatementLineView> {
  const line = await prisma.statementLine.findUnique({ where: { id }, include: { matches: true } })
  if (!line) throw new FinancialError('NOT_FOUND', 404, 'That statement line does not exist.')
  return (await lineViews(line.financialAccountId, [line]))[0]!
}

export async function listLines(importId: string, query: { status?: StatementLineStatus; page: number; pageSize: number }) {
  const statement = await prisma.statementImport.findUnique({ where: { id: importId }, select: { financialAccountId: true } })
  if (!statement) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  const where: Prisma.StatementLineWhereInput = { importId, isSplit: false, ...(query.status ? { matchStatus: query.status } : {}) }
  const [lines, total] = await Promise.all([
    prisma.statementLine.findMany({
      where, include: { matches: true }, orderBy: [{ lineDate: 'asc' }, { lineNumber: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.statementLine.count({ where }),
  ])
  return { rows: await lineViews(statement.financialAccountId, lines), total, page: query.page, pageSize: query.pageSize }
}

export interface SuggestionView extends MovementView {
  reason: SuggestionReason
}

export async function lineSuggestions(lineId: string): Promise<SuggestionView[]> {
  const line = await prisma.statementLine.findUnique({ where: { id: lineId } })
  if (!line) throw new FinancialError('NOT_FOUND', 404, 'That statement line does not exist.')
  if (line.isSplit || !OPEN_LINE.includes(line.matchStatus)) return []
  const account = await loadAccount(prisma, line.financialAccountId)
  const [open, windowDays] = await Promise.all([openMovements(prisma, account), windowDaysNow()])
  const byId = new Map(open.movements.map((m) => [m.id, m]))
  return suggestionsFor(matchableLine(line), open.matchables, windowDays).map((s) => ({
    ...movementView(byId.get(s.movementId)!, open.details.get(s.movementId)),
    reason: s.reason,
  }))
}

/** Recorded movements that no statement accounts for yet, newest first: what manual matching chooses from. */
export async function unmatchedMovements(
  accountId: string,
  query: { search?: string; direction?: 'IN' | 'OUT'; page: number; pageSize: number },
) {
  const account = await loadAccount(prisma, accountId)
  const open = await openMovements(prisma, account)
  const needle = query.search?.toLowerCase() ?? ''
  const rows = open.movements
    .map((m) => movementView(m, open.details.get(m.id)))
    .filter((v) => !query.direction || v.direction === query.direction)
    .filter((v) => !needle
      || [v.transactionNumber, v.label, v.who ?? '', v.amount, v.remaining, ...v.references].some((text) => text.toLowerCase().includes(needle)))
    .reverse()
  const from = (query.page - 1) * query.pageSize
  return { rows: rows.slice(from, from + query.pageSize), total: rows.length, page: query.page, pageSize: query.pageSize }
}

/** The items a reconciliation report lists: money the bank does not show yet, and the lines set aside or booked. */
export async function reconcilingItems(importId: string): Promise<{
  outstanding: MovementView[]
  excluded: StatementLineView[]
  booked: StatementLineView[]
}> {
  const statement = await prisma.statementImport.findUnique({ where: { id: importId } })
  if (!statement) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  const account = await loadAccount(prisma, statement.financialAccountId)
  const asAt = dayText(statement.periodEnd)
  const open = (await loadMovements(prisma, account, { through: asAt, matchedThrough: asAt }))
    .filter((m) => !m.carried && remainingOf(m) !== 0)
  const [details, lines] = await Promise.all([
    describeMovements(prisma, open, account.id),
    prisma.statementLine.findMany({
      where: { importId, isSplit: false, matchStatus: { in: ['EXCLUDED', 'ADJUSTED'] } }, include: { matches: true },
      orderBy: [{ lineDate: 'asc' }, { lineNumber: 'asc' }], take: 500,
    }),
  ])
  const views = await lineViews(account.id, lines)
  return {
    outstanding: open.map((m) => movementView(m, details.get(m.id))),
    excluded: views.filter((l) => l.matchStatus === 'EXCLUDED'),
    booked: views.filter((l) => l.matchStatus === 'ADJUSTED'),
  }
}

export interface ReconciliationSummary {
  asAt: string
  statementBalance: string
  /** Recorded money in and out up to that day that the bank does not show yet. */
  depositsNotOnStatement: string
  paymentsNotOnStatement: string
  bookBalance: string
  /** On the statement and not in the books. */
  unrecordedIn: string
  unrecordedOut: string
  excludedNet: string
  /** On the statement by that day and recorded in the books after it. */
  recordedLaterNet: string
  /** Zero when the two sides explain each other. */
  difference: string
}

/**
 * The two sides of a reconciliation at the end of a statement:
 *   statement balance + deposits not yet on it − payments not yet on it
 * must equal
 *   book balance + lines not yet recorded + excluded lines + lines recorded after the day.
 */
export async function reconciliationSummary(importId: string, db: Db = prisma): Promise<ReconciliationSummary> {
  const statement = await db.statementImport.findUnique({ where: { id: importId } })
  if (!statement) throw new FinancialError('NOT_FOUND', 404, 'That statement does not exist.')
  const account = await db.financialAccount.findUniqueOrThrow({
    where: { id: statement.financialAccountId }, select: { id: true, ledgerAccountId: true },
  })
  const asAt = dayText(statement.periodEnd)
  const [book, movements, lines, later] = await Promise.all([
    db.$queryRaw<Array<{ balance: Prisma.Decimal }>>`
      SELECT COALESCE(SUM(jl."debit" - jl."credit"), 0) AS "balance"
      FROM "journal_lines" jl JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
      WHERE jl."accountId" = ${account.ledgerAccountId} AND je."status" IN ('POSTED', 'REVERSED')
        AND je."entryDate" < ${endOfSchoolDay(asAt)}`,
    loadMovements(db, account, { through: asAt, matchedThrough: asAt }),
    db.statementLine.findMany({
      where: {
        financialAccountId: account.id, isSplit: false, matchStatus: { in: ['UNMATCHED', 'SUGGESTED', 'EXCLUDED'] },
        lineDate: { lte: statement.periodEnd }, import: { status: 'IMPORTED' },
      },
      select: { debit: true, credit: true, matchStatus: true },
    }),
    db.$queryRaw<Array<{ net: Prisma.Decimal }>>`
      SELECT COALESCE(SUM(CASE WHEN sl."credit" > 0 THEN rm."amount" ELSE -rm."amount" END), 0) AS "net"
      FROM "reconciliation_matches" rm
      JOIN "statement_lines" sl ON sl."id" = rm."statementLineId"
      JOIN "financial_transactions" ft ON ft."id" = rm."financialTransactionId"
      WHERE rm."financialAccountId" = ${account.id} AND sl."lineDate" <= ${statement.periodEnd}
        AND ft."occurredAt" >= ${endOfSchoolDay(asAt)}`,
  ])

  let outIn = 0
  let outOut = 0
  for (const movement of movements) {
    if (movement.carried) continue
    const remaining = remainingOf(movement)
    if (remaining > 0) outIn += remaining
    else outOut -= remaining
  }
  let unrecordedIn = 0
  let unrecordedOut = 0
  let excluded = 0
  for (const line of lines) {
    if (line.matchStatus === 'EXCLUDED') excluded += signedCents(line)
    else {
      unrecordedIn += cents(line.credit)
      unrecordedOut += cents(line.debit)
    }
  }
  const bookCents = cents(book[0]?.balance ?? 0)
  const laterCents = cents(later[0]?.net ?? 0)
  const statementCents = cents(statement.closingBalance)
  const difference = statementCents + outIn - outOut - (bookCents + unrecordedIn - unrecordedOut + excluded + laterCents)
  return {
    asAt,
    statementBalance: centsText(statementCents),
    depositsNotOnStatement: centsText(outIn),
    paymentsNotOnStatement: centsText(outOut),
    bookBalance: centsText(bookCents),
    unrecordedIn: centsText(unrecordedIn),
    unrecordedOut: centsText(unrecordedOut),
    excludedNet: centsText(excluded),
    recordedLaterNet: centsText(laterCents),
    difference: centsText(difference),
  }
}
