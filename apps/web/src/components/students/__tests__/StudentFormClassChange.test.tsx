/**
 * StudentFormClassChange.test.tsx
 * Student 360 SIS-2.10 (manifest row 6A-1): editing a student changes the class but never the status, can say why the
 * class changed, and warns (without blocking) when the new class has different fees.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const updateStudent = vi.fn()
const warning = vi.hoisted(() => vi.fn())

const existing = {
  id: 's1', registrationNo: 'SMS-2026-0001', firstName: 'Ada', lastName: 'Phiri', dateOfBirth: '2010-02-03T00:00:00.000Z',
  sex: 'FEMALE', nationality: 'Malawian', district: 'Lilongwe', guardianName: 'Grace Phiri', guardianPhone: '0991234567',
  guardianRelation: 'Mother', status: 'GRADUATED', classId: 'c1', email: 'ada@example.com',
}

vi.mock('@/hooks/useStudents', () => ({
  useStudent:       () => ({ data: existing }),
  useCreateStudent: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateStudent: () => ({ mutate: updateStudent, isPending: false }),
}))
vi.mock('@/hooks/useClasses', () => ({
  useClasses: () => ({
    data: [
      { id: 'c1', name: 'Form 3 A', academicYear: '2026/2027' },
      { id: 'c2', name: 'Form 3 B', academicYear: '2026/2027' },
    ],
    isLoading: false,
  }),
}))
vi.mock('@/hooks/useSettings', () => ({ useEffectiveAcademicPeriod: () => ({ academicYear: '2026/2027' }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }) }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobileSync: () => false }))
vi.mock('@/components/students/StudentFeeStructure', () => ({ StudentFeeStructure: () => null }))
vi.mock('sonner', () => ({ toast: { warning, error: vi.fn(), success: vi.fn() } }))

import { StudentForm } from '../StudentForm'

describe('Edit student: class change', () => {
  it('has no status select, sends the reason and no status, and warns about different fees', async () => {
    updateStudent.mockImplementation((_input, options: { onSuccess: (r: { feeStructureDiffers: boolean }) => void }) =>
      options.onSuccess({ feeStructureDiffers: true }),
    )
    render(<StudentForm studentId="s1" onClose={vi.fn()} />)
    expect(screen.queryByText('Academic status')).toBeNull()
    expect(screen.queryByText('Reason for the class change (optional)')).toBeNull()

    const classSelect = screen.getByRole('option', { name: 'Form 3 B' }).closest('select') as HTMLSelectElement
    await waitFor(() => expect(classSelect.value).toBe('c1'))
    // The login email is prefilled; without it the form could not be saved at all.
    expect(screen.getByDisplayValue('ada@example.com')).toBeTruthy()
    fireEvent.change(classSelect, { target: { value: 'c2' } })
    fireEvent.change(await screen.findByLabelText('Reason for the class change (optional)'), {
      target: { value: 'Timetable clash' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(updateStudent).toHaveBeenCalled())
    const [input] = updateStudent.mock.calls[0] as [Record<string, unknown>]
    expect(input).toMatchObject({ id: 's1', classId: 'c2', classChangeReason: 'Timetable clash' })
    expect(input).not.toHaveProperty('status')
    await waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringContaining('different fee structures')))
  })
})
