/**
 * integrityMonitor.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-13 (Part 3 §18: INV-01, 02, 06, 07, 08).
 *
 * On a REAL Postgres:
 *   1. On the P0-02 planted-defect fixture, every record the baseline checks report under these five invariants is
 *      in the exception queue (the records with no journal entry through the P1-07 check).
 *   2. A second run lists nothing twice; an accepted problem is left alone; a repaired one is closed.
 *   3. Records written by the application itself (approval, fine payment, reversal) raise nothing.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each block builds and drops its own database (see harness.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'
import { BASELINE_CHECKS } from '../../../tools/finance-baseline/checks.mjs'
import { FIXTURE_STATEMENTS } from '../../../tools/finance-baseline/fixture.mjs'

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

import { runIntegrityChecks } from '../services/integrityMonitorService'
import { scanForMissingJournals } from '../services/postingRecoveryService'
import { approveExpense } from '../services/expenseApprovalService'
import { payLibraryFine } from '../services/libraryWorkflowService'
import { reverseAndPost } from '../services/financialRegisterService'
import { runFinancialTransaction } from '../lib/financialUnitOfWork'

const use = (db: TestDb) => { holder.current = patient(db.prisma) as unknown as Record<string, unknown> }

describe.skipIf(!integrationEnabled())('integrity checker on the planted defects (P1-13)', () => {
  let db: TestDb

  const items = () => db.prisma.postingException.findMany()
  const baseline = (id: string) =>
    db.prisma.$queryRawUnsafe<Array<{ ref_id: string }>>(BASELINE_CHECKS.find((c) => c.id === id)!.sql)
  /** Is the record listed (and unresolved or accepted) under one of these rules? */
  async function listed(rules: string[], id: string) {
    return (await db.prisma.postingException.count({
      where: { fingerprint: { in: rules.map((r) => `INV:${r}:${id}`) } },
    })) > 0
  }

  beforeAll(async () => {
    db = await createTestDb()
    for (const statement of FIXTURE_STATEMENTS) await db.prisma.$executeRawUnsafe(statement)
    use(db)
  })
  afterAll(async () => {
    holder.current = null
    await db?.teardown().catch(() => undefined)
  })

  it('finds the expected number per rule', async () => {
    const summary = await runIntegrityChecks()
    expect(summary).toMatchObject({ failed: [], incomplete: [], listed: 14 })
    expect(summary.found).toEqual({
      'INV-01.unbalanced': 2, 'INV-02.invoice': 2, 'INV-06.register': 0, 'INV-06.entry': 0, 'INV-06.draft': 1,
      'INV-06.posted-twice': 2, 'INV-06.payment-posted-twice': 2, 'INV-06.payroll-not-locked': 1,
      'INV-06.fine-not-paid': 1, 'INV-07.reversed-too-often': 2, 'INV-07.reversal': 0, 'INV-08.balance': 1,
    })
    await scanForMissingJournals()
  })

  it.each([
    ['LG-01', ['INV-01.unbalanced']], ['LG-02', ['INV-01.unbalanced']], ['LG-03', ['INV-06.draft']],
    ['LG-04', ['INV-08.balance']], ['JR-01', ['INV-07.reversed-too-often']], ['JR-02', ['INV-06.posted-twice']],
    ['RC-02', ['INV-06.payment-posted-twice']], ['RC-04', ['INV-02.invoice']], ['RC-06', ['INV-02.invoice']],
    ['RC-07', ['INV-02.invoice']],
  ])('lists every record of baseline check %s', async (check, rules) => {
    const expected = await baseline(check)
    expect(expected.length).toBeGreaterThan(0)
    for (const { ref_id } of expected) expect(await listed(rules, ref_id), ref_id).toBe(true)
  })

  // A payroll run or fine posted when it should not be is listed itself; posted twice, under its reference.
  it.each([
    ['PR-02', 'INV-06.payroll-not-locked'], ['LF-02', 'INV-06.fine-not-paid'],
  ])('lists every record of baseline check %s', async (check, rule) => {
    const expected = await baseline(check)
    expect(expected.length).toBeGreaterThan(0)
    for (const { ref_id } of expected) {
      let reference: string
      if (check === 'PR-02') {
        const run = await db.prisma.payrollRun.findUniqueOrThrow({ where: { id: ref_id } })
        reference = `PAY-${run.year}-${String(run.month).padStart(2, '0')}`
      } else {
        reference = `LIB-${ref_id.slice(-8).toUpperCase()}`
      }
      expect(
        (await listed([rule], ref_id)) || (await listed(['INV-06.posted-twice'], reference)), ref_id,
      ).toBe(true)
    }
  })

  it.each(['RC-01', 'EX-01', 'LF-01', 'PR-01'])('lists every record of baseline check %s as a missing entry', async (check) => {
    const expected = await baseline(check)
    expect(expected.length).toBeGreaterThan(0)
    const missing = (await items()).filter((i) => i.kind === 'MISSING_JOURNAL')
    const ids = new Set(missing.map((i) => i.sourceId))
    // RC-01 reports the invoice; the queue names the payment.
    const payments = await db.prisma.payment.findMany({ where: { id: { in: [...ids] } }, select: { invoiceId: true } })
    for (const p of payments) ids.add(p.invoiceId)
    for (const { ref_id } of expected) expect(ids.has(ref_id), ref_id).toBe(true)
  })

  it('lists nothing twice, leaves an accepted problem alone and closes a repaired one', async () => {
    const count = (await items()).length
    await expect(runIntegrityChecks()).resolves.toMatchObject({ listed: 0, updated: 0, closed: 0, failed: [] })
    expect((await items()).length).toBe(count)

    await db.prisma.postingException.updateMany({
      where: { fingerprint: 'INV:INV-02.invoice:invlines01' },
      data: { status: 'ACCEPTED', resolvedByUid: 'u1', resolvedAt: new Date(), resolutionNote: 'Known.' },
    })
    await db.prisma.$executeRawUnsafe(`UPDATE invoices SET balance = 950 WHERE id = 'invbal0001'`)
    await expect(runIntegrityChecks()).resolves.toMatchObject({ listed: 0, updated: 1, closed: 0 })

    await db.prisma.$executeRawUnsafe(`UPDATE invoices SET balance = 800 WHERE id = 'invbal0001'`)
    await expect(runIntegrityChecks()).resolves.toMatchObject({ listed: 0, closed: 1 })
    const repaired = await db.prisma.postingException.findFirstOrThrow({
      where: { fingerprint: 'INV:INV-02.invoice:invbal0001' },
    })
    expect(repaired).toMatchObject({ status: 'RESOLVED', resolvedByUid: 'system:integrity-monitor' })
    expect((await items()).length).toBe(count)
  })
})

