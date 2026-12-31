/**
 * Historical Continuity HC-3.2 — "History" on an account in user management.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))
const idle = { mutate: vi.fn(), isPending: false, variables: undefined }

vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch, queryKeys: { admin: { users: () => ['users'] } } }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/hr/StaffForm', () => ({ StaffForm: () => null }))
vi.mock('@/components/students/StudentForm', () => ({ StudentForm: () => null }))
vi.mock('@/hooks/useReports', () => ({ useSystemHealth: () => ({ data: undefined }) }))
vi.mock('@/hooks/useAdmin', () => ({
  useUsers: () => ({
    data: { users: [{ uid: 'u9', email: 'mary@b.mw', displayName: 'Mary Banda', role: 'library', disabled: false, requiresPasswordChange: false }] },
  }),
  useUpdateUserRole: () => idle,
  useToggleUserDisabled: () => idle,
  useSendPasswordReset: () => idle,
}))

import UserManagementPage from '@/app/(auth)/user-management/page'

beforeEach(() => {
  h.apiFetch.mockReset().mockResolvedValue({
    nextCursor: null,
    entries: [{ id: 'e1', at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher', byRole: null, sentence: 'Account disabled', changes: [] }],
  })
})

describe('account history', () => {
  it('opens from the account, on a phone card and on a table row alike', async () => {
    render(<UserManagementPage />)
    expect(h.apiFetch).not.toHaveBeenCalled()

    // Both layouts are in the page; CSS shows one of them.
    const buttons = screen.getAllByRole('button', { name: 'History of Mary Banda' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0]!)

    expect(await screen.findByText('Account disabled')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'History: Mary Banda' })).toBeTruthy()
    expect(h.apiFetch).toHaveBeenCalledWith('/users/u9/history')
  })
})
