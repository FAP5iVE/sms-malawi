/**
 * DataChecksPage.test.tsx
 * Student 360 SIS-0.1 (manifest row 6A-23): the screen over the integrity report.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const report = vi.fn()
const reconcile = { mutate: vi.fn(), isPending: false, data: undefined as { opened: number } | undefined }
vi.mock('@/hooks/useStudents', () => ({
  useStudentIntegrityReport: () => report(),
  useReconcilePlacements:    () => reconcile,
}))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))

import DataChecksPage from '../page'

const data = {
  generatedAt: '2026-12-22T08:00:00.000Z',
  academicYear: '2026/2027',
  checks: [
    {
      code: 'IC-01', severity: 'high', description: 'Active students placed in an archived class',
      count: 22, samples: [{ entity: 'student', id: 's1', label: 'SMS-2026-0001 Ada Phiri' }],
    },
    {
      code: 'IC-07', severity: 'high', description: 'Admitted applications without exactly one student record',
      count: 1, samples: [{ entity: 'application', id: 'a1' }],
    },
    { code: 'IC-09', severity: 'medium', description: 'Students with the same name and date of birth', count: 0, samples: [] },
  ],
}

describe('Data checks page', () => {
  beforeEach(() => {
    report.mockReset()
    reconcile.mutate.mockReset()
    reconcile.data = undefined
  })

  it('opens the missing placements on request and says how many', () => {
    report.mockReturnValue({ data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() })
    const { rerender } = render(<DataChecksPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Fix missing placements' }))
    expect(reconcile.mutate).toHaveBeenCalled()
    reconcile.data = { opened: 3 }
    rerender(<DataChecksPage />)
    expect(screen.getByText('Opened 3 missing placements.')).toBeTruthy()
  })

  it('shows each check with its count and a status word', () => {
    report.mockReturnValue({ data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() })
    render(<DataChecksPage />)
    expect(screen.getByText('Active students placed in an archived class')).toBeTruthy()
    expect(screen.getByText('22 records')).toBeTruthy()
    expect(screen.getByText('1 record')).toBeTruthy()
    expect(screen.getByText('Clear')).toBeTruthy()
    expect(screen.getByText(/2 checks need attention/)).toBeTruthy()
    // A check that finds nothing has nothing to open.
    expect(screen.getAllByRole('button', { name: 'Show records' })).toHaveLength(2)
  })

  it('links the sample records to their pages', () => {
    report.mockReturnValue({ data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() })
    render(<DataChecksPage />)
    const [first, second] = screen.getAllByRole('button', { name: 'Show records' })
    fireEvent.click(first!)
    expect(screen.getByRole('link', { name: 'SMS-2026-0001 Ada Phiri' }).getAttribute('href')).toBe('/students/s1')
    expect(screen.getByText(/Showing the first 1 of 22/)).toBeTruthy()
    fireEvent.click(second!)
    expect(screen.getByRole('link', { name: 'Open application' }).getAttribute('href')).toBe('/applications/a1')
  })

  it('offers a retry when the checks could not run', () => {
    const refetch = vi.fn()
    report.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false, refetch })
    render(<DataChecksPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  it('announces that the checks are running', () => {
    report.mockReturnValue({ data: undefined, isLoading: true, isError: false, isFetching: true, refetch: vi.fn() })
    render(<DataChecksPage />)
    expect(screen.getByRole('status', { name: 'Running data checks' })).toBeTruthy()
  })
})
