/**
 * apps/web/src/server/services/__tests__/repairService.test.ts
 *
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.1, §5.4). The scan engine against a stand-in database: that a rule is
 *   shaped into the report correctly, that one failing rule does not stop the rest, that the report is hashed the same way
 *   every time, and that a scan keeps its report and its audit entry together. (Real queries are proved by repairScan.itest.ts.)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    staffProfile: { findMany: vi.fn() },
    repairScanReport: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  runTx: vi.fn(),
  record: vi.fn(),
  controls: vi.fn(),
  create: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/server/lib/financialUnitOfWork', async (original) => ({
  ...(await original<typeof import('@/server/lib/financialUnitOfWork')>()),
  runFinancialTransaction: h.runTx,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.record }))
vi.mock('@/server/services/controlAccountService', () => ({ controlAccountReport: h.controls }))

import { buildReport, canonicalJson, getRepairScan, listRepairScans, reportHash, runRepairScan, runRule, totalsOf, type ScanDb } from '../repairService'
import { ITEM_LIMIT, REPAIR_RULES, type CustomRule, type SqlRule } from '../repairRules'
import { SCAN_LIMIT } from '../postingRecoveryService'
import type { RepairRuleResult } from '@shared/types/finance-repair'

const NOW = new Date('2026-12-21T08:00:00Z')

/** A database whose reads are given by `answer(sqlText, callNumber)`; savepoint statements are recorded in `statements`. */
function fakeDb(answer: (text: string, call: number) => unknown[] | Error = () => []) {
  const statements: string[] = []
  let call = 0
  const db = {
    $executeRawUnsafe: vi.fn(async (text: string) => { statements.push(text); return 0 }),
    $queryRaw: vi.fn(async (query: { sql: string }) => {
      const out = answer(query.sql, call++)
      if (out instanceof Error) throw out
      return out
    }),
  }
  return { db: db as unknown as ScanDb, statements, raw: db }
}

const sqlRule = (id: string): SqlRule => REPAIR_RULES.find((r): r is SqlRule => r.id === id && r.kind === 'sql')!
const customRule = (id: string): CustomRule => REPAIR_RULES.find((r): r is CustomRule => r.id === id && r.kind === 'custom')!

const row = (n: number, extra: Record<string, unknown> = {}) => ({
  sourceType: 'PAYMENT', sourceId: `pay-${n}`, amount: '100.00', occurredAt: new Date('2026-01-05T00:00:00Z'),
  evidence: { n }, total: 3, totalAmount: '300.00', ...extra,
})

beforeEach(() => {
  vi.resetAllMocks()
  h.controls.mockResolvedValue({
    cutoverApplied: false,
    ties: [{ accountCode: '2000', accountName: 'Payables', status: 'AGREES', difference: '0.00' }],
  })
})

describe('runRule (a rule written as SQL)', () => {
  it('shapes the rows into a result, with the exact count from the query and not from the sample', async () => {
    const { db } = fakeDb(() => [row(1, { total: 120, totalAmount: '12000.00' }), row(2, { total: 120, totalAmount: '12000.00' })])
    const result = await runRule(db, sqlRule('RA-4'))
    expect(result).toMatchObject({ id: 'RA-4', class: 'A', count: 120, amount: '12000.00', failed: false, error: null, truncated: true })
    expect(result.items).toHaveLength(2)
    expect(result.items[0]).toEqual({ sourceType: 'PAYMENT', sourceId: 'pay-1', amount: '100.00', occurredAt: '2026-01-05T00:00:00.000Z', evidence: { n: 1 } })
  })

  it('is not truncated when every record is listed, and keeps a missing date as null', async () => {
    const { db } = fakeDb(() => [row(1, { total: 1, totalAmount: '100.00', occurredAt: null, evidence: null })])
    const result = await runRule(db, sqlRule('RA-4'))
    expect(result.truncated).toBe(false)
    expect(result.items[0]).toMatchObject({ occurredAt: null, evidence: {} })
  })

  it('returns a clean empty result when nothing is found', async () => {
    const { db } = fakeDb(() => [])
    expect(await runRule(db, sqlRule('RA-4'))).toMatchObject({ count: 0, amount: null, items: [], truncated: false, failed: false })
  })

  it('wraps the read in a savepoint and releases it', async () => {
    const { db, statements } = fakeDb()
    await runRule(db, sqlRule('RA-4'))
    expect(statements).toEqual(['SAVEPOINT repair_rule', 'RELEASE SAVEPOINT repair_rule'])
  })

  it('records a failing rule as failed, rolls back only to the savepoint, and does not throw', async () => {
    const { db, statements } = fakeDb(() => new Error('relation "x" does not exist'))
    const result = await runRule(db, sqlRule('RA-4'))
    expect(result).toMatchObject({ failed: true, error: 'relation "x" does not exist', count: 0, items: [] })
    expect(statements).toEqual(['SAVEPOINT repair_rule', 'ROLLBACK TO SAVEPOINT repair_rule'])
  })

  it('keeps an error message to 300 characters', async () => {
    const { db } = fakeDb(() => new Error('x'.repeat(900)))
    expect((await runRule(db, sqlRule('RA-4'))).error).toHaveLength(300)
  })
})

