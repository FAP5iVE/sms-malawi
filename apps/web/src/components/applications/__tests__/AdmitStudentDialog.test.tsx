/**
 * AdmitStudentDialog.test.tsx
 * Admitting asks for the stream: lists only live classes of the applied form, pre-selects the
 * one with the fewest students, and sends the chosen class id.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const classes = vi.fn()
vi.mock('@/hooks/useClasses', () => ({ useClasses: () => classes() }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2026/2027' }) }))
const check = vi.fn()
vi.mock('@/hooks/useApplications', () => ({ useApplicationDuplicateCheck: () => check() }))
const found = (...duplicates: unknown[]) => ({ isLoading: false, isError: false, data: { duplicates }, refetch: vi.fn() })

import { AdmitStudentDialog } from '../AdmitStudentDialog'

const app = { id: 'a1', firstName: 'Tadala', lastName: 'Banda', applyingForForm: 1 } as never
const cls = (id: string, name: string, form: number, n: number, status = 'ACTIVE', year = '2026/2027') =>
  ({ id, name, form, status, academicYear: year, _count: { students: n } })

describe('AdmitStudentDialog', () => {
  beforeEach(() => {
    classes.mockReset()
    check.mockReset()
    check.mockReturnValue(found())
  })

  it('lists only live classes of the form, preselects the fewest, and sends the pick', () => {
    classes.mockReturnValue({ isLoading: false, data: [
      cls('c1', 'Form 1 A', 1, 40), cls('c2', 'Form 1 B', 1, 31), cls('c3', 'Form 1 C', 1, 10, 'ARCHIVED'),
      cls('c4', 'Form 2 A', 2, 5), cls('c5', 'Form 1 D', 1, 3, 'ACTIVE', '2025/2026'),
    ] })
    const onConfirm = vi.fn()
    render(<AdmitStudentDialog application={app} busy={false} error={null} onClose={() => {}} onConfirm={onConfirm} />)
    expect(screen.queryByText('Form 1 C')).toBeNull()
    expect(screen.queryByText('Form 2 A')).toBeNull()
    expect(screen.queryByText('Form 1 D')).toBeNull()
    expect(screen.getByText('40 students')).toBeTruthy()
    expect(screen.getByText('Fewest students')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Admit student' }))
    expect(onConfirm).toHaveBeenCalledWith('c2', 'NEW_INTAKE')
    fireEvent.click(screen.getByLabelText(/Form 1 A/))
    fireEvent.click(screen.getByRole('button', { name: 'Admit student' }))
    expect(onConfirm).toHaveBeenLastCalledWith('c1', 'NEW_INTAKE')
  })

  it('one class: no choice; none: admit without a class', () => {
    classes.mockReturnValue({ isLoading: false, data: [cls('c1', 'Form 1', 1, 12)] })
    const onConfirm = vi.fn()
    const { unmount } = render(<AdmitStudentDialog application={app} busy={false} error={null} onClose={() => {}} onConfirm={onConfirm} />)
    expect(screen.getByText(/the only Form 1 class/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Admit student' }))
    expect(onConfirm).toHaveBeenCalledWith('c1', 'NEW_INTAKE')
    unmount()
    classes.mockReturnValue({ isLoading: false, data: [] })
    const none = vi.fn()
    render(<AdmitStudentDialog application={app} busy={false} error={null} onClose={() => {}} onConfirm={none} />)
    expect(screen.getByText(/has no classes/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Admit student' }))
    expect(none).toHaveBeenCalledWith(undefined, 'NEW_INTAKE')
  })

  // Student 360 SIS-1.8 (parity row 6A-15).
  it('offers the classes of the year applied for, and shows why admission was refused', () => {
    classes.mockReturnValue({ isLoading: false, data: [
      cls('c1', 'Form 1 A', 1, 40), cls('c6', 'Form 1 N', 1, 0, 'ACTIVE', '2027/2028'),
    ] })
    const refusal = 'This NRB number already belongs to SMS-2025-0007 Tadala Banda. Check that student record before admitting this applicant.'
    render(
      <AdmitStudentDialog application={{ ...(app as object), academicYear: '2027/2028' } as never}
        busy={false} error={refusal} onClose={() => {}} onConfirm={() => {}} />,
    )
    expect(screen.getByText(/the only Form 1 class/)).toBeTruthy()
    expect(screen.getByText('Form 1 N')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(refusal)
  })

  // Student 360 SIS-3 (parity rows 6A-15, 6B-14).
  const match = (over: Record<string, unknown> = {}) => ({
    studentId: 's1', registrationNo: 'SMS-2024-0001', firstName: 'Tadala', lastName: 'Banda',
    dateOfBirth: '2012-02-02', status: 'ARCHIVED', matchedOn: ['NAME_AND_BIRTH_DATE'], nrbDiffers: false,
    exitDate: '2025-06-01', exitReason: 'TRANSFERRED_OUT', hasOutstandingFees: false, outstandingBalance: null,
    ...over,
  })
  const type = (label: RegExp | string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const submit = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

  function open(onConfirm = vi.fn()) {
    classes.mockReturnValue({ isLoading: false, data: [cls('c1', 'Form 1', 1, 12)] })
    render(<AdmitStudentDialog application={app} busy={false} error={null} onClose={() => {}} onConfirm={onConfirm} />)
    return onConfirm
  }

  it('asks what to do about a match, and reactivates as a returnee once fees are acknowledged', () => {
    check.mockReturnValue(found(match({ hasOutstandingFees: true, outstandingBalance: '2500.00' })))
    const onConfirm = open()
    expect(screen.getByText(/Unpaid fees:/)).toBeTruthy()
    expect(submit('Admit student').disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Reactivate SMS-2024-0001'))
    type('Reason for bringing them back', 'Back from another school')
    expect(submit('Reactivate and admit').disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(submit('Reactivate and admit'))
    expect(onConfirm).toHaveBeenCalledWith('c1', 'RETURNEE', {
      action: 'REACTIVATE', studentId: 's1', reason: 'Back from another school', acknowledgeOutstanding: true,
    })
  })

  it('a new record needs a reason and the typed words', () => {
    check.mockReturnValue(found(match({ status: 'ACTIVE', exitDate: null, exitReason: null })))
    const onConfirm = open()
    expect(screen.queryByLabelText('Reactivate SMS-2024-0001')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Create a new record/))
    type('Why is this a different person?', 'A cousin')
    type('Type CREATE NEW to confirm', 'create')
    expect(submit('Admit student').disabled).toBe(true)
    type('Type CREATE NEW to confirm', 'CREATE NEW')
    fireEvent.click(submit('Admit student'))
    expect(onConfirm).toHaveBeenCalledWith('c1', 'NEW_INTAKE', {
      action: 'CREATE_NEW', reason: 'A cousin', confirmation: 'CREATE NEW', confirmedDuplicateIds: ['s1'],
    })
  })

  it('an NRB number held by a current student leaves nothing to choose', () => {
    check.mockReturnValue(found(match({ status: 'ACTIVE', matchedOn: ['NRB'] })))
    open()
    expect(screen.getByRole('alert').textContent).toMatch(/already belongs/)
    expect(screen.queryByRole('radio')).toBeNull()
    expect(submit('Admit student').disabled).toBe(true)
  })

  it('cannot admit until the check has answered, and offers a retry when it fails', () => {
    const refetch = vi.fn()
    check.mockReturnValue({ isLoading: false, isError: true, data: undefined, refetch })
    open()
    expect(submit('Admit student').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })
})
