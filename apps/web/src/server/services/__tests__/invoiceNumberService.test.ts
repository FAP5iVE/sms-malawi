/**
 * invoiceNumberService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P2-07 (X-25, X-26).
 *
 * What the service asks of the database and what it makes of the answer. The stand-in keeps a counter the way the
 * statement does (one row per key and scope, held by a transaction until it ends, undone on rollback), so the two
 * promises are stated here too; Postgres proves them in `__integration__/invoiceNumbering.itest.ts`.
 */
import { describe, it, expect } from 'vitest'
import { nextInvoiceNumber, nextNumber, type CounterTx } from '../invoiceNumberService'

function database() {
  const committed = new Map<string, number>()
  const queue = new Map<string, Promise<void>>()
  const statements: Array<{ sql: string; values: unknown[] }> = []

  async function transaction<T>(work: (tx: CounterTx) => Promise<T>): Promise<T> {
    const mine = new Map<string, number>()
    const releases: Array<() => void> = []
    const tx = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        statements.push({ sql: strings.join('?'), values })
        const row = values.join('/')
        if (!mine.has(row)) {
          const before = queue.get(row) ?? Promise.resolve()
          let release!: () => void
          queue.set(row, new Promise<void>((resolve) => { release = resolve }))
          releases.push(release)
          await before
        }
        const value = (mine.get(row) ?? committed.get(row) ?? 0) + 1
        mine.set(row, value)
        return [{ value }]
      },
    } as unknown as CounterTx
    try {
      const result = await work(tx)
      for (const [row, value] of mine) committed.set(row, value)
      return result
    } finally {
      releases.forEach((release) => release())
    }
  }
  return { transaction, statements }
}

describe('nextNumber', () => {
  it('counts per key and scope with one upsert', async () => {
    const db = database()
    expect(await db.transaction((tx) => nextNumber(tx, 'INV', 2026))).toBe(1)
    expect(await db.transaction((tx) => nextNumber(tx, 'INV', 2026))).toBe(2)
    expect(await db.transaction((tx) => nextNumber(tx, 'INV', 2027))).toBe(1)
    expect(await db.transaction((tx) => nextNumber(tx, 'RCT', 2026))).toBe(1)
    expect(db.statements[0]!.values).toEqual(['INV', '2026'])
    expect(db.statements[0]!.sql).toContain('ON CONFLICT ("key", "scope") DO UPDATE')
  })

  it('gives numbers asked for at the same moment each their own, with no gap', async () => {
    const db = database()
    const numbers = await Promise.all(Array.from({ length: 25 }, () => db.transaction((tx) => nextNumber(tx, 'INV', 2026))))
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
  })

  it('gives the number back when the transaction is rolled back', async () => {
    const db = database()
    await expect(db.transaction(async (tx) => {
      await nextNumber(tx, 'INV', 2026)
      throw new Error('not saved')
    })).rejects.toThrow('not saved')
    expect(await db.transaction((tx) => nextNumber(tx, 'INV', 2026))).toBe(1)
  })

  it.each(['JE', 'TXN', 'FA', ''])('refuses the key "%s"', async (key) => {
    const db = database()
    await expect(db.transaction((tx) => nextNumber(tx, key, 2026))).rejects.toThrow()
    expect(db.statements).toHaveLength(0)
  })

  it('refuses an answer that is not a number', async () => {
    const tx = { $queryRaw: async () => [] } as unknown as CounterTx
    await expect(nextNumber(tx, 'INV', 2026)).rejects.toThrow('returned no number')
  })
})

describe('nextInvoiceNumber', () => {
  it('formats the number under the opening year of the academic year', async () => {
    const db = database()
    expect(await db.transaction((tx) => nextInvoiceNumber(tx, '2026/2027'))).toBe('INV-2026-0001')
    expect(db.statements[0]!.values).toEqual(['INV', '2026'])
  })
})
