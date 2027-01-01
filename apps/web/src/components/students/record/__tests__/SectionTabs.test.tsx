/**
 * Student 360 SIS-6.2 to 6.4 — Academics, Accounts and Care draw only the blocks the server sends.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  academics: {} as Record<string, unknown>, accounts: {} as Record<string, unknown>, care: {} as Record<string, unknown>,
  permissions: new Set<string>(),
}))
vi.mock('@/hooks/useStudents', () => ({
  useStudentAcademics: () => h.academics,
  useStudentAccounts: () => h.accounts,
  useStudentCare: () => h.care,
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ can: (p: string) => h.permissions.has(p) }),
  useFinanceAccess: () => ({ offers: () => false }),
}))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2025/2026', term: 1 }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ role: 'finance' }) }))
vi.mock('@/components/students/ClassHistoryCard', () => ({ ClassHistoryCard: () => null, placementDay: (d: string) => d }))
vi.mock('@/components/history/StatementAsAt', () => ({ StatementAsAt: ({ studentId }: { studentId: string }) => <p>as-at statement for {studentId}</p> }))
vi.mock('@/components/students/WelfareCard', () => ({ WelfareCard: () => <p>welfare record</p> }))
vi.mock('@/components/cases/StudentCases', () => ({ CasesCard: () => <p>case list</p> }))

import { AcademicsTab } from '../AcademicsTab'
import { AccountsTab } from '../AccountsTab'
import { CareTab } from '../CareTab'

const loaded = (data: unknown) => ({ data, isLoading: false, refetch: vi.fn() })
const student = { id: 's1', name: 'Mary Banda', riskLines: [] }

beforeEach(() => { h.permissions = new Set() })

describe('Academics', () => {
  it('leaves out results and attendance the server did not send', () => {
    h.academics = loaded({ classJourney: [], outcomes: [] })
    render(<AcademicsTab studentId="s1" />)
    expect(screen.queryByText('Published term results')).toBeNull()
    expect(screen.queryByText('Attendance by term')).toBeNull()
  })

  it('marks the term being viewed', () => {
    h.academics = loaded({
      classJourney: [], outcomes: [],
      results: [{ academicYear: '2025/2026', term: 1, average: 62.5, grade: 'B', aggregatePoints: null, passStatus: true }],
    })
    render(<AcademicsTab studentId="s1" />)
    expect(screen.getByText(/the period you are viewing/)).toBeTruthy()
    expect(screen.getByText('Average 62.5 · Grade B · Passed')).toBeTruthy()
  })
})

describe('Accounts', () => {
  it('shows the library alone to someone who is not sent fees', () => {
    h.accounts = loaded({ library: { activeLoans: [], unpaidFines: 0, unpaidFineAmount: '0.00' } })
    render(<AccountsTab studentId="s1" />)
    expect(screen.queryByText('Fee statement')).toBeNull()
    expect(screen.getByText('No books on loan.')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('offers the as-at statement only with the fees', () => {
    h.accounts = loaded({ library: { activeLoans: [], unpaidFines: 0, unpaidFineAmount: '0.00' } })
    const { unmount } = render(<AccountsTab studentId="s1" />)
    expect(screen.queryByText('as-at statement for s1')).toBeNull()
    unmount()
    h.accounts = loaded({ fees: { outstanding: '0.00', unappliedCredit: '0.00', sponsorBalances: '0.00', openInvoices: [], scholarships: [] } })
    render(<AccountsTab studentId="s1" />)
    expect(screen.getByText('as-at statement for s1')).toBeTruthy()
  })

  it('links each block to the page that owns it', () => {
    h.permissions = new Set(['finance.viewInvoices'])
    h.accounts = loaded({ fees: { outstanding: '0.00', unappliedCredit: '0.00', sponsorBalances: '0.00', openInvoices: [], scholarships: [] } })
    render(<AccountsTab studentId="s1" />)
    expect(screen.getByRole('link', { name: /View invoices/ }).getAttribute('href')).toBe('/finances?tab=invoices')
  })
})

describe('Care', () => {
  it('gives no welfare information to someone who is not sent it', () => {
    h.permissions = new Set(['student.viewRiskStatus'])
    h.care = loaded({ cases: { open: 2, closed: 0 } })
    render(<CareTab student={student} canOpen />)
    expect(screen.getByText('Open cases')).toBeTruthy()
    expect(screen.queryByText('Special needs')).toBeNull()
    expect(screen.queryByText('welfare record')).toBeNull()
    expect(screen.getByText('case list')).toBeTruthy()
  })
})
