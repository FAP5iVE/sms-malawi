// Finance Hardening P7-02 (T-12): which recorded movement a statement line is. No database.
import { describe, expect, it } from 'vitest'
import { autoMatch, daysApart, linesWithSuggestions, suggestionsFor, type MatchableLine, type MatchableMovement } from '@/server/lib/statementMatching'

const line = (id: string, over: Partial<MatchableLine> = {}): MatchableLine =>
  ({ id, date: '2026-11-10', cents: 50_000, reference: null, description: '', ...over })
const move = (id: string, over: Partial<MatchableMovement> = {}): MatchableMovement =>
  ({ id, date: '2026-11-10', cents: 50_000, references: [], reversalPair: false, ...over })

describe('automatic matching', () => {
  it('matches the same reference and amount, however far apart the dates are', () => {
    expect(autoMatch([line('l', { reference: 'R1' })], [move('m', { references: ['R1'], date: '2026-09-01' })], 3))
      .toEqual([{ lineId: 'l', movementId: 'm' }])
  })
  it('does not match the same reference with another amount or the other direction', () => {
    expect(autoMatch([line('l', { reference: 'R1' })], [move('m', { references: ['R1'], cents: 40_000, date: '2026-09-01' })], 3)).toEqual([])
    expect(autoMatch([line('l', { reference: 'R1' })], [move('m', { references: ['R1'], cents: -50_000 })], 3)).toEqual([])
  })
  it('matches on amount inside the window, and not outside it', () => {
    expect(autoMatch([line('l')], [move('m', { date: '2026-11-07' })], 3)).toHaveLength(1)
    expect(autoMatch([line('l')], [move('m', { date: '2026-11-06' })], 3)).toEqual([])
    expect(autoMatch([line('l')], [move('m', { date: '2026-11-11' })], 0)).toEqual([])
  })
  it('leaves it to a person when two movements fit one line, or one movement fits two lines', () => {
    expect(autoMatch([line('l')], [move('m1'), move('m2')], 3)).toEqual([])
    expect(autoMatch([line('l1'), line('l2')], [move('m')], 3)).toEqual([])
    expect(autoMatch([line('l1', { reference: 'R1' }), line('l2', { reference: 'R1' })], [move('m', { references: ['R1'] })], 3)).toEqual([])
  })
  it('uses the reference first, so the other equal amount is left for the other movement', () => {
    const pairs = autoMatch([line('l1', { reference: 'R1' }), line('l2')], [move('m1', { references: ['R1'] }), move('m2')], 3)
    expect(pairs).toEqual([{ lineId: 'l1', movementId: 'm1' }, { lineId: 'l2', movementId: 'm2' }])
  })
  it('never matches on amount alone when the references disagree or the movement was reversed', () => {
    expect(autoMatch([line('l', { reference: 'BANK9' })], [move('m', { references: ['R1'] })], 3)).toEqual([])
    expect(autoMatch([line('l')], [move('m', { reversalPair: true })], 3)).toEqual([])
    expect(autoMatch([line('l', { reference: 'BANK9' })], [move('m')], 3)).toHaveLength(1)
  })
})

describe('suggestions', () => {
  it('ranks a reference above a reference inside the description, then amount and date, then amount', () => {
    const found = suggestionsFor(
      line('l', { reference: 'R1', description: 'Transfer ref RCT-2026-0007 thanks' }),
      [
        move('amount', { date: '2026-08-01' }),
        move('near', { date: '2026-11-09' }),
        move('inside', { references: ['RCT20260007'], cents: 10_000 }),
        move('same', { references: ['R1'], cents: 10_000 }),
        move('wrongWay', { references: ['R1'], cents: -50_000 }),
      ],
      3,
    )
    expect(found.map((s) => [s.movementId, s.reason])).toEqual([
      ['same', 'REFERENCE'], ['inside', 'REFERENCE_IN_DESCRIPTION'], ['near', 'AMOUNT_AND_DATE'], ['amount', 'AMOUNT'],
    ])
  })
  it('does not look for a short reference inside a description, and gives at most five', () => {
    expect(suggestionsFor(line('l', { description: 'ROOM 12', cents: 100 }), [move('m', { references: ['12'] })], 3)).toEqual([])
    expect(suggestionsFor(line('l'), Array.from({ length: 9 }, (_, i) => move(`m${i}`)), 3)).toHaveLength(5)
  })
  it('flags exactly the lines that would get a suggestion', () => {
    const movements = [move('m', { references: ['RCT20260007'], cents: 10_000 }), move('n', { cents: -700, references: ['R9'] })]
    const lines = [
      line('amount', { cents: -700 }), line('ref', { cents: 1, reference: 'RCT20260007' }),
      line('inside', { cents: 2, description: 'ref rct-2026-0007' }), line('none', { cents: 3 }),
      line('wrongWay', { cents: 700 }), line('refOtherWay', { cents: -1, reference: 'RCT20260007' }),
    ]
    const flagged = linesWithSuggestions(lines, movements)
    expect([...flagged].sort()).toEqual(['amount', 'inside', 'ref'])
    for (const item of lines) expect(suggestionsFor(item, movements, 3).length > 0).toBe(flagged.has(item.id))
  })
  it('counts days across a month end', () => {
    expect(daysApart('2026-10-30', '2026-11-02')).toBe(3)
  })
})
