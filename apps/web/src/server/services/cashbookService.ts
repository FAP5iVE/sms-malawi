/**
 * apps/web/src/server/services/cashbookService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-04 (Part 4 §11.5; Part 5 §4.12; A2-MC-02).
 * [PURPOSE]: The cashbook of one payment account: every posted line on its ledger account, oldest first, with the balance
 *   after each line. The balance is worked out from the ledger itself, so it includes the opening balance, reversals and
 *   anything posted by hand, and the last line always agrees with the account's ledger balance. Read only.
 *   Days are school days (Malawi, UTC+2 all year).
 */
import 'server-only'
import { Prisma, type FinancialAccountCategory, type FinancialAccountStatus } from '@prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { maskAccountNumber } from '@/server/lib/fieldCrypto'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertCashControlOn } from '@/server/services/accountTransferService'
import { schoolDayOf } from '@shared/utils/assignment'
import type { CashbookQuery } from '@shared/schemas/finance'

type Db = FinancialTx | typeof prisma

/** More than this is not a file anyone opens; the person is asked for a shorter period. */
export const CASHBOOK_EXPORT_MAX_ROWS = 10_000

const DAY_MS = 86_400_000
export const startOfSchoolDay = (day: string): Date => new Date(Date.parse(`${day}T00:00:00+02:00`))
export const endOfSchoolDay = (day: string): Date => new Date(startOfSchoolDay(day).getTime() + DAY_MS)
const amount = (value: Prisma.Decimal | string | number | null): string => money(value ?? 0).toFixed(2)

/** What a ledger account holds at the end of a school day: debits less credits of everything posted up to then. */
export async function ledgerBalanceAt(db: Db, ledgerAccountId: string, day: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ balance: Prisma.Decimal | null }>>`
    SELECT SUM(jl."debit" - jl."credit") AS "balance"
    FROM "journal_lines" jl
    JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
    WHERE jl."accountId" = ${ledgerAccountId}
      AND je."status" IN ('POSTED', 'REVERSED')
      AND je."entryDate" < ${endOfSchoolDay(day)}`
  return amount(rows[0]?.balance ?? 0)
}

export interface CashbookAccount {
  id: string
  displayName: string
  category: FinancialAccountCategory
  status: FinancialAccountStatus
  accountNumberMasked: string | null
}

const ACCOUNT_FIELDS = {
  id: true, displayName: true, category: true, status: true, accountNumberLast4: true, ledgerAccountId: true,
} satisfies Prisma.FinancialAccountSelect

const accountView = (row: Prisma.FinancialAccountGetPayload<{ select: typeof ACCOUNT_FIELDS }>): CashbookAccount => ({
  id: row.id, displayName: row.displayName, category: row.category, status: row.status,
  accountNumberMasked: maskAccountNumber(row.accountNumberLast4),
})

/** Every payment account that has been in use. An archived one keeps its cashbook; a draft never had one. */
export async function cashbookAccounts(): Promise<CashbookAccount[]> {
  const rows = await prisma.financialAccount.findMany({
    where: { status: { in: ['ACTIVE', 'INACTIVE', 'ARCHIVED'] } }, select: ACCOUNT_FIELDS, orderBy: { displayName: 'asc' },
  })
  return rows.map(accountView)
}

export interface CashbookRow {
  id: string
  date: string
  entryNumber: string
  transactionNumber: string | null
  reference: string
  description: string
  moneyIn: string
  moneyOut: string
  /** What the account held after this line. */
  balance: string
  /** This line's entry was reversed later. */
  reversed: boolean
  /** This line's entry reverses an earlier one. */
  reversal: boolean
}

export interface CashbookPage {
  account: CashbookAccount
  from: string
  to: string
  openingBalance: string
  moneyIn: string
  moneyOut: string
  closingBalance: string
  rows: CashbookRow[]
  total: number
  page: number
  pageSize: number
}

interface LineRow {
  id: string
  entryDate: Date
  entryNumber: string
  transactionNumber: string | null
  reference: string
  description: string
  debit: Prisma.Decimal
  credit: Prisma.Decimal
  balance: Prisma.Decimal
  status: string
  reversalOfId: string | null
}

async function findAccount(accountId: string) {
  const account = await prisma.financialAccount.findUnique({ where: { id: accountId }, select: ACCOUNT_FIELDS })
  if (!account || account.status === 'DRAFT') throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  return account
}

