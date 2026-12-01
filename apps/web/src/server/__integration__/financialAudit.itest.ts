/**
 * financialAudit.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-11 (X-17; Part 3 §14, TRG-05, INV-29).
 *
 * On a REAL Postgres: the financial audit log refuses to be changed, emptied or added to out of order; many writers
 * at once make one unbroken chain; what is stored hashes to what was signed; and a money decision and its audit row
 * are saved together or not at all.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 *
 * The log cannot be emptied, so no test resets it: each one reads only the rows it added.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) {
        throw new Error('A service used the global Prisma client outside a test database.')
      }
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => false), get: vi.fn(async () => 0), getMany: vi.fn(async () => ({})),
}))

import { recordFinancial, verifyFinancialAuditChain, type FinancialAuditInput } from '../services/auditService'
import { approveExpense } from '../services/expenseApprovalService'

describe.skipIf(!integrationEnabled())('financial audit log (P1-11)', () => {
  let db: TestDb
  let seq = 0
  const next = () => ++seq

  const entry = (over: Partial<FinancialAuditInput> = {}): FinancialAuditInput => ({
    action: 'itest.changed', entityType: 'ItestRecord', entityId: `r${next()}`,
    actorUid: 'itest-finance', actorRole: 'finance', ...over,
  })
  const add = (over: Partial<FinancialAuditInput> = {}) =>
    db.prisma.$transaction((tx) => recordFinancial(tx, entry(over)))
  const count = () => db.prisma.financialAuditLog.count()
  const lastRow = () => db.prisma.financialAuditLog.findFirstOrThrow({ orderBy: { seq: 'desc' } })

  /** A row written around the service, as someone with database access might try. */
  const rawInsert = (rowSeq: number, prevHash: string, hash: string) => db.prisma.$executeRaw`
    INSERT INTO "financial_audit_log"
      ("seq", "occurredAt", "actorUid", "actorRole", "action", "entityType", "entityId", "prevHash", "hash")
    VALUES (${rowSeq}::integer, now(), 'x', 'x', 'x', 'x', 'x', ${prevHash}, ${hash})`

  async function newExpense() {
    const academicYear = `ITEST-${next()}`
    const budget = await db.prisma.budget.create({
      data: { academicYear, term: 1, department: `D${next()}`, category: 'UTILITIES', allocated: 10_000, createdByUid: 'itest-finance' },
    })
    const expense = await db.prisma.expense.create({
      data: {
        category: 'UTILITIES', description: 'Water', amount: 250.5, academicYear, term: 1,
        recordedByUid: 'itest-finance', incurredAt: new Date('2026-11-20'),
      },
    })
    return { expense, budget }
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
  })

  afterAll(async () => {
    holder.current = null
    await db.teardown()
  })

  it('what comes back from the database still hashes to what was signed', async () => {
    await add({
      reason: 'Accents é, emoji 🎓, a quote " and a backslash \\',
      before: { status: 'PENDING', nested: { z: 1, a: [true, null, 'two'] } },
      after: {
        amount: new Prisma.Decimal('12345678.90'), at: new Date('2026-11-30T08:15:30.123Z'),
        rate: 0.1, bankAccountNumber: '1001234567', note: `nul${String.fromCharCode(0)}byte`,
      },
    })
    await add()
    const stored = await db.prisma.financialAuditLog.findFirstOrThrow({ orderBy: { seq: 'asc' } })
    expect(stored.after).toMatchObject({ amount: '12345678.9', bankAccountNumber: '****4567', note: 'nulbyte' })
    await expect(verifyFinancialAuditChain(db.prisma, 1)).resolves.toEqual({ ok: true, checked: await count() })
  })

  it('writers at the same moment make one unbroken chain', async () => {
    const start = await count()
    const outcomes = await db.runConcurrently(8, ({ client, barrier }) =>
      client.$transaction(async (tx) => {
        await barrier()
        return recordFinancial(tx, entry())
      }))
    expect(outcomes.filter((o) => o.status === 'rejected')).toEqual([])
    const rows = await db.prisma.financialAuditLog.findMany({ where: { seq: { gt: start } }, orderBy: { seq: 'asc' } })
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 8 }, (_, i) => start + i + 1))
    await expect(verifyFinancialAuditChain(db.prisma)).resolves.toEqual({ ok: true, checked: start + 8 })
  })

  it('a transaction that is undone leaves no row, and the next one takes its place', async () => {
    const start = await count()
    await expect(db.prisma.$transaction(async (tx) => {
      await recordFinancial(tx, entry())
      throw new Error('the change failed')
    })).rejects.toThrow('the change failed')
    expect(await count()).toBe(start)
    await add()
    expect((await lastRow()).seq).toBe(start + 1)
  })

  it('refuses UPDATE, DELETE and TRUNCATE', async () => {
    await add()
    const start = await count()
    for (const sql of [
      'UPDATE "financial_audit_log" SET "reason" = \'changed\'',
      'DELETE FROM "financial_audit_log"',
      'TRUNCATE TABLE "financial_audit_log"',
    ]) {
      await expect(db.prisma.$executeRawUnsafe(sql)).rejects.toThrow(/AUDIT_APPEND_ONLY/)
    }
    expect(await count()).toBe(start)
    await expect(verifyFinancialAuditChain(db.prisma)).resolves.toMatchObject({ ok: true })
  })

  it('refuses a row that does not follow the last one', async () => {
    await add()
    const last = await lastRow()
    const fresh = 'a'.repeat(64)
    await expect(rawInsert(last.seq + 2, last.hash, fresh)).rejects.toThrow(/AUDIT_CHAIN_BROKEN/)
    await expect(rawInsert(last.seq + 1, 'b'.repeat(64), fresh)).rejects.toThrow(/AUDIT_CHAIN_BROKEN/)
    expect((await lastRow()).seq).toBe(last.seq)
  })

  it('approving an expense writes its row, naming the register entry', async () => {
    const { expense } = await newExpense()
    const start = await count()
    await approveExpense(expense.id, 'itest-boss', 'high_rank', true)
    const rows = await db.prisma.financialAuditLog.findMany({ where: { seq: { gt: start } } })
    const register = await db.prisma.financialTransaction.findFirstOrThrow({ where: { sourceId: expense.id } })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: 'finance.expense_approved', entityType: 'Expense', entityId: expense.id,
      actorUid: 'itest-boss', actorRole: 'high_rank', financialTransactionId: register.id,
    })
  })

  it('when the audit row cannot be written, the money does not move', async () => {
    const { expense, budget } = await newExpense()
    await db.prisma.$executeRawUnsafe(
      'CREATE FUNCTION itest_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS '
        + '$$ BEGIN RAISE EXCEPTION \'itest: audit refused\'; END $$',
    )
    await db.prisma.$executeRawUnsafe(
      'CREATE TRIGGER itest_refuse_audit BEFORE INSERT ON "financial_audit_log" '
        + 'FOR EACH ROW EXECUTE FUNCTION itest_refuse_audit()',
    )
    try {
      await expect(approveExpense(expense.id, 'itest-boss', 'high_rank', true)).rejects.toThrow(/itest: audit refused/)
    } finally {
      await db.prisma.$executeRawUnsafe('DROP TRIGGER itest_refuse_audit ON "financial_audit_log"')
      await db.prisma.$executeRawUnsafe('DROP FUNCTION itest_refuse_audit()')
    }
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).status).toBe('PENDING')
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: budget.id } })).spent.toFixed(2)).toBe('0.00')
    expect(await db.prisma.financialTransaction.count({ where: { sourceId: expense.id } })).toBe(0)
  })

  // Last: it damages the chain of this throwaway database.
  it('the check finds a row changed by someone who switched the protection off', async () => {
    await add({ after: { amount: 100 } })
    const target = await lastRow()
    await add()
    await db.prisma.$executeRawUnsafe('ALTER TABLE "financial_audit_log" DISABLE TRIGGER "financial_audit_log_no_change"')
    await db.prisma.$executeRaw`
      UPDATE "financial_audit_log" SET "after" = '{"amount": 1}'::jsonb WHERE "seq" = ${target.seq}::integer`
    await db.prisma.$executeRawUnsafe('ALTER TABLE "financial_audit_log" ENABLE TRIGGER "financial_audit_log_no_change"')
    await expect(verifyFinancialAuditChain(db.prisma))
      .resolves.toEqual({ ok: false, checked: target.seq - 1, brokenAt: target.seq, reason: 'CONTENT' })
  })
})
