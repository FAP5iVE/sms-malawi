/**
 * Student 360 SIS-6.5 — which tabs the profile offers, what is mounted, and Overview without finance figures.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ permissions: new Set<string>(), tab: '' }))

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1' }),
  useSearchParams: () => new URLSearchParams(h.tab ? `tab=${h.tab}` : ''),
}))
vi.mock('react-to-print', () => ({ useReactToPrint: () => vi.fn() }))
vi.mock('@/hooks/useStudents', () => ({
  useStudent: () => ({
    isLoading: false,
    // No feeBalance: the server leaves it out for a viewer who may not see fees.
    data: {
      id: 's1', firstName: 'Mary', lastName: 'Banda', registrationNo: 'R1', dateOfBirth: '2009-03-14T00:00:00.000Z',
      sex: 'FEMALE', status: 'ACTIVE', yearOutcomes: [],
    },
  }),
}))
vi.mock('@/hooks/useExams', () => ({ useReportCardData: () => ({ data: undefined, isLoading: false }) }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2025/2026', term: 1 }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (p: string) => h.permissions.has(p) }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ role: 'library' }) }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: () => null }))
vi.mock('@/components/students/GuardiansCard', () => ({ GuardiansCard: () => null }))
vi.mock('@/components/students/StudentStatusActions', () => ({ StudentStatusActions: () => null }))
vi.mock('@/components/students/ClassHistoryCard', () => ({ ClassHistoryCard: () => null, placementClass: () => '', placementDay: () => '' }))
vi.mock('@/components/history/IdentityEditHistory', () => ({ IdentityEditHistory: () => null }))
vi.mock('@/components/cases/StudentCases', () => ({ RiskCaseLine: () => null }))
vi.mock('@/components/students/record/StoryTab', () => ({ StoryTab: () => <p>story content</p> }))
vi.mock('@/components/students/record/AcademicsTab', () => ({ AcademicsTab: () => <p>academics content</p> }))
vi.mock('@/components/students/record/AccountsTab', () => ({ AccountsTab: () => <p>accounts content</p> }))
vi.mock('@/components/students/record/CareTab', () => ({ CareTab: () => <p>care content</p> }))
vi.mock('@/components/students/StudentForm', () => ({ StudentForm: () => null }))
vi.mock('@/components/shared/StudentRiskBadge', () => ({ StudentRiskBadge: () => null }))
vi.mock('@/components/shared/PrintableReportCard', () => ({ PrintableReportCard: () => null }))

import StudentProfilePage from '@/app/(auth)/students/[id]/page'

const show = (permissions: string[], tab = '') => {
  h.permissions = new Set(permissions)
  h.tab = tab
  return render(<StudentProfilePage />)
}
const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent)

describe('student profile tabs', () => {
  it('offers only the tabs the viewer holds a permission for', () => {
    show(['student.view'])
    expect(tabNames()).toEqual(['Overview', 'Story', 'Academics'])
  })

  it('adds Accounts and Care with their permissions', () => {
    show(['student.view', 'student.viewLibraryStatus', 'student.viewWelfare'])
    expect(tabNames()).toEqual(['Overview', 'Story', 'Academics', 'Accounts', 'Care'])
  })

  it('reads a tab only when it is opened, and keeps Overview in the page for printing', () => {
    show(['student.view', 'student.viewWelfare'])
    expect(screen.queryByText('care content')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Care' }))
    expect(screen.getByText('care content')).toBeTruthy()
    expect(screen.getByText('Identity')).toBeTruthy()
  })

  it('opens Overview when the address asks for a tab the viewer may not see', () => {
    show(['student.view'], 'care')
    expect(screen.queryByText('care content')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
  })

  it('draws Overview without a fee balance', () => {
    show(['student.view'])
    expect(screen.getByText('Identity')).toBeTruthy()
    expect(screen.queryByText('Fee status')).toBeNull()
  })
})
