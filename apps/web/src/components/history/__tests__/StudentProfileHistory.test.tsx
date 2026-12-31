/**
 * Historical Continuity HC-1.4 — the student profile page offers "Edit history" to those who may edit the record.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ permissions: new Set<string>() }))

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }), useSearchParams: () => new URLSearchParams() }))
vi.mock('react-to-print', () => ({ useReactToPrint: () => vi.fn() }))
vi.mock('@/hooks/useStudents', () => ({
  useStudent: () => ({
    isLoading: false, isError: false,
    data: {
      id: 's1', firstName: 'Mary', lastName: 'Banda', registrationNo: 'R1', dateOfBirth: '2009-03-14T00:00:00.000Z',
      sex: 'FEMALE', status: 'ACTIVE', yearOutcomes: [], updatedAt: '2026-03-02T08:00:00.000Z',
    },
  }),
}))
vi.mock('@/hooks/useExams', () => ({ useReportCardData: () => ({ data: undefined, isLoading: false }) }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2025/2026', term: 'TERM_1' }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (permission: string) => h.permissions.has(permission) }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ role: 'high_rank', user: { role: 'high_rank' } }) }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: () => null }))
vi.mock('@/components/students/GuardiansCard', () => ({ GuardiansCard: () => null }))
vi.mock('@/components/students/WelfareCard', () => ({ WelfareCard: () => null }))
// The profile's Student 360 sections have their own hooks and tests; only the edit history is under test here.
vi.mock('@/components/students/StudentStatusActions', () => ({ StudentStatusActions: () => null }))
vi.mock('@/components/students/ClassHistoryCard', () => ({ ClassHistoryCard: () => null, placementClass: () => '', placementDay: () => '' }))
vi.mock('@/components/cases/StudentCases', () => ({ CasesCard: () => null, RiskCaseLine: () => null }))
vi.mock('@/components/students/StudentForm', () => ({ StudentForm: () => null }))
vi.mock('@/components/shared/StudentRiskBadge', () => ({ StudentRiskBadge: () => null }))
vi.mock('@/components/shared/PrintableReportCard', () => ({ PrintableReportCard: () => null }))

import StudentProfilePage from '@/app/(auth)/students/[id]/page'

const show = (...permissions: string[]) => {
  h.permissions = new Set(permissions)
  render(<StudentProfilePage />)
}

describe('student profile', () => {
  it('offers the edit history to someone who may edit the record', () => {
    show('student.view', 'student.edit')
    expect(screen.getByRole('button', { name: 'Edit history' })).toBeTruthy()
  })

  it('does not offer it to someone who may only view', () => {
    show('student.view')
    expect(screen.queryByRole('button', { name: 'Edit history' })).toBeNull()
  })
})