describe('runRule (a rule that reuses the missing-journal queries)', () => {
  const missing = (id: string, amount: string, at: string | null) => ({ sourceId: id, amount, happenedAt: at ? new Date(at) : null, reference: `REF-${id}` })

  // RB-1 asks for PAYMENT, EXPENSE, EXPENSE_PAYMENT, PAYROLL_RUN, in that order.
  const rb1 = (rows: unknown[][]) => fakeDb((_t, call) => rows[call] ?? [])

  it('merges the kinds oldest first, totals the amount and counts each kind', async () => {
    const { db } = rb1([
      [missing('p2', '10.00', '2026-02-01T00:00:00Z'), missing('p1', '5.50', '2026-01-01T00:00:00Z')],
      [missing('e1', '20.00', '2026-01-15T00:00:00Z')],
      [],
      [missing('r1', '1.00', null)],
    ])
    const result = await runRule(db, customRule('RB-1'))
    expect(result.count).toBe(4)
    expect(result.amount).toBe('36.50')
    expect(result.breakdown).toEqual({ PAYMENT: 2, EXPENSE: 1, EXPENSE_PAYMENT: 0, PAYROLL_RUN: 1 })
    expect(result.items.map((i) => i.sourceId)).toEqual(['p1', 'e1', 'p2', 'r1']) // undated last
    expect(result.note).toBeNull()
  })

  it('shows the entry a payment would get, and says the rest are decided at apply time', async () => {
    const { db } = rb1([[missing('p1', '5.50', '2026-01-01T00:00:00Z')], [missing('e1', '20.00', '2026-01-15T00:00:00Z')]])
    const result = await runRule(db, customRule('RB-1'))
    const payment = result.items.find((i) => i.sourceId === 'p1')!
    const expense = result.items.find((i) => i.sourceId === 'e1')!
    expect(payment.proposed?.lines).toHaveLength(2)
    expect(payment.evidence).toEqual({ expectedReference: 'REF-p1' })
    expect(expense.proposed).toBeUndefined()
    expect(expense.evidence).toEqual({ expectedReference: 'REF-e1', entryDecidedAtApply: true })
  })

  it(`says "at least" when a kind reaches the ${SCAN_LIMIT}-record check limit, and counts only up to it`, async () => {
    const many = Array.from({ length: SCAN_LIMIT + 1 }, (_, i) => missing(`p${String(i).padStart(5, '0')}`, '1.00', '2026-01-01T00:00:00Z'))
    const { db } = rb1([many])
    const result = await runRule(db, customRule('RB-1'))
    expect(result.count).toBe(SCAN_LIMIT)
    expect(result.breakdown).toMatchObject({ PAYMENT: SCAN_LIMIT })
    expect(result.note).toMatch(/At least this many/)
    expect(result.note).toContain('PAYMENT')
    expect(result.items).toHaveLength(ITEM_LIMIT)
    expect(result.truncated).toBe(true)
  })

  it('does not propose entries for a Class C rule (library fines)', async () => {
    const { db } = fakeDb(() => [missing('f1', '3.00', '2026-01-01T00:00:00Z')])
    const result = await runRule(db, customRule('RC-3'))
    expect(result.count).toBe(1)
    expect(result.items[0]!.proposed).toBeUndefined()
    expect(result.items[0]!.evidence).toEqual({ expectedReference: 'REF-f1' })
  })
})