async function totalsFor(ledgerAccountId: string, from: string, to: string) {
  const start = startOfSchoolDay(from)
  const rows = await prisma.$queryRaw<Array<{ opening: Prisma.Decimal | null; in: Prisma.Decimal | null; out: Prisma.Decimal | null; lines: bigint | number }>>`
    SELECT SUM(jl."debit" - jl."credit") FILTER (WHERE je."entryDate" < ${start}) AS "opening",
           SUM(jl."debit") FILTER (WHERE je."entryDate" >= ${start}) AS "in",
           SUM(jl."credit") FILTER (WHERE je."entryDate" >= ${start}) AS "out",
           COUNT(*) FILTER (WHERE je."entryDate" >= ${start}) AS "lines"
    FROM "journal_lines" jl
    JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
    WHERE jl."accountId" = ${ledgerAccountId}
      AND je."status" IN ('POSTED', 'REVERSED')
      AND je."entryDate" < ${endOfSchoolDay(to)}`
  const row = rows[0]
  const opening = money(row?.opening ?? 0)
  const moneyIn = money(row?.in ?? 0)
  const moneyOut = money(row?.out ?? 0)
  return {
    openingBalance: amount(opening.toFixed(2)),
    moneyIn: amount(moneyIn.toFixed(2)),
    moneyOut: amount(moneyOut.toFixed(2)),
    closingBalance: amount(opening.plus(moneyIn).minus(moneyOut).toFixed(2)),
    total: Number(row?.lines ?? 0),
  }
}

async function linesFor(ledgerAccountId: string, from: string, to: string, limit: number, offset: number): Promise<CashbookRow[]> {
  // The running balance is summed over everything up to the last day first; the period and the page are cut afterwards.
  const rows = await prisma.$queryRaw<LineRow[]>`
    WITH "lines" AS (
      SELECT jl."id", je."entryDate", je."createdAt" AS "entryCreatedAt", je."id" AS "entryId", jl."lineNumber",
             je."entryNumber", ft."transactionNumber", je."reference",
             COALESCE(NULLIF(jl."memo", ''), NULLIF(jl."description", ''), je."description") AS "description",
             jl."debit", jl."credit", je."status"::text AS "status", je."reversalOfId",
             SUM(jl."debit" - jl."credit") OVER (
               ORDER BY je."entryDate", je."createdAt", je."id", jl."lineNumber", jl."id" ROWS UNBOUNDED PRECEDING
             ) AS "balance"
      FROM "journal_lines" jl
      JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
      LEFT JOIN "financial_transactions" ft ON ft."journalEntryId" = je."id"
      WHERE jl."accountId" = ${ledgerAccountId}
        AND je."status" IN ('POSTED', 'REVERSED')
        AND je."entryDate" < ${endOfSchoolDay(to)}
    )
    SELECT "id", "entryDate", "entryNumber", "transactionNumber", "reference", "description", "debit", "credit", "balance", "status", "reversalOfId"
    FROM "lines"
    WHERE "entryDate" >= ${startOfSchoolDay(from)}
    ORDER BY "entryDate", "entryCreatedAt", "entryId", "lineNumber", "id"
    LIMIT ${limit} OFFSET ${offset}`
  return rows.map((row) => ({
    id: row.id,
    date: schoolDayOf(row.entryDate),
    entryNumber: row.entryNumber,
    transactionNumber: row.transactionNumber,
    reference: row.reference,
    description: row.description,
    moneyIn: amount(row.debit),
    moneyOut: amount(row.credit),
    balance: amount(row.balance),
    reversed: row.status === 'REVERSED',
    reversal: row.reversalOfId !== null,
  }))
}

export async function cashbook(accountId: string, query: CashbookQuery): Promise<CashbookPage> {
  await assertCashControlOn()
  const account = await findAccount(accountId)
  const [totals, rows] = await Promise.all([
    totalsFor(account.ledgerAccountId, query.from, query.to),
    linesFor(account.ledgerAccountId, query.from, query.to, query.pageSize, (query.page - 1) * query.pageSize),
  ])
  return { account: accountView(account), from: query.from, to: query.to, ...totals, rows, page: query.page, pageSize: query.pageSize }
}

/** Every line of the period, for the download. */
export async function cashbookExport(accountId: string, period: { from: string; to: string }): Promise<Omit<CashbookPage, 'page' | 'pageSize'>> {
  await assertCashControlOn()
  const account = await findAccount(accountId)
  const totals = await totalsFor(account.ledgerAccountId, period.from, period.to)
  if (totals.total > CASHBOOK_EXPORT_MAX_ROWS) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      `This period has ${totals.total.toLocaleString('en-GB')} lines, and a download holds up to ${CASHBOOK_EXPORT_MAX_ROWS.toLocaleString('en-GB')}. Choose a shorter period.`,
    )
  }
  const rows = await linesFor(account.ledgerAccountId, period.from, period.to, CASHBOOK_EXPORT_MAX_ROWS, 0)
  return { account: accountView(account), from: period.from, to: period.to, ...totals, rows }
}
