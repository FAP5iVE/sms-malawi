/**
 * DebtsLoansTab.test.tsx — what an owed expense offers: a payment voucher while finance.v2.expenses is on (the server
 * refuses "Mark as paid" then), "Mark as paid" before that, and the amount still owed rather than the face value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const h = vi.hoisted(() => ({ expensesV2: true, markPaid: vi.fn(), debts: [] as Array<Record<string, unknown>> }))

vi.mock('@/hooks/useFinances', () => ({
  useDebts: () => ({ data: { vendorDebts: h.debts, totalVendorDebt: 600, staffLoans: [], totalStaffLoanBalance: 0 }, isLoading: false, isError: false }),
  useMarkExpensePaid: () => ({ mutate: h.markPaid, isPending: false, isError: false }),
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true }),
  useFinanceAccess: () => ({ expensesV2: h.expensesV2, offers: (_gate: string, before: boolean) => before }),
}))
vi.mock('@/hooks/usePayrollPayments', () => ({ useLoanMoneyMode: () => ({ data: { moneyRecords: false } }) }))
vi.mock('@/components/hr/LoanMoneyActions', () => ({ LoanMoneyActions: () => null }))
vi.mock('@/components/finances/ExpensePaymentDialog', () => ({
  outstandingOf: (e: { amount: number; paidTotal?: number; heldTotal?: number }) => e.amount - (e.paidTotal ?? 0) - (e.heldTotal ?? 0),
  ExpensePaymentDialog: ({ expense }: { expense: { description: string } }) => <div role="dialog">Pay {expense.description}</div>,
}))

import { DebtsLoansTab } from '../DebtsLoansTab'

const debt = (over: Record<string, unknown> = {}) => ({
  id: 'e1', description: 'Chalk', category: 'MISCELLANEOUS', amount: 1000, paidTotal: 400, heldTotal: 0, incurredAt: '2026-12-01', ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  h.expensesV2 = true
  h.debts = [debt()]
})

describe('vendor debts', () => {
  it('with payment vouchers on, opens the payment dialog and offers no "Mark as paid"', () => {
    render(<DebtsLoansTab />)
    expect(screen.queryByRole('button', { name: /mark as paid/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Record payment for Chalk' }))
    expect(screen.getByRole('dialog').textContent).toBe('Pay Chalk')
    expect(screen.getByText(/part paid/)).toBeTruthy()
  })

  it('offers nothing to pay while a waiting voucher covers the rest', () => {
    h.debts = [debt({ heldTotal: 600 })]
    render(<DebtsLoansTab />)
    expect(screen.queryByRole('button', { name: /record payment/i })).toBeNull()
    expect(screen.getByText(/waiting for a payment approval/)).toBeTruthy()
  })

  it('without payment vouchers, marks the expense as paid', () => {
    h.expensesV2 = false
    h.debts = [debt({ paidTotal: 0 })]
    render(<DebtsLoansTab />)
    fireEvent.click(screen.getByRole('button', { name: /mark as paid/i }))
    expect(h.markPaid).toHaveBeenCalledWith('e1')
  })
})
