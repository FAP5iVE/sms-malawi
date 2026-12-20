/**
 * apps/web/src/server/services/__tests__/financialPeriodService.test.ts
 *
 * [PLAN]: Finance Hardening Plan P2-05 (D-19). Against an in-memory stand-in: when the period rule applies (flag off,
 *   no periods, uncovered day, closed day), how a day is resolved in school time, and what generation accepts. The
 *   database rules (month shape, TRG-04) are exercised on a real Postgres, see the implementation log.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Row { id: string; startDate: Date; endDate: Date; fiscalYear: number; status: string; closedAt: Date | null }

const db = vi.hoisted(() => ({
  periods: [] as Row[],
  settings: new Map<string, unknown>(),
  flag: false,
  reads: 0,
  audit: vi.fn(),
}))

vi.mock('@/lib/prisma', () => {
  const sorted = (dir: 'asc' | 'desc') => [...db.periods].sort((a, b) => (dir === 'asc' ? 1 : -1) * (a.startDate.getTime() - b.startDate.getTime()))
  const financialPeriod = {
    findFirst: async ({ where, orderBy }: { where?: { startDate: { lte: Date }; endDate: { gte: Date } }; orderBy?: { startDate: 'asc' | 'desc' } }) => {
      db.reads += 1
      if (orderBy) return sorted(orderBy.startDate)[0] ?? null
      return db.periods.find((p) => p.startDate <= where!.startDate.lte && p.endDate >= where!.endDate.gte) ?? null
    },
    findMany: async () => sorted('asc'),
    count: async () => db.periods.length,
    createMany: async ({ data }: { data: Array<Omit<Row, 'id' | 'status' | 'closedAt'>> }) => {
      for (const row of data) db.periods.push({ ...row, id: `p${db.periods.length + 1}`, status: 'OPEN', closedAt: null })
    },
  }
  const systemSettings = {
    findUnique: async ({ where }: { where: { key: string } }) => (db.settings.has(where.key) ? { value: db.settings.get(where.key) } : null),
  }
  return { prisma: { financialPeriod, systemSettings, $queryRaw: async () => [] } }
})

vi.mock('@/server/lib/financialUnitOfWork', async () => {
  class FinancialError extends Error {
    constructor(public code: string, public status: number, message: string) { super(message) }
  }
  const { prisma } = await import('@/lib/prisma')
  return { FinancialError, runFinancialTransaction: async (_ctx: unknown, work: (tx: unknown) => unknown) => work(prisma) }
})
vi.mock('@/server/services/auditService', () => ({ recordFinancial: db.audit }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: async () => db.flag,
  get: async (key: string) => db.settings.get(key) ?? 1,
  set: async (key: string, value: unknown) => { db.settings.set(key, value) },
  invalidate: async () => {},
}))

import { prisma } from '@/lib/prisma'
import {
  assertDateOpen, ensureUpcomingPeriods, fiscalYearOf, generatePeriods, getPeriodOverview, monthsOfFiscalYear,
  resolvePeriodForPosting,
} from '../financialPeriodService'

const NOW = new Date('2026-12-05T08:00:00Z')
const resolve = (iso: string) => resolvePeriodForPosting(prisma, new Date(iso))

beforeEach(() => {
  db.periods = []
  db.settings = new Map()
  db.flag = false
  db.reads = 0
  db.audit.mockReset()
})

describe('fiscal year arithmetic', () => {
  it('lists twelve whole months from the start month', () => {
    const months = monthsOfFiscalYear(2027, 4)
    expect(months).toHaveLength(12)
    expect(months[0]).toEqual({ startDate: '2027-04-01', endDate: '2027-04-30' })
    expect(months[10]).toEqual({ startDate: '2028-02-01', endDate: '2028-02-29' })
  })

  it('names the year by when it starts', () => {
    expect(fiscalYearOf('2027-03-31', 4)).toBe(2026)
    expect(fiscalYearOf('2027-04-01', 4)).toBe(2027)
    expect(fiscalYearOf('2027-01-01', 1)).toBe(2027)
  })
})

describe('when the rule applies', () => {
  it('reads no period at all while the registry flag is off', async () => {
    db.periods = [{ id: 'p', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-31'), fiscalYear: 2026, status: 'CLOSED', closedAt: null }]
    expect(await resolve('2026-12-05T10:00:00Z')).toBeNull()
    expect(db.reads).toBe(0)
  })

  it('does not enforce before any period has been generated', async () => {
    db.flag = true
    expect(await resolve('2026-12-05T10:00:00Z')).toBeNull()
  })

  it('resolves the school-time day: 23:00 UTC on 31 December is January in Malawi', async () => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    await generatePeriods({ fiscalYear: 2027 }, 'u1', NOW)
    db.flag = true
    const january = db.periods.find((p) => p.startDate.toISOString().startsWith('2027-01'))!
    expect(await resolve('2026-12-31T23:00:00Z')).toBe(january.id)
  })

  it('refuses a day no period covers, naming it', async () => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    db.flag = true
    await expect(resolve('2025-06-01T10:00:00Z')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    await expect(resolve('2025-06-01T10:00:00Z')).rejects.toThrow('2025-06-01')
  })

  it.each(['CLOSED', 'SOFT_CLOSED'])('refuses a %s period', async (status) => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    db.flag = true
    db.periods.find((p) => p.startDate.toISOString().startsWith('2026-11'))!.status = status
    await expect(assertDateOpen(prisma, new Date('2026-11-15T10:00:00Z'))).rejects.toMatchObject({ code: 'PERIOD_CLOSED', status: 422 })
    await expect(assertDateOpen(prisma, new Date('2026-12-15T10:00:00Z'))).resolves.toBeUndefined()
  })
})

describe('generating', () => {
  it('starts only with the year that holds today', async () => {
    await expect(generatePeriods({ fiscalYear: 2027 }, 'u1', NOW)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(db.periods).toHaveLength(0)
  })

  it('stores the chosen start month once, audits, and is safe to repeat', async () => {
    expect(await generatePeriods({ fiscalYear: 2026, startMonth: 4 }, 'u1', NOW)).toEqual({ fiscalYear: 2026, created: 12 })
    expect(db.settings.get('finance.fiscalYearStartMonth')).toBe(4)
    expect(db.audit).toHaveBeenCalledTimes(1)
    expect(await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)).toEqual({ fiscalYear: 2026, created: 0 })
    await expect(generatePeriods({ fiscalYear: 2027, startMonth: 1 }, 'u1', NOW)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('refuses to leave a gap', async () => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    await expect(generatePeriods({ fiscalYear: 2028 }, 'u1', NOW)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect((await generatePeriods({ fiscalYear: 2025 }, 'u1', NOW)).created).toBe(12)
  })

  it('reports months coming up that have no period', async () => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    const overview = await getPeriodOverview(NOW)
    expect(overview.uncoveredMonths).toEqual(['2027-01-01', '2027-02-01'])
    expect(overview.generatable).toEqual([2025, 2027])
    expect(overview.enforced).toBe(false)
  })
})

describe('the daily job', () => {
  it('does nothing while off or before the first generation', async () => {
    expect(await ensureUpcomingPeriods(NOW)).toEqual({ generated: [], skipped: 'off' })
    db.flag = true
    expect(await ensureUpcomingPeriods(NOW)).toEqual({ generated: [], skipped: 'none' })
  })

  it('creates the next year within 60 days of the end, once', async () => {
    await generatePeriods({ fiscalYear: 2026 }, 'u1', NOW)
    db.flag = true
    expect(await ensureUpcomingPeriods(new Date('2026-10-01T04:00:00Z'))).toEqual({ generated: [] })
    expect(await ensureUpcomingPeriods(NOW)).toEqual({ generated: [2027] })
    expect(await ensureUpcomingPeriods(NOW)).toEqual({ generated: [] })
    expect(db.periods).toHaveLength(24)
  })
})

// ── [P8-03] The High Rank override for a period being closed ─────────────────

import { authorisePeriodOverride, resolvePeriodDetail } from '../financialPeriodService'

describe('period override [P8-03]', () => {
  beforeEach(() => { db.periods.length = 0; db.flag = true })
  const soft = () => db.periods.push({ id: 'ps', startDate: new Date('2026-10-01T00:00:00Z'), endDate: new Date('2026-10-31T00:00:00Z'), fiscalYear: 2026, status: 'SOFT_CLOSED', closedAt: null })
  const when = new Date('2026-10-15T09:00:00Z')

  it('refuses a soft closed period without an override, takes it with one', async () => {
    soft()
    await expect(resolvePeriodDetail(prisma as never, when)).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    expect(await resolvePeriodDetail(prisma as never, when, { actorUid: 'h', reason: 'Late fee waiver' })).toEqual({ periodId: 'ps', overridden: true })
  })

  it('never lets an override into a closed period', async () => {
    soft(); db.periods[0]!.status = 'CLOSED'
    await expect(resolvePeriodDetail(prisma as never, when, { actorUid: 'h', reason: 'Late fee waiver' })).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
  })

  it('an open period is not marked overridden', async () => {
    soft(); db.periods[0]!.status = 'OPEN'
    expect(await resolvePeriodDetail(prisma as never, when, { actorUid: 'h', reason: 'x'.repeat(8) })).toEqual({ periodId: 'ps', overridden: false })
  })

  it('only High Rank holds the override, and a reason is needed', () => {
    expect(() => authorisePeriodOverride({ uid: 'f', role: 'finance' }, 'Late fee waiver')).toThrow(/High Rank/)
    expect(() => authorisePeriodOverride({ uid: 'a', role: 'admin' }, 'Late fee waiver')).toThrow(/High Rank/)
    expect(() => authorisePeriodOverride({ uid: 'h', role: 'high_rank' }, ' ')).toThrow(/reason/)
    expect(authorisePeriodOverride({ uid: 'h', role: 'high_rank' }, ' Late fee waiver ')).toEqual({ actorUid: 'h', reason: 'Late fee waiver' })
  })
})
