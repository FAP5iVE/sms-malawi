/**
 * Student 360, owner decision of 30 Dec 2026 — the on-screen report card carries the school's validation stamp only
 * once its results are released. The PDF half is in server/__tests__/history/resultDocuments.test.ts.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useSettings', () => ({ useGradingScales: () => ({ data: [] }) }))
vi.mock('react-to-print', () => ({ useReactToPrint: () => vi.fn() }))

import { PrintableReportCard, type ReportCardData } from '../PrintableReportCard'

const card: ReportCardData = {
  schoolName: 'Test School', schoolAddress: 'PO Box 1', schoolPhone: '0991000000', schoolMotto: 'Learn',
  student: { registrationNo: 'R1', firstName: 'Chisomo', lastName: 'Banda', sex: 'FEMALE', className: 'Form 1 A' },
  term: 1, academicYear: '2025/2026', classForm: 1,
  subjects: [{ subject: 'English', total: 75, grade: 'B', remarks: 'Good' }],
  gradingTrack: 'JCE', classPosition: 1, classTotal: 30, totalMarks: 75, averagePercent: 75,
  daysPresent: 10, daysAbsent: 0, totalSchoolDays: 10,
  classTeacher: 'M Phiri', classTeacherComment: '', headTeacher: 'J Mwale', headTeacherComment: '',
  promotionStatus: null, issueDate: '2025-12-01T00:00:00.000Z',
}

describe('report card preview stamp', () => {
  it('stamps a released card', () => {
    render(<PrintableReportCard data={card} onClose={vi.fn()} />)
    expect(screen.getByLabelText('Official stamp')).toBeTruthy()
  })

  it('leaves an unreleased card unstamped', () => {
    render(<PrintableReportCard data={{ ...card, provisional: true }} onClose={vi.fn()} />)
    expect(screen.queryByLabelText('Official stamp')).toBeNull()
  })
})
