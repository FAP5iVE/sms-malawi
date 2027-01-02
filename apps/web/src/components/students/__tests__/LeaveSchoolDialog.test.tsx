/**
 * LeaveSchoolDialog.test.tsx
 * Student 360 SIS-4.2 (Part 5 §4.3): the dialog used by the list's "Archive" and the profile's "Leave school".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { ClearanceSnapshot } from '@shared/types/clearance'

const mutateAsync = vi.fn()
const refetch = vi.fn()
const toasts = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }))
let role = 'high_rank'
let queries: Record<string, { data?: ClearanceSnapshot; isLoading?: boolean; isError?: boolean }> = {}

vi.mock('sonner', () => ({ toast: toasts }))
vi.mock('@/hooks/useStudents', () => ({
  useArchiveStudent: () => ({ mutateAsync }),
  useExitClearances: (ids: string[]) => ids.map((id) => ({ isLoading: false, isError: false, refetch, ...queries[id] })),
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: () => true }),
  useFinanceAccess: () => ({ offers: (_gate: string, before: boolean) => before }),
}))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: { role: string }) => unknown) => select({ role }) }))

import { LeaveSchoolDialog } from '../LeaveSchoolDialog'

const clear: ClearanceSnapshot = {
  asOf: '2026-12-27T08:00:00.000Z', academicYear: '2026/2027', term: 1, holds: [], clear: true,
  fees: { outstanding: '0.00', openInvoices: 0, unappliedCredit: '0.00' },
  schol: { activeScholarships: 0, sponsorBalances: '0.00' },
  library: { activeLoans: [], unpaidFines: 0, unpaidFineAmount: '0.00' },
}
const owing: ClearanceSnapshot = {
  ...clear,
  clear: false,
  holds: ['fees', 'library loan'],
  fees: { outstanding: '45000.00', openInvoices: 1, unappliedCredit: '0.00' },
  library: { activeLoans: [{ bookTitle: 'Chemistry 3', dueDate: '2026-11-02', overdue: true }], unpaidFines: 0, unpaidFineAmount: '0.00' },
}

const ada = { id: 's1', name: 'Ada Phiri' }
const ben = { id: 's2', name: 'Ben Banda' }

const chooseReason = (reason = 'TRANSFERRED_OUT') =>
  fireEvent.change(screen.getByLabelText('Reason for leaving'), { target: { value: reason } })
const press = (name = 'Archive') => fireEvent.click(screen.getByRole('button', { name }))

describe('LeaveSchoolDialog', () => {
  beforeEach(() => {
    mutateAsync.mockReset().mockResolvedValue({ ok: true, archived: 's1' })
    refetch.mockReset()
    toasts.success.mockReset()
    toasts.warning.mockReset()
    role = 'high_rank'
    queries = { s1: { data: clear }, s2: { data: clear } }
  })

  it('records a clear student without asking for a confirmation', async () => {
    const onClose = vi.fn()
    render(<LeaveSchoolDialog students={[ada]} onClose={onClose} />)
    expect(screen.getByText('Nothing outstanding.')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    press()
    expect(screen.getByRole('alert').textContent).toBe('Choose the reason for leaving.')
    chooseReason()
    press()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mutateAsync.mock.calls[0]?.[0]).toMatchObject({ id: 's1', exitReason: 'TRANSFERRED_OUT' })
    expect(mutateAsync.mock.calls[0]?.[0]).not.toHaveProperty('clearanceAck')
    expect(toasts.success).toHaveBeenCalledWith('Student archived.')
  })

  it('lists what is outstanding, with links, and needs it confirmed', async () => {
    queries = { s1: { data: owing } }
    render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    expect(screen.getByText(/in unpaid fees \(1 invoice\)/)).toBeTruthy()
    expect(screen.getByText(/“Chemistry 3” not returned, due 2 Nov 2026 \(overdue\)/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /view invoices/i }).getAttribute('href')).toBe('/finances?tab=invoices')
    expect(screen.getByRole('link', { name: /view library loans/i }).getAttribute('href')).toBe('/library?tab=borrowings')
    chooseReason()
    press()
    expect(screen.getByText('Confirm that you have seen the outstanding items.')).toBeTruthy()
    expect(mutateAsync).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox'))
    press()
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ clearanceAck: true })))
  })

  it('links unused credit and scholarships for an admin, and not for someone without those tabs', () => {
    queries = {
      s1: { data: { ...owing, fees: { ...owing.fees, unappliedCredit: '500.00' }, schol: { activeScholarships: 1, sponsorBalances: '0.00' } } },
    }
    role = 'admin'
    const { unmount } = render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    expect(screen.getByRole('link', { name: /view scholarships/i }).getAttribute('href')).toBe('/finances?tab=scholarships')
    expect(screen.getByRole('link', { name: /view credit/i }).getAttribute('href')).toBe('/finances?tab=credits')
    unmount()
    role = 'lower_rank'
    render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    expect(screen.queryByRole('link', { name: /view scholarships|view credit/i })).toBeNull()
  })

  it('records a death without a confirmation, even when the check could not be read', async () => {
    queries = { s1: { isError: true } }
    render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    chooseReason()
    press()
    expect(mutateAsync).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
    chooseReason('DECEASED')
    press()
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ exitReason: 'DECEASED' })))
  })

  it('in bulk, reports a refused student by name and keeps only that one', async () => {
    queries = { s1: { data: clear }, s2: { data: owing } }
    mutateAsync.mockImplementation(async ({ id }: { id: string }) => {
      if (id === 's2') throw new Error('This student now has outstanding items.')
      return { ok: true, archived: id }
    })
    const onClose = vi.fn()
    render(<LeaveSchoolDialog students={[ada, ben]} onClose={onClose} />)
    expect(screen.getByText('1 of 2 students have outstanding items')).toBeTruthy()
    chooseReason()
    fireEvent.click(screen.getByRole('checkbox'))
    press()
    await waitFor(() => expect(screen.getByText(/Ben Banda: This student now has outstanding items\./)).toBeTruthy())
    expect(toasts.success).toHaveBeenCalledWith('Student archived.')
    expect(onClose).not.toHaveBeenCalled()
    expect(refetch).toHaveBeenCalled()
    mutateAsync.mockClear().mockResolvedValue({ ok: true, archived: 's2' })
    fireEvent.click(screen.getByRole('checkbox'))
    press()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mutateAsync.mock.calls.map((c) => c[0].id)).toEqual(['s2'])
  })

  it('sends a lower_rank request for approval', async () => {
    role = 'lower_rank'
    mutateAsync.mockResolvedValue({ message: 'Submitted.', pendingActionId: 'p1' })
    render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    chooseReason()
    press('Request approval')
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Exit request submitted for approval.'))
  })

  it('warns when the login could not be switched off', async () => {
    mutateAsync.mockResolvedValue({ ok: true, archived: 's1', loginSyncFailed: true })
    render(<LeaveSchoolDialog students={[ada]} onClose={vi.fn()} />)
    chooseReason()
    press()
    await waitFor(() => expect(toasts.warning).toHaveBeenCalledWith(expect.stringContaining('could not be switched off')))
  })
})
