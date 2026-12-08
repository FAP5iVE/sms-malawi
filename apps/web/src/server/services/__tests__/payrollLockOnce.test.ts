/**
 * P5-03 (T-11): a locked run is booked once. Two people press Lock at the same moment: the second finds the run already
 * LOCKED, is refused with a 409, and nothing is booked twice. (The same on a real database: payrollP5.itest.ts.)
 */
import { describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ run: {} as Record<string, unknown>, booked: 0 }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/lib/financialUnitOfWork', () => {
  class FinancialError extends Error { constructor(public code: string, public status: number, message: string) { super(message) } }
  // One transaction at a time on the same row, as FOR UPDATE makes it: the second starts after the first has finished.
  let chain: Promise<unknown> = Promise.resolve()
  return {
    FinancialError,
    runFinancialTransaction: vi.fn((_o: unknown, fn: (tx: unknown) => Promise<unknown>) => {
      const next = chain.then(() => fn(txFor()))
      chain = next.catch(() => undefined)
      return next
    }),
  }
  function txFor() {
    return {
      $queryRaw: vi.fn(async () => []),
      payrollRun: {
        findUnique: vi.fn(async () => ({ ...h.run })),
        updateMany: vi.fn(async (a: { where: { status?: string }; data: Record<string, unknown> }) => {
          if (a.where.status && a.where.status !== h.run.status) return { count: 0 }
          Object.assign(h.run, a.data); return { count: 1 }
        }),
      },
    }
  }
})
vi.mock('@/server/lib/selfReview', () => ({ assertNotSelfReview: vi.fn(), assertSegregation: vi.fn(), resolvePerson: vi.fn(async (_t: unknown, uid: string) => ({ uid })) }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn(async () => undefined), logAfterCommit: vi.fn(async () => undefined) }))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async () => '0000' }) }))
vi.mock('@/server/services/financialRegisterService', () => ({
  recordAndPost: vi.fn(async () => { h.booked += 1; return { transactionId: 'ft1', journalEntryId: 'je1' } }),
}))
vi.mock('@/server/services/payrollLockService', () => ({
  lockV2: vi.fn(async () => { h.booked += 1; return { registerId: 'ft1', journalEntryId: 'je1' } }),
  assertNothingPaid: vi.fn(), undoV2: vi.fn(),
}))

import { lock } from '../payrollApprovalService'

describe('locking the same run twice at once', () => {
  it('books it once and refuses the second', async () => {
    h.run = { id: 'run1', month: 11, year: 2026, status: 'APPROVED', approvedByUid: 'hr1', submittedByUid: 'fin1', totalGross: new Decimal(1000), totalNet: new Decimal(850) }
    const results = await Promise.allSettled([
      lock('run1', 'fin2', 'finance' as never),
      lock('run1', 'fin3', 'finance' as never),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(failed.reason).toMatchObject({ status: 409 })
    expect(h.booked).toBe(1)
    expect(h.run.status).toBe('LOCKED')
  })
})
