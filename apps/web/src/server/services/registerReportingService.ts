/**
 * apps/web/src/server/services/registerReportingService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-02 (D-26; X-31; Part 4 §12.1). Behind `finance.v2.reports`.
 * [PURPOSE]: Money received and money paid over a term or a month, read from the transaction register instead of being
 *   re-added from invoices, payments, expenses and payroll runs. Three buckets, each a signed total (a reversal or a refund
 *   takes off what it reverses):
 *     FEES_RECEIVED   student, sponsor and library-fine payments, less reversals and refunds
 *     EXPENSES_PAID   supplier and expense payments and advances paid out, less expense reversals
 *     PAYROLL_PAID    salaries paid and tax and pension paid over  (payroll is part of what the school spends)
 *   Transfers between the school's own accounts, opening balances and loans move cash but are neither fees nor spending,
 *   so they are in no bucket. The cash-flow statement (cashFlowService) shows all of them.
 *   Days are school days (+02:00), months are school months, and a term's days come from the system settings.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { money, sum } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { endOfSchoolDay, startOfSchoolDay } from '@/server/services/cashbookService'
import * as settingsService from '@/server/services/settingsService'

export type ReportBucket = 'FEES_RECEIVED' | 'EXPENSES_PAID' | 'PAYROLL_PAID'

/** Which bucket a kind of register entry belongs to, and the direction in which it adds to it. */
export const BUCKET_OF_TYPE: Readonly<Record<string, { bucket: ReportBucket; adds: 'IN' | 'OUT' }>> = {
  STUDENT_PAYMENT: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  STUDENT_PAYMENT_REVERSAL: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  STUDENT_REFUND: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  SPONSOR_PAYMENT: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  LIBRARY_FINE_PAYMENT: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  LIBRARY_FINE_PAYMENT_REVERSAL: { bucket: 'FEES_RECEIVED', adds: 'IN' },
  EXPENSE_PAYMENT: { bucket: 'EXPENSES_PAID', adds: 'OUT' },
  EXPENSE_REVERSAL: { bucket: 'EXPENSES_PAID', adds: 'OUT' },
  ADVANCE_PAYMENT: { bucket: 'EXPENSES_PAID', adds: 'OUT' },
  PAYROLL_DISBURSEMENT: { bucket: 'PAYROLL_PAID', adds: 'OUT' },
  PAYROLL_REVERSAL: { bucket: 'PAYROLL_PAID', adds: 'OUT' },
  STATUTORY_REMITTANCE: { bucket: 'PAYROLL_PAID', adds: 'OUT' },
}
export const REPORT_BUCKET_TYPES: readonly string[] = Object.keys(BUCKET_OF_TYPE)

