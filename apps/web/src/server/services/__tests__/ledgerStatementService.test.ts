// @vitest-environment node
/**
 * ledgerStatementService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-01 (Part 4 §12.1; INV-27, INV-28).
 *
 * The SQL (draft left out, school-day edges, opening versus movement) was run on a real database while writing it and is
 * covered again by __integration__/ledgerStatements.itest.ts; here the database answers are given and the statements'
 * own work is checked: the debit/credit columns, section grouping, the year split, the tiles and the two balance checks.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), startMonth: 9 as number | string }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: h.queryRaw } }))
vi.mock('@/server/services/settingsService', () => ({ get: vi.fn(async () => h.startMonth) }))
vi.mock('@/server/services/cashbookService', () => ({
  startOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`)),
  endOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`) + 86_400_000),
}))
vi.mock('@/server/services/financialPeriodService', () => ({
  fiscalYearOf: (day: string, startMonth: number) => (Number(day.slice(5, 7)) >= startMonth ? Number(day.slice(0, 4)) : Number(day.slice(0, 4)) - 1),
}))

import { balanceSheet, fiscalYearStartDay, incomeStatement, trialBalance } from '../ledgerStatementService'

type Row = { code: string; name: string; type: string; section: string | null; active?: boolean; opening?: string; debits?: string; credits?: string }
const raw = (rows: Row[]) => rows.map((r) => ({
  id: `id-${r.code}`, code: r.code, name: r.name, type: r.type, statementSection: r.section, isActive: r.active ?? true,
  opening: r.opening ?? '0', debits: r.debits ?? '0', credits: r.credits ?? '0',
}))

const cash: Row = { code: '1000', name: 'Cash / Bank', type: 'ASSET', section: 'CURRENT_ASSET' }
const fees: Row = { code: '1100', name: 'Accounts Receivable', type: 'ASSET', section: 'CURRENT_ASSET' }
const payable: Row = { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', section: 'CURRENT_LIABILITY' }
const credit: Row = { code: '2200', name: 'Student Credit Liability', type: 'LIABILITY', section: 'CURRENT_LIABILITY' }
const retained: Row = { code: '3000', name: 'Retained Surplus', type: 'EQUITY', section: 'EQUITY' }
const tuition: Row = { code: '4000', name: 'Tuition Fee Revenue', type: 'REVENUE', section: 'OPERATING_REVENUE' }
const scholarships: Row = { code: '4900', name: 'Scholarships & Discounts Allowed', type: 'REVENUE', section: 'CONTRA_REVENUE' }
const utilities: Row = { code: '5100', name: 'Utilities Expense', type: 'EXPENSE', section: 'OPERATING_EXPENSE' }

beforeEach(() => { h.queryRaw.mockReset(); h.startMonth = 9 })

describe('trialBalance', () => {
  it('as at a day: closing balances split into debit and credit columns, and the two columns agree (INV-27)', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...cash, debits: '700.00', credits: '100.00' },
      { ...fees, debits: '1000.00', credits: '400.00' },
      { ...tuition, credits: '1000.00' },
      { ...utilities, debits: '100.00' },
      { ...retained, credits: '200.00' },
    ]))
    const tb = await trialBalance({ asAt: '2026-10-31' })
    expect(tb.basis).toEqual({ mode: 'AS_AT', asAt: '2026-10-31' })
    expect(tb.rows.find((r) => r.code === '1000')).toMatchObject({ closing: '600.00', closingDebit: '600.00', closingCredit: '0.00' })
    expect(tb.rows.find((r) => r.code === '4000')).toMatchObject({ closing: '-1000.00', closingDebit: '0.00', closingCredit: '1000.00' })
    expect(tb.totals).toEqual({ debits: '1800.00', credits: '1700.00', closingDebit: '1300.00', closingCredit: '1200.00' })
    // movement differs by 100 and closing by 100 → not balanced, and it says by how much
    expect(tb.balanced).toBe(false)
    expect(tb.difference).toBe('200.00')
  })

  it('a balanced ledger reports balanced with a zero difference', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...cash, debits: '500.00' }, { ...tuition, credits: '500.00' },
    ]))
    const tb = await trialBalance({ asAt: '2026-10-31' })
    expect(tb.balanced).toBe(true)
    expect(tb.difference).toBe('0.00')
  })

  it('a period shows opening, movement and closing; the period edges are school days', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...cash, opening: '1000.00', debits: '200.00', credits: '50.00' },
      { ...retained, opening: '-1000.00', credits: '0' },
      { ...tuition, credits: '150.00' },
    ]))
    const tb = await trialBalance({ from: '2026-10-01', to: '2026-10-31', periodId: 'p-oct' })
    expect(tb.basis).toEqual({ mode: 'PERIOD', from: '2026-10-01', to: '2026-10-31', periodId: 'p-oct' })
    expect(tb.rows[0]).toMatchObject({ code: '1000', opening: '1000.00', debits: '200.00', credits: '50.00', closing: '1150.00' })
    const values = h.queryRaw.mock.calls[0]!.slice(1) as Date[] // from three times (opening, debits, credits), then to
    const from = values[0]!
    const to = values[values.length - 1]!
    expect(from.toISOString()).toBe('2026-09-30T22:00:00.000Z')
    expect(to.toISOString()).toBe('2026-10-31T22:00:00.000Z')
  })

  it('leaves out an inactive account that never held anything, keeps an inactive one that did', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...cash, active: false },
      { ...fees, active: false, debits: '10.00', credits: '10.00' },
      { ...tuition },
    ]))
    const tb = await trialBalance({ asAt: '2026-10-31' })
    expect(tb.rows.map((r) => r.code)).toEqual(['1100', '4000'])
  })

  it('refuses a date that is not YYYY-MM-DD and a period that ends before it starts', async () => {
    await expect(trialBalance({ asAt: '31/10/2026' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(trialBalance({ from: '2026-10-31', to: '2026-10-01' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.queryRaw).not.toHaveBeenCalled()
  })
})

describe('incomeStatement', () => {
  it('groups by statement section; contra revenue is taken off revenue; the result is revenue less expense', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...tuition, credits: '1000.00', debits: '20.00' },
      { ...scholarships, debits: '150.00' },
      { ...utilities, debits: '300.00', credits: '10.00' },
      { ...cash, debits: '999.00' }, // not an income account: ignored
    ]))
    const is = await incomeStatement({ from: '2026-10-01', to: '2026-10-31' })
    const section = (key: string) => is.sections.find((s) => s.key === key)!
    expect(section('OPERATING_REVENUE').lines).toEqual([{ code: '4000', name: 'Tuition Fee Revenue', amount: '980.00' }])
    expect(section('CONTRA_REVENUE').total).toBe('150.00')
    expect(section('OPERATING_EXPENSE').total).toBe('290.00')
    expect(is.netRevenue).toBe('830.00')
    expect(is.totalExpenses).toBe('290.00')
    expect(is.netResult).toBe('540.00')
  })

  it('an account with no statement section is placed by its type so nothing drops off', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...tuition, section: null, credits: '100.00' },
      { ...utilities, section: null, debits: '40.00' },
    ]))
    const is = await incomeStatement({ from: '2026-10-01', to: '2026-10-31' })
    expect(is.netResult).toBe('60.00')
  })

  it('a deficit is negative', async () => {
    h.queryRaw.mockResolvedValue(raw([{ ...utilities, debits: '75.00' }]))
    const is = await incomeStatement({ from: '2026-10-01', to: '2026-10-31' })
    expect(is.netResult).toBe('-75.00')
  })

  it('is empty, not an error, for a period with no postings', async () => {
    h.queryRaw.mockResolvedValue(raw([tuition, utilities]))
    const is = await incomeStatement({ from: '2026-10-01', to: '2026-10-31' })
    expect(is.sections.every((s) => s.lines.length === 0)).toBe(true)
    expect(is.netResult).toBe('0.00')
  })
})

describe('balanceSheet', () => {
  // Fiscal year starts in September: on 2026-10-31 the current year began 2026-09-01.
  const ledger = () => raw([
    { ...cash, opening: '1500.00', debits: '400.00', credits: '0' },          // 1900.00
    { ...fees, opening: '800.00', debits: '300.00', credits: '100.00' },      // 1000.00 owed to school
    { ...payable, opening: '-200.00', credits: '50.00' },                     // 250.00 owed to suppliers
    { ...credit, opening: '-150.00' },                                        // 150.00 student credit
    { ...retained, opening: '-1000.00' },                                     // 1000.00
    { ...tuition, opening: '-900.00', credits: '700.00' },                    // earlier years 900, this year 700
    { ...utilities, opening: '400.00', debits: '350.00' },                    // earlier years −400, this year −350
  ])

  it('adds the result of earlier years and of this year to equity so assets equal liabilities plus equity (INV-28)', async () => {
    h.queryRaw.mockResolvedValue(ledger())
    const bs = await balanceSheet({ asAt: '2026-10-31' })
    expect(bs.currentYearStart).toBe('2026-09-01')
    expect(bs.priorYearsResult).toBe('500.00')
    expect(bs.currentYearResult).toBe('350.00')
    expect(bs.totalAssets).toBe('2900.00')
    expect(bs.totalLiabilities).toBe('400.00')
    expect(bs.totalEquity).toBe('1850.00')
    expect(bs.totalLiabilitiesAndEquity).toBe('2250.00')
    expect(bs.balanced).toBe(false) // the sample above is not a closed set of books
    expect(bs.difference).toBe('650.00')
  })

  it('balances and says so when the ledger does', async () => {
    h.queryRaw.mockResolvedValue(raw([
      { ...cash, debits: '1000.00', credits: '100.00' },
      { ...payable, credits: '300.00' },
      { ...retained, credits: '400.00' },
      { ...tuition, credits: '500.00' },
      { ...utilities, debits: '300.00' },
    ]))
    const bs = await balanceSheet({ asAt: '2026-10-31' })
    expect(bs.totalAssets).toBe('900.00')
    expect(bs.balanced).toBe(true)
    expect(bs.difference).toBe('0.00')
    expect(bs.currentYearResult).toBe('200.00')
  })

  it('fills the six owner tiles from the fixed account codes', async () => {
    h.queryRaw.mockResolvedValue(ledger())
    const { tiles } = await balanceSheet({ asAt: '2026-10-31' })
    expect(tiles).toEqual({
      schoolOwns: '2900.00',
      owedToSchool: '1000.00',
      owedToSuppliers: '250.00',
      owedToStaffAndStatutory: '0.00',
      studentAdvanceCredit: '150.00',
      accumulatedSurplus: '1850.00',
    })
  })

  it('reads the fiscal-year start from settings and asks for the year start as the opening edge', async () => {
    h.startMonth = 1
    h.queryRaw.mockResolvedValue(raw([cash]))
    const bs = await balanceSheet({ asAt: '2026-10-31' })
    expect(bs.currentYearStart).toBe('2026-01-01')
    const from = h.queryRaw.mock.calls[0]![1] as Date
    expect(from.toISOString()).toBe('2025-12-31T22:00:00.000Z')
  })

  it('omits accounts whose balance is zero', async () => {
    h.queryRaw.mockResolvedValue(raw([cash, { ...fees, debits: '5.00' }]))
    const bs = await balanceSheet({ asAt: '2026-10-31' })
    expect(bs.assets[0]!.lines.map((l) => l.code)).toEqual(['1100'])
  })
})

describe('fiscalYearStartDay', () => {
  it('is the first of the start month in the year that holds the day', () => {
    expect(fiscalYearStartDay('2026-10-31', 9)).toBe('2026-09-01')
    expect(fiscalYearStartDay('2026-03-15', 9)).toBe('2025-09-01')
    expect(fiscalYearStartDay('2026-03-15', 1)).toBe('2026-01-01')
  })
})
