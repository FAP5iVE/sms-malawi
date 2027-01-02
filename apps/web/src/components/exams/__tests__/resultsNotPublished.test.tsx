/**
 * resultsNotPublished.test.tsx
 * [CHANGE TYPE]: NEW FILE. Student 360 SIS-1.9 (parity rows 6A-17 and 6B-20): the
 * learner's results view, class standing and progress tab say "not published yet".
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ApiError } from '@/lib/api-client'

const MESSAGE = 'Results for this term have not been published yet.'
let failure: Error = new Error('unset')

vi.mock('@/hooks/useExams', () => ({
  useStudentResults: () => ({ data: undefined, isLoading: false, error: failure }),
  useReportCardData: () => ({ data: undefined, isLoading: false, error: null }),
  useStudentClassStanding: () => ({ data: undefined, isLoading: false, error: failure }),
  useExamAnalytics: () => ({ data: undefined, isLoading: false, error: null }),
}))
vi.mock('@/hooks/useViewingPeriod', () => ({
  useEffectiveViewingPeriod: () => ({ academicYear: '2026/2027', term: 1, isLoading: false }),
}))
const query = (data: unknown) => ({ data, isLoading: false, isError: false, refetch: () => {} })
vi.mock('@/hooks/reporting/useStudentReporting', () => ({
  useMyProgress: () => query({
    academicYear: '2026/2027', term: 1, passMark: 40, terms: [], withheldTerms: [], current: null,
    classAverage: null, subjects: [], currentWithheld: false, currentUnpublished: true,
  }),
  useMyAssignments: () => query(undefined), useMyAttendance: () => query(undefined), useMyAttention: () => query(undefined),
  useMyFees: () => query(undefined), useMyLibrary: () => query(undefined), useMyOverview: () => query(undefined),
  useMyPlacementReport: () => query(undefined),
}))
vi.mock('@/components/shared/chart', () => ({ Chart: () => null }))

import { StudentResultsView } from '../StudentResultsView'
import { StudentAnalyticsPanel } from '../AnalyticsPanel'
import { StudentProgressTab } from '@/components/reports/panels/StudentPanels'

const unpublished = () => new ApiError(MESSAGE, 403, { error: MESSAGE, code: 'RESULTS_NOT_PUBLISHED' })

describe('results that are not published yet', () => {
  it('the results view says so', () => {
    failure = unpublished()
    render(<StudentResultsView studentId="s1" />)
    expect(screen.getByText('Not published yet')).toBeInTheDocument()
    expect(screen.getByText(MESSAGE)).toBeInTheDocument()
  })

  it('a different failure is not reported as "not published"', () => {
    failure = new ApiError('Something went wrong.', 500)
    render(<StudentResultsView studentId="s1" />)
    expect(screen.getByText('Results could not be loaded')).toBeInTheDocument()
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument()
  })

  it('class standing says so', () => {
    failure = unpublished()
    render(<StudentAnalyticsPanel studentId="s1" academicYear="2026/2027" term={1} />)
    expect(screen.getByText(MESSAGE)).toBeInTheDocument()
  })

  it('the progress tab says so', () => {
    render(<StudentProgressTab academicYear="2026/2027" term={1} />)
    expect(screen.getByText(MESSAGE)).toHaveAttribute('role', 'status')
  })
})
