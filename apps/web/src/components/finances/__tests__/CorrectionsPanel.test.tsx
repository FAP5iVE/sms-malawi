/**
 * CorrectionsPanel.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-07: who is offered what on a reversal or manual journal.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { CorrectionView } from '@shared/types/finance-control'

const h = vi.hoisted(() => ({
  items: [] as unknown[],
  auth: { role: 'high_rank', user: { uid: 'boss' } } as { role: string; user: { uid: string } },
  approve: vi.fn(), cancel: vi.fn(), journal: vi.fn(),
  idle: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/hooks/useCorrections', () => ({
  useCorrections: () => ({ data: h.items, isLoading: false, error: null }),
  useJournalAccounts: () => ({ data: [{ code: '1010', name: 'Bank', type: 'ASSET' }, { code: '4900', name: 'Other income', type: 'REVENUE' }], error: null }),
  useRequestManualJournal: () => ({ mutate: h.journal, isPending: false }),
  useApproveCorrection: () => ({ mutate: h.approve, isPending: false }),
  useCancelCorrection: () => ({ mutate: h.cancel, isPending: false }),
  useRejectCorrection: h.idle, useRequestReversal: h.idle,
}))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ offers: (_gate: string, before: boolean) => before }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: () => h.auth }))

import { CorrectionsPanel } from '../CorrectionsPanel'

const request = (over: Partial<CorrectionView> = {}): CorrectionView => ({
  id: 'c1', kind: 'EXPENSE_REVERSAL', status: 'REQUESTED', title: 'Chalk', amount: 1000, reason: 'Entered twice',
  requestedByUid: 'cashier', requestedByName: 'Grace Banda', requestedAt: '2026-12-30T08:00:00.000Z', decidedByName: null,
  decidedAt: null, decisionNotes: null, entryDate: null, lines: [], canRequestReversal: false, ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  h.auth = { role: 'high_rank', user: { uid: 'boss' } }
  h.items = [request()]
})

describe('corrections', () => {
  it('offers High Rank the decision on someone else’s request', () => {
    render(<CorrectionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve Chalk' }))
    expect(h.approve.mock.calls[0]![0]).toEqual({ id: 'c1' })
    expect(screen.queryByRole('button', { name: 'New manual journal' })).toBeNull()
  })

  it('lets the person who asked withdraw, not approve', () => {
    h.items = [request({ requestedByUid: 'boss' })]
    render(<CorrectionsPanel />)
    expect(screen.queryByRole('button', { name: 'Approve Chalk' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw Chalk' }))
    expect(h.cancel).toHaveBeenCalledWith('c1')
  })

  it('lets Finance send a manual journal only once it balances', () => {
    h.auth = { role: 'finance', user: { uid: 'cashier' } }
    h.items = []
    render(<CorrectionsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'New manual journal' }))
    const send = screen.getByRole('button', { name: 'Send for approval' }) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Donation received' } })
    fireEvent.change(screen.getByLabelText('Why it is needed'), { target: { value: 'Gift from parents' } })
    fireEvent.change(screen.getByLabelText('Account, line 1'), { target: { value: '1010' } })
    fireEvent.change(screen.getByLabelText('Debit, line 1'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Account, line 2'), { target: { value: '4900' } })
    expect(send.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Credit, line 2'), { target: { value: '100' } })
    expect(send.disabled).toBe(false)
    fireEvent.click(send)
    expect(h.journal.mock.calls[0]![0]).toMatchObject({ lines: [{ accountCode: '1010', debit: 100, credit: 0 }, { accountCode: '4900', debit: 0, credit: 100 }] })
  })
})
