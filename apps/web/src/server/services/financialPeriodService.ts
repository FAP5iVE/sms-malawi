/**
 * apps/web/src/server/services/financialPeriodService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-05 (D-19; Part 3 §7.1; SM-19; TRG-04).
 * [PURPOSE]: Monthly financial periods.
 *   resolvePeriodForPosting  the ONE place that says which period an entry date belongs to and whether it may be
 *                            posted. accountingService.postEntry calls it for every posting.
 *   assertDateOpen           the same rule for a screen or service that wants to refuse a date before doing work.
 *   generatePeriods          creates the twelve months of a fiscal year; ensureUpcomingPeriods does it from the
 *                            daily job shortly before the last period ends.
 *
 * WHEN THE RULE APPLIES
 *   - finance.v2.accountsRegistry OFF: no period is read; posting is exactly as before.
 *   - ON, and no period has ever been generated: nothing to enforce yet; posting is as before.
 *   - ON, with periods: the entry's school-time day must fall in an OPEN period. A day no period covers is refused
 *     (generate it first). A CLOSED period is refused (the database refuses it too, TRG-04). A SOFT_CLOSED period is
 *     refused unless a High Rank person passes a recorded override (P8-03; authorisePeriodOverride).
 *
 * Generated periods are always a contiguous run that includes today, so switching enforcement on by generating a
 * year cannot lock out today's work.
 */

