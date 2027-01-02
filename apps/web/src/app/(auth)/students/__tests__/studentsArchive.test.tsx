/**
 * studentsArchive.test.tsx
 * Student 360 SIS-4.2: the list's "Archive" opens the Leave school dialog with a name for every selected student,
 * including one selected on a page that is no longer showing.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ReactNode } from 'react'

let rows = [{ id: 's1', firstName: 'Ada', lastName: 'Phiri' }]

vi.mock('@/hooks/useStudents', () => ({
  useStudents: () => ({ data: { students: rows, total: 2, pages: 2 }, isLoading: false }),
  useWelfareSummary: () => ({ data: undefined }),
}))
vi.mock('@/hooks/useClasses', () => ({ useClasses: () => ({ data: [] }) }))
vi.mock('@/hooks/useSettings', () => ({ useEffectiveAcademicPeriod: () => ({ academicYear: '2026/2027' }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
const passThrough = vi.hoisted(() => function PassThrough({ children }: { children: ReactNode }) { return <>{children}</> })
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: passThrough }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: passThrough }))
vi.mock('@/components/shared/ModuleSurface', () => ({ ModuleSurface: passThrough }))
vi.mock('@/components/students/StudentForm', () => ({ StudentForm: () => null }))
vi.mock('@/components/shared/DataTable', () => ({
  DataTable: ({ onBulkArchive }: { onBulkArchive?: (ids: string[]) => void }) => (
    <button type="button" onClick={() => onBulkArchive?.(['s1', 's2'])}>Archive selected</button>
  ),
}))
vi.mock('@/components/students/LeaveSchoolDialog', () => ({
  LeaveSchoolDialog: ({ students }: { students: { name: string }[] }) => (
    <div data-testid="leaving">{students.map((s) => s.name).join(', ')}</div>
  ),
}))

import StudentsPage from '../page'

describe('Students list — Archive', () => {
  it('names students selected on an earlier page', () => {
    const { rerender } = render(<StudentsPage />)
    rows = [{ id: 's2', firstName: 'Ben', lastName: 'Banda' }]
    rerender(<StudentsPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Archive selected' }))
    expect(screen.getByTestId('leaving').textContent).toBe('Ada Phiri, Ben Banda')
  })
})
