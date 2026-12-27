/**
 * StudentFormDuplicate.test.tsx
 * Student 360 SIS-3 (parity rows 6A-16, 6B-14): adding a student who may already be on file shows the match and
 * sends the confirmation only once a reason and the typed words are given.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api-client'

const createStudent = vi.fn()

vi.mock('@/hooks/useStudents', () => ({
  useStudent:       () => ({ data: undefined }),
  useCreateStudent: () => ({ mutate: createStudent, isPending: false }),
  useUpdateStudent: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/hooks/useClasses', () => ({ useClasses: () => ({ data: [], isLoading: false }) }))
vi.mock('@/hooks/useSettings', () => ({ useEffectiveAcademicPeriod: () => ({ academicYear: '2026/2027' }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }) }))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobileSync: () => false }))
vi.mock('@/components/students/StudentFeeStructure', () => ({ StudentFeeStructure: () => null }))

import { StudentForm } from '../StudentForm'

const match = (over: Record<string, unknown> = {}) => ({
  studentId: 's9', registrationNo: 'SMS-2024-0009', firstName: 'Ada', lastName: 'Phiri', dateOfBirth: '2012-02-02',
  status: 'ACTIVE', matchedOn: ['NAME_AND_BIRTH_DATE'], nrbDiffers: false, exitDate: null, exitReason: null,
  hasOutstandingFees: false, outstandingBalance: null, ...over,
})

const refuse = (duplicate: ReturnType<typeof match>) => {
  createStudent.mockImplementation((_input, options: { onError: (e: Error) => void }) =>
    options.onError(new ApiError('A student with this name is already on file.', 409, { duplicates: [duplicate] })),
  )
}

function fill() {
  const values: Record<string, string> = {
    firstName: 'Ada', lastName: 'Phiri', dateOfBirth: '2012-02-02', sex: 'FEMALE', district: 'Lilongwe',
    email: 'ada@example.org', guardianName: 'Grace Phiri', guardianPhone: '0991234567', guardianRelation: 'Mother',
  }
  for (const [name, value] of Object.entries(values)) {
    const field = document.querySelector(`[name="${name}"]`)
    if (field) fireEvent.change(field, { target: { value } })
  }
}

const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add Student' }))
const sent = (call: number) => (createStudent.mock.calls[call] as [Record<string, unknown>])[0]

describe('Add student: already on file', () => {
  beforeEach(() => { createStudent.mockReset() })

  it('shows the record, then sends the confirmation with the second attempt', async () => {
    refuse(match())
    render(<StudentForm onClose={vi.fn()} />)
    fill()
    add()
    expect(await screen.findByText('This person may already be on file')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Open record/ }).getAttribute('href')).toBe('/students/s9')
    expect(sent(0)).not.toHaveProperty('confirmNotDuplicate')

    fireEvent.change(screen.getByLabelText('Why is this a different person?'), { target: { value: 'A cousin' } })
    fireEvent.change(screen.getByLabelText('Type CREATE NEW to confirm'), { target: { value: 'create' } })
    add()
    expect(await screen.findByText(/give a reason of at least 5 characters/)).toBeTruthy()
    expect(createStudent).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByLabelText('Type CREATE NEW to confirm'), { target: { value: 'CREATE NEW' } })
    add()
    await waitFor(() => expect(createStudent).toHaveBeenCalledTimes(2))
    expect(sent(1)).toMatchObject({
      confirmNotDuplicate: true, duplicateReason: 'A cousin',
      duplicateConfirmation: 'CREATE NEW', confirmedDuplicateIds: ['s9'],
    })
  })

  it('offers no new record over an NRB match', async () => {
    refuse(match({ status: 'ARCHIVED', matchedOn: ['NRB'] }))
    render(<StudentForm onClose={vi.fn()} />)
    fill()
    add()
    expect(await screen.findByText(/Change status, then Reactivate/)).toBeTruthy()
    expect(screen.queryByLabelText('Type CREATE NEW to confirm')).toBeNull()
  })
})