export type BucketTotals = Record<ReportBucket, string>
export const EMPTY_TOTALS: BucketTotals = { FEES_RECEIVED: '0.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '0.00' }

/** The signed effect of one register line on its bucket; null when the kind belongs to no bucket. */
export function classifyMovement(type: string, direction: string, amount: Prisma.Decimal | string | number): { bucket: ReportBucket; amount: Prisma.Decimal } | null {
  const rule = BUCKET_OF_TYPE[type]
  if (!rule || (direction !== 'IN' && direction !== 'OUT')) return null
  const value = money(amount)
  return { bucket: rule.bucket, amount: direction === rule.adds ? value : value.negated() }
}

export interface MonthlyMovement { month: string; totals: BucketTotals }

interface MovementRow { month: string; type: string; direction: string; total: Prisma.Decimal | string }

/** Per school month (YYYY-MM) between two days, oldest first. Months with nothing are left out. */
export async function registerByMonth(from: string, to: string): Promise<MonthlyMovement[]> {
  const rows = await prisma.$queryRaw<MovementRow[]>`
    SELECT to_char(t."occurredAt" AT TIME ZONE 'Africa/Blantyre', 'YYYY-MM') AS "month", t."type"::text AS "type",
           t."direction"::text AS "direction", SUM(t."amount") AS "total"
    FROM "financial_transactions" t
    JOIN "financial_accounts" fa ON fa."id" = t."financialAccountId"
    WHERE t."status" IN ('POSTED', 'REVERSED') AND t."direction" IN ('IN', 'OUT')
      AND fa."status" IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')
      AND t."type"::text = ANY(${REPORT_BUCKET_TYPES as string[]})
      AND t."occurredAt" >= ${startOfSchoolDay(from)} AND t."occurredAt" < ${endOfSchoolDay(to)}
    GROUP BY 1, 2, 3
    ORDER BY 1`
  const byMonth = new Map<string, Record<ReportBucket, Prisma.Decimal[]>>()
  for (const row of rows) {
    const effect = classifyMovement(row.type, row.direction, row.total)
    if (!effect) continue
    const slot = byMonth.get(row.month) ?? { FEES_RECEIVED: [], EXPENSES_PAID: [], PAYROLL_PAID: [] }
    slot[effect.bucket].push(effect.amount)
    byMonth.set(row.month, slot)
  }
  return [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, slot]) => ({
    month,
    totals: {
      FEES_RECEIVED: sum(slot.FEES_RECEIVED.map(String)).toFixed(2),
      EXPENSES_PAID: sum(slot.EXPENSES_PAID.map(String)).toFixed(2),
      PAYROLL_PAID: sum(slot.PAYROLL_PAID.map(String)).toFixed(2),
    },
  }))
}

/** The three bucket totals over a span of days. */
export async function registerTotals(from: string, to: string): Promise<BucketTotals> {
  const months = await registerByMonth(from, to)
  return {
    FEES_RECEIVED: sum(months.map((m) => m.totals.FEES_RECEIVED)).toFixed(2),
    EXPENSES_PAID: sum(months.map((m) => m.totals.EXPENSES_PAID)).toFixed(2),
    PAYROLL_PAID: sum(months.map((m) => m.totals.PAYROLL_PAID)).toFixed(2),
  }
}

// ─── Term windows ────────────────────────────────────────────────────────────

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/
const openingYear = (academicYear: string): number | null => {
  const year = Number(academicYear.split('/')[0])
  return Number.isInteger(year) ? year : null
}

/**
 * The days of a term in an academic year. The settings hold the dates of the CURRENT year's terms; another year's
 * terms are the same dates moved by the difference in years (the rule the invoice accrual uses).
 * Null when the settings hold no usable date for that term.
 */
export function termWindowFor(
  academicYear: string, term: number, currentAcademicYear: string,
  termDates: Record<'term1' | 'term2' | 'term3', { start: string; end: string }>,
): { from: string; to: string } | null {
  const key = (['term1', 'term2', 'term3'] as const)[term - 1]
  const dates = key ? termDates[key] : undefined
  const start = dates ? YMD.exec(dates.start) : null
  const end = dates ? YMD.exec(dates.end) : null
  const year = openingYear(academicYear)
  const current = openingYear(currentAcademicYear)
  if (!start || !end || year === null || current === null) return null
  const shift = year - current
  const moved = (m: RegExpExecArray) => `${String(Number(m[1]) + shift).padStart(4, '0')}-${m[2]}-${m[3]}`
  const window = { from: moved(start), to: moved(end) }
  return window.from <= window.to ? window : null
}

export async function loadTermWindow(academicYear: string, term: number): Promise<{ from: string; to: string } | null> {
  const [termDates, current] = await Promise.all([settingsService.getTermDates(), settingsService.getCurrentPeriod()])
  return termWindowFor(academicYear, term, String(current.academicYear), termDates)
}

/** From the first day of term 1 to the last day of term 3. */
export async function loadYearWindow(academicYear: string): Promise<{ from: string; to: string } | null> {
  const [first, last] = await Promise.all([loadTermWindow(academicYear, 1), loadTermWindow(academicYear, 3)])
  return first && last && first.from <= last.to ? { from: first.from, to: last.to } : null
}
