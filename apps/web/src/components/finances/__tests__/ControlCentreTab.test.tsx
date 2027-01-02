/**
 * apps/web/src/components/finances/__tests__/ControlCentreTab.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P8-04 (Part 5 §4.14, §4.15). The Control Centre against a stand-in API: the headline
 *   numbers, the problem list and who can act on it, Retry posting, the resolve note, the chain check, the audit trail
 *   and the Admin technical view.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn(), action: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>(), role: 'high_rank' }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch, apiAction: api.action }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: { role: string }) => unknown) => select({ role: rights.role }) }))
vi.mock('@/hooks/useApprovals', () => ({ useApprovalBadge: () => ({ data: { awaitingMyReview: 4 } }) }))

import type { ApiPostingException } from '@shared/types/api'
import { ControlCentreTab } from '../ControlCentreTab'

const summary = {
  generatedAt: '2026-12-10T08:00:00Z',
  exceptions: { total: 2, bySeverity: { CRITICAL: 1, WARNING: 1 } },
  integrity: { lastRunAt: '2026-12-10T04:00:10Z', problemsFound: 0 },
  ledger: { trialBalanced: true, trialDifference: '0.00', balanceSheetBalanced: false, balanceSheetDifference: '5.00' },
  controlAccounts: { accruing: false, checked: 3, differing: 2, notChecked: 0 },
  periods: { current: { id: 'p12', startDate: '2026-12-01', status: 'OPEN' }, overdueToClose: 1 },
  waiting: {
    postings: 0, bank: { unmatchedLines: 7, unreconciledAccounts: 1, through: '2026-11-30' },
    statutory: { open: 2, overdue: 1, amount: '85.50' }, payroll: null, missingEvidence: 3,
  },
}

const failed: ApiPostingException = {
  id: 'x1', kind: 'POSTING_FAILED', severity: 'CRITICAL', sourceType: 'PAYMENT', sourceId: 'pay1',
  detail: { transactionId: 't1', transactionNumber: 'TX-1', amount: '5000.00', error: 'Account is not postable.' },
  status: 'OPEN', autoRetry: false, detectedAt: '2026-12-09T10:00:00Z',
}
const seen: ApiPostingException = { ...failed, id: 'x2', kind: 'INVARIANT_VIOLATION', severity: 'WARNING', sourceType: 'INVOICE', sourceId: 'inv1', detail: {}, status: 'ACKNOWLEDGED' }

const trailRow = {
  seq: 9, occurredAt: '2026-12-09T09:00:00Z', actorUid: 'u1', actorName: 'Grace Phiri', actorRole: 'high_rank',
  action: 'finance.period_closed', entityType: 'FinancialPeriod', entityId: 'p11', reason: null, before: { status: 'OPEN' }, after: { status: 'CLOSED' },
}

function answer(path: string) {
  if (path === '/finance-control/summary') return summary
  if (path.startsWith('/finances/exceptions?')) return { items: [failed, seen], total: 2, attention: { total: 2, byKind: {}, bySeverity: {} } }
  if (path === '/finance-control/audit-chain') return { ok: true, checked: 41, verifiedAt: '2026-12-10T08:00:00Z' }
  if (path.startsWith('/finance-control/audit-trail')) return { rows: [trailRow], nextBeforeSeq: null }
  return {}
}

function mount() {
  api.fetch.mockImplementation(async (path: string) => answer(path))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><ControlCentreTab /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  rights.gates = new Set(['exception.resolve', 'auditTrail.view', 'controlCentre.view'])
  rights.role = 'high_rank'
})

describe('Control centre', () => {
  it('shows the headline numbers in plain words', async () => {
    mount()
    expect(await screen.findByText('2 problems')).toBeTruthy()
    expect(screen.getByText('Found nothing wrong')).toBeTruthy()
    expect(screen.getByText(/Balance sheet is out by/)).toBeTruthy()
    expect(screen.getByText('2 differ')).toBeTruthy()
    expect(screen.getByText(/Expected while the new receivables rules are off/)).toBeTruthy()
    expect(screen.getByText('1 overdue')).toBeTruthy()
  })

  it('shows what is waiting, with a way to each screen, and leaves out rules that are off', async () => {
    mount()
    expect(await screen.findByText('4 requests')).toBeTruthy()
    expect(screen.getByText('7 lines')).toBeTruthy()
    expect(screen.getByText('1 account')).toBeTruthy()
    expect(screen.getByText(/1 overdue\./)).toBeTruthy()
    expect(screen.getByText('3 expenses')).toBeTruthy()
    expect(screen.queryByText('Payroll awaiting payment')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open approvals' }).getAttribute('href')).toBe('/approvals')
    expect(screen.getByRole('link', { name: 'Reconcile' }).getAttribute('href')).toBe('/finances?tab=reconciliation')
  })

  it('lists the problems with the actions only for those who may act', async () => {
    mount()
    expect(await screen.findByText('Ledger posting failed')).toBeTruthy()
    expect(screen.getByText('Account is not postable.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry posting' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Resolve' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Mark as seen' })).toHaveLength(1) // only the new one
  })

  it('offers no action without the resolve gate', async () => {
    rights.gates = new Set(['controlCentre.view'])
    mount()
    await screen.findByText('Ledger posting failed')
    expect(screen.queryByRole('button', { name: 'Retry posting' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
    expect(screen.queryByText('Audit trail')).toBeNull()
  })

  it('retries a failed posting and reports that it still failed', async () => {
    api.action.mockResolvedValue({ posted: false, transactionId: 't1', transactionNumber: 'TX-1', error: 'Still closed.' })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry posting' }))
    expect(await screen.findByText(/Still not posted: Still closed\./)).toBeTruthy()
    expect(api.action).toHaveBeenCalledWith('retry-posting:t1', '/finances/transactions/t1/retry-posting', { method: 'POST' })
  })

  it('needs a note to resolve, and can leave the problem as it is for good', async () => {
    mount()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Resolve' }))[0]!)
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText('What was done about it'), { target: { value: 'Fixed in the chart' } })
    fireEvent.click(screen.getByLabelText(/Leave it as it is for good/))
    fireEvent.click(save)
    await waitFor(() => expect(api.fetch).toHaveBeenCalledWith('/finances/exceptions/x1/resolve', expect.objectContaining({ method: 'POST', body: JSON.stringify({ note: 'Fixed in the chart', accept: true }) })))
  })

  it('shows the trail, and checks the chain only when asked', async () => {
    mount()
    expect(await screen.findByText('Grace Phiri')).toBeTruthy()
    expect(api.fetch).not.toHaveBeenCalledWith('/finance-control/audit-chain')
    fireEvent.click(screen.getByRole('button', { name: 'Check the trail is unbroken' }))
    expect(await screen.findByText(/Unbroken: 41 entries checked/)).toBeTruthy()
  })

  it('shows identifiers only in the Admin technical view', async () => {
    mount()
    await screen.findByText('Grace Phiri')
    expect(screen.queryByLabelText('Technical view')).toBeNull()
    expect(screen.queryByText('Technical details')).toBeNull()
  })

  it('lets an Admin switch on the technical view', async () => {
    rights.role = 'admin'
    mount()
    await screen.findByText('Grace Phiri')
    expect(screen.queryByText('Technical details')).toBeNull()
    fireEvent.click(screen.getByLabelText('Technical view'))
    expect(screen.getAllByText('Technical details').length).toBeGreaterThan(0)
    expect(screen.getByText('Before and after')).toBeTruthy()
  })
})
