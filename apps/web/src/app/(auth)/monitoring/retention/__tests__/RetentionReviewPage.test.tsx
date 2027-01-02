/**
 * RetentionReviewPage.test.tsx
 * Student 360 SIS-7.1 (manifest row 6A-24): the screen over the retention report.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const report = vi.fn()
vi.mock('@/hooks/useStudents', () => ({ useRetentionReport: () => report() }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))

import RetentionReviewPage from '../page'

const data = {
  generatedAt: '2026-12-30T08:00:00.000Z',
  rules: [
    { id: 'academic', title: 'Academic record', policy: 'Kept permanently.', due: null, groups: [] },
    {
      id: 'welfare', title: 'Support needs, welfare and cases', policy: 'Removed after 2 years.', due: 1,
      groups: [{ kind: 'due', label: 'Case notes', count: 3, samples: [{ entity: 'student', id: 's1', label: 'SMS-2024-0001 Ada Phiri' }] }],
    },
    {
      id: 'applications', title: 'Applications that did not lead to enrolment', policy: 'Anonymised after 12 months.', due: 0,
      groups: [{ kind: 'decide', label: 'Never decided', count: 1, samples: [{ entity: 'application', id: 'a1' }] }],
    },
    { id: 'logins', title: 'Portal accounts', policy: 'Deleted 2 years later.', due: 0, groups: [] },
  ],
  history: [{ table: 'student_identity_revisions', label: 'Earlier identity and contact details', rule: 'with guardian contact cards', eligibleCount: 2, totalCount: 9 }],
  undated: null,
}

const loaded = (value: unknown) => ({ data: value, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() })

describe('Retention review page', () => {
  beforeEach(() => report.mockReset())

  it('shows each rule with a status word', () => {
    report.mockReturnValue(loaded(data))
    render(<RetentionReviewPage />)
    expect(screen.getByText('Always kept')).toBeTruthy()
    expect(screen.getByText('1 due')).toBeTruthy()
    expect(screen.getByText('Needs a decision')).toBeTruthy()
    expect(screen.getByText('Nothing due')).toBeTruthy()
    expect(screen.getByText(/1 rule has records past their period/)).toBeTruthy()
    expect(screen.getByText(/2 past their period of 9/)).toBeTruthy()
  })

  it('opens the people behind a count', () => {
    report.mockReturnValue(loaded(data))
    render(<RetentionReviewPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Show records: Case notes' }))
    expect(screen.getByRole('link', { name: 'SMS-2024-0001 Ada Phiri' }).getAttribute('href')).toBe('/students/s1')
    expect(screen.getByText('1 person listed for 3 records.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show records: Never decided' }))
    expect(screen.getByRole('link', { name: 'Open application' }).getAttribute('href')).toBe('/applications/a1')
  })

  it('lists people with no leaving date', () => {
    report.mockReturnValue(loaded({
      ...data,
      undated: { kind: 'decide', label: 'No date recorded', count: 1, samples: [{ entity: 'student', id: 's9' }] },
    }))
    render(<RetentionReviewPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Show records: No date recorded' }))
    expect(screen.getByRole('link', { name: 'Open student' }).getAttribute('href')).toBe('/students/s9')
  })

  it('shows loading and offers a retry after a failure', () => {
    report.mockReturnValue({ data: undefined, isLoading: true, isError: false, isFetching: true, refetch: vi.fn() })
    const { rerender } = render(<RetentionReviewPage />)
    expect(screen.getByRole('status', { name: 'Checking retention periods' })).toBeTruthy()
    const refetch = vi.fn()
    report.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false, refetch })
    rerender(<RetentionReviewPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })
})
