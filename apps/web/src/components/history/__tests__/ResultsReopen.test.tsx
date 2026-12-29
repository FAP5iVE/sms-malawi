/**
 * Historical Continuity HC-2.1 — the release screen says which version was finalised, says what was not, and asks for
 * a reason before marks are reopened.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; init?: { method?: string; body?: string } }>,
  permissions: [] as string[],
  release: {} as Record<string, unknown>,
  exams: [] as Array<Record<string, unknown>>,
}))

// Plain functions: the shared setup resets vi.fn implementations between tests.
vi.mock('@/lib/api-client', () => ({
  apiFetch: async (path: string, init?: { method?: string; body?: string }) => {
    h.calls.push({ path, init })
    if (path.startsWith('/exams?')) return h.exams
    if (path === '/exams/release-term') return h.release
    return { success: true }
  },
}))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (p: string) => h.permissions.includes(p) }) }))
vi.mock('@/lib/feedback', () => ({
  notifySuccess: () => {}, notifyError: () => {},
  getErrorMessage: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback),
}))

import { ResultsReleaseWorkflow } from '@/components/exams/ResultsReleaseWorkflow'

const exam = (status: string) => ({
  id: 'e1', title: 'Maths end of term', subject: 'Mathematics', className: 'Form 3A', examDate: '2025-12-01',
  status, totalStudents: 2, feeBlockedCount: 0, marksEntered: 2,
})
const show = () => render(<ResultsReleaseWorkflow classId="c1" academicYear="2025/2026" term={1} />)
const load = () => fireEvent.click(screen.getByRole('button', { name: 'Load Exams' }))
const unlocks = () => h.calls.filter((c) => c.path.endsWith('/unlock'))

beforeEach(() => {
  h.calls.length = 0
  h.permissions = ['exam.authorizeRelease', 'exam.unlockMarks']
  h.exams = [exam('RESULTS_RELEASED')]
  h.release = { released: 2, announced: false, notComputed: [], sealed: [], notSealed: [] }
})

describe('after releasing the term', () => {
  const press = () => fireEvent.click(screen.getByRole('button', { name: /Release End-of-Term/ }))

  it('says which version each class was finalised as', async () => {
    h.release = { ...h.release, sealed: [{ classId: 'c1', className: 'Form 3A', version: 2, students: 40 }] }
    show()

    press()

    expect(await screen.findByText(/Finalised: Form 3A as version 2\./)).toBeInTheDocument()
  })

  it('names a class that was not finalised and why', async () => {
    h.release = { ...h.release, notSealed: [{ classId: 'c2', className: 'Form 4B', reason: 'Press Release again.' }] }
    show()

    press()

    expect(await screen.findByText(/Not finalised: Form 4B\. Press Release again\./)).toBeInTheDocument()
  })
})

describe('reopening marks', () => {
  it('asks for a reason and sends it', async () => {
    show()
    load()
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen marks' }))
    const dialog = screen.getByRole('dialog')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Say why')
    expect(unlocks()).toEqual([])

    fireEvent.change(within(dialog).getByLabelText('Reason for reopening'), { target: { value: ' Script re-marked ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen' }))

    await waitFor(() => expect(unlocks()).toEqual([{
      path: '/exams/e1/unlock', init: { method: 'POST', body: JSON.stringify({ reason: 'Script re-marked' }) },
    }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('is not offered without the permission, or before marks are final', async () => {
    h.exams = [exam('MARKS_DRAFT')]
    show()
    load()
    await screen.findByText('Maths end of term')
    expect(screen.queryByRole('button', { name: 'Reopen marks' })).not.toBeInTheDocument()
  })

  it('is hidden from someone who may not unlock marks', async () => {
    h.permissions = ['exam.authorizeRelease']
    show()
    load()
    await screen.findByText('Maths end of term')
    expect(screen.queryByRole('button', { name: 'Reopen marks' })).not.toBeInTheDocument()
  })
})
