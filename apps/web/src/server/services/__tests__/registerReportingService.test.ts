// @vitest-environment node
/**
 * registerReportingService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-02 (D-26).
 *
 * Which register entries are fees received, money paid for expenses and payroll paid; that a reversal or refund takes off
 * what it reverses; and which days a term covers (the settings hold this year's dates, another year's are moved).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ queryRaw: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: h.queryRaw } }))
vi.mock('@/server/services/cashbookService', () => ({
  startOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`)),
  endOfSchoolDay: (day: string) => new Date(Date.parse(`${day}T00:00:00+02:00`) + 86_400_000),
}))
vi.mock('@/server/services/settingsService', () => ({
  getTermDates: vi.fn(async () => ({
    term1: { start: '2026-09-07', end: '2026-12-11' },
    term2: { start: '2027-01-11', end: '2027-04-09' },
    term3: { start: '2027-05-03', end: '2027-08-06' },
  })),
  getCurrentPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
}))

import {
  BUCKET_OF_TYPE, classifyMovement, loadTermWindow, loadYearWindow, registerByMonth, registerTotals, termWindowFor,
} from '../registerReportingService'

beforeEach(() => h.queryRaw.mockReset())

describe('classifyMovement', () => {
  it.each([
    ['STUDENT_PAYMENT', 'IN', '100.00', 'FEES_RECEIVED', '100'],
    ['STUDENT_PAYMENT_REVERSAL', 'OUT', '30.00', 'FEES_RECEIVED', '-30'],
    ['STUDENT_REFUND', 'OUT', '20.00', 'FEES_RECEIVED', '-20'],
    ['LIBRARY_FINE_PAYMENT_REVERSAL', 'OUT', '5.00', 'FEES_RECEIVED', '-5'],
    ['EXPENSE_PAYMENT', 'OUT', '80.00', 'EXPENSES_PAID', '80'],
    ['EXPENSE_REVERSAL', 'IN', '10.00', 'EXPENSES_PAID', '-10'],
    ['PAYROLL_DISBURSEMENT', 'OUT', '500.00', 'PAYROLL_PAID', '500'],
    ['STATUTORY_REMITTANCE', 'OUT', '60.00', 'PAYROLL_PAID', '60'],
  ])('%s %s %s goes to %s as %s', (type, direction, amount, bucket, signed) => {
    const result = classifyMovement(type, direction, amount)!
    expect(result.bucket).toBe(bucket)
    expect(result.amount.toString()).toBe(signed)
  })

  it('leaves out transfers, opening balances, loans and anything that is not cash in or out', () => {
    expect(classifyMovement('ACCOUNT_TRANSFER', 'IN', '100')).toBeNull()
    expect(classifyMovement('OPENING_BALANCE', 'IN', '100')).toBeNull()
    expect(classifyMovement('LOAN_DISBURSEMENT', 'OUT', '100')).toBeNull()
    expect(classifyMovement('STUDENT_PAYMENT', 'NONE', '100')).toBeNull()
  })

  it('every kind it counts is a real register kind that moves cash', () => {
    expect(Object.keys(BUCKET_OF_TYPE).sort()).toEqual([
      'ADVANCE_PAYMENT', 'EXPENSE_PAYMENT', 'EXPENSE_REVERSAL', 'LIBRARY_FINE_PAYMENT', 'LIBRARY_FINE_PAYMENT_REVERSAL',
      'PAYROLL_DISBURSEMENT', 'PAYROLL_REVERSAL', 'SPONSOR_PAYMENT', 'STATUTORY_REMITTANCE', 'STUDENT_PAYMENT',
      'STUDENT_PAYMENT_REVERSAL', 'STUDENT_REFUND',
    ])
  })
})

describe('registerByMonth and registerTotals', () => {
  it('adds each month up by bucket, oldest first, with reversals and refunds taken off', async () => {
    h.queryRaw.mockResolvedValue([
      { month: '2026-10', type: 'STUDENT_PAYMENT', direction: 'IN', total: '1000.00' },
      { month: '2026-10', type: 'STUDENT_REFUND', direction: 'OUT', total: '150.00' },
      { month: '2026-10', type: 'EXPENSE_PAYMENT', direction: 'OUT', total: '300.00' },
      { month: '2026-09', type: 'PAYROLL_DISBURSEMENT', direction: 'OUT', total: '700.00' },
      { month: '2026-09', type: 'ACCOUNT_TRANSFER', direction: 'OUT', total: '9999.00' },
    ])
    const months = await registerByMonth('2026-09-01', '2026-10-31')
    expect(months.map((m) => m.month)).toEqual(['2026-09', '2026-10'])
    expect(months[0]!.totals).toEqual({ FEES_RECEIVED: '0.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '700.00' })
    expect(months[1]!.totals).toEqual({ FEES_RECEIVED: '850.00', EXPENSES_PAID: '300.00', PAYROLL_PAID: '0.00' })

    h.queryRaw.mockResolvedValue([
      { month: '2026-09', type: 'PAYROLL_DISBURSEMENT', direction: 'OUT', total: '700.00' },
      { month: '2026-10', type: 'STUDENT_PAYMENT', direction: 'IN', total: '1000.00' },
    ])
    expect(await registerTotals('2026-09-01', '2026-10-31')).toEqual({ FEES_RECEIVED: '1000.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '700.00' })
  })

  it('asks for school-day edges and only the kinds it counts', async () => {
    h.queryRaw.mockResolvedValue([])
    await registerByMonth('2026-10-01', '2026-10-31')
    const values = h.queryRaw.mock.calls[0]!.slice(1) as unknown[]
    expect(values[0]).toEqual(Object.keys(BUCKET_OF_TYPE))
    expect((values[1] as Date).toISOString()).toBe('2026-09-30T22:00:00.000Z')
    expect((values[2] as Date).toISOString()).toBe('2026-10-31T22:00:00.000Z')
  })

  it('is empty for a quiet span', async () => {
    h.queryRaw.mockResolvedValue([])
    expect(await registerByMonth('2026-10-01', '2026-10-31')).toEqual([])
    expect(await registerTotals('2026-10-01', '2026-10-31')).toEqual({ FEES_RECEIVED: '0.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '0.00' })
  })
})

describe('term windows', () => {
  const dates = {
    term1: { start: '2026-09-07', end: '2026-12-11' },
    term2: { start: '2027-01-11', end: '2027-04-09' },
    term3: { start: '2027-05-03', end: '2027-08-06' },
  }

  it('the current year\'s term is the dates in the settings', () => {
    expect(termWindowFor('2026/2027', 2, '2026/2027', dates)).toEqual({ from: '2027-01-11', to: '2027-04-09' })
  })

  it('another year\'s term is the same dates moved by the difference in years', () => {
    expect(termWindowFor('2025/2026', 1, '2026/2027', dates)).toEqual({ from: '2025-09-07', to: '2025-12-11' })
    expect(termWindowFor('2027/2028', 3, '2026/2027', dates)).toEqual({ from: '2028-05-03', to: '2028-08-06' })
  })

  it('is null for a term that does not exist or dates that are not usable', () => {
    expect(termWindowFor('2026/2027', 4, '2026/2027', dates)).toBeNull()
    expect(termWindowFor('2026/2027', 1, '2026/2027', { ...dates, term1: { start: 'soon', end: 'later' } })).toBeNull()
    expect(termWindowFor('2026/2027', 1, '2026/2027', { ...dates, term1: { start: '2026-12-11', end: '2026-09-07' } })).toBeNull()
    expect(termWindowFor('next year', 1, '2026/2027', dates)).toBeNull()
  })

  it('loads the window from the settings, and the whole year from term 1 to term 3', async () => {
    expect(await loadTermWindow('2026/2027', 1)).toEqual({ from: '2026-09-07', to: '2026-12-11' })
    expect(await loadYearWindow('2026/2027')).toEqual({ from: '2026-09-07', to: '2027-08-06' })
  })
})
