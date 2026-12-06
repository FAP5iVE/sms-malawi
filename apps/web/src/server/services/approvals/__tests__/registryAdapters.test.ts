/**
 * apps/web/src/server/services/approvals/__tests__/registryAdapters.test.ts
 *
 * [PLAN]: Finance Hardening Plan P2-04. The Approvals inbox entry for a payment account: what the approver is shown
 *   (the whole draft, or "now → proposed" for a change) and which service decision each button reaches.
 *   [P2-06] The same for an opening balance waiting to be posted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const service = vi.hoisted(() => ({ getAccount: vi.fn(), decideDraft: vi.fn(), decidePendingChange: vi.fn() }))
const registryOn = vi.hoisted(() => vi.fn())
const openings = vi.hoisted(() => ({ EVIDENCE_OWNER: 'OpeningBalance', decideOpeningBalance: vi.fn(), findUnique: vi.fn() }))

vi.mock('@/server/services/financialAccountService', () => service)
vi.mock('@/server/services/openingBalanceService', () => openings)
vi.mock('@/server/services/accountMappingService', () => ({ assertRegistryOn: registryOn }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    financialAccount: { findUnique: vi.fn(async () => ({ id: 'a1' })), findMany: vi.fn(async () => []) },
    chartOfAccount: { findMany: vi.fn(async () => [{ id: 'l1', code: '1100', name: 'Fees account' }]) },
    staffProfile: { findMany: vi.fn(async () => [{ uid: 'f1', firstName: 'Grace', lastName: 'Phiri' }]) },
    student: { findMany: vi.fn(async () => []) },
    openingBalance: { findUnique: openings.findUnique },
    financialEvidence: { findMany: vi.fn(async () => [{ ownerId: 'ob1', fileName: 'june.pdf' }]) },
  },
}))

import { financialAccountAdapter, openingBalanceAdapter } from '../registryAdapters'

const base = {
  id: 'a1', accountCode: 'FA-001', category: 'BANK', displayName: 'Fees account', providerName: 'National Bank',
  accountNumberMasked: '••••4321', registeredName: 'The School', branch: null, custodianStaffId: null, location: null,
  currency: 'MWK', purpose: null, description: null, supportedMethods: ['BANK_TRANSFER'], allowedUses: ['PAY_EXPENSES'],
  ledgerAccountId: 'l1', settlementAccountId: null, settlementDelayDays: null, expectedFeeRule: null,
  requiresReconciliation: true, openingBalanceDate: null, createdByUid: 'f1', submittedByUid: 'f1',
  submittedAt: new Date('2026-12-02T08:00:00Z'), approvedByUid: null, approvedAt: null, createdAt: new Date('2026-12-01T08:00:00Z'),
  status: 'DRAFT', pendingChange: null,
}
const changed = {
  ...base, status: 'ACTIVE', approvedAt: new Date('2026-12-03T08:00:00Z'), approvedByUid: 'h1',
  pendingChange: { proposedByUid: 'f1', proposedAt: new Date('2026-12-04T08:00:00Z'), reason: 'New account at the same bank', changes: { accountNumberMasked: '••••9999' } },
}
const actor = { uid: 'h1', role: 'high_rank' as const }

beforeEach(() => vi.clearAllMocks())

describe('payment account approvals', () => {
  it('lists every detail of a submitted draft, with the number masked', async () => {
    service.getAccount.mockResolvedValue(base)
    const item = (await financialAccountAdapter.get('a1'))!
    expect(item).toMatchObject({ status: 'PENDING', sourceStatus: 'SUBMITTED', requester: { uid: 'f1', name: 'Grace Phiri' } })
    expect(item.details).toEqual(expect.arrayContaining([
      { label: 'Account number', value: '••••4321' },
      { label: 'Ledger account', value: '1100 Fees account' },
      { label: 'Used for', value: 'Pay Expenses' },
    ]))
  })

  it('shows a change as now and proposed', async () => {
    service.getAccount.mockResolvedValue(changed)
    const item = (await financialAccountAdapter.get('a1'))!
    expect(item).toMatchObject({ status: 'PENDING', sourceStatus: 'CHANGE_PENDING', title: 'Change to Fees account' })
    expect(item.details).toContainEqual({ label: 'Account number', value: '••••4321 → ••••9999' })
    expect(item.details).toContainEqual({ label: 'Why', value: 'New account at the same bank' })
  })

  it('is not a request while the draft has not been submitted', async () => {
    service.getAccount.mockResolvedValue({ ...base, submittedAt: null, submittedByUid: null })
    expect(await financialAccountAdapter.get('a1')).toBeNull()
  })

  it('sends the decision to the draft or to the pending change, only while the registry is on', async () => {
    service.getAccount.mockResolvedValue(base)
    await financialAccountAdapter.approve('a1', actor, {})
    expect(service.decideDraft).toHaveBeenCalledWith('a1', 'APPROVE', undefined, 'h1')

    service.getAccount.mockResolvedValue(changed)
    await financialAccountAdapter.reject!('a1', actor, { notes: 'Wrong number' })
    expect(service.decidePendingChange).toHaveBeenCalledWith('a1', 'REJECT', 'Wrong number', 'h1')
    expect(registryOn).toHaveBeenCalledTimes(2)

    registryOn.mockRejectedValueOnce(new Error('off'))
    await expect(financialAccountAdapter.approve('a1', actor, {})).rejects.toThrow('off')
  })
})

describe('opening balance approvals', () => {
  const row = {
    id: 'ob1', status: 'PENDING', amount: '-200.00', asOfDate: new Date('2026-11-30T00:00:00Z'), note: null,
    preparedByUid: 'f1', preparedAt: new Date('2026-12-04T08:00:00Z'), decidedByUid: null, decidedAt: null, decisionNote: null,
    financialAccount: { accountCode: 'FA-001', displayName: 'Fees account', ledgerAccount: { code: '1100', name: 'Fees account' } },
  }

  it('shows the balance, its date and the evidence', async () => {
    openings.findUnique.mockResolvedValue(row)
    const item = (await openingBalanceAdapter.get('ob1'))!
    expect(item).toMatchObject({ status: 'PENDING', amount: 200, requester: { uid: 'f1', name: 'Grace Phiri' } })
    expect(item.details).toEqual(expect.arrayContaining([
      { label: 'Balance', value: 'MWK -200 (overdrawn)' },
      { label: 'Evidence', value: 'june.pdf' },
      { label: 'Ledger account', value: '1100 Fees account' },
    ]))
  })

  it('sends the decision to the opening balance service, only while the registry is on', async () => {
    await openingBalanceAdapter.approve('ob1', actor, {})
    expect(openings.decideOpeningBalance).toHaveBeenCalledWith('ob1', 'APPROVE', undefined, 'h1')
    await openingBalanceAdapter.reject!('ob1', actor, { notes: 'Wrong date' })
    expect(openings.decideOpeningBalance).toHaveBeenCalledWith('ob1', 'REJECT', 'Wrong date', 'h1')
    registryOn.mockRejectedValueOnce(new Error('off'))
    await expect(openingBalanceAdapter.approve('ob1', actor, {})).rejects.toThrow('off')
  })
})