describe('totalsOf', () => {
  const r = (over: Partial<RepairRuleResult>): RepairRuleResult => ({
    id: 'RA-1', class: 'A', title: 't', action: 'a', owner: 'Finance', count: 0, amount: null, breakdown: null,
    items: [], truncated: false, note: null, failed: false, error: null, ...over,
  })

  it('counts, by class, the rules that found something and the records they found', () => {
    expect(totalsOf([
      r({ id: 'RA-1', class: 'A', count: 4 }), r({ id: 'RA-2', class: 'A', count: 0 }),
      r({ id: 'RB-1', class: 'B', count: 10 }), r({ id: 'RB-2', class: 'B', count: 1 }),
      r({ id: 'RC-1', class: 'C', count: 2 }),
    ])).toEqual({ rules: 5, failed: 0, byClass: { A: { rulesWithFindings: 1, records: 4 }, B: { rulesWithFindings: 2, records: 11 }, C: { rulesWithFindings: 1, records: 2 } } })
  })

  it('counts a failed rule as failed and not as a clean pass or a finding', () => {
    const totals = totalsOf([r({ failed: true, error: 'boom', count: 9 }), r({ id: 'RA-2' })])
    expect(totals.failed).toBe(1)
    expect(totals.byClass.A).toEqual({ rulesWithFindings: 0, records: 0 })
  })
})

describe('canonicalJson and reportHash', () => {
  it('gives the same text whatever order the keys were added in, at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ y: 1, x: 2 }], c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: [{ x: 2, y: 1 }] }, b: 1 }))
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })

  it('keeps the order of an array, since order there means something', () => {
    expect(canonicalJson([2, 1])).toBe('[2,1]')
  })

  it('is a 64-character SHA-256 that changes when any figure changes', () => {
    const a = reportHash({ rules: [{ count: 1 }] })
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(reportHash({ rules: [{ count: 2 }] })).not.toBe(a)
    expect(reportHash({ rules: [{ count: 1 }] })).toBe(a)
  })

  it('survives being stored as JSON and read back', () => {
    const report = { generatedAt: NOW.toISOString(), rules: [{ id: 'RA-1', count: 0, amount: null, items: [] }] }
    expect(reportHash(JSON.parse(JSON.stringify(report)))).toBe(reportHash(report))
  })
})

describe('buildReport', () => {
  it('runs every rule once and takes the control accounts as they stand', async () => {
    const { db, statements } = fakeDb()
    const report = await buildReport(db, NOW)
    expect(report.rules.map((r) => r.id)).toEqual(REPAIR_RULES.map((r) => r.id))
    expect(statements.filter((s) => s === 'SAVEPOINT repair_rule')).toHaveLength(REPAIR_RULES.length)
    expect(h.controls).toHaveBeenCalledWith(NOW)
    expect(report).toMatchObject({
      generatedAt: NOW.toISOString(), itemLimit: ITEM_LIMIT, legacyCashBalance: '0.00',
      controlAccountsBefore: { cutoverApplied: false, differences: [{ account: '2000', label: 'Payables', status: 'AGREES', difference: '0.00' }] },
      totals: { rules: REPAIR_RULES.length, failed: 0 },
    })
  })

  it('reads the legacy cash balance from RB-10', async () => {
    const { db } = fakeDb((text) => (text.includes('GROUP BY a."code" HAVING') ? [row(1, { sourceType: 'ACCOUNT', sourceId: '1000', amount: '-250.00', total: 1, totalAmount: '-250.00' })] : []))
    expect((await buildReport(db, NOW)).legacyCashBalance).toBe('-250.00')
  })

  it('reports the legacy balance as unknown, not zero, when RB-10 itself failed', async () => {
    const { db } = fakeDb((text) => (text.includes('GROUP BY a."code" HAVING') ? new Error('timeout') : []))
    const report = await buildReport(db, NOW)
    expect(report.legacyCashBalance).toBeNull()
    expect(report.totals.failed).toBe(1)
    expect(report.rules.find((r) => r.id === 'RB-10')).toMatchObject({ failed: true, error: 'timeout' })
  })

  it('still runs every other rule when one fails', async () => {
    const { db } = fakeDb((text) => (text.includes('"payments" p WHERE p."paymentNumber" IS NULL') ? new Error('boom') : [row(1)]))
    const report = await buildReport(db, NOW)
    expect(report.rules).toHaveLength(REPAIR_RULES.length)
    expect(report.rules.filter((r) => r.failed).map((r) => r.id)).toEqual(['RA-4'])
  })
})

