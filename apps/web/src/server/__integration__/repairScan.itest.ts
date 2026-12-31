/**
 * repairScan.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-01 (Part 6 §5.1, §5.4; SoD-12).
 *
 * On a REAL Postgres: a scan runs every rule against the real schema with none failing (this is what proves the 23 queries
 * are valid SQL), it writes nothing but its own report, the report is kept with a hash that matches it and an audit entry,
 * the control accounts are recorded, a planted record is found by the rule meant to find it, and direct SQL cannot change,
 * delete or truncate a kept report.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration repairScan
 *
 * STATUS: written against the schema and harness API by reading them; NOT run. The build environment that wrote it cannot
 * download the Prisma engine. Run it on a Neon branch before merging.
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
  isFinanceV2: vi.fn(async (flag: string) => flag === 'accountsRegistry'),
  get: vi.fn(async () => 1),
}))

import { REPAIR_RULES } from '../services/repairRules'
import { getRepairScan, listRepairScans, reportHash, runRepairScan } from '../services/repairService'

const ACTOR = 'itest-repair-finance'

describe.skipIf(!integrationEnabled())('historical repair scan (P9-01)', () => {
  let db: TestDb
  let scanId = ''

  const count = (table: string) =>
    db.prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT COUNT(*)::bigint AS n FROM "${table}"`).then((r) => Number(r[0]!.n))

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
  })
  afterAll(async () => { await db.teardown() })

  it('runs every rule against the real schema and none fails', async () => {
    const before = { journals: await count('journal_entries'), payments: await count('payments'), invoices: await count('invoices') }
    const scan = await runRepairScan({ uid: ACTOR, role: 'finance' })
    scanId = scan.id
    const failed = scan.report.rules.filter((r) => r.failed).map((r) => `${r.id}: ${r.error}`)
    expect(failed).toEqual([])
    expect(scan.report.rules.map((r) => r.id)).toEqual(REPAIR_RULES.map((r) => r.id))
    expect(scan.totals.failed).toBe(0)
    // A scan changes nothing but its own report.
    expect(await count('journal_entries')).toBe(before.journals)
    expect(await count('payments')).toBe(before.payments)
    expect(await count('invoices')).toBe(before.invoices)
  })

  it('keeps the report with a matching hash, the control accounts as they stood, and an audit entry', async () => {
    const kept = await getRepairScan(scanId)
    expect(kept.hashVerified).toBe(true)
    expect(kept.reportHash).toBe(reportHash(kept.report))
    expect(kept.report.controlAccountsBefore.differences.length).toBeGreaterThan(0)
    const audit = await db.prisma.$queryRawUnsafe<Array<{ action: string; entityId: string }>>(
      `SELECT "action", "entityId" FROM "financial_audit_log" WHERE "action" = 'finance.repair_scan_run' AND "entityId" = $1`, scanId,
    )
    expect(audit).toHaveLength(1)
  })

  it('numbers scans in order and lists the newest first', async () => {
    const second = await runRepairScan({ uid: ACTOR, role: 'finance' })
    const { scans } = await listRepairScans()
    expect(scans[0]!.id).toBe(second.id)
    expect(scans[0]!.scanNumber).toBeGreaterThan(scans[1]!.scanNumber)
  })

  it('finds a payment that has no payment number (RA-4) and one with no ledger entry (RB-1)', async () => {
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-REPAIR-1', firstName: 'Test', lastName: 'Repair', dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE',
        district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    const invoice = await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-ITEST-REPAIR-1', studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 1000, totalAmount: 1000, balance: 1000, dueDate: new Date('2027-01-31'),
        lineItems: { create: [{ feeName: 'Tuition', amount: 1000, balance: 1000 }] },
      },
    })
    // A payment keyed straight into the table, as the old code did: no payment number, and no ledger entry.
    const payment = await db.prisma.payment.create({
      data: { invoiceId: invoice.id, amount: 123.45, method: 'CASH', paidAt: new Date('2026-09-02T08:00:00Z'), recordedByUid: ACTOR },
    })
    const scan = await runRepairScan({ uid: ACTOR, role: 'finance' })
    const ra4 = scan.report.rules.find((r) => r.id === 'RA-4')!
    expect(ra4.items.map((i) => i.sourceId)).toContain(payment.id)
    const rb1 = scan.report.rules.find((r) => r.id === 'RB-1')!
    expect(rb1.items.map((i) => i.sourceId)).toContain(payment.id)
    expect(rb1.breakdown?.['PAYMENT']).toBeGreaterThanOrEqual(1)
  })

  it('cannot be edited, deleted or emptied by direct SQL (REPAIR_REPORT_KEPT)', async () => {
    const sql = (text: string, ...v: unknown[]) => db.prisma.$executeRawUnsafe(text, ...v)
    await expect(sql(`UPDATE "repair_scan_reports" SET "reportHash" = repeat('0', 64) WHERE "id" = $1`, scanId)).rejects.toThrow(/REPAIR_REPORT_KEPT/)
    await expect(sql(`DELETE FROM "repair_scan_reports" WHERE "id" = $1`, scanId)).rejects.toThrow(/REPAIR_REPORT_KEPT/)
    // [P9-02] Batches point at their scan, so a plain TRUNCATE is refused by the foreign key; CASCADE meets the guards.
    await expect(sql(`TRUNCATE "repair_scan_reports"`)).rejects.toThrow(/foreign key|REPAIR_REPORT_KEPT/)
    await expect(sql(`TRUNCATE "repair_scan_reports" CASCADE`)).rejects.toThrow(/REPAIR_\w+_KEPT/)
    expect((await getRepairScan(scanId)).hashVerified).toBe(true)
  })

  it('refuses a hash that is not 64 hex characters', async () => {
    await expect(db.prisma.$executeRawUnsafe(
      `INSERT INTO "repair_scan_reports" ("id","rulesVersion","createdByUid","totals","report","reportHash") VALUES ('bad',1,'x','{}','{}','nope')`,
    )).rejects.toThrow()
  })
})
