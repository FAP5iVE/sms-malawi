/**
 * CasesPage.test.tsx
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3 (manifest rows 6A-21, 6B-15, 6B-16; Part 6 §testing).
 * [PURPOSE]: The follow-up list and the case drawer it opens.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  permissions: new Set<string>(),
  filters: [] as Array<Record<string, unknown>>,
  list: {} as Record<string, unknown>,
  detail: {} as Record<string, unknown>,
  update: vi.fn(),
  note: vi.fn(),
}))

vi.mock('@/components/shared/RoleGuard', () => ({ RoleGuard: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (p: string) => h.permissions.has(p) }) }))
vi.mock('@/hooks/useCases', () => ({
  useCases: (filters: Record<string, unknown>) => { h.filters.push(filters); return h.list },
  useCase: () => h.detail,
  useCaseOwners: () => ({ data: { owners: [{ uid: 'u2', name: 'Grace Mbewe', welfare: false }] } }),
  useUpdateCase: () => ({ mutate: h.update, isPending: false }),
  useAddCaseNote: () => ({ mutate: h.note, isPending: false }),
}))
vi.mock('@/components/shared/DataTable', () => ({
  DataTable: (p: {
    data: Array<{ id: string; title: string }>; emptyMessage: string; onRowClick: (row: { id: string }) => void
  }) => (p.data.length === 0
    ? <p>{p.emptyMessage}</p>
    : <ul>{p.data.map((row) => <li key={row.id}><button onClick={() => p.onRowClick(row)}>{row.title}</button></li>)}</ul>),
}))

import CasesPage from '../page'

const item = {
  id: 'c1', studentId: 's1', studentName: 'Ada Phiri', registrationNo: 'SMS-1', domain: 'ACADEMIC', title: 'Falling marks',
  status: 'OPEN', overdue: false, ownerUid: 'u1', ownerName: 'John Mwale', openedByName: 'John Mwale',
  openedAt: '2026-02-01T08:00:00.000Z', dueDate: null, closedAt: null, term: 2, academicYear: '2025/2026',
  riskSnapshot: null, notes: [], canWrite: true,
}
const loaded = (data: unknown) => ({ data, isLoading: false, isError: false, refetch: vi.fn() })

beforeEach(() => {
  h.permissions.clear()
  h.filters.length = 0
  h.list = loaded({ cases: [item], pages: 1 })
  h.detail = loaded(item)
  h.update.mockReset()
  h.note.mockReset()
})

describe('Cases page', () => {
  it('starts on my cases for someone who manages them, and filters by area and lateness', () => {
    h.permissions.add('student.manageCases')
    render(<CasesPage />)
    expect(h.filters.at(-1)).toMatchObject({ owner: 'me', state: 'open', page: 1 })
    fireEvent.change(screen.getByLabelText('About'), { target: { value: 'ACADEMIC' } })
    fireEvent.click(screen.getByLabelText('Overdue only'))
    expect(h.filters.at(-1)).toMatchObject({ domain: 'ACADEMIC', overdue: 'true' })
  })

  it('offers the welfare area only to those who may see welfare', () => {
    const { unmount } = render(<CasesPage />)
    expect(within(screen.getByLabelText('About')).queryByRole('option', { name: /welfare/i })).toBeNull()
    unmount()
    h.permissions.add('student.viewWelfare')
    render(<CasesPage />)
    expect(within(screen.getByLabelText('About')).getByRole('option', { name: /welfare/i })).toBeTruthy()
  })

  it('says when there is nothing, and offers a retry after a failure', () => {
    h.list = loaded({ cases: [], pages: 1 })
    const { unmount } = render(<CasesPage />)
    expect(screen.getByText('No open cases.')).toBeTruthy()
    unmount()
    const refetch = vi.fn()
    h.list = { data: undefined, isLoading: false, isError: true, refetch }
    render(<CasesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })
})

describe('Case drawer', () => {
  const open = () => {
    render(<CasesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Falling marks' }))
  }

  it('adds a note and moves the case on', () => {
    open()
    fireEvent.change(screen.getByLabelText('Add a note'), { target: { value: 'Met the parent.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }))
    expect(h.note).toHaveBeenCalledWith('Met the parent.', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Move to In progress' }))
    expect(h.update).toHaveBeenCalledWith({ status: 'IN_PROGRESS' }, expect.anything())
  })

  it('will not close a case without an outcome', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Close…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close case' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(h.update).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'Marks recovered.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close case' }))
    expect(screen.getByRole('alert').textContent).toBe('Choose how the case ended.')
    expect(h.update).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('How it ended'), { target: { value: 'IMPROVED' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close case' }))
    expect(h.update).toHaveBeenCalledWith({ status: 'CLOSED', outcomeType: 'IMPROVED', outcome: 'Marks recovered.' }, expect.anything())
  })

  it('offers no changes on a closed case', () => {
    h.detail = loaded({ ...item, status: 'CLOSED', closedAt: '2026-03-01T08:00:00.000Z', outcomeType: 'REFERRED', outcome: 'Done.' })
    open()
    expect(screen.getByText('Referred for further help')).toBeTruthy()
    expect(screen.queryByLabelText('Add a note')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close…' })).toBeNull()
  })
})