describe('runRepairScan', () => {
  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'scan-1', scanNumber: 7, rulesVersion: 1, createdByUid: 'u-fin', createdAt: NOW, totals: {}, reportHash: 'h', ...over,
  })

  beforeEach(() => {
    const { db } = fakeDb()
    h.prisma.$transaction.mockImplementation(async (work: (d: ScanDb) => unknown) => work(db))
    h.runTx.mockImplementation(async (_opts: unknown, work: (tx: unknown) => unknown) => work({ repairScanReport: { create: h.create } }))
    h.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => stored(data))
    h.prisma.staffProfile.findMany.mockResolvedValue([{ uid: 'u-fin', firstName: 'Mercy', lastName: 'Banda' }])
  })

  it('reads in one repeatable-read transaction', async () => {
    await runRepairScan({ uid: 'u-fin', role: 'finance' }, NOW)
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(h.prisma.$transaction.mock.calls[0]![1]).toMatchObject({ isolationLevel: 'RepeatableRead', timeout: 120_000 })
  })

  it('keeps the report with its hash, and writes the audit entry in the same transaction', async () => {
    const detail = await runRepairScan({ uid: 'u-fin', role: 'finance' }, NOW)
    expect(h.runTx).toHaveBeenCalledWith({ actorUid: 'u-fin' }, expect.any(Function))
    const data = h.create.mock.calls[0]![0].data
    expect(data.createdByUid).toBe('u-fin')
    expect(data.reportHash).toBe(reportHash(data.report))
    expect(h.record).toHaveBeenCalledTimes(1)
    expect(h.record.mock.calls[0]![1]).toMatchObject({
      action: 'finance.repair_scan_run', entityType: 'RepairScanReport', entityId: 'scan-1', actorUid: 'u-fin',
      after: { scanNumber: 7, reportHash: data.reportHash },
    })
    expect(detail).toMatchObject({ id: 'scan-1', scanNumber: 7, createdByName: 'Mercy Banda', hashVerified: true })
    expect(detail.report.rules).toHaveLength(REPAIR_RULES.length)
  })

  it('keeps no report if the audit entry fails', async () => {
    h.record.mockRejectedValue(new Error('chain locked'))
    await expect(runRepairScan({ uid: 'u-fin' }, NOW)).rejects.toThrow('chain locked')
  })
})

describe('listRepairScans', () => {
  it('lists newest first without the report bodies, with the name of who ran each', async () => {
    h.prisma.repairScanReport.findMany.mockResolvedValue([
      { id: 's2', scanNumber: 2, rulesVersion: 1, createdByUid: 'u1', createdAt: NOW, totals: { rules: 23 }, reportHash: 'b' },
      { id: 's1', scanNumber: 1, rulesVersion: 1, createdByUid: 'gone', createdAt: NOW, totals: { rules: 23 }, reportHash: 'a' },
    ])
    h.prisma.staffProfile.findMany.mockResolvedValue([{ uid: 'u1', firstName: 'Mercy', lastName: 'Banda' }])
    const out = await listRepairScans()
    const args = h.prisma.repairScanReport.findMany.mock.calls[0]![0]
    expect(args.orderBy).toEqual({ scanNumber: 'desc' })
    expect(args.select.report).toBeUndefined()
    expect(out.scans.map((s) => [s.scanNumber, s.createdByName])).toEqual([[2, 'Mercy Banda'], [1, null]])
  })
})

describe('getRepairScan', () => {
  const report = { rulesVersion: 1, rules: [{ id: 'RA-1', count: 2 }] }
  const rowOf = (hash: string, rep: unknown = report) => ({ id: 's1', scanNumber: 1, rulesVersion: 1, createdByUid: 'u1', createdAt: NOW, totals: {}, report: rep, reportHash: hash })

  beforeEach(() => h.prisma.staffProfile.findMany.mockResolvedValue([]))

  it('says the report is intact when it still matches its hash', async () => {
    h.prisma.repairScanReport.findUnique.mockResolvedValue(rowOf(reportHash(report)))
    expect(await getRepairScan('s1')).toMatchObject({ id: 's1', hashVerified: true, report })
  })

  it('says so when the stored report no longer matches its hash', async () => {
    h.prisma.repairScanReport.findUnique.mockResolvedValue(rowOf(reportHash(report), { ...report, rules: [{ id: 'RA-1', count: 0 }] }))
    expect((await getRepairScan('s1')).hashVerified).toBe(false)
  })

  it('answers 404 for a scan that does not exist', async () => {
    h.prisma.repairScanReport.findUnique.mockResolvedValue(null)
    await expect(getRepairScan('nope')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})
