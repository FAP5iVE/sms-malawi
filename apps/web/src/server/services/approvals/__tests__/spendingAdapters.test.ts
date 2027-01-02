// @vitest-environment node
/** Payment vouchers, budget lines and supplier invoices in the approvals inbox. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({ budget: { findUnique: vi.fn() }, supplierInvoice: { findUnique: vi.fn() } }))
const budgets = vi.hoisted(() => ({ approveBudget: vi.fn(), rejectBudget: vi.fn(), decideBudgetChange: vi.fn() }))
const invoices = vi.hoisted(() => ({ approveSupplierInvoice: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/server/services/budgetService', () => budgets)
vi.mock('@/server/services/expensePaymentService', () => ({ approveExpensePayment: vi.fn(), rejectExpensePayment: vi.fn() }))
vi.mock('@/server/services/supplierInvoiceService', () => invoices)

import { budgetAdapter, supplierInvoiceAdapter } from '../spendingAdapters'

const actor = { uid: 'hr', role: 'high_rank' as const }

beforeEach(() => vi.clearAllMocks())

describe('budget decisions', () => {
  it('approves a newly submitted line', async () => {
    db.budget.findUnique.mockResolvedValue({ pendingAllocated: null })
    await budgetAdapter.approve('b1', actor, {})
    expect(budgets.approveBudget).toHaveBeenCalledWith('b1', 'hr', 'high_rank')
    expect(budgets.decideBudgetChange).not.toHaveBeenCalled()
  })

  it('decides the waiting change on an approved line', async () => {
    db.budget.findUnique.mockResolvedValue({ pendingAllocated: 500 })
    await budgetAdapter.reject!('b1', actor, { notes: 'Too much' })
    expect(budgets.decideBudgetChange).toHaveBeenCalledWith('b1', 'REJECT', 'hr', 'high_rank', 'Too much')
    expect(budgets.rejectBudget).not.toHaveBeenCalled()
  })
})

describe('supplier invoices', () => {
  it('passes the reviewer note as the reason for accepting a mismatch', async () => {
    await supplierInvoiceAdapter.approve('i1', actor, { notes: 'Price agreed by phone' })
    expect(invoices.approveSupplierInvoice).toHaveBeenCalledWith('i1', 'Price agreed by phone', 'hr', 'high_rank')
  })

  it('has nothing to show for an invoice not yet matched', async () => {
    db.supplierInvoice.findUnique.mockResolvedValue({ status: 'RECEIVED' })
    expect(await supplierInvoiceAdapter.get('i1')).toBeNull()
  })
})
