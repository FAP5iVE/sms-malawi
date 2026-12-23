// @vitest-environment node
/** depreciationMath.test.ts: Finance Hardening Plan P8-05. Pure arithmetic, no database. */
import { describe, it, expect } from 'vitest'
import {
  monthlyDepreciation, monthsBetween, firstOfMonth, isFullyDepreciated, residualFor, disposalOutcome, disposalLines,
  type DepreciableRecord,
} from '../depreciationMath'

const day = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m - 1, d))

function record(over: Partial<DepreciableRecord> = {}): DepreciableRecord {
  return {
    method: 'STRAIGHT_LINE', usefulLifeMonths: 12, annualRatePercent: null, cost: '120000.00', residualValue: '0.00',
    openingAccumulated: '0.00', accumulatedDepreciation: '0.00', depreciateFrom: day(2027, 1), ...over,
  }
}

/** Run a record month by month and return the charges. */
function runAll(base: DepreciableRecord, months: number): string[] {
  let accumulated = base.accumulatedDepreciation as string
  const charges: string[] = []
  for (let i = 0; i < months; i++) {
    const start = new Date(Date.UTC(base.depreciateFrom.getUTCFullYear(), base.depreciateFrom.getUTCMonth() + i, 1))
    const amount = monthlyDepreciation({ ...base, accumulatedDepreciation: accumulated }, start)
    charges.push(amount.toFixed(2))
    accumulated = (Number(accumulated) + amount.toNumber()).toFixed(2)
  }
  return charges
}

describe('month arithmetic', () => {
  it('counts whole calendar months in UTC', () => {
    expect(monthsBetween(day(2027, 1), day(2027, 1))).toBe(0)
    expect(monthsBetween(day(2027, 1, 31), day(2027, 3, 1))).toBe(2)
    expect(monthsBetween(day(2026, 12), day(2027, 2))).toBe(2)
    expect(monthsBetween(day(2027, 3), day(2027, 1))).toBe(-2)
  })
  it('takes the first of the month', () => {
    expect(firstOfMonth(new Date('2027-05-19T10:00:00Z')).toISOString()).toBe('2027-05-01T00:00:00.000Z')
  })
})

describe('straight line', () => {
  it('charges an even amount and nothing before it starts', () => {
    expect(monthlyDepreciation(record(), day(2026, 12)).toFixed(2)).toBe('0.00')
    expect(monthlyDepreciation(record(), day(2027, 1)).toFixed(2)).toBe('10000.00')
  })

  it('charges a full month in the month of capitalisation and ends exactly at cost', () => {
    const charges = runAll(record(), 14)
    expect(charges.slice(0, 12).every((c) => c === '10000.00')).toBe(true)
    expect(charges.slice(12)).toEqual(['0.00', '0.00'])
  })

  it('does not drift when the monthly share has a remainder: the last month absorbs the cent', () => {
    const charges = runAll(record({ cost: '100000.00', usefulLifeMonths: 3 }), 4)
    expect(charges).toEqual(['33333.33', '33333.34', '33333.33', '0.00'])
    expect(charges.slice(0, 3).reduce((s, c) => s + Number(c), 0).toFixed(2)).toBe('100000.00')
  })

  it('leaves the residual value on the books', () => {
    const charges = runAll(record({ cost: '1000000.00', residualValue: '100000.00', usefulLifeMonths: 60 }), 61)
    expect(charges[0]).toBe('15000.00')
    expect(charges.reduce((s, c) => s + Number(c), 0).toFixed(2)).toBe('900000.00')
    expect(charges[60]).toBe('0.00')
  })

  it('spreads only what is left over the life that is left when the asset came with depreciation already taken', () => {
    const charges = runAll(record({ cost: '120000.00', openingAccumulated: '30000.00', accumulatedDepreciation: '30000.00', usefulLifeMonths: 9 }), 10)
    expect(charges.slice(0, 9).every((c) => c === '10000.00')).toBe(true)
    expect(charges[9]).toBe('0.00')
  })

  it('charges nothing for an asset that is already at cost less residual', () => {
    expect(monthlyDepreciation(record({ accumulatedDepreciation: '120000.00' }), day(2027, 6)).toFixed(2)).toBe('0.00')
  })

  it('catches a skipped month up in the next one instead of losing it', () => {
    // Month 1 was never run: at month 2 the cumulative target is 2 months, so two months are charged.
    expect(monthlyDepreciation(record(), day(2027, 2)).toFixed(2)).toBe('20000.00')
  })
})

