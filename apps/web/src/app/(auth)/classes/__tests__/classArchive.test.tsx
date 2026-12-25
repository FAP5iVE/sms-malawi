/**
 * classArchive.test.tsx
 * [CHANGE TYPE]: NEW FILE. Student 360 SIS-1.3 (parity row 6A-10): the classes
 * page keeps the confirmation open and says how many students are still placed.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ApiError } from '@/lib/api-client'

const MESSAGE = '3 students are still placed in this class. Move them to another class first.'
const cls = { id: 'c1', name: 'Form 1 A', form: 1, status: 'ACTIVE', academicYear: '2026/2027', _count: { students: 3 } }

vi.mock('@/hooks/useClasses', () => ({
  useClasses: () => ({ data: [cls], isLoading: false }),
  useCreateClass: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateClass: () => ({ mutate: vi.fn(), isPending: false }),
  useArchiveClass: () => ({
    mutate: (_id: string, opts: { onError: (e: unknown) => void }) => opts.onError(new ApiError(MESSAGE, 409)),
    isPending: false,
  }),
}))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2026/2027' }) }))
vi.mock('@/hooks/useStudents', () => ({ useStudentMe: () => ({ data: undefined }) }))
vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/shared/PermissionGuard', () => ({ PermissionGuard: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/shared/TeacherSelect', () => ({ TeacherSelect: () => null }))
vi.mock('@/components/shared/AcademicYearSelect', () => ({ AcademicYearSelect: () => null }))
vi.mock('@/components/classes/ClassSubjectsField', () => ({ ClassSubjectsField: () => null }))

import ClassesPage from '../page'

describe('archiving a class that still has students', () => {
  it('shows the count in the confirmation and keeps it open', async () => {
    render(<ClassesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Archive Form 1 A' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive class' }))
    expect(within(screen.getByRole('dialog')).getByText(MESSAGE)).toBeInTheDocument()
  })
})
