/**
 * ledgerStatements.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-01 (Part 4 §12.1; INV-09, INV-27, INV-28).
 *
 * On a REAL Postgres: the trial balance, income statement and balance sheet read from posted journal lines only (a draft is
 * not in them), cut days at school midnight (22:00 UTC the evening before), agree with themselves (debits equal credits;
 * assets equal liabilities plus equity, with the result of earlier years carried into equity), and the control-account
 * report shows a ledger balance that its sub-ledger does not explain.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration ledgerStatements
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build environment
 * that wrote it cannot download the Prisma engine). The SQL of every statement was run on a local Postgres 16 with the
 * migrations applied.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => false),
  get: vi.fn(async () => 1), // the fiscal year starts in January for this test
}))

import { createJournalEntry, postEntry } from '../services/accountingService'
import { balanceSheet, incomeStatement, trialBalance } from '../services/ledgerStatementService'
import { cashFlow } from '../services/cashFlowService'
import { controlAccountReport } from '../services/controlAccountService'

const ACTOR = 'itest-ls-actor'

describe.skipIf(!integrationEnabled())('ledger statements (P8-01)', () => {
  let db: TestDb

  async function post(reference: string, entryDate: Date, lines: Array<{ accountCode: string; debit?: number; credit?: number }>): Promise<void> {
    await db.prisma.$transaction(async (tx) => {
      const id = await createJournalEntry({ reference, description: `itest ${reference}`, entryDate, actorUid: ACTOR, lines }, tx)
      await postEntry(id, ACTOR, tx)
    }, { timeout: 60_000 })
  }
  const row = <T extends { code: string }>(rows: T[], code: string) => rows.find((r) => r.code === code)

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    // Earlier year: fees billed 1000.
    await post('LS-A', new Date('2025-12-15T09:00:00Z'), [{ accountCode: '1100', debit: 1000 }, { accountCode: '4000', credit: 1000 }])
    // April: a bill of 300 for utilities, unpaid.
    await post('LS-B', new Date('2026-04-10T09:00:00Z'), [{ accountCode: '5100', debit: 300 }, { accountCode: '2000', credit: 300 }])
    // 22:30 UTC on 30 April is 00:30 on 1 May in Malawi: it belongs to May.
    await post('LS-C', new Date('2026-04-30T22:30:00Z'), [{ accountCode: '1100', debit: 200 }, { accountCode: '4000', credit: 200 }])
    // A draft that is never posted must be in no statement.
    await db.prisma.$transaction((tx) => createJournalEntry({
      reference: 'LS-DRAFT', description: 'itest draft, never posted', entryDate: new Date('2026-04-15T09:00:00Z'), actorUid: ACTOR,
      lines: [{ accountCode: '1100', debit: 9_999 }, { accountCode: '4000', credit: 9_999 }],
    }, tx))
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  it('trial balance: debits equal credits, drafts are left out, balances are signed correctly', async () => {
    const tb = await trialBalance({ asAt: '2026-06-30' })
    expect(tb.balanced).toBe(true)
    expect(row(tb.rows, '1100')).toMatchObject({ closing: '1200.00', closingDebit: '1200.00', closingCredit: '0.00' })
    expect(row(tb.rows, '2000')).toMatchObject({ closing: '-300.00', closingCredit: '300.00' })
  })

  it('trial balance for April: opening from before, movement inside, and 1 May school time is not April', async () => {
    const tb = await trialBalance({ from: '2026-04-01', to: '2026-04-30' })
    expect(row(tb.rows, '1100')).toMatchObject({ opening: '1000.00', debits: '0.00', closing: '1000.00' })
    expect(row(tb.rows, '5100')).toMatchObject({ debits: '300.00' })
    expect(tb.balanced).toBe(true)
  })

  it('income statement: April has the expense only; May has the revenue that belongs to it', async () => {
    const april = await incomeStatement({ from: '2026-04-01', to: '2026-04-30' })
    expect(april.totalExpenses).toBe('300.00')
    expect(april.netRevenue).toBe('0.00')
    expect(april.netResult).toBe('-300.00')
    const may = await incomeStatement({ from: '2026-05-01', to: '2026-05-31' })
    expect(may.netRevenue).toBe('200.00')
  })

  it('balance sheet: assets equal liabilities plus equity, with earlier years carried into equity', async () => {
    const bs = await balanceSheet({ asAt: '2026-06-30' })
    expect(bs.currentYearStart).toBe('2026-01-01')
    expect(bs.priorYearsResult).toBe('1000.00')
    expect(bs.currentYearResult).toBe('-100.00')
    expect(bs.totalAssets).toBe('1200.00')
    expect(bs.totalLiabilities).toBe('300.00')
    expect(bs.totalEquity).toBe('900.00')
    expect(bs.balanced).toBe(true)
    expect(bs.tiles.owedToSchool).toBe('1200.00')
    expect(bs.tiles.owedToSuppliers).toBe('300.00')
  })

  it('cash flow has no payment accounts here, so it is empty and agrees with the ledger', async () => {
    const cf = await cashFlow({ from: '2026-04-01', to: '2026-04-30' })
    expect(cf.received).toEqual([])
    expect(cf.reconciles).toBe(true)
  })

  it('control accounts: receivables in the ledger that no invoice explains is a difference, expected while the receivables rules are off', async () => {
    const report = await controlAccountReport(new Date('2026-06-30T10:00:00Z'))
    const tie = report.ties.find((t) => t.accountCode === '1100')!
    expect(tie).toMatchObject({ ledger: '1200.00', subLedgerTotal: '0.00', status: 'DIFFERS' })
    expect(report.accruing).toBe(false)
    expect(tie.note).toContain('not switched on')
  })
})