describe('reducing balance', () => {
  const base = record({ method: 'REDUCING_BALANCE', annualRatePercent: '24', cost: '100000.00', usefulLifeMonths: 60 })

  it('charges the rate on the carrying amount', () => {
    expect(monthlyDepreciation(base, day(2027, 1)).toFixed(2)).toBe('2000.00')
    expect(monthlyDepreciation({ ...base, accumulatedDepreciation: '2000.00' }, day(2027, 2)).toFixed(2)).toBe('1960.00')
  })

  it('never goes below the residual value', () => {
    const near = record({ method: 'REDUCING_BALANCE', annualRatePercent: '100', cost: '1000.00', residualValue: '990.00' })
    expect(monthlyDepreciation(near, day(2027, 1)).toFixed(2)).toBe('10.00')
    expect(monthlyDepreciation({ ...near, accumulatedDepreciation: '10.00' }, day(2027, 2)).toFixed(2)).toBe('0.00')
  })

  it('charges nothing without a rate', () => {
    expect(monthlyDepreciation({ ...base, annualRatePercent: null }, day(2027, 1)).toFixed(2)).toBe('0.00')
  })
})

describe('full depreciation and residual value', () => {
  it('knows when nothing more can be charged', () => {
    expect(isFullyDepreciated({ cost: '100.00', residualValue: '10.00', accumulatedDepreciation: '90.00' })).toBe(true)
    expect(isFullyDepreciated({ cost: '100.00', residualValue: '10.00', accumulatedDepreciation: '89.99' })).toBe(false)
  })
  it('works the residual out of the percent, half-up', () => {
    expect(residualFor('1000000.00', { residualPercent: 10 }).toFixed(2)).toBe('100000.00')
    expect(residualFor('100.05', { residualPercent: 10 }).toFixed(2)).toBe('10.01')
  })
})

describe('disposal', () => {
  const total = (lines: ReturnType<typeof disposalLines>, side: 'debit' | 'credit') =>
    lines.reduce((s, l) => s + Number(l[side]?.toFixed(2) ?? 0), 0).toFixed(2)

  it('is a gain when it sells for more than the carrying amount', () => {
    const o = disposalOutcome('100000.00', '40000.00', '70000.00')
    expect(o.carryingAmount.toFixed(2)).toBe('60000.00')
    expect(o.gainLoss.toFixed(2)).toBe('10000.00')
    const lines = disposalLines('100000.00', '40000.00', '70000.00')
    expect(lines.map((l) => l.key)).toEqual(['ACCUMULATED', 'PROCEEDS', 'COST', 'GAIN'])
    expect(total(lines, 'debit')).toBe(total(lines, 'credit'))
  })

  it('is a loss when it sells for less', () => {
    const lines = disposalLines('100000.00', '40000.00', '25000.00')
    expect(lines.map((l) => l.key)).toEqual(['ACCUMULATED', 'PROCEEDS', 'LOSS', 'COST'])
    expect(lines.find((l) => l.key === 'LOSS')!.debit!.toFixed(2)).toBe('35000.00')
    expect(total(lines, 'debit')).toBe(total(lines, 'credit'))
  })

  it('writes the whole carrying amount off when there are no proceeds', () => {
    const lines = disposalLines('100000.00', '40000.00', '0.00')
    expect(lines.map((l) => l.key)).toEqual(['ACCUMULATED', 'LOSS', 'COST'])
    expect(lines.find((l) => l.key === 'LOSS')!.debit!.toFixed(2)).toBe('60000.00')
  })

  it('has no gain or loss line when it sells at the carrying amount, and none for a fully written-off asset given away', () => {
    expect(disposalLines('100.00', '40.00', '60.00').map((l) => l.key)).toEqual(['ACCUMULATED', 'PROCEEDS', 'COST'])
    expect(disposalLines('100.00', '100.00', '0.00').map((l) => l.key)).toEqual(['ACCUMULATED', 'COST'])
  })
})
