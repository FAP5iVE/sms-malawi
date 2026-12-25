// @vitest-environment node
/** inventoryCosting.test.ts: Finance Hardening Plan P8-06. Pure costing, no database. */
import { describe, it, expect } from 'vitest'
import { replayValuation, costIssue, receiptUnitCost, isInScope, type ValuationEntryLike } from '../inventoryCosting'

const receipt = (q: number, total: number): ValuationEntryLike => ({ kind: 'RECEIPT', quantity: q, valueChange: total })
const issue = (q: number, total: number): ValuationEntryLike => ({ kind: 'ISSUE', quantity: -q, valueChange: -total })

describe('weighted average', () => {
  const entries = [receipt(10, 1000), receipt(10, 2000)]

  it('values stock at the average of what was paid', () => {
    const v = replayValuation(entries, 'WEIGHTED_AVERAGE')
    expect(v.quantity.toFixed(2)).toBe('20.00')
    expect(v.value.toFixed(2)).toBe('3000.00')
    expect(v.unitCost.toFixed(4)).toBe('150.0000')
  })

  it('costs an issue at the average at that moment', () => {
    const c = costIssue(entries, 'WEIGHTED_AVERAGE', 5)
    expect(c.value.toFixed(2)).toBe('750.00')
    expect(c.unitCost.toFixed(4)).toBe('150.0000')
    expect(c.uncostedQuantity.toFixed(2)).toBe('0.00')
  })

  it('keeps the average after an issue and moves it with the next receipt', () => {
    const after = [...entries, issue(5, 750), receipt(5, 1000)]
    const v = replayValuation(after, 'WEIGHTED_AVERAGE')
    expect(v.quantity.toFixed(2)).toBe('20.00')
    expect(v.value.toFixed(2)).toBe('3250.00')
  })
})

describe('first in, first out', () => {
  const entries = [receipt(10, 1000), receipt(10, 2000)]

  it('uses the oldest receipts first', () => {
    const c = costIssue(entries, 'FIFO', 15)
    expect(c.value.toFixed(2)).toBe('2000.00') // 10 x 100 + 5 x 200
    expect(c.unitCost.toFixed(4)).toBe('133.3333')
  })

  it('leaves the dearer layer for later', () => {
    const v = replayValuation([...entries, issue(15, 2000)], 'FIFO')
    expect(v.quantity.toFixed(2)).toBe('5.00')
    expect(v.value.toFixed(2)).toBe('1000.00')
    expect(v.unitCost.toFixed(4)).toBe('200.0000')
  })

  it('does not let an early issue consume a later receipt', () => {
    const v = replayValuation([receipt(5, 500), issue(5, 500), receipt(5, 1000)], 'FIFO')
    expect(v.value.toFixed(2)).toBe('1000.00')
  })
})

describe('stock with no value', () => {
  it('costs nothing when there is nothing valued to draw on, and says how much was uncosted', () => {
    const c = costIssue([], 'WEIGHTED_AVERAGE', 4)
    expect(c.value.toFixed(2)).toBe('0.00')
    expect(c.costedQuantity.toFixed(2)).toBe('0.00')
    expect(c.uncostedQuantity.toFixed(2)).toBe('4.00')
  })

  it('costs only the valued part of an issue that is larger than what is valued', () => {
    const c = costIssue([receipt(3, 300)], 'FIFO', 5)
    expect(c.value.toFixed(2)).toBe('300.00')
    expect(c.uncostedQuantity.toFixed(2)).toBe('2.00')
  })
})

describe('revaluation, write-off, unit cost and scope', () => {
  it('changes the value without changing the quantity', () => {
    const v = replayValuation([receipt(10, 1000), { kind: 'REVALUATION', quantity: 0, valueChange: -200 }], 'WEIGHTED_AVERAGE')
    expect(v.quantity.toFixed(2)).toBe('10.00')
    expect(v.value.toFixed(2)).toBe('800.00')
  })

  it('takes a write-off out at cost', () => {
    const v = replayValuation([receipt(10, 1000), { kind: 'WRITE_OFF', quantity: -2, valueChange: -200 }], 'WEIGHTED_AVERAGE')
    expect(v.quantity.toFixed(2)).toBe('8.00')
    expect(v.value.toFixed(2)).toBe('800.00')
  })

  it('works a receipt unit cost to 4 dp', () => {
    expect(receiptUnitCost('1000.00', 3).toFixed(4)).toBe('333.3333')
    expect(receiptUnitCost('10.00', 0).toFixed(4)).toBe('0.0000')
  })

  it('decides scope by category, ignoring case and spaces', () => {
    expect(isInScope('ALL', [], null)).toBe(true)
    expect(isInScope('CATEGORIES', ['Stationery'], ' stationery ')).toBe(true)
    expect(isInScope('CATEGORIES', ['Stationery'], 'Cleaning')).toBe(false)
    expect(isInScope('CATEGORIES', ['Stationery'], null)).toBe(false)
  })
})