describe.skipIf(!integrationEnabled())('integrity checker on records the application writes (P1-13)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    use(db)
  })
  afterAll(async () => {
    holder.current = null
    await db?.teardown().catch(() => undefined)
  })

  const nothing = async () => {
    const summary = await runIntegrityChecks()
    expect(summary.failed).toEqual([])
    expect(Object.entries(summary.found).filter(([, n]) => n > 0)).toEqual([])
  }

  it('an approval, a fine payment and a reversal raise nothing', async () => {
    await db.prisma.budget.create({
      data: { academicYear: 'ITEST', term: 1, department: 'General', category: 'UTILITIES', allocated: 10_000, createdByUid: 'u1' },
    })
    const expense = await db.prisma.expense.create({
      data: {
        category: 'UTILITIES', description: 'Water', amount: 250.5, academicYear: 'ITEST', term: 1,
        recordedByUid: 'u1', incurredAt: new Date('2026-11-20'),
      },
    })
    await approveExpense(expense.id, 'itest-boss', 'high_rank', true)
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-IM-1', firstName: 'Test', lastName: 'Student', dateOfBirth: new Date('2010-01-01'),
        sex: 'FEMALE', district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    const fine = await db.prisma.libraryFine.create({
      data: { studentId: student.id, bookTitle: 'Book', amount: 100, reason: 'late', markedByUid: 'u1' },
    })
    await payLibraryFine(fine.id, 'itest-boss', 'finance')
    await nothing()

    const original = await db.prisma.financialTransaction.findFirstOrThrow({
      where: { sourceType: 'EXPENSE', sourceId: expense.id },
    })
    await runFinancialTransaction({ actorUid: 'itest-boss' }, (tx) => reverseAndPost(tx, {
      originalTransactionId: original.id,
      journalEntryId: original.journalEntryId!,
      reason: 'Entered by mistake',
      event: {
        type: 'EXPENSE_REVERSAL', sourceType: 'EXPENSE', sourceId: expense.id, eventKey: 'REVERSAL',
        direction: 'IN', amount: original.amount, occurredAt: new Date(), actorUid: 'itest-boss',
      },
    }))
    await nothing()
  })

  it('an entry written around the register is listed', async () => {
    await db.prisma.$executeRawUnsafe(`
      INSERT INTO journal_entries (id, reference, description, "entryDate", "createdAt")
      VALUES ('itaround', 'ADJ-AROUND', 'x', now(), now() + interval '1 second')`)
    await db.prisma.$executeRawUnsafe(`
      INSERT INTO journal_lines (id, "journalEntryId", "accountId", debit, credit)
      SELECT 'itaround' || row_number() OVER (ORDER BY code), 'itaround', id,
             CASE WHEN code = '1000' THEN 5 ELSE 0 END, CASE WHEN code = '4000' THEN 5 ELSE 0 END
      FROM chart_of_accounts WHERE code IN ('1000', '4000')`)
    await db.prisma.$executeRawUnsafe(
      `UPDATE journal_entries SET status = 'POSTED', "isPosted" = true, "postedAt" = now() WHERE id = 'itaround'`)
    // An entry of a kind the register took over later (not a student payment) that was posted before its first row is
    // history, not a gap: the register came in two deployments (P1-06 payments, P1-08 the rest).
    await db.prisma.$executeRawUnsafe(`
      INSERT INTO journal_entries (id, reference, description, "entryDate", "createdAt")
      SELECT 'itbetween', 'ADJ-BETWEEN', 'x', now(), MIN("recordedAt") - interval '1 second'
      FROM financial_transactions WHERE "sourceType" <> 'PAYMENT'`)
    await db.prisma.$executeRawUnsafe(`
      INSERT INTO journal_lines (id, "journalEntryId", "accountId", debit, credit)
      SELECT 'itbetween' || row_number() OVER (ORDER BY code), 'itbetween', id,
             CASE WHEN code = '1000' THEN 7 ELSE 0 END, CASE WHEN code = '4000' THEN 7 ELSE 0 END
      FROM chart_of_accounts WHERE code IN ('1000', '4000')`)
    await db.prisma.$executeRawUnsafe(
      `UPDATE journal_entries SET status = 'POSTED', "isPosted" = true, "postedAt" = now() WHERE id = 'itbetween'`)
    const summary = await runIntegrityChecks()
    expect(summary.found['INV-06.entry']).toBe(1)
    expect(await db.prisma.postingException.count({ where: { fingerprint: 'INV:INV-06.entry:itbetween' } })).toBe(0)
    // Posted by hand: the stored balances were not moved, and that is seen too (the two entries, same two accounts).
    expect(summary.found['INV-08.balance']).toBe(2)
  })
})
