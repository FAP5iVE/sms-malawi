/**
 * apps/web/src/server/services/ledgerStatementService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; Part 5 §4.13; INV-27, INV-28; replaces the per-account line
 *   loading in accountingService.getTrialBalance / getIncomeStatement for the new screens).
 * [PURPOSE]: The trial balance, income statement and balance sheet, read from posted journal lines in ONE set-based
 *   query each (no account is loaded line by line). Posted and reversed entries count; drafts never do. Days are school
 *   days (Malawi, UTC+2 all year), so a statement for 1–31 October ends at the end of 31 October school time.
 *
 *   trialBalance     as at a day, or for a period (opening, debits, credits, closing).
 *   incomeStatement  revenue and expense movement over a period, grouped by the account's statement section.
 *   balanceSheet     as at a day. No year-end closing entry is posted, so the result of earlier fiscal years and of
 *                    the current year so far is added to equity here, which keeps Assets = Liabilities + Equity.
 *
 *   Every statement carries its own check: the trial balance says whether debits equal credits (INV-27) and the
 *   balance sheet whether assets equal liabilities plus equity (INV-28), with the difference when they do not.
 *   A statement that does not balance is still shown; hiding it would hide the fault.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { add, money, sub, sum } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { endOfSchoolDay, startOfSchoolDay } from '@/server/services/cashbookService'
import { fiscalYearOf } from '@/server/services/financialPeriodService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import { todayInSchool } from '@shared/utils/assignment'
import type {
  BalanceSection, BalanceSectionKey, BalanceSheet, BalanceSheetTiles, IncomeSection, IncomeSectionKey, IncomeStatement,
  StatementLine, TrialBalance, TrialBalanceRow,
} from '@shared/types/finance-statements'

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** Before any entry the school could have posted. */
const EPOCH = new Date(Date.UTC(1900, 0, 1))
const amount = (value: Prisma.Decimal | string | number | null | undefined): string => money(value ?? 0).toFixed(2)

