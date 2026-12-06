/**
 * apps/web/src/components/settings/finance/__tests__/PaymentAccounts.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P2-04. The screen against a stand-in API: the empty state, masked numbers and the
 *   audited reveal, who gets which action, the "finance data key not set" message, and archive blockers in words. The
 *   second half checks what the form sends (PaymentAccountsFormModel).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => vi.fn())
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api }))
vi.mock('@/hooks/usePermissions', () => ({
  useFinanceAccess: () => ({ ready: true, can: (gate: string) => rights.gates.has(gate), offers: () => true }),
}))
vi.mock('@/store/authStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { uid: 'finance-1' }, role: 'finance' }),
}))
vi.mock('@/hooks/useHR', () => ({ useStaffPicker: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }) }))

import { ApiError } from '@/lib/api-client'
import type { FinancialAccount } from '@/hooks/useFinancialAccounts'
import { PaymentAccounts, EMPTY_TEXT } from '../PaymentAccounts'
import { actionsFor } from '../PaymentAccountsDetail'
import { blankAccountForm, formFromAccount, needsReason, toCreatePayload, toUpdatePayload } from '../PaymentAccountsFormModel'

function account(over: Partial<FinancialAccount> = {}): FinancialAccount {
  return {
    id: 'a1', accountCode: 'FA-001', category: 'BANK', displayName: 'Fees account', providerName: 'National Bank',
    providerId: 'p1', registeredName: 'The School', accountNumberMasked: '••••4321', branch: null, custodianStaffId: null,
    location: null, currency: 'MWK', purpose: null, description: null, supportedMethods: ['BANK_TRANSFER'],
    allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], ledgerAccountId: 'l1', ledgerAccountCode: '1100', ledgerAccountName: 'Fees account',
    ledgerBalance: '1250000.00', settlementAccountId: null, settlementDelayDays: null, expectedFeeRule: null,
    requiresReconciliation: true, status: 'ACTIVE', openingBalanceDate: null, openingEntryId: null, createdByUid: 'finance-1',
    submittedByUid: null, submittedAt: null, approvedByUid: 'high-1', approvedAt: '2026-12-01T00:00:00Z', deactivatedAt: null,
    deactivationReason: null, archivedAt: null, pendingChange: null, version: 3, createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z', ...over,
  }
}

let rows: FinancialAccount[] = []
let routes: Record<string, () => unknown> = {}

function serve(path: string, init?: RequestInit): Promise<unknown> {
  const key = `${init?.method ?? 'GET'} ${path.split('?')[0]}`
  if (routes[key]) return Promise.resolve().then(routes[key])
  if (key === 'GET /finances/financial-accounts') return Promise.resolve(rows)
  if (key === 'GET /settings/finance/rollout') return Promise.resolve({ modules: [{ module: 'accountsRegistry', enabled: true }] })
  if (key === 'GET /finance-ledger/chart') return Promise.resolve({ accounts: [] })
  return Promise.resolve([])
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><PaymentAccounts /></QueryClientProvider>)
}

beforeEach(() => {
  rows = []
  routes = {}
  api.mockReset()
  api.mockImplementation(serve)
  rights.gates = new Set(['financialAccount.view', 'financialAccount.manage', 'financialAccount.viewDetails'])
})

describe('Payment Accounts screen', () => {
  it('says what to do when there are no accounts', async () => {
    mount()
    expect(await screen.findByText(EMPTY_TEXT)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Add account/ })).toBeTruthy()
  })

  it('shows the masked number and the balance, and no Add button to someone who may only read', async () => {
    rows = [account()]
    rights.gates = new Set(['financialAccount.view'])
    mount()
    expect(await screen.findByText('••••4321')).toBeTruthy()
    expect(screen.getByText(/1,250,000\.00/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add account/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View Fees account' }))
    expect(screen.queryByRole('button', { name: /full number/ })).toBeNull()
  })

  it('fetches the full number only when asked', async () => {
    rows = [account()]
    routes['GET /finances/financial-accounts/a1/details'] = () => ({ id: 'a1', accountCode: 'FA-001', accountNumber: '1000004321' })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'View Fees account' }))
    expect(api.mock.calls.some(([path]) => String(path).endsWith('/details'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Show the full number of Fees account' }))
    expect(await screen.findByText('1000004321')).toBeTruthy()
    expect(screen.getByText(/Recorded in the audit log/)).toBeTruthy()
  })

  it('explains a missing finance data key instead of failing', async () => {
    rows = [account()]
    routes['GET /finances/financial-accounts/a1/details'] = () => {
      throw new ApiError('The finance data key (FINANCE_DATA_KEY) is not set on the server.', 409, { code: 'NOT_CONFIGURED' })
    }
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'View Fees account' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show the full number of Fees account' }))
    expect(await screen.findByText('Not set up yet')).toBeTruthy()
    expect(screen.getByText(/FINANCE_DATA_KEY/)).toBeTruthy()
  })

  it('lists why an account cannot be archived', async () => {
    rows = [account({ status: 'INACTIVE' })]
    rights.gates.add('financialAccount.approve')
    routes['POST /finances/financial-accounts/a1/archive'] = () => {
      throw new ApiError('This account cannot be archived yet.', 409, {
        code: 'ARCHIVE_BLOCKED', details: { blockers: ['Ledger account 1100 still has a balance of 5.00. Move it out first.'] },
      })
    }
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'View Fees account' }))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    fireEvent.change(screen.getByLabelText('Why?'), { target: { value: 'Closed at the bank' } })
    fireEvent.click(screen.getByRole('button', { name: 'Archive account' }))
    const alert = await screen.findByText('It cannot be archived yet:')
    expect(within(alert.parentElement!).getByRole('listitem').textContent).toContain('still has a balance of 5.00')
  })

  it('does not offer the creator a decision on their own account', async () => {
    rows = [account({ status: 'DRAFT', submittedAt: '2026-12-02T00:00:00Z', submittedByUid: 'finance-1', approvedAt: null, approvedByUid: null })]
    rights.gates.add('financialAccount.approve')
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Review: Fees account' }))
    expect(screen.getByText(/another approver must decide it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve account' })).toBeNull()
  })

  it('submits a draft after a confirmation', async () => {
    rows = [account({ status: 'DRAFT', approvedAt: null, approvedByUid: null })]
    routes['POST /finances/financial-accounts/a1/submit'] = () => rows[0]
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for approval: Fees account' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for approval' }))
    await waitFor(() => expect(screen.getByText(/is waiting for approval/)).toBeTruthy())
  })
})

describe('actions by state', () => {
  const both = { manage: true, approve: true }
  it('follows SM-18', () => {
    expect(actionsFor(account({ status: 'DRAFT' }), both)).toEqual(['submit', 'edit', 'archive'])
    expect(actionsFor(account({ status: 'DRAFT', submittedAt: 'x' }), both)).toEqual(['review', 'edit', 'archive'])
    expect(actionsFor(account(), both)).toEqual(['edit', 'deactivate'])
    expect(actionsFor(account({ status: 'INACTIVE' }), both)).toEqual(['edit', 'activate', 'archive'])
    expect(actionsFor(account({ status: 'ARCHIVED' }), both)).toEqual([])
    expect(actionsFor(account(), { manage: false, approve: false })).toEqual([])
    // [P2-06] The opening balance: offered on an approved account to whoever may see it.
    const viewer = { manage: false, approve: false, openingView: true }
    expect(actionsFor(account(), viewer)).toEqual(['openingBalance'])
    expect(actionsFor(account({ status: 'DRAFT' }), viewer)).toEqual([])
    expect(actionsFor(account({ status: 'ARCHIVED' }), viewer)).toEqual([])
    expect(actionsFor(account({ status: 'ARCHIVED', openingEntryId: 'je1' }), viewer)).toEqual(['openingBalance'])
  })
})

describe('what the form sends', () => {
  const providers = [{ id: 'p1', name: 'National Bank', category: 'BANK' as const }]

  it('sends only the fields that kind of account has', () => {
    const cash = { ...blankAccountForm('CASH'), displayName: 'Bursary cash', accountNumber: '999', branch: 'x', custodianStaffId: 's1', allowedUses: ['PAY_EXPENSES' as const] }
    const payload = toCreatePayload(cash, providers)
    expect(payload).toMatchObject({ category: 'CASH', supportedMethods: ['CASH'], custodianStaffId: 's1', requiresReconciliation: true, ledger: { mode: 'create' } })
    expect(payload).not.toHaveProperty('accountNumber')
    expect(payload).not.toHaveProperty('branch')
    expect(payload).not.toHaveProperty('providerName')
  })

  it('uses the suggested provider when the typed name matches one', () => {
    const bank = { ...blankAccountForm('BANK'), displayName: 'Fees', providerName: ' national bank ', accountNumber: '1000004321' }
    expect(toCreatePayload(bank, providers)).toMatchObject({ providerId: 'p1', providerName: 'National Bank', accountNumber: '1000004321' })
  })

  it('sends nothing when nothing changed, and never the stored number', () => {
    expect(toUpdatePayload(formFromAccount(account()), account(), providers)).toEqual({})
  })

  it('asks why for bank details of a live account, not for a name or a draft', () => {
    const live = account()
    const renamed = toUpdatePayload({ ...formFromAccount(live), displayName: 'New name' }, live, providers)
    expect(renamed).toEqual({ displayName: 'New name' })
    expect(needsReason(renamed, live)).toBe(false)
    const renumbered = toUpdatePayload({ ...formFromAccount(live), accountNumber: '2000009999' }, live, providers)
    expect(needsReason(renumbered, live)).toBe(true)
    expect(needsReason(renumbered, account({ status: 'DRAFT' }))).toBe(false)
  })
})
