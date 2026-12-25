/**
 * fixedAssetsAndStock.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 (fixed assets) and P8-06 (inventory valuation).
 *
 * On a REAL Postgres: the migrations seeded the default policies and the new accounts and mapping keys; an opening-balance asset
 * is capitalised with a balanced entry once a second person approves; depreciation posts month by month (a month cannot be skipped
 * or posted twice) and the latest run can be reversed; a disposal moves the asset off the register with a balanced entry;
 * the stock valuation entries are append-only; an opening valuation and an issue keep account 1210 equal to the stock report.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration fixedAssetsAndStock
 *
 * STATUS: written against the schema, the services and the harness API by reading them; NOT run. The build environment that
 * wrote it cannot download the Prisma engine. Run it on a Neon branch before merging.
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
  isFinanceV2: vi.fn(async (flag: string) => flag === 'accountsRegistry' || flag === 'expenses'),
  get: vi.fn(async () => 1),
}))

import { runFinancialTransaction } from '../lib/financialUnitOfWork'
import { decideCapitalisation, decideDisposal, requestCapitalisation, requestDisposal } from '../services/fixedAssetService'
import { postRun, reverseRun } from '../services/depreciationService'
import { getStockValueReport, postOpeningValuation, valueIssue } from '../services/inventoryValuationService'

const FIN = 'itest-assets-finance'
const BOSS = 'itest-assets-boss'

describe.skipIf(!integrationEnabled())('fixed assets and stock valuation (P8-05, P8-06)', () => {
  let db: TestDb
  let assetId = ''
  let recordId = ''
  const periods: Record<string, string> = {}

  const ensurePeriod = async (year: number, month: number) => {
    const start = new Date(Date.UTC(year, month - 1, 1))
    const end = new Date(Date.UTC(year, month, 0))
    const row = await db.prisma.financialPeriod.upsert({
      where: { startDate: start }, update: {}, create: { startDate: start, endDate: end, fiscalYear: year, createdByUid: FIN },
    })
    return row.id
  }
  /** The lines of the entry a financial transaction posted, as "code debit credit". */
  const linesOf = async (transactionId: string) => {
    const rows = await db.prisma.$queryRawUnsafe<Array<{ code: string; debit: string; credit: string }>>(
      `SELECT c."code", jl."debit"::text AS "debit", jl."credit"::text AS "credit"
         FROM "financial_transactions" ft
         JOIN "journal_lines" jl ON jl."journalEntryId" = ft."journalEntryId"
         JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
        WHERE ft."id" = $1 ORDER BY c."code"`, transactionId)
    return rows.map((r) => ({ code: r.code, debit: Number(r.debit), credit: Number(r.credit) }))
  }
  const balanced = (lines: Array<{ debit: number; credit: number }>) =>
    Math.abs(lines.reduce((s, l) => s + l.debit, 0) - lines.reduce((s, l) => s + l.credit, 0)) < 0.005
  const ledgerBalance = async (code: string) => {
    const r = await db.prisma.$queryRawUnsafe<Array<{ b: string | null }>>(
      `SELECT SUM(jl."debit" - jl."credit")::text AS "b" FROM "journal_lines" jl
         JOIN "journal_entries" je ON je."id" = jl."journalEntryId" JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
        WHERE c."code" = $1 AND je."status" IN ('POSTED', 'REVERSED')`, code)
    return Number(r[0]?.b ?? 0)
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    for (const [y, m] of [[2026, 9], [2026, 10], [2026, 11]] as const) periods[`${y}-${m}`] = await ensurePeriod(y, m)
    const asset = await db.prisma.asset.create({
      data: { name: 'ITEST staff room table', category: 'FURNITURE', createdByUid: FIN, assetTag: 'ITEST-FA-1', classification: 'FIXED_ASSET', sourceType: 'OPENING_BALANCE' },
    })
    assetId = asset.id
  }, 240_000)
  afterAll(async () => { holder.current = null; await db?.teardown() })

  it('the migrations seeded the policies, the accounts and the mapping keys', async () => {
    const fa = await db.prisma.fixedAssetPolicy.findMany({ where: { status: 'ACTIVE' } })
    expect(fa).toHaveLength(1)
    expect(fa[0]!.revision).toBe(1)
    expect(Number(fa[0]!.capitalisationThreshold)).toBe(100000)
    const inv = await db.prisma.inventoryPolicy.findMany({ where: { status: 'ACTIVE' } })
    expect(inv).toHaveLength(1)
    expect(inv[0]).toMatchObject({ method: 'WEIGHTED_AVERAGE', scope: 'ALL' })
    const codes = await db.prisma.chartOfAccount.findMany({ where: { code: { in: ['1400', '1410', '4950', '4960', '5500', '5510', '1210', '2400', '5310', '5930'] } }, select: { code: true } })
    expect(codes).toHaveLength(10)
    const keys = await db.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT COUNT(*)::bigint AS n FROM "account_mappings" WHERE "key" IN ('ASSET.FIXED_COST','ASSET.ACCUM_DEPRECIATION','EXPENSE.DEPRECIATION','ASSET.INVENTORY','LIAB.GRNI')`)
    expect(Number(keys[0]!.n)).toBe(5)
  })

  it('capitalises an asset only when a second person approves, with a balanced entry', async () => {
    const req = await requestCapitalisation({ assetId, kind: 'OPENING', cost: '120000.00', capitalisedAt: '2026-09-10' }, FIN, 'finance')
    recordId = req.id
    expect(req.status).toBe('PENDING')
    expect(await ledgerBalance('1400')).toBe(0)
    await expect(decideCapitalisation(recordId, 'APPROVE', undefined, FIN, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_OF_DUTIES' })
    const done = await decideCapitalisation(recordId, 'APPROVE', undefined, BOSS, 'high_rank')
    expect(done.status).toBe('ACTIVE')
    const row = await db.prisma.fixedAssetRecord.findUniqueOrThrow({ where: { id: recordId } })
    const lines = await linesOf(row.financialTransactionId!)
    expect(balanced(lines)).toBe(true)
    expect(lines.find((l) => l.code === '1400')?.debit).toBe(120000)
    expect(await ledgerBalance('1400')).toBe(120000)
  })

  it('posts depreciation one month at a time, never skipping or repeating a month', async () => {
    await expect(postRun(periods['2026-10']!, FIN, 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    const sep = await postRun(periods['2026-09']!, FIN, 'finance')
    expect(sep.status).toBe('POSTED')
    await expect(postRun(periods['2026-09']!, FIN, 'finance')).rejects.toMatchObject({ code: 'ALREADY_POSTED' })
    const oct = await postRun(periods['2026-10']!, FIN, 'finance')
    const record = await db.prisma.fixedAssetRecord.findUniqueOrThrow({ where: { id: recordId } })
    expect(Number(record.accumulatedDepreciation)).toBe(2000) // 120,000 over the 120-month default life
    const run = await db.prisma.depreciationRun.findUniqueOrThrow({ where: { id: oct.id } })
    const lines = await linesOf(run.financialTransactionId!)
    expect(balanced(lines)).toBe(true)
    expect(lines.find((l) => l.code === '5500')?.debit).toBe(1000)
    expect(lines.find((l) => l.code === '1410')?.credit).toBe(1000)
    expect(await ledgerBalance('1410')).toBe(-2000)
  })

  it('reverses only the latest run, and not by the person who posted it', async () => {
    const runs = await db.prisma.depreciationRun.findMany({ orderBy: { periodEnd: 'asc' } })
    await expect(reverseRun(runs[0]!.id, 'Too early', BOSS, 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(reverseRun(runs[1]!.id, 'Wrong life', FIN, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_OF_DUTIES' })
    const reversed = await reverseRun(runs[1]!.id, 'Wrong life', BOSS, 'high_rank')
    expect(reversed.status).toBe('REVERSED')
    const record = await db.prisma.fixedAssetRecord.findUniqueOrThrow({ where: { id: recordId } })
    expect(Number(record.accumulatedDepreciation)).toBe(1000)
    expect(await ledgerBalance('1410')).toBe(-1000)
  })

  it('writes an asset off with a balanced entry and takes it off the register', async () => {
    const asked = await requestDisposal({ recordId, kind: 'WRITE_OFF', disposalDate: '2026-11-02', reason: 'Broken beyond repair' }, FIN, 'finance')
    await expect(decideDisposal(asked.disposal!.id, 'APPROVE', undefined, FIN, 'finance')).rejects.toMatchObject({ code: 'SEGREGATION_OF_DUTIES' })
    const done = await decideDisposal(asked.disposal!.id, 'APPROVE', undefined, BOSS, 'high_rank')
    expect(done.status).toBe('DISPOSED')
    expect((await db.prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).status).toBe('DISPOSED')
    expect(await ledgerBalance('1400')).toBe(0)
    expect(await ledgerBalance('1410')).toBe(0)
    expect(await ledgerBalance('5510')).toBe(119000) // 120,000 cost less 1,000 depreciation
  })

  it('refuses to delete a register record or to change one of the audit-bearing tables behind the app', async () => {
    await expect(db.prisma.$executeRawUnsafe(`DELETE FROM "fixed_asset_records" WHERE "id" = '${recordId}'`)).rejects.toThrow()
    await expect(db.prisma.$executeRawUnsafe(`DELETE FROM "depreciation_runs"`)).rejects.toThrow()
  })

  describe('stock valuation', () => {
    let itemId = ''

    it('values opening stock at the cost given, Dr 1210 / Cr opening equity, and the report agrees with the ledger', async () => {
      const item = await db.prisma.inventoryItem.create({ data: { itemCode: 'ITEST-PEN', name: 'ITEST pens', category: 'STATIONERY', unitOfMeasure: 'box' } })
      itemId = item.id
      await db.prisma.inventoryTransaction.create({ data: { inventoryItemId: itemId, transactionType: 'OPENING_BALANCE', quantity: 10, performedByUid: FIN } })
      const posted = await postOpeningValuation([{ itemId, unitCost: '50.00' }], BOSS, 'high_rank')
      expect(posted).toMatchObject({ items: 1, total: '500.00' })
      const lines = await linesOf(posted.transactionId)
      expect(balanced(lines)).toBe(true)
      expect(lines.find((l) => l.code === '1210')?.debit).toBe(500)
      const report = await getStockValueReport()
      expect(report.totalValue).toBe('500.00')
      expect(report.difference).toBe('0.00')
      expect(report.unvaluedItems).toBe(0)
    })

    it('costs an issue at the weighted average and keeps the ledger equal to the report', async () => {
      await db.prisma.inventoryTransaction.create({ data: { inventoryItemId: itemId, transactionType: 'ISSUE', quantity: 4, performedByUid: FIN } })
      const issued = await runFinancialTransaction({ actorUid: FIN }, (tx) => valueIssue(tx, { itemId, quantity: 4, inventoryTransactionId: 'itest-inv-issue-1', actorUid: FIN, actorRole: 'storekeeper' }))
      expect(issued?.value.toFixed(2)).toBe('200.00')
      const report = await getStockValueReport()
      expect(report.totalValue).toBe('300.00')
      expect(report.difference).toBe('0.00')
      expect(await ledgerBalance('1210')).toBe(300)
    })

    it('keeps valuation entries append-only', async () => {
      await expect(db.prisma.$executeRawUnsafe(`UPDATE "inventory_valuation_entries" SET "note" = 'changed'`)).rejects.toThrow()
      await expect(db.prisma.$executeRawUnsafe(`DELETE FROM "inventory_valuation_entries"`)).rejects.toThrow()
    })
  })
})
