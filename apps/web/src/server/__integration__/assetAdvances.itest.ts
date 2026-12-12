/**
 * assetAdvances.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-08 (A1-EV-B; INV-18; SM-14; X-43).
 *
 * On a REAL Postgres: an advance can never have more accounted for than its amount, a closed advance is fully accounted for, a
 * payment reference is used once per payment account, a reconciliation row is never changed or deleted, a write-off carries a reason
 * and an approver and stands alone, and an advance is never deleted with its request.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. WRITTEN, NOT RUN in the session that wrote it (no database there).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('asset advances v2 (P4-08)', () => {
  let db: TestDb
  let n = 0
  const next = () => (n += 1)
  let requestId = ''
  let accountId = ''

  beforeAll(async () => {
    db = await createTestDb()
    const account = await db.prisma.financialAccount.findFirst({ select: { id: true } })
    if (!account) throw new Error('The test database has no financial account; run the registry seed first.')
    accountId = account.id
    const request = await db.prisma.assetRequest.create({
      data: { title: 'ITEST chairs', category: 'FURNITURE', quantity: 10, requestedByUid: 'maker', status: 'APPROVED' } as never,
    })
    requestId = request.id
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const advance = (over: Record<string, unknown> = {}) =>
    db.prisma.assetAdvance.create({
      data: { assetRequestId: requestId, supplier: 'ITEST Supplier', amount: 1000, advancedByUid: 'clerk', ...over } as never,
    })

  it('INV-18: spent + returned + written off never exceed the amount; a closed advance is fully accounted for', async () => {
    const a = await advance()
    await expect(db.prisma.assetAdvance.update({ where: { id: a.id }, data: { expendedTotal: 700, returnedTotal: 400 } }))
      .rejects.toThrow(/asset_advances_accounted/)
    await expect(db.prisma.assetAdvance.update({ where: { id: a.id }, data: { status: 'RECONCILED', expendedTotal: 600 } }))
      .rejects.toThrow(/asset_advances_closed_is_accounted/)
    await expect(db.prisma.assetAdvance.update({ where: { id: a.id }, data: { status: 'RECONCILED', expendedTotal: 600, returnedTotal: 400 } })).resolves.toBeDefined()
  })

  it('a payment reference is used once per payment account', async () => {
    const reference = `TT${next()}`
    await advance({ financialAccountId: accountId, referenceNormalized: reference })
    await expect(advance({ financialAccountId: accountId, referenceNormalized: reference })).rejects.toThrow()
    // Advances recorded in version 1 have no account and no reference: they never clash.
    await expect(advance()).resolves.toBeDefined()
    await expect(advance()).resolves.toBeDefined()
  })

  it('a reconciliation names an amount, a write-off has a reason, an approver and nothing else, a return has an account', async () => {
    const a = await advance()
    const rec = (data: Record<string, unknown>) => db.prisma.assetAdvanceReconciliation.create({ data: { advanceId: a.id, preparedByUid: 'accountant', ...data } as never })
    await expect(rec({})).rejects.toThrow(/asset_advance_reconciliations_amounts/)
    await expect(rec({ writtenOffAmount: 100 })).rejects.toThrow(/writeoff_reason|writeoff_approver/)
    await expect(rec({ writtenOffAmount: 100, writeOffReason: 'closed' })).rejects.toThrow(/writeoff_approver/)
    await expect(rec({ writtenOffAmount: 100, writeOffReason: 'closed', approvedByUid: 'boss', actualExpenditure: 5 })).rejects.toThrow(/writeoff_alone/)
    await expect(rec({ returnedAmount: 100 })).rejects.toThrow(/return_account/)
    await expect(rec({ actualExpenditure: 100 })).resolves.toBeDefined()
  })

  it('TRG: a reconciliation is never changed or deleted', async () => {
    const a = await advance()
    const r = await db.prisma.assetAdvanceReconciliation.create({ data: { advanceId: a.id, preparedByUid: 'accountant', actualExpenditure: 50 } })
    await expect(db.prisma.assetAdvanceReconciliation.update({ where: { id: r.id }, data: { actualExpenditure: 1 } })).rejects.toThrow(/never changed or deleted/)
    await expect(db.prisma.assetAdvanceReconciliation.delete({ where: { id: r.id } })).rejects.toThrow(/never changed or deleted/)
  })

  it('an advance is never deleted with its request (RESTRICT, not CASCADE)', async () => {
    const request = await db.prisma.assetRequest.create({
      data: { title: 'ITEST desks', category: 'FURNITURE', quantity: 1, requestedByUid: 'maker', status: 'APPROVED' } as never,
    })
    await db.prisma.assetAdvance.create({ data: { assetRequestId: request.id, supplier: 'S', amount: 10, advancedByUid: 'clerk' } })
    await expect(db.prisma.assetRequest.delete({ where: { id: request.id } })).rejects.toThrow()
  })
})
