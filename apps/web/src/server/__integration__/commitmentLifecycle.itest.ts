/**
 * commitmentLifecycle.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-04 (A1-F7, OP-11; X-29; UQ-11, UQ-12).
 *
 * On a REAL Postgres: two requisitions racing for the last of a budget line (the budget row lock makes one of them lose), the
 * unique indexes that allow one active commitment per requisition and per order, the arithmetic checks on a commitment and that a
 * consumption row can never be changed or deleted.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. WRITTEN, NOT RUN in the session that wrote it (no database there).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'
import { consumeCommitment, releaseCommitmentTx, reserveCommitment } from '../services/budgetWindowService'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('commitment lifecycle (P4-04)', () => {
  let db: TestDb
  let n = 0
  const next = () => (n += 1)
  let departmentId = ''

  beforeAll(async () => {
    db = await createTestDb()
    const department = await db.prisma.department.create({ data: { code: `IT${next()}-${Date.now()}`, name: 'ITEST department' } })
    departmentId = department.id
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const newLine = (allocated = 10_000) =>
    db.prisma.budget.create({
      data: { academicYear: `ITEST-${next()}`, department: `D${next()}`, category: 'PROCUREMENT', allocated, createdByUid: 'maker' },
    })
  const newRequisition = () =>
    db.prisma.purchaseRequisition.create({
      data: { requisitionNumber: `PR-ITEST-${next()}-${Date.now()}`, departmentId, requestedByUid: 'maker', purpose: 'Chalk', status: 'APPROVED' },
    })
  const reserve = (client: TestDb['prisma'], budgetId: string, purchaseRequisitionId: string, amount: number) =>
    patient(client).$transaction((tx) => reserveCommitment(tx, { budgetId, purchaseRequisitionId, amount }, 'maker'))

  it('two requisitions racing for the last of a line: the budget lock lets only one take it', async () => {
    const line = await newLine(10_000)
    const [r1, r2] = [await newRequisition(), await newRequisition()]
    const ids = [r1.id, r2.id]
    const results = await db.runConcurrently(2, async ({ client, index, barrier }) => {
      await barrier()
      return reserve(client, line.id, ids[index] as string, 7_000)
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const sum = await db.prisma.budgetCommitment.aggregate({ where: { budgetId: line.id }, _sum: { amount: true } })
    expect(sum._sum.amount?.toFixed(2)).toBe('7000.00')
  })

  it('UQ-11: a second active commitment for one requisition is refused by the database, a released one frees it', async () => {
    const line = await newLine()
    const r = await newRequisition()
    const first = await db.prisma.budgetCommitment.create({ data: { budgetId: line.id, purchaseRequisitionId: r.id, amount: 100, createdByUid: 'maker' } })
    await expect(db.prisma.budgetCommitment.create({ data: { budgetId: line.id, purchaseRequisitionId: r.id, amount: 50, createdByUid: 'maker' } })).rejects.toThrow()
    await patient(db.prisma).$transaction((tx) => releaseCommitmentTx(tx, first.id, 'cancelled', { uid: 'maker', role: 'finance' }))
    await expect(db.prisma.budgetCommitment.create({ data: { budgetId: line.id, purchaseRequisitionId: r.id, amount: 50, createdByUid: 'maker' } })).resolves.toBeDefined()
  })

  it('a commitment cannot hold less than zero or be used above its amount; CONSUMED means nothing is left', async () => {
    const line = await newLine()
    const c = await db.prisma.budgetCommitment.create({ data: { budgetId: line.id, amount: 100, createdByUid: 'maker' } })
    await expect(db.prisma.budgetCommitment.update({ where: { id: c.id }, data: { consumedAmount: 80, releasedAmount: 30 } })).rejects.toThrow(/budget_commitments_amounts/)
    await expect(db.prisma.budgetCommitment.update({ where: { id: c.id }, data: { status: 'CONSUMED', consumedAmount: 50 } })).rejects.toThrow(/budget_commitments_consumed_is_empty/)
  })

  it('consuming in parts, then releasing the rest, leaves nothing and keeps every consumption row', async () => {
    const line = await newLine()
    const c = await db.prisma.budgetCommitment.create({ data: { budgetId: line.id, amount: 1000, status: 'COMMITTED', createdByUid: 'maker' } })
    const expense = (amount: number) => db.prisma.expense.create({
      data: { category: 'PROCUREMENT', description: 'Chalk', amount, academicYear: line.academicYear, term: 1, recordedByUid: 'maker', incurredAt: new Date('2026-11-20'), status: 'APPROVED' },
    })
    const e1 = await expense(400)
    const taken = await patient(db.prisma).$transaction((tx) => consumeCommitment(tx, c.id, e1.id, 400, 'boss'))
    expect(taken).toBe(400)
    const out = await patient(db.prisma).$transaction((tx) => releaseCommitmentTx(tx, c.id, 'closed', { uid: 'boss', role: 'high_rank' }))
    expect(out).toEqual({ released: 600 })
    const saved = await db.prisma.budgetCommitment.findUniqueOrThrow({ where: { id: c.id } })
    expect(saved).toMatchObject({ status: 'CONSUMED', releaseReason: 'closed' })
    expect(saved.consumedAmount.toFixed(2)).toBe('400.00')
    expect(saved.releasedAmount.toFixed(2)).toBe('600.00')
    const row = await db.prisma.budgetConsumption.findFirstOrThrow({ where: { commitmentId: c.id } })
    await expect(db.prisma.budgetConsumption.update({ where: { id: row.id }, data: { amount: 1 } })).rejects.toThrow(/never changed or deleted/)
    await expect(db.prisma.budgetConsumption.delete({ where: { id: row.id } })).rejects.toThrow(/never changed or deleted/)
  })
})
