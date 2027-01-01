/** [I-320] Whoever prepared a salary batch cannot confirm that it was paid. */
import { describe, it, expect, vi } from 'vitest'

const tx = vi.hoisted(() => ({
  payrollDisbursement: {
    findUnique: vi.fn(async () => ({ payrollRunId: 'run-1' })),
    findUniqueOrThrow: vi.fn(async () => ({ id: 'd-1', createdByUid: 'maker', payments: [] })),
  },
  payslipPayment: { updateMany: vi.fn() },
  $queryRaw: vi.fn(async () => [{ id: 'run-1' }]),
}))
vi.mock('@/lib/prisma', () => ({ prisma: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn() }))

import { confirmDisbursement } from '../payrollDisbursementService'

describe('confirmDisbursement', () => {
  it('refuses the person who created the batch, and changes nothing', async () => {
    await expect(confirmDisbursement('d-1', [{ paymentId: 'p-1', status: 'PAID' }], 'maker', 'finance'))
      .rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(tx.payslipPayment.updateMany).not.toHaveBeenCalled()
  })
})