import 'server-only'
import type { FinancialPeriodStatus, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import { recordFinancial } from '@/server/services/auditService'
import * as settingsService from '@/server/services/settingsService'
import { SETTING_KEYS } from '@shared/types/settings'
import { daysBetween, schoolDayOf, todayInSchool } from '@shared/utils/assignment'
import { hasPermission } from '@shared/types/permissions'
import type { UserRole } from '@shared/types/roles'

type PeriodDb = Pick<Prisma.TransactionClient, 'financialPeriod'>

const START_MONTH_KEY = SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH

/** How close to the end of the last period the daily job generates the next fiscal year. */
export const GENERATE_AHEAD_DAYS = 60

// ─── Dates (all as YYYY-MM-DD; a DATE column is that day at UTC midnight) ──────

const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`)
const asDay = (date: Date) => date.toISOString().slice(0, 10)
const firstOfMonth = (year: number, month0: number) => asDay(new Date(Date.UTC(year, month0, 1)))
const lastOfMonth = (year: number, month0: number) => asDay(new Date(Date.UTC(year, month0 + 1, 0)))

/** The twelve months of the fiscal year that starts in `startMonth` (1–12) of calendar year `fiscalYear`. */
export function monthsOfFiscalYear(fiscalYear: number, startMonth: number): Array<{ startDate: string; endDate: string }> {
  return Array.from({ length: 12 }, (_, i) => ({
    startDate: firstOfMonth(fiscalYear, startMonth - 1 + i),
    endDate: lastOfMonth(fiscalYear, startMonth - 1 + i),
  }))
}

/** The fiscal year (named by the calendar year it starts in) that holds a day. */
export function fiscalYearOf(day: string, startMonth: number): number {
  const year = Number(day.slice(0, 4))
  return Number(day.slice(5, 7)) >= startMonth ? year : year - 1
}

// ─── The rule ─────────────────────────────────────────────────────────────────

/** A High Rank person's recorded decision to post into a period that is being closed (SOFT_CLOSED). */
export interface PeriodOverride {
  actorUid: string
  reason: string
  /** Set by the period check when this override let an entry into a SOFT_CLOSED period; the poster then audits it. */
  used?: boolean
}

/**
 * [P8-03] The override, once the person is known to hold `finance.closePeriod` (High Rank). Anyone else, or a missing
 * reason, is refused here, so a caller cannot pass an override it was not entitled to.
 */
export function authorisePeriodOverride(
  actor: { uid: string; role: UserRole; superUser?: boolean },
  reason: string | undefined,
): PeriodOverride {
  if (!hasPermission(actor.role, 'finance.closePeriod', actor.superUser === true)) {
    throw new FinancialError('FORBIDDEN', 403, 'Only High Rank can post into a period that is being closed.')
  }
  const why = (reason ?? '').trim()
  if (why.length < 5) {
    throw new FinancialError('REASON_REQUIRED', 422, 'Give the reason for posting into a period that is being closed.')
  }
  return { actorUid: actor.uid, reason: why }
}

export interface ResolvedPeriod {
  periodId: string | null
  /** True when a SOFT_CLOSED period took the entry because of an override; the caller records it. */
  overridden: boolean
}

export async function resolvePeriodDetail(db: PeriodDb, entryDate: Date, override?: PeriodOverride): Promise<ResolvedPeriod> {
  if (!(await settingsService.isFinanceV2('accountsRegistry'))) return { periodId: null, overridden: false }

  const day = schoolDayOf(entryDate)
  const period = await db.financialPeriod.findFirst({
    where: { startDate: { lte: asDate(day) }, endDate: { gte: asDate(day) } },
    select: { id: true, status: true },
  })
  if (!period) {
    if ((await db.financialPeriod.count()) === 0) return { periodId: null, overridden: false }
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      `No financial period covers ${day}. Generate that fiscal year under Settings → Finance → Periods first.`,
    )
  }
  if (period.status === 'CLOSED') {
    throw new FinancialError('PERIOD_CLOSED', 422, `This date falls in a closed financial period (${day}).`)
  }
  if (period.status === 'SOFT_CLOSED') {
    // The one door into a period being closed: a High Rank person with a reason. The caller records it in the audit trail.
    if (override && override.reason.trim().length > 0) {
      override.used = true
      return { periodId: period.id, overridden: true }
    }
    throw new FinancialError('PERIOD_CLOSED', 422, `The financial period holding ${day} is being closed and takes no new postings without a High Rank override.`)
  }
  return { periodId: period.id, overridden: false }
}

export async function resolvePeriodForPosting(db: PeriodDb, entryDate: Date, override?: PeriodOverride): Promise<string | null> {
  return (await resolvePeriodDetail(db, entryDate, override)).periodId
}

/** Refuse a date the ledger would refuse, before any work is done. Same rule, same errors. */
export async function assertDateOpen(db: PeriodDb, date: Date, override?: PeriodOverride): Promise<void> {
  await resolvePeriodForPosting(db, date, override)
}

// ─── Reading ──────────────────────────────────────────────────────────────────

export interface FinancialPeriodView {
  id: string
  startDate: string
  endDate: string
  fiscalYear: number
  status: FinancialPeriodStatus
  closedAt: Date | null
  /** [P8-03] Why the month was last reopened, and when; null if never. */
  reopenReason: string | null
  reopenedAt: Date | null
}

export interface PeriodOverview {
  periods: FinancialPeriodView[]
  fiscalYearStartMonth: number
  /** The start month is fixed once any period exists. */
  startMonthLocked: boolean
  /** Whether posting is checked against periods now. */
  enforced: boolean
  /** The first day of each of this month and the next two that no period covers. */
  uncoveredMonths: string[]
  /** Fiscal years that may be generated: the one holding today when there are none, else one either side. */
  generatable: number[]
}

function generatableYears(periods: Array<{ fiscalYear: number }>, today: string, startMonth: number): number[] {
  if (periods.length === 0) return [fiscalYearOf(today, startMonth)]
  const years = periods.map((p) => p.fiscalYear)
  return [Math.min(...years) - 1, Math.max(...years) + 1]
}

export async function getPeriodOverview(now: Date = new Date()): Promise<PeriodOverview> {
  const [rows, startMonth, on] = await Promise.all([
    prisma.financialPeriod.findMany({ orderBy: { startDate: 'asc' } }),
    settingsService.get(START_MONTH_KEY),
    settingsService.isFinanceV2('accountsRegistry'),
  ])
  const periods = rows.map((row) => ({
    id: row.id,
    startDate: asDay(row.startDate),
    endDate: asDay(row.endDate),
    fiscalYear: row.fiscalYear,
    status: row.status,
    closedAt: row.closedAt,
    reopenReason: row.reopenReason,
    reopenedAt: row.reopenedAt,
  }))
  const today = todayInSchool(now)
  const have = new Set(periods.map((p) => p.startDate))
  const uncoveredMonths = [0, 1, 2]
    .map((i) => firstOfMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + i))
    .filter((month) => !have.has(month))
  return {
    periods,
    fiscalYearStartMonth: startMonth,
    startMonthLocked: periods.length > 0,
    enforced: on && periods.length > 0,
    uncoveredMonths,
    generatable: generatableYears(periods, today, startMonth),
  }
}

// ─── Generating ───────────────────────────────────────────────────────────────

export async function generatePeriods(
  input: { fiscalYear: number; startMonth?: number },
  actorUid: string,
  now: Date = new Date(),
): Promise<{ fiscalYear: number; created: number }> {
  let startMonthChanged = false
  const result = await runFinancialTransaction({ actorUid }, async (tx) => {
    // Two people generating at once wait for each other, so both see the same periods and start month.
    await tx.$queryRaw`SELECT 1 AS "held" FROM (SELECT pg_advisory_xact_lock(hashtextextended('finance.periods', 0))) AS "lock"`

    const [existing, setting] = await Promise.all([
      tx.financialPeriod.findMany({ select: { fiscalYear: true, startDate: true } }),
      tx.systemSettings.findUnique({ where: { key: START_MONTH_KEY } }),
    ])
    const stored = typeof setting?.value === 'number' ? setting.value : 1
    const startMonth = input.startMonth ?? stored
    if (existing.length > 0 && startMonth !== stored) {
      throw new FinancialError('STATE_CONFLICT', 409, 'The fiscal year start month is fixed once periods have been generated.')
    }

    const today = todayInSchool(now)
    const known = new Set(existing.map((p) => p.fiscalYear))
    if (!known.has(input.fiscalYear) && !generatableYears(existing, today, startMonth).includes(input.fiscalYear)) {
      throw new FinancialError(
        'VALIDATION_ERROR', 422,
        existing.length === 0
          ? `Generate the fiscal year that holds today first (${fiscalYearOf(today, startMonth)}), so today's work is never left without a period.`
          : 'Generate the fiscal year just before or just after the ones that exist, so no month is left out.',
      )
    }

    const have = new Set(existing.map((p) => asDay(p.startDate)))
    const missing = monthsOfFiscalYear(input.fiscalYear, startMonth).filter((month) => !have.has(month.startDate))
    if (missing.length === 0) return { fiscalYear: input.fiscalYear, created: 0 }

    if (startMonth !== stored) {
      await settingsService.set(START_MONTH_KEY, startMonth, actorUid, tx)
      startMonthChanged = true
    }
    await tx.financialPeriod.createMany({
      data: missing.map((month) => ({
        startDate: asDate(month.startDate),
        endDate: asDate(month.endDate),
        fiscalYear: input.fiscalYear,
        createdByUid: actorUid,
      })),
    })
    await recordFinancial(tx, {
      action: 'period.generated', entityType: 'FinancialPeriod', entityId: String(input.fiscalYear), actorUid,
      after: { fiscalYear: input.fiscalYear, startMonth, months: missing.length, from: missing[0]!.startDate, to: missing[missing.length - 1]!.endDate },
    })
    return { fiscalYear: input.fiscalYear, created: missing.length }
  })
  if (startMonthChanged) await settingsService.invalidate(START_MONTH_KEY)
  return result
}

/**
 * The daily job: when enforcement is on and the last period ends within GENERATE_AHEAD_DAYS, create the next fiscal
 * year. It does nothing before someone has generated the first one.
 */
export async function ensureUpcomingPeriods(now: Date = new Date()): Promise<{ generated: number[]; skipped?: 'off' | 'none' }> {
  if (!(await settingsService.isFinanceV2('accountsRegistry'))) return { generated: [], skipped: 'off' }
  const generated: number[] = []
  // A few rounds, in case the job did not run for a long time.
  for (let round = 0; round < 3; round += 1) {
    const last = await prisma.financialPeriod.findFirst({ orderBy: { startDate: 'desc' }, select: { endDate: true, fiscalYear: true } })
    if (!last) return { generated, skipped: 'none' }
    if (daysBetween(todayInSchool(now), asDay(last.endDate)) > GENERATE_AHEAD_DAYS) break
    const next = await generatePeriods({ fiscalYear: last.fiscalYear + 1 }, 'system', now)
    if (next.created === 0) break
    generated.push(next.fiscalYear)
  }
  return { generated }
}
