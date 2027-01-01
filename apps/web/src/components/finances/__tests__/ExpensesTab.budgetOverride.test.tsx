/**
 * ExpensesTab.budgetOverride.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-08: when an approval is refused because no budget covers the
 * expense, High Rank is asked for a reason and the approval is sent again with it. Nobody else is offered that.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { ApiError } from '@/lib/api-client'

const h = vi.hoisted(() => ({
  approve: vi.fn(),
  auth: { role: 'high_rank', superUser: false } as { role: string; superUser: boolean },
  permissionsV2: false,
  idle: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/hooks/useFinances', () => ({
  useExpenses: () => ({
    isLoading: false,
    data: [{
      id: 'e1', category: 'UTILITIES', description: 'Water', amount: 250, incurredAt: '2026-11-01',
      status: 'PENDING', receiptKey: null,
    }],
  }),
  useCreateExpense: h.idle, useUploadExpenseReceipt: h.idle, useViewExpenseReceipt: h.idle, useRejectExpense: h.idle,
  useApproveExpense: () => ({ mutate: h.approve, isPending: false }),
  useBudgetVsActual: () => ({ data: [] }),
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true }),
  useFinanceAccess: () => ({
    permissionsV2: h.permissionsV2,
    offers: (_gate: string, before: boolean) => before,
  }),
}))
vi.mock('@/store/authStore', () => ({ useAuthStore: () => h.auth }))
vi.mock('@/hooks/useCorrections', () => ({ useRequestReversal: h.idle }))

import { ExpensesTab } from '../ExpensesTab'

type Options = { onError?: (error: unknown) => void; onSuccess?: () => void }
const refusal = (code: string) => new ApiError('There is no budget for utilities.', 422, { code })
const approveAndRefuse = (code: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Approve expense Water as paid' }))
  act(() => (h.approve.mock.calls[0]![1] as Options).onError!(refusal(code)))
}
const dialog = () => screen.queryByText('Approve without a budget?')

beforeEach(() => {
  vi.clearAllMocks()
  h.auth = { role: 'high_rank', superUser: false }
  h.permissionsV2 = false
})

describe('approving an expense that no budget covers', () => {
  it('asks High Rank for a reason and sends the approval again with it', () => {
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('NO_BUDGET')
    expect(dialog()).not.toBeNull()
    const submit = screen.getByRole('button', { name: 'Approve without budget' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  Burst pipe  ' } })
    fireEvent.click(submit)
    expect(h.approve.mock.calls[1]![0]).toEqual({ expenseId: 'e1', paidImmediately: true, budgetOverrideReason: 'Burst pipe' })
    act(() => (h.approve.mock.calls[1]![1] as Options).onSuccess!())
    expect(dialog()).toBeNull()
  })

  it.each([['admin', false], ['finance', false]])('does not offer it to %s', (role, superUser) => {
    h.auth = { role, superUser }
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('NO_BUDGET')
    expect(dialog()).toBeNull()
  })

  it('offers it to the super user', () => {
    h.auth = { role: 'admin', superUser: true }
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('NO_BUDGET')
    expect(dialog()).not.toBeNull()
  })

  it('under finance.v2.permissions, does not offer it to a super user whose own role is not High Rank', () => {
    h.permissionsV2 = true
    h.auth = { role: 'admin', superUser: true }
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('NO_BUDGET')
    expect(dialog()).toBeNull()
  })

  it('also offers it when the budget line is too low, with its own wording [P4-01]', () => {
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('INSUFFICIENT_BUDGET')
    expect(screen.queryByText('Approve over budget?')).not.toBeNull()
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Urgent' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve over budget' }))
    expect(h.approve.mock.calls[1]![0]).toEqual({ expenseId: 'e1', paidImmediately: true, budgetOverrideReason: 'Urgent' })
  })

  it('offers it for no other refusal', () => {
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    approveAndRefuse('AMBIGUOUS_BUDGET')
    expect(dialog()).toBeNull()
  })
})

describe('approving an expense that several budget lines cover', () => {
  it('asks which line pays and sends the approval again with that choice', () => {
    render(<ExpensesTab academicYear="2026/2027" term={1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve expense Water as paid' }))
    const error = new ApiError('2 budget lines cover it.', 422, {
      code: 'AMBIGUOUS_BUDGET',
      details: { budgets: [{ id: 'b1', department: 'Admin', term: 1 }, { id: 'b2', department: 'Boarding', term: null }] },
    })
    act(() => (h.approve.mock.calls[0]![1] as Options).onError!(error))
    fireEvent.click(screen.getByRole('button', { name: 'Charge all to Admin (Term 1)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(h.approve.mock.calls[1]![0]).toEqual({
      expenseId: 'e1', paidImmediately: true, allocations: [{ budgetId: 'b1', amount: 250 }],
    })
  })
})
