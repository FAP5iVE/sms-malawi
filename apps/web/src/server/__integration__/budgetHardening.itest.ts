/**
 * budgetHardening.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-01 (T-05; A1-F6, A2-F4; X-28, X-33).
 *
 * On a REAL Postgres: UQ-14 (one live line per year, term, department and category), the guards on
 * `expense_budget_allocations` (UQ-31; approved expense and approved line only, never above the expense, never changed or
 * deleted), and that expenses charged at the same moment to one line add up exactly.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. WRITTEN, NOT RUN in the session that wrote it (no database there).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'
import { updateBudgetSpent } from '../services/budgetService'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('budget hardening (P4-01)', () => {
  let db: TestDb
  let n = 0
  const next = () => (n += 1)

  beforeAll(async () => {
    db = await createTestDb()
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const year = () => `ITEST-${next()}`
  const newLine = (academicYear: string, over: { term?: number | null; department?: string; approvalStatus?: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED'; allocated?: number } = {}) =>
    db.prisma.budget.create({
      data: {
        academicYear, term: over.term ?? null, department: over.department ?? `D${next()}`, category: 'PROCUREMENT',
        allocated: over.allocated ?? 10_000, createdByUid: 'maker', approvalStatus: over.approvalStatus ?? 'APPROVED',
      },
    })
  const newExpense = (academicYear: string, over: { amount?: number; status?: 'PENDING' | 'APPROVED' } = {}) =>
    db.prisma.expense.create({
      data: {
        category: 'PROCUREMENT', description: 'Chalk', amount: over.amount ?? 100, academicYear, term: 1,
        recordedByUid: 'maker', incurredAt: new Date('2026-11-20'), status: over.status ?? 'APPROVED',
      },
    })

  it('UQ-14: a second live line for the same year, term, department and category is refused, whatever the case of the department', async () => {
    const y = year()
    await newLine(y, { department: 'ICT' })
    await expect(newLine(y, { department: ' ict ' })).rejects.toThrow(/budgets_line_key/)
    // A different term, or a different department, is a different line.
    await expect(newLine(y, { department: 'ICT', term: 2 })).resolves.toBeDefined()
    await expect(newLine(y, { department: 'Admin' })).resolves.toBeDefined()
  })

  it('UQ-14: a rejected line does not count, so a corrected line can be raised', async () => {
    const y = year()
    await newLine(y, { department: 'Science', approvalStatus: 'REJECTED' })
    await expect(newLine(y, { department: 'Science' })).resolves.toBeDefined()
  })

  it('UQ-14: two sessions adding the same line at once leave exactly one', async () => {
    const y = year()
    const results = await db.runConcurrently(4, async ({ client, barrier }) => {
      await barrier()
      return client.budget.create({
        data: { academicYear: y, department: 'Race', category: 'PROCUREMENT', allocated: 1, createdByUid: 'maker' },
      })
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await db.prisma.budget.count({ where: { academicYear: y, department: 'Race' } })).toBe(1)
  })

  it('UQ-31 and the guards: only an approved expense and an approved line, never above the expense, never changed', async () => {
    const y = year()
    const line = await newLine(y)
    const draft = await newLine(y, { approvalStatus: 'DRAFT' })
    const pending = await newExpense(y, { status: 'PENDING' })
    const approved = await newExpense(y, { amount: 100 })
    const add = (expenseId: string, budgetId: string, amount: number) =>
      db.prisma.expenseBudgetAllocation.create({ data: { expenseId, budgetId, amount, createdByUid: 'boss' } })

    await expect(add(pending.id, line.id, 50)).rejects.toThrow(/not approved/)
    await expect(add(approved.id, draft.id, 50)).rejects.toThrow(/not approved/)
    await expect(add(approved.id, line.id, 100.01)).rejects.toThrow(/exceed/)
    const ok = await add(approved.id, line.id, 60)
    await expect(add(approved.id, line.id, 10)).rejects.toThrow() // UQ-31: one row per expense and line
    const other = await newLine(y)
    await expect(add(approved.id, other.id, 40.01)).rejects.toThrow(/exceed/)
    await expect(add(approved.id, other.id, 40)).resolves.toBeDefined()

    await expect(db.prisma.expenseBudgetAllocation.update({ where: { id: ok.id }, data: { amount: 1 } })).rejects.toThrow(/never changed or deleted/)
    await expect(db.prisma.expenseBudgetAllocation.delete({ where: { id: ok.id } })).rejects.toThrow(/never changed or deleted/)
  })

  it('T-05: expenses charged at the same moment to one line add up exactly, and each leaves one allocation', async () => {
    const y = year()
    const line = await newLine(y, { allocated: 100_000 })
    const expenses = await Promise.all([1, 2, 3, 4, 5].map(() => newExpense(y, { amount: 100 })))
    const results = await db.runConcurrently(expenses.length, async ({ client, index, barrier }) => {
      const expense = expenses[index]
      if (!expense) throw new Error('no expense for this worker')
      await barrier()
      return patient(client).$transaction((tx) => updateBudgetSpent(tx, { ...expense, budgetId: line.id }, { actorUid: 'boss' }))
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5)
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: line.id } })).spent.toFixed(2)).toBe('500.00')
    const sum = await db.prisma.expenseBudgetAllocation.aggregate({ where: { budgetId: line.id }, _sum: { amount: true } })
    expect(sum._sum.amount?.toFixed(2)).toBe('500.00')
  })

  it('an expense charged twice to the same line is refused by UQ-31 and the cache does not move', async () => {
    const y = year()
    const line = await newLine(y)
    const expense = await newExpense(y)
    const charge = () => patient(db.prisma).$transaction((tx) => updateBudgetSpent(tx, { ...expense, budgetId: line.id }, { actorUid: 'boss' }))
    await charge()
    await expect(charge()).rejects.toThrow()
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: line.id } })).spent.toFixed(2)).toBe('100.00')
  })
})
