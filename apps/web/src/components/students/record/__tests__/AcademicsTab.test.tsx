/**
 * Integration task INT-4 — the Academics tab carries Historical Continuity's result versions and issued documents,
 * each only for those who hold its permission, for the period chosen in the header.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ permissions: new Set<string>() }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (p: string) => h.permissions.has(p) }) }))
vi.mock('@/hooks/useStudents', () => ({
  useStudentAcademics: () => ({ data: { outcomes: [] }, isLoading: false, refetch: vi.fn() }),
}))
vi.mock('@/hooks/useViewingPeriod', () => ({
  useEffectiveViewingPeriod: () => ({ academicYear: '2025/2026', term: 2 }),
}))
vi.mock('@/components/students/ClassHistoryCard', () => ({ ClassHistoryCard: () => null }))
vi.mock('@/components/history/ResultVersionHistory', () => ({
  ResultVersionHistory: (p: { academicYear: string; term: number }) => <p>versions {p.academicYear} {p.term}</p>,
}))
vi.mock('@/components/history/StudentDocumentsList', () => ({
  StudentDocumentsList: (p: { studentId: string }) => <p>documents of {p.studentId}</p>,
}))

import { AcademicsTab } from '../AcademicsTab'

beforeEach(() => { h.permissions.clear() })

describe('Academics tab, history blocks', () => {
  it('shows the versions of the chosen term and the issued documents to those who may see them', () => {
    h.permissions.add('exam.viewAllResults').add('exam.generateReportCard')
    render(<AcademicsTab studentId="s1" />)
    expect(screen.getByText('versions 2025/2026 2')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Report cards and transcripts issued' })).toBeTruthy()
    expect(screen.getByText('documents of s1')).toBeTruthy()
  })

  it('draws neither for a viewer without the permissions', () => {
    render(<AcademicsTab studentId="s1" />)
    expect(screen.queryByText(/versions/)).toBeNull()
    expect(screen.queryByText(/documents of/)).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Report cards and transcripts issued' })).toBeNull()
  })
})
