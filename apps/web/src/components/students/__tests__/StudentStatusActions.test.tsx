/**
 * StudentStatusActions.test.tsx
 * Student 360 SIS-2.10 and SIS-4.2 (manifest rows 6A-2, 6A-3): the profile's "Change status" menu, its dialogs and
 * the "Leave school" button. The Leave school dialog itself is tested in LeaveSchoolDialog.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mutateAsync = vi.fn()
let role = 'high_rank'
let mayEdit = true
let clearance: unknown

vi.mock('@/hooks/useStudents', () => ({
  useChangeStudentStatus: () => ({ mutateAsync, isPending: false }),
  useExitClearances: (ids: string[]) => ids.map(() => ({ data: clearance })),
}))
vi.mock('@/components/students/LeaveSchoolDialog', () => ({
  LeaveSchoolDialog: ({ students }: { students: { id: string; name: string }[] }) => (
    <div data-testid="leave-dialog">{students.map((s) => `${s.id}:${s.name}`).join()}</div>
  ),
}))
vi.mock('@/hooks/useClasses', () => ({
  useClasses: () => ({ data: [{ id: 'c2', name: 'Form 3 B', academicYear: '2026/2027' }] }),
}))
vi.mock('@/hooks/useSettings', () => ({ useEffectiveAcademicPeriod: () => ({ academicYear: '2026/2027' }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => mayEdit }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: { role: string }) => unknown) => select({ role }) }))

import { StudentStatusActions } from '../StudentStatusActions'
import { ApiError } from '@/lib/api-client'

const student = {
  id: 's1', firstName: 'Ada', lastName: 'Phiri', status: 'ACTIVE', classId: 'c1',
  className: 'Form 3 A', classForm: 3, exitReason: null, exitDate: null,
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: /change status/i }), { key: 'Enter' })
}

async function choose(item: string) {
  openMenu()
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
}

describe('Change status', () => {
  beforeEach(() => {
    mutateAsync.mockReset().mockResolvedValue({ id: 's1' })
    role = 'high_rank'
    mayEdit = true
    clearance = undefined
  })

  it.each([
    ['ACTIVE', ['Graduate']],
    ['AWAITING_MANEB_RESULTS', ['Graduate', 'Correct status']],
    ['GRADUATED', ['Correct status']],
    ['ARCHIVED', ['Reactivate']],
  ])('offers only what a %s student may become', async (status, expected) => {
    render(<StudentStatusActions student={{ ...student, status }} />)
    openMenu()
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(expected)
  })

  it('asks for a reason before graduating a student who is not in Form 4, then sends it', async () => {
    render(<StudentStatusActions student={student} />)
    await choose('Graduate')
    fireEvent.click(screen.getByRole('button', { name: 'Graduate' }))
    expect(screen.getByRole('alert').textContent).toContain('not in Form 4')
    expect(mutateAsync).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Left after MSCE elsewhere' } })
    fireEvent.click(screen.getByRole('button', { name: 'Graduate' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ status: 'GRADUATED', reason: 'Left after MSCE elsewhere' }))
  })

  it('reactivates an archived student into a chosen class', async () => {
    render(<StudentStatusActions student={{ ...student, status: 'ARCHIVED', exitReason: 'TRANSFERRED_OUT', exitDate: '2026-03-02' }} />)
    await choose('Reactivate')
    expect(screen.getByText(/2 Mar 2026/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'c2' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Came back' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ status: 'ACTIVE', reason: 'Came back', classId: 'c2' }))
  })

  it('shows why the server refused and which states are allowed', async () => {
    mutateAsync.mockRejectedValue(new ApiError('This student is already graduated.', 409, { allowed: ['ACTIVE'] }))
    render(<StudentStatusActions student={{ ...student, classForm: 4 }} />)
    await choose('Graduate')
    fireEvent.click(screen.getByRole('button', { name: 'Graduate' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This student is already graduated. Allowed now: Active.')
  })

  it('shows what was left open when reactivating', async () => {
    clearance = {
      clear: false,
      fees: { outstanding: '45000.00', openInvoices: 2, unappliedCredit: '0.00' },
      schol: { activeScholarships: 0, sponsorBalances: '0.00' },
      library: { activeLoans: [], unpaidFines: 0, unpaidFineAmount: '0.00' },
    }
    render(<StudentStatusActions student={{ ...student, status: 'ARCHIVED' }} />)
    await choose('Reactivate')
    expect(screen.getByText('Still outstanding')).toBeTruthy()
    expect(screen.getByText(/in unpaid fees \(2 invoices\)/)).toBeTruthy()
  })

  it.each([
    ['high_rank', 'Leave school'],
    ['admin', 'Leave school'],
    ['lower_rank', 'Request exit'],
  ])('gives %s a "%s" button that opens the dialog for this student', (who, label) => {
    role = who
    render(<StudentStatusActions student={student} />)
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(screen.getByTestId('leave-dialog').textContent).toBe('s1:Ada Phiri')
  })

  it('gives a lower_rank user no status menu', () => {
    role = 'lower_rank'
    render(<StudentStatusActions student={student} />)
    expect(screen.queryByRole('button', { name: /change status/i })).toBeNull()
  })

  it.each(['GRADUATED', 'ARCHIVED'])('does not offer leaving to a %s student', (status) => {
    render(<StudentStatusActions student={{ ...student, status }} />)
    expect(screen.queryByRole('button', { name: 'Leave school' })).toBeNull()
  })

  it('shows nothing to someone who may not edit or archive students', () => {
    mayEdit = false
    const { container } = render(<StudentStatusActions student={student} />)
    expect(container.textContent).toBe('')
  })
})
