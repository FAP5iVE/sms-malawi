/**
 * Historical Continuity HC-3.3 — the History tab on a staff member's page.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  staff: {
    id: 'staff-1', firstName: 'Mary', lastName: 'Banda', employeeNo: 'EMP-1', status: 'ACTIVE', role: 'academic',
    jobTitle: 'Teacher', department: 'Sciences', employmentType: 'FULL_TIME', dateJoined: '2020-01-06', contractExpiry: null,
    email: 'm@b.mw', loans: [], leaveBalances: [], performanceNotes: [], responsibilities: [],
  },
}))

vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'staff-1' }) }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/hr/StaffForm', () => ({ StaffForm: () => null }))
vi.mock('@/components/hr/StaffResponsibilities', () => ({ StaffResponsibilities: () => null }))
vi.mock('@/components/hr/TerminateStaffModal', () => ({ TerminateStaffModal: () => <p>Terminate form</p> }))
vi.mock('@/hooks/useHR', () => ({
  useStaffProfile: () => ({ data: h.staff, isLoading: false }),
  useAddPerformanceNote: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2026', term: 1 }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => false }), useFinanceAccess: () => ({ can: () => false }) }))
vi.mock('@/hooks/useFinances', () => ({ useStaffFineClearance: () => ({ data: undefined }) }))

import StaffProfilePage from '@/app/(auth)/hr/[id]/page'

beforeEach(() => {
  // jsdom has no scrollIntoView; the tab strip calls it to keep the active tab in view.
  Element.prototype.scrollIntoView = () => {}
  h.apiFetch.mockReset().mockResolvedValue({
    nextCursor: null,
    entries: [{ id: 'e1', at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher', byRole: null, sentence: 'Employment ended', changes: [] }],
  })
})

describe('staff history', () => {
  it('sits on its own tab and is read only when opened', async () => {
    render(<StaffProfilePage />)
    expect(screen.getByText('Employment details')).toBeTruthy()
    expect(h.apiFetch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('tab', { name: 'History' }))

    expect(await screen.findByText('Employment ended')).toBeTruthy()
    expect(screen.queryByText('Employment details')).toBeNull()
    expect(h.apiFetch).toHaveBeenCalledWith('/hr/staff-1/history')
  })

  it('leaves the header actions working while it is open', () => {
    render(<StaffProfilePage />)
    fireEvent.click(screen.getByRole('tab', { name: 'History' }))

    fireEvent.click(screen.getByRole('button', { name: 'Terminate staff member' }))

    expect(screen.getByText('Terminate form')).toBeTruthy()
  })
})