function assertDay(label: string, day: string): void {
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00+02:00`))) {
    throw new FinancialError('VALIDATION_ERROR', 400, `${label} must be a date written YYYY-MM-DD.`)
  }
}

// ─── The one query ────────────────────────────────────────────────────────────

interface BalanceRow {
  id: string
  code: string
  name: string
  type: TrialBalanceRow['type']
  statementSection: string | null
  isActive: boolean
  opening: Prisma.Decimal | null
  debits: Prisma.Decimal | null
  credits: Prisma.Decimal | null
}

/**
 * Every account with what it held before `from`, and the debits and credits from `from` up to (not including) `to`.
 * An account with no posted lines still appears (all zero), so the trial balance lists the whole chart; the caller
 * drops the empty inactive ones.
 */
async function loadBalances(from: Date, to: Date): Promise<BalanceRow[]> {
  return prisma.$queryRaw<BalanceRow[]>`
    SELECT a."id", a."code", a."name", a."type"::text AS "type", a."statementSection"::text AS "statementSection", a."isActive",
      COALESCE(SUM(CASE WHEN l."entryDate" < ${from} THEN l."debit" - l."credit" END), 0) AS "opening",
      COALESCE(SUM(CASE WHEN l."entryDate" >= ${from} THEN l."debit" END), 0) AS "debits",
      COALESCE(SUM(CASE WHEN l."entryDate" >= ${from} THEN l."credit" END), 0) AS "credits"
    FROM "chart_of_accounts" a
    LEFT JOIN (
      SELECT jl."accountId", jl."debit", jl."credit", je."entryDate"
      FROM "journal_lines" jl
      JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
      WHERE je."status" IN ('POSTED', 'REVERSED') AND je."entryDate" < ${to}
    ) l ON l."accountId" = a."id"
    GROUP BY a."id", a."code", a."name", a."type", a."statementSection", a."isActive"
    ORDER BY a."code"`
}

const closingOf = (row: BalanceRow) => money(row.opening ?? 0).plus(money(row.debits ?? 0)).minus(money(row.credits ?? 0))
const touched = (row: BalanceRow) => !money(row.opening ?? 0).isZero() || !money(row.debits ?? 0).isZero() || !money(row.credits ?? 0).isZero()

// ─── Trial balance ────────────────────────────────────────────────────────────

export type TrialBalanceInput =
  | { asAt: string }
  | { from: string; to: string; periodId?: string | null }

/**
 * Trial balance. As at a day, every account's balance up to the end of that day. For a period, the opening balance,
 * the period's debits and credits, and the closing balance. Accounts that never held anything are left out unless
 * they are active (an active account with nothing in it is still part of the chart the owner expects to see).
 */
export async function trialBalance(input: TrialBalanceInput): Promise<TrialBalance> {
  let from: Date
  let to: Date
  let basis: TrialBalance['basis']
  if ('asAt' in input) {
    assertDay('The date', input.asAt)
    from = EPOCH
    to = endOfSchoolDay(input.asAt)
    basis = { mode: 'AS_AT', asAt: input.asAt }
  } else {
    assertDay('The start date', input.from)
    assertDay('The end date', input.to)
    if (input.to < input.from) throw new FinancialError('VALIDATION_ERROR', 400, 'The end date is before the start date.')
    from = startOfSchoolDay(input.from)
    to = endOfSchoolDay(input.to)
    basis = { mode: 'PERIOD', from: input.from, to: input.to, periodId: input.periodId ?? null }
  }

  const raw = await loadBalances(from, to)
  const rows: TrialBalanceRow[] = raw
    .filter((row) => row.isActive || touched(row))
    .map((row) => {
      const closing = closingOf(row)
      return {
        accountId: row.id, code: row.code, name: row.name, type: row.type, isActive: row.isActive,
        opening: amount(row.opening), debits: amount(row.debits), credits: amount(row.credits),
        closing: closing.toFixed(2),
        closingDebit: closing.isPositive() && !closing.isZero() ? closing.toFixed(2) : '0.00',
        closingCredit: closing.isNegative() ? closing.abs().toFixed(2) : '0.00',
      }
    })

  const totals = {
    debits: sum(rows.map((r) => r.debits)).toFixed(2),
    credits: sum(rows.map((r) => r.credits)).toFixed(2),
    closingDebit: sum(rows.map((r) => r.closingDebit)).toFixed(2),
    closingCredit: sum(rows.map((r) => r.closingCredit)).toFixed(2),
  }
  // INV-27 is about the debit and credit columns of the same statement: both the movement and the closing balances.
  const difference = sub(totals.closingDebit, totals.closingCredit).abs()
    .plus(sub(totals.debits, totals.credits).abs())
  return { basis, rows, totals, balanced: difference.isZero(), difference: difference.toFixed(2) }
}

// ─── Income statement ─────────────────────────────────────────────────────────

const INCOME_SECTIONS: ReadonlyArray<{ key: IncomeSectionKey; label: string }> = [
  { key: 'OPERATING_REVENUE', label: 'Fee and operating revenue' },
  { key: 'OTHER_REVENUE', label: 'Other revenue' },
  { key: 'CONTRA_REVENUE', label: 'Scholarships, discounts and waivers' },
  { key: 'OPERATING_EXPENSE', label: 'Operating expenses' },
  { key: 'OTHER_EXPENSE', label: 'Other expenses' },
]

/** An account with no statement section is placed by its type, so nothing posted ever drops off the statement. */
const incomeSectionOf = (row: Pick<BalanceRow, 'type' | 'statementSection'>): IncomeSectionKey | null => {
  const section = row.statementSection as IncomeSectionKey | null
  if (section && INCOME_SECTIONS.some((s) => s.key === section)) return section
  if (row.type === 'REVENUE') return 'OPERATING_REVENUE'
  if (row.type === 'EXPENSE') return 'OPERATING_EXPENSE'
  return null
}

export interface PeriodInput { from: string; to: string; periodId?: string | null }

/**
 * Revenue and expense over a period. Revenue is shown as credits less debits and expense as debits less credits, so a
 * normal balance is positive; contra revenue (scholarships, waivers) is shown as a positive amount that is taken off.
 */
export async function incomeStatement(input: PeriodInput): Promise<IncomeStatement> {
  assertDay('The start date', input.from)
  assertDay('The end date', input.to)
  if (input.to < input.from) throw new FinancialError('VALIDATION_ERROR', 400, 'The end date is before the start date.')
  const raw = await loadBalances(startOfSchoolDay(input.from), endOfSchoolDay(input.to))

  const sections: IncomeSection[] = INCOME_SECTIONS.map((s) => ({ ...s, lines: [], total: '0.00' }))
  for (const row of raw) {
    const key = incomeSectionOf(row)
    if (!key) continue
    const debits = money(row.debits ?? 0)
    const credits = money(row.credits ?? 0)
    if (debits.isZero() && credits.isZero()) continue
    const isRevenueSide = row.type === 'REVENUE' && key !== 'CONTRA_REVENUE'
    // Revenue: credit less debit. Contra revenue and expense: debit less credit.
    const value = isRevenueSide ? credits.minus(debits) : debits.minus(credits)
    const section = sections.find((s) => s.key === key)!
    section.lines.push({ code: row.code, name: row.name, amount: value.toFixed(2) })
  }
  for (const section of sections) section.total = sum(section.lines.map((l) => l.amount)).toFixed(2)

  const total = (key: IncomeSectionKey) => sections.find((s) => s.key === key)!.total
  const netRevenue = sub(add(total('OPERATING_REVENUE'), total('OTHER_REVENUE')), total('CONTRA_REVENUE'))
  const totalExpenses = add(total('OPERATING_EXPENSE'), total('OTHER_EXPENSE'))
  return {
    basis: { mode: 'PERIOD', from: input.from, to: input.to, periodId: input.periodId ?? null },
    sections,
    netRevenue: netRevenue.toFixed(2),
    totalExpenses: totalExpenses.toFixed(2),
    netResult: sub(netRevenue, totalExpenses).toFixed(2),
  }
}

// ─── Balance sheet ────────────────────────────────────────────────────────────

const ASSET_SECTIONS: ReadonlyArray<{ key: BalanceSectionKey; label: string }> = [
  { key: 'CURRENT_ASSET', label: 'Current assets' },
  { key: 'NON_CURRENT_ASSET', label: 'Non-current assets' },
]
const LIABILITY_SECTIONS: ReadonlyArray<{ key: BalanceSectionKey; label: string }> = [
  { key: 'CURRENT_LIABILITY', label: 'Current liabilities' },
  { key: 'NON_CURRENT_LIABILITY', label: 'Non-current liabilities' },
]

/** The accounts each of the six owner questions adds up (Part 5 §4.13). Codes are fixed by the chart of accounts. */
export const BALANCE_TILE_ACCOUNTS = {
  owedToSchool: ['1100', '1110', '1120', '1150', '1160'],
  owedToSuppliers: ['2000'],
  owedToStaffAndStatutory: ['2100', '2110', '2120', '2121', '2130'],
  studentAdvanceCredit: ['2200', '2210'],
} as const

function balanceSections(
  defs: ReadonlyArray<{ key: BalanceSectionKey; label: string }>, rows: BalanceRow[], type: 'ASSET' | 'LIABILITY', natural: 1 | -1,
): BalanceSection[] {
  return defs.map((def) => {
    const lines: StatementLine[] = rows
      .filter((row) => row.type === type)
      // An account with no section is placed with the current group so its balance cannot go missing.
      .filter((row) => ((row.statementSection as BalanceSectionKey | null) ?? defs[0]!.key) === def.key)
      .map((row) => ({ code: row.code, name: row.name, amount: closingOf(row).times(natural).toFixed(2) }))
      .filter((line) => !money(line.amount).isZero())
    return { key: def.key, label: def.label, lines, total: sum(lines.map((l) => l.amount)).toFixed(2) }
  })
}

/** First day of the fiscal year that holds `day`. */
export function fiscalYearStartDay(day: string, startMonth: number): string {
  return `${fiscalYearOf(day, startMonth)}-${String(startMonth).padStart(2, '0')}-01`
}

export async function balanceSheet(input: { asAt: string }): Promise<BalanceSheet> {
  assertDay('The date', input.asAt)
  const startMonth = Number(await settingsService.get(SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH)) || 1
  const yearStart = fiscalYearStartDay(input.asAt, startMonth)
  // `opening` = everything before this fiscal year started; debits/credits = this fiscal year so far.
  const raw = await loadBalances(startOfSchoolDay(yearStart), endOfSchoolDay(input.asAt))

  const priorYears = raw.filter((r) => r.type === 'REVENUE' || r.type === 'EXPENSE')
    .reduce((acc, row) => acc.minus(money(row.opening ?? 0)), money(0)) // revenue − expense = −(debits − credits)
  const currentYear = raw.filter((r) => r.type === 'REVENUE' || r.type === 'EXPENSE')
    .reduce((acc, row) => acc.plus(money(row.credits ?? 0)).minus(money(row.debits ?? 0)), money(0))

  const assets = balanceSections(ASSET_SECTIONS, raw, 'ASSET', 1)
  const liabilities = balanceSections(LIABILITY_SECTIONS, raw, 'LIABILITY', -1)
  const equityLines: StatementLine[] = raw
    .filter((r) => r.type === 'EQUITY')
    .map((row) => ({ code: row.code, name: row.name, amount: closingOf(row).negated().toFixed(2) }))
    .filter((line) => !money(line.amount).isZero())
  if (!priorYears.isZero()) equityLines.push({ code: '', name: 'Surplus of earlier years (not yet carried forward)', amount: priorYears.toFixed(2) })
  if (!currentYear.isZero()) equityLines.push({ code: '', name: 'Surplus of the current year so far', amount: currentYear.toFixed(2) })
  const equity: BalanceSection[] = [{ key: 'EQUITY', label: 'Equity', lines: equityLines, total: sum(equityLines.map((l) => l.amount)).toFixed(2) }]

  const totalAssets = sum(assets.map((s) => s.total))
  const totalLiabilities = sum(liabilities.map((s) => s.total))
  const totalEquity = sum(equity.map((s) => s.total))
  const difference = sub(totalAssets, add(totalLiabilities, totalEquity))

  const byCode = (codes: readonly string[]) => sum(raw.filter((r) => codes.includes(r.code)).map((r) => closingOf(r).toFixed(2)))
  const credit = (codes: readonly string[]) => byCode(codes).negated()
  const retained = raw.find((r) => r.code === '3000')
  const tiles: BalanceSheetTiles = {
    schoolOwns: totalAssets.toFixed(2),
    owedToSchool: byCode(BALANCE_TILE_ACCOUNTS.owedToSchool).toFixed(2),
    owedToSuppliers: credit(BALANCE_TILE_ACCOUNTS.owedToSuppliers).toFixed(2),
    owedToStaffAndStatutory: credit(BALANCE_TILE_ACCOUNTS.owedToStaffAndStatutory).toFixed(2),
    studentAdvanceCredit: credit(BALANCE_TILE_ACCOUNTS.studentAdvanceCredit).toFixed(2),
    accumulatedSurplus: add(retained ? closingOf(retained).negated() : 0, add(priorYears, currentYear)).toFixed(2),
  }

  return {
    basis: { mode: 'AS_AT', asAt: input.asAt },
    assets, liabilities, equity,
    totalAssets: totalAssets.toFixed(2),
    totalLiabilities: totalLiabilities.toFixed(2),
    totalEquity: totalEquity.toFixed(2),
    totalLiabilitiesAndEquity: add(totalLiabilities, totalEquity).toFixed(2),
    priorYearsResult: priorYears.toFixed(2),
    currentYearResult: currentYear.toFixed(2),
    currentYearStart: yearStart,
    tiles,
    balanced: difference.isZero(),
    difference: difference.abs().toFixed(2),
  }
}

// ─── Asking for a statement ──────────────────────────────────────────────────

/** The days a period statement covers: a financial period's own dates, or the two days given. */
export async function resolveStatementPeriod(query: { periodId?: string; from?: string; to?: string }): Promise<{ from: string; to: string; periodId: string | null }> {
  if (query.periodId) {
    const period = await prisma.financialPeriod.findUnique({ where: { id: query.periodId }, select: { startDate: true, endDate: true } })
    if (!period) throw new FinancialError('NOT_FOUND', 404, 'That period does not exist.')
    return { from: period.startDate.toISOString().slice(0, 10), to: period.endDate.toISOString().slice(0, 10), periodId: query.periodId }
  }
  if (!query.from || !query.to) throw new FinancialError('VALIDATION_ERROR', 400, 'Choose a period or both dates.')
  return { from: query.from, to: query.to, periodId: null }
}

/** The day a balance sheet or as-at trial balance is read at: the day given, the end of the period, or today. */
export async function resolveAsAt(query: { asAt?: string; periodId?: string }, now: Date = new Date()): Promise<string> {
  if (query.asAt) return query.asAt
  if (query.periodId) return (await resolveStatementPeriod({ periodId: query.periodId })).to
  return todayInSchool(now)
}
