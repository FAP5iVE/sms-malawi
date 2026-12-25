/**
 * StudentStatusActions.test.tsx
 * Student 360 SIS-2.10 (manifest row 6A-2): the profile's "Change status" menu and its dialogs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const mutateAsync = vi.fn()
let role = 'high_rank'
let mayEdit = true

vi.mock('@/hooks/useStudents', () => ({ useChangeStudentStatus: () => ({ mutateAsync, isPending: false }) }))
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

  it('gives a lower_rank user only "Request exit", sent for approval', async () => {
    role = 'lower_rank'
    mutateAsync.mockResolvedValue({ message: 'Status change submitted for approval.', pendingActionId: 'p1' })
    render(<StudentStatusActions student={student} />)
    expect(screen.queryByRole('button', { name: /change status/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Request exit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Request approval' }))
    expect(screen.getByRole('alert').textContent).toBe('Choose the reason for leaving.')
    fireEvent.change(screen.getByLabelText('Reason for leaving'), { target: { value: 'TRANSFERRED_OUT' } })
    fireEvent.click(screen.getByRole('button', { name: 'Request approval' }))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ status: 'ARCHIVED', exitReason: 'TRANSFERRED_OUT' })),
    )
  })

  it('shows nothing to someone who may not edit students', () => {
    mayEdit = false
    const { container } = render(<StudentStatusActions student={student} />)
    expect(container.textContent).toBe('')
  })
})
