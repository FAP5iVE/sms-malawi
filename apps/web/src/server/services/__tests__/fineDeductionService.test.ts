/**
 * P5-08: library fines taken from salary. Built, OFF by default. The channel is shut unless the setting AND the payroll and
 * fines modules are on; a consent needs a second person; payroll settles the fine whole at lock and a rollback gives it back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({
  setting: false, flags: { payroll: true, fines: true } as Record<string, boolean>, maxPercent: 10,
  consents: [] as Array<Record<string, unknown>>, fines: [] as Array<Record<string, unknown>>,
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    libraryFine: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.fines.find((f) => f.id === where.id) ?? null), findMany: vi.fn(async () => h.fines) },
    fineDeductionConsent: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.consents.find((c) => c.id === where.id) ?? null),
      findMany: vi.fn(async () => h.consents), create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cNew', ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => ({ id: 'c1', status: 'APPROVED' })),
    },
    staffProfile: { findUnique: vi.fn(async () => ({ id: 'staff-hr' })), findFirst: vi.fn(async () => ({ id: 'staff-hr' })) },
  },
}))
vi.mock('@/server/lib/financialUnitOfWork', () => {
  class FinancialError extends Error { constructor(public code: string, public status: number, message: string) { super(message) } }
  return { FinancialError }
})
vi.mock('@/server/lib/selfReview', () => ({
  resolvePerson: vi.fn(async (_db: unknown, uid: string) => ({ uid, staffId: uid === 'borrower-uid' ? 'staff-1' : 'staff-hr' })),
  assertSegregation: vi.fn((_rule: string, a: { staffId?: string }, b: { staffId?: string }, message?: string) => {
    if (a.staffId && a.staffId === b.staffId) throw Object.assign(new Error(message), { status: 403 })
  }),
}))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (key: string) => (key.includes('max_deduction') ? h.maxPercent : h.setting)),
  isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true),
}))

import * as service from '../fineDeductionService'

const D = (x: number | string) => new Decimal(x)
beforeEach(() => {
  h.setting = false; h.flags = { payroll: true, fines: true }; h.maxPercent = 10
  h.consents = []; h.fines = [{ id: 'f1', staffId: 'staff-1', status: 'PENDING', amount: D(2000), bookTitle: 'Atlas' }]
})

describe('the channel is shut by default', () => {
  it('is not active, plans nothing and refuses to record or approve', async () => {
    expect(await service.isActive()).toBe(false)
    expect((await service.planFor(new Map([['staff-1', D(100_000)]]))).size).toBe(0)
    await expect(service.recordConsent({ fineId: 'f1', consentedAt: new Date(), consentEvidenceKey: 'k', maxAmount: '2000' }, 'fin1')).rejects.toMatchObject({ status: 409 })
    await expect(service.approveConsent('c1', 'hr1')).rejects.toMatchObject({ status: 409 })
  })

  it('also needs the payroll and fines modules, not just the setting', async () => {
    h.setting = true
    h.flags.fines = false
    expect(await service.isActive()).toBe(false)
    await expect(service.assertActive()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    h.flags.fines = true
    expect(await service.isActive()).toBe(true)
  })
})

describe('when switched on', () => {
  beforeEach(() => { h.setting = true })

  it('takes a fine whole, only when the cap on net pay allows it', async () => {
    h.consents = [{ id: 'c1', staffId: 'staff-1', fineId: 'f1', maxAmount: D(2000), status: 'APPROVED', createdAt: new Date() }]
    expect((await service.planFor(new Map([['staff-1', D(30_000)]]))).get('staff-1')?.amount.toFixed(2)).toBe('2000.00') // 10 % of 30,000 = 3,000
    expect((await service.planFor(new Map([['staff-1', D(10_000)]]))).size).toBe(0)                                     // 10 % of 10,000 = 1,000 < 2,000: left for a later month
  })

  it('refuses a consent that does not cover the whole fine, and one recorded for the person themselves', async () => {
    await expect(service.recordConsent({ fineId: 'f1', consentedAt: new Date(), consentEvidenceKey: 'k', maxAmount: '1500' }, 'fin1')).rejects.toMatchObject({ status: 400 })
    await expect(service.recordConsent({ fineId: 'f1', consentedAt: new Date(), consentEvidenceKey: 'k', maxAmount: '2000' }, 'borrower-uid')).rejects.toMatchObject({ status: 403 })
    await expect(service.recordConsent({ fineId: 'f1', consentedAt: new Date(), consentEvidenceKey: '  ', maxAmount: '2000' }, 'fin1')).rejects.toMatchObject({ status: 400 })
    await expect(service.recordConsent({ fineId: 'f1', consentedAt: new Date(), consentEvidenceKey: 'k', maxAmount: '2000' }, 'fin1')).resolves.toMatchObject({ staffId: 'staff-1', recordedByUid: 'fin1' })
  })

  it('does not let the recorder approve their own consent', async () => {
    h.consents = [{ id: 'c1', staffId: 'staff-1', fineId: 'f1', recordedByUid: 'fin1', status: 'REQUESTED' }]
    await expect(service.approveConsent('c1', 'fin1')).rejects.toMatchObject({ status: 403 })
    await expect(service.approveConsent('c1', 'hr1')).resolves.toBeTruthy()
  })
})

describe('applyAtLock and undoAtRollback', () => {
  function tx() {
    return {
      fineDeductionConsent: {
        findFirst: vi.fn(async () => ({ id: 'c1', fineId: 'f1', staffId: 'staff-1', status: 'APPROVED' })),
        findMany: vi.fn(async () => [{ id: 'c1', fineId: 'f1' }]), updateMany: vi.fn(async () => ({ count: 1 })), update: vi.fn(async () => ({})),
      },
      libraryFine: { findUnique: vi.fn(async () => h.fines[0]), updateMany: vi.fn(async () => ({ count: 1 })) },
    }
  }
  const slip = { id: 'ps1', staffId: 'staff-1', staffName: 'Ann Banda', fineDeduction: D(2000) }

  it('settles the fine and uses the consent', async () => {
    const t = tx()
    await service.applyAtLock(t as never, 'run1', [slip, { ...slip, id: 'ps2', fineDeduction: D(0) }])
    expect(t.libraryFine.updateMany).toHaveBeenCalledTimes(1)
    expect(t.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAID', clearedByUid: 'payroll:run1' }) }))
    expect(t.fineDeductionConsent.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'USED', appliedPayrollRunId: 'run1', appliedPayslipId: 'ps1' }) }))
  })

  it('refuses when the fine changed since the run was made', async () => {
    const t = tx()
    t.libraryFine.findUnique.mockResolvedValueOnce({ id: 'f1', status: 'PAID', amount: D(2000) } as never)
    await expect(service.applyAtLock(t as never, 'run1', [slip])).rejects.toMatchObject({ status: 409 })
    const u = tx()
    await expect(service.applyAtLock(u as never, 'run1', [{ ...slip, fineDeduction: D(1500) }])).rejects.toMatchObject({ status: 409 })
  })

  it('gives the fine back on a rollback', async () => {
    const t = tx()
    await service.undoAtRollback(t as never, 'run1')
    expect(t.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'f1', status: 'PAID', clearedByUid: 'payroll:run1' }, data: { status: 'PENDING', paidAt: null, clearedByUid: null } }))
    expect(t.fineDeductionConsent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'APPROVED', appliedPayrollRunId: null }) }))
  })
})
