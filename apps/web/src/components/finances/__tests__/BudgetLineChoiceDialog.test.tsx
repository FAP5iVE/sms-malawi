/** The approver names the budget line, or splits the expense; nothing is sent until the whole amount is assigned. */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { BudgetLineChoiceDialog } from '../BudgetLineChoiceDialog'

const lines = [
  { id: 'b1', department: 'Admin', term: 1 },
  { id: 'b2', department: 'Boarding', term: null },
]
const approveButton = () => screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement

describe('BudgetLineChoiceDialog', () => {
  it('gives everything to one line', () => {
    const choose = vi.fn()
    render(<BudgetLineChoiceDialog amount={250} lines={lines} busy={false} onChoose={choose} onClose={vi.fn()} />)
    expect(approveButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Charge all to Boarding (Full year)' }))
    fireEvent.click(approveButton())
    expect(choose).toHaveBeenCalledWith([{ budgetId: 'b2', amount: 250 }])
  })

  it('splits the amount, and waits until the parts add up', () => {
    const choose = vi.fn()
    render(<BudgetLineChoiceDialog amount={0.3} lines={lines} busy={false} onChoose={choose} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Amount from Admin (Term 1)'), { target: { value: '0.1' } })
    expect(approveButton().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Amount from Boarding (Full year)'), { target: { value: '0.2' } })
    fireEvent.click(approveButton())
    expect(choose).toHaveBeenCalledWith([{ budgetId: 'b1', amount: 0.1 }, { budgetId: 'b2', amount: 0.2 }])
  })
})
