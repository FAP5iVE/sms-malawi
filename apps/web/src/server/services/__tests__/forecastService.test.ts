/**
 * forecastService.test.ts
 * [CHANGE TYPE]: MAJOR REWRITE (R19 — unit-test suite repair).
 *
 * The nonexistent `generateForecast` (and its asserted
 * projectedRevenue/projectedExpenses/projectedNet shape) is replaced by the
 * real `getCashFlowForecast`, whose ForecastReport exposes feeRevenue /
 * expenses / netCashFlow time-series plus totalActualRev / totalForecastRev /
 * totalActualExp / totalForecastExp aggregates. Assertions target that real
 * shape.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ reportsOn: false, byMonth: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.reportsOn) }))
vi.mock('@/server/services/registerReportingService', () => ({ registerByMonth: h.byMonth }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment:      { findMany: vi.fn() },
    feeStructure: { findMany: vi.fn() },
    student:      { groupBy: vi.fn() },
    expense:      { findMany: vi.fn() },
  },
}))

import { prisma } from '@/lib/prisma'
import * as forecast from '../forecastService'

const mp = prisma as unknown as {
  payment:      { findMany: ReturnType<typeof vi.fn> }
  feeStructure: { findMany: ReturnType<typeof vi.fn> }
  student:      { groupBy: ReturnType<typeof vi.fn> }
  expense:      { findMany: ReturnType<typeof vi.fn> }
}

describe('forecastService.getCashFlowForecast', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.reportsOn = false
    mp.payment.findMany.mockResolvedValue([])
    mp.feeStructure.findMany.mockResolvedValue([])
    mp.student.groupBy.mockResolvedValue([])
    mp.expense.findMany.mockResolvedValue([])
  })

  it('returns a ForecastReport with the real time-series and aggregate fields', async () => {
    const report = await forecast.getCashFlowForecast('2025/2026')
    expect(report.academicYear).toBe('2025/2026')
    expect(Array.isArray(report.feeRevenue)).toBe(true)
    expect(Array.isArray(report.expenses)).toBe(true)
    expect(Array.isArray(report.netCashFlow)).toBe(true)
    expect(typeof report.totalActualRev).toBe('number')
    expect(typeof report.totalForecastRev).toBe('number')
    expect(typeof report.totalActualExp).toBe('number')
    expect(typeof report.totalForecastExp).toBe('number')
  })

  it('aligns the netCashFlow series length with the revenue series', async () => {
    const report = await forecast.getCashFlowForecast('2025/2026', 3)
    expect(report.netCashFlow).toHaveLength(report.feeRevenue.length)
  })

  describe('with finance.v2.reports ON (P8-02: the register, payroll included)', () => {
    beforeEach(() => {
      h.reportsOn = true
      h.byMonth.mockResolvedValue([
        { month: '2025-10', totals: { FEES_RECEIVED: '500.00', EXPENSES_PAID: '200.00', PAYROLL_PAID: '300.00' } },
        { month: '2025-11', totals: { FEES_RECEIVED: '100.00', EXPENSES_PAID: '0.00', PAYROLL_PAID: '250.00' } },
      ])
    })

    it('takes actual fees from the register and counts payroll in the expenses', async () => {
      const report = await forecast.getCashFlowForecast('2025/2026')
      expect(h.byMonth).toHaveBeenCalledWith('2025-09-01', '2026-08-31')
      expect(report.feeRevenue.find((p) => p.label === 'Oct 2025')?.actual).toBe(500)
      expect(report.expenses.find((p) => p.label === 'Oct 2025')?.actual).toBe(500)
      expect(report.expenses.find((p) => p.label === 'Nov 2025')?.actual).toBe(250)
      expect(report.netCashFlow.find((p) => p.label === 'Oct 2025')?.actual).toBe(0)
      expect(report.totalActualRev).toBe(600)
      expect(report.totalActualExp).toBe(750)
    })

    it('does not read the payment or expense tables', async () => {
      await forecast.getCashFlowForecast('2025/2026')
      expect(mp.payment.findMany).not.toHaveBeenCalled()
      expect(mp.expense.findMany).not.toHaveBeenCalled()
    })
  })
})
