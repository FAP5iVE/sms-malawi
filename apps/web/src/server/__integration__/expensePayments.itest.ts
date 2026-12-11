/**
 * expensePayments.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9, CT-04/05; UQ-24; INV-21; SoD-04).
 *
 * On a REAL Postgres, what the database itself refuses whatever the code does: paying an expense more than its amount (two payments
 * racing for the last of it), a payment status that does not match the totals, an approver who is also the preparer, a reference used
 * twice on one account, a changed or deleted voucher, a changed or deleted allocation.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. WRITTEN, NOT RUN in the session that wrote it (no database there).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('expense payment vouchers (P4-03)', () => {
  let db: TestDb
  let n = 0
  const next = () => (n += 1)
  let accountId = ''
  let evidenceId = ''

  beforeAll(async () => {
    db = await createTestDb()
    // Any active payment account will do: the rules below do not read it.
    const account = await db.prisma.financialAccount.findFirst({ select: { id: true } })
    if (!account) throw new Error('The test database has no financial account; run the registry seed first.')
    accountId = account.id
    const evidence = await db.prisma.financialEvidence.create({
      data: { ownerType: 'EXPENSE_PAYMENT', ownerId: 'itest', kind: 'BANK_SLIP', fileKey: 'itest/slip.pdf', fileName: 'slip.pdf', mimeType: 'application/pdf', sizeBytes: 1, sha256: 'a'.repeat(64), uploadedByUid: 'cashier' },
    })
    evidenceId = evidence.id
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const newExpense = (amount = 1000) =>
    db.prisma.expense.create({
      data: {
        category: 'PROCUREMENT', description: 'Chalk', amount, academicYear: `ITEST-${next()}`, term: 1, recordedByUid: 'maker',
        incurredAt: new Date('2026-11-20'), status: 'APPROVED', payeeName: 'Mr Banda',
      },
    })
  const newVoucher = (over: Record<string, unknown> = {}) =>
    db.prisma.expensePayment.create({
      data: {
        voucherNumber: `EPV-ITEST-${next()}`, payeeName: 'Mr Banda', amount: 100, method: 'BANK_TRANSFER', financialAccountId: accountId,
        paidAt: new Date('2026-12-01'), preparedByUid: 'cashier', evidenceId, ...over,
      } as never,
    })

  it('the database refuses totals above the expense, and a payment status that does not match the paid total', async () => {
    const e = await newExpense(1000)
    await expect(db.prisma.expense.update({ where: { id: e.id }, data: { paidTotal: 600, heldTotal: 500, paymentStatus: 'PARTIALLY_PAID' } }))
      .rejects.toThrow(/expenses_payment_totals/)
    await expect(db.prisma.expense.update({ where: { id: e.id }, data: { paidTotal: 1000, paymentStatus: 'PARTIALLY_PAID' } }))
      .rejects.toThrow(/expenses_payment_status_matches/)
    await expect(db.prisma.expense.update({ where: { id: e.id }, data: { paidTotal: 400, paymentStatus: 'PARTIALLY_PAID' } })).resolves.toBeDefined()
  })

  it('two payments racing for the last of an expense: only one claim succeeds', async () => {
    const e = await newExpense(1000)
    const results = await db.runConcurrently(2, async ({ client, barrier }) => {
      await barrier()
      // The claim the service makes: it moves the totals only if they are still what was read.
      const claim = await client.expense.updateMany({
        where: { id: e.id, status: 'APPROVED', paidTotal: 0, heldTotal: 0 },
        data: { paidTotal: 1000, paymentStatus: 'PAID' },
      })
      if (claim.count !== 1) throw new Error('claim lost')
      return claim
    })
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).paidTotal.toFixed(2)).toBe('1000.00')
  })

  it('SoD-04: the approver of a voucher cannot be its preparer', async () => {
    const v = await newVoucher()
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { approvedByUid: 'cashier' } }))
      .rejects.toThrow(/expense_payments_approver_not_preparer/)
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { approvedByUid: 'boss' } })).resolves.toBeDefined()
  })

  it('a booked voucher names the register transaction that booked it', async () => {
    const v = await newVoucher()
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { status: 'RECORDED' } }))
      .rejects.toThrow(/expense_payments_recorded_has_register/)
  })

  it('UQ-24: one live voucher per reference on a payment account; a rejected voucher frees its reference', async () => {
    const first = await newVoucher({ reference: 'TT 1', referenceNormalized: `TT${next()}` })
    await expect(newVoucher({ reference: 'TT 1', referenceNormalized: first.referenceNormalized })).rejects.toThrow()
    await db.prisma.expensePayment.update({ where: { id: first.id }, data: { status: 'REJECTED', decisionReason: 'wrong account' } })
    await expect(newVoucher({ reference: 'TT 1', referenceNormalized: first.referenceNormalized })).resolves.toBeDefined()
  })

  it('TRG-08: a voucher is never deleted, and what it pays never changes; its decision fields do', async () => {
    const v = await newVoucher()
    await expect(db.prisma.expensePayment.delete({ where: { id: v.id } })).rejects.toThrow(/never deleted/)
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { amount: 5 } })).rejects.toThrow(/cannot be changed/)
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { payeeName: 'Someone else' } })).rejects.toThrow(/cannot be changed/)
    await expect(db.prisma.expensePayment.update({ where: { id: v.id }, data: { decisionReason: 'ok' } })).resolves.toBeDefined()
  })

  it('allocations are written once: never changed or deleted', async () => {
    const e = await newExpense(500)
    const v = await newVoucher({ amount: 500 })
    const a = await db.prisma.expensePaymentAllocation.create({ data: { expensePaymentId: v.id, expenseId: e.id, amount: 500 } })
    await expect(db.prisma.expensePaymentAllocation.update({ where: { id: a.id }, data: { amount: 1 } })).rejects.toThrow(/never changed or deleted/)
    await expect(db.prisma.expensePaymentAllocation.delete({ where: { id: a.id } })).rejects.toThrow(/never changed or deleted/)
    await expect(db.prisma.expensePaymentAllocation.create({ data: { expensePaymentId: v.id, expenseId: e.id, amount: 1 } })).rejects.toThrow()
  })
})
