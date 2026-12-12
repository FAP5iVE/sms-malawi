/**
 * P5-03: a payroll rollback is requested by Finance and approved by High Rank (A1-OP-15, SoD-06).
 * With the permission rules on: a request is needed, the person who asked cannot approve it, and only someone who may
 * approve rollbacks can. With them off, Finance rolls back directly, as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ permissionsOn: true, run: {} as Record<string, unknown>, calls: [] as string[] }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/lib/financialUnitOfWork', () => {
  class FinancialError extends Error {
    constructor(public code: string, public status: number, message: string, public details?: unknown) { super(message) }
  }
  return { FinancialError, runFinancialTransaction: vi.fn(async (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.calls && tx())) }
})
vi.mock('@/server/lib/selfReview', () => ({
  assertNotSelfReview: vi.fn(),
  resolvePerson: vi.fn(async (_tx: unknown, uid: string) => ({ uid })),
  assertSegregation: vi.fn((_rule: string, a: { uid: string }, b: { uid: string }, message: string) => {
    if (a.uid === b.uid) throw Object.assign(new Error(message), { status: 403, code: 'SEGREGATION_VIOLATION' })
  }),
}))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.permissionsOn) }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn(async () => undefined), logAfterCommit: vi.fn(async () => undefined) }))
vi.mock('@/server/services/financialRegisterService', () => ({}))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async () => '0000' }) }))
vi.mock('@/server/services/payrollLockService', () => ({
  lockV2: vi.fn(async () => null),
  assertNothingPaid: vi.fn(async () => { h.calls.push('assertNothingPaid') }),
  undoV2: vi.fn(async () => { h.calls.push('undoV2') }),
}))

function tx() {
  return {
    $queryRaw: vi.fn(async () => []),
    payrollRun: {
      findUnique: vi.fn(async () => h.run),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => { Object.assign(h.run, args.data); return h.run }),
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => { h.calls.push('claim'); Object.assign(h.run, args.data); return { count: 1 } }),
    },
  }
}

import { rollback, requestRollback, rejectRollback } from '../payrollApprovalService'

const lockedRun = (over: Record<string, unknown> = {}) => ({
  id: 'run1', month: 11, year: 2026, status: 'LOCKED', version: 1, totalGross: new Decimal(0), totalNet: new Decimal(0),
  rollbackRequestedByUid: null, rollbackRequestedAt: null, rollbackRequestReason: null,
  rollbackDecidedByUid: null, rollbackDecidedAt: null, rollbackDecision: null, ...over,
})

beforeEach(() => { h.permissionsOn = true; h.calls.length = 0; h.run = lockedRun() })

describe('requestRollback', () => {
  it('records the request on a locked run, once', async () => {
    await requestRollback('run1', 'Wrong rate', 'fin1', 'finance' as never)
    expect(h.run).toMatchObject({ rollbackRequestedByUid: 'fin1', rollbackRequestReason: 'Wrong rate', rollbackDecision: null })
    await expect(requestRollback('run1', 'again', 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
  })

  it('refuses a run that is not locked, and one where money has gone out', async () => {
    h.run = lockedRun({ status: 'APPROVED' })
    await expect(requestRollback('run1', 'x', 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
    h.run = lockedRun()
    const lock = await import('../payrollLockService')
    vi.mocked(lock.assertNothingPaid).mockRejectedValueOnce(Object.assign(new Error('paid'), { status: 409 }))
    await expect(requestRollback('run1', 'x', 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
  })
})

describe('rollback with the permission rules on', () => {
  it('needs an open request', async () => {
    await expect(rollback('run1', 'ok', 'hr1', 'high_rank' as never)).rejects.toMatchObject({ status: 409 })
    expect(h.calls).not.toContain('undoV2')
  })

  it('refuses the person who asked for it', async () => {
    h.run = lockedRun({ rollbackRequestedByUid: 'hr1', rollbackRequestedAt: new Date() })
    await expect(rollback('run1', 'ok', 'hr1', 'high_rank' as never)).rejects.toMatchObject({ status: 403 })
    expect(h.calls).not.toContain('undoV2')
  })

  it('refuses someone who may not approve rollbacks', async () => {
    h.run = lockedRun({ rollbackRequestedByUid: 'fin1', rollbackRequestedAt: new Date() })
    await expect(rollback('run1', 'ok', 'fin2', 'finance' as never)).rejects.toMatchObject({ status: 403 })
  })

  it('rolls back on the approval of another person and records the decision', async () => {
    h.run = lockedRun({ rollbackRequestedByUid: 'fin1', rollbackRequestedAt: new Date() })
    await rollback('run1', 'Approved', 'hr1', 'high_rank' as never)
    expect(h.run).toMatchObject({ status: 'PENDING_APPROVAL', rollbackDecision: 'APPROVED', rollbackDecidedByUid: 'hr1' })
    expect(h.calls).toEqual(expect.arrayContaining(['assertNothingPaid', 'claim', 'undoV2']))
  })
})

describe('rollback with the permission rules off', () => {
  it('lets Finance roll back directly, as before', async () => {
    h.permissionsOn = false
    await rollback('run1', 'Direct', 'fin1', 'finance' as never)
    expect(h.run).toMatchObject({ status: 'PENDING_APPROVAL' })
    expect(h.run.rollbackDecision).toBeNull()
  })
})

describe('rejectRollback', () => {
  it('closes an open request, by someone else, and leaves the run locked', async () => {
    h.run = lockedRun({ rollbackRequestedByUid: 'fin1', rollbackRequestedAt: new Date() })
    await rejectRollback('run1', 'Not needed', 'hr1', 'high_rank' as never)
    expect(h.run).toMatchObject({ status: 'LOCKED', rollbackDecision: 'REJECTED', rollbackDecidedByUid: 'hr1' })
  })

  it('refuses the requester and a request that is not open', async () => {
    h.run = lockedRun({ rollbackRequestedByUid: 'hr1', rollbackRequestedAt: new Date() })
    await expect(rejectRollback('run1', 'x', 'hr1', 'high_rank' as never)).rejects.toMatchObject({ status: 403 })
    h.run = lockedRun()
    await expect(rejectRollback('run1', 'x', 'hr1', 'high_rank' as never)).rejects.toMatchObject({ status: 409 })
  })
})
