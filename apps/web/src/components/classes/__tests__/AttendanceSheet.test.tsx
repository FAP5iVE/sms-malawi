/**
 * AttendanceSheet.test.tsx
 * [CHANGE TYPE]: NEW FILE
 *
 * REGRESSION: opening a class's Attendance tab as anyone whose request failed
 * (typically a 403 for a viewer who isn't the class teacher) used to blank the
 * whole page with "Something went wrong loading this page".
 *
 * Cause: `const { data: fetched = [] } = useClassAttendance(...)` made a NEW []
 * on every render while `data` was undefined; the sheet's render-phase
 * `fetched !== prevFetched` re-seed then looped until React threw "Too many
 * re-renders", which the app shell's ErrorBoundary turned into that screen.
 * These tests use the real react-query hook and a rejecting fetch, so they
 * exercise exactly the loading → error transition that triggered it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

// A PLAIN function stands in for apiFetch (not vi.fn): vitest's call-result
// tracking re-reports a vi.fn()'s rejected promises as unhandled errors at test
// teardown, which would fail these tests for reasons unrelated to the app.
let fetchImpl: (path: string, init?: RequestInit) => Promise<unknown> = () => Promise.resolve([])
let fetchCalls = 0

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>()
  return {
    ...actual,
    apiFetch: (path: string, init?: RequestInit) => {
      fetchCalls += 1
      return fetchImpl(path, init)
    },
  }
})

import { ApiError } from '@/lib/api-client'
import { ATTENDANCE_REASON_LABELS } from '@shared/schemas/history'
import { AttendanceSheet } from '../AttendanceSheet'

const STUDENTS = [
  { id: 'st1', firstName: 'Chikondi', lastName: 'Banda' },
  { id: 'st2', firstName: 'Tadala',   lastName: 'Phiri' },
]

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  fetchCalls = 0
  fetchImpl = () => Promise.resolve([])
})

const rejectWith = (err: unknown) => () => Promise.reject(err)

describe('AttendanceSheet — load failures stay inside the tab', () => {
  it('a 403 shows a "restricted" panel (no crash, no retry button)', async () => {
    fetchImpl = rejectWith(new ApiError('Forbidden', 403))
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} readOnly />)

    expect(await screen.findByText('Attendance is restricted')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/does not have permission/i)
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument()
    expect(fetchCalls).toBe(1)                          // a 403 is never retried
  })

  it('a server error shows a recoverable message with working "Try again"', async () => {
    fetchImpl = rejectWith(new ApiError('Boom', 500))
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} readOnly />)

    expect(await screen.findByText(/couldn.t load attendance/i)).toBeInTheDocument()

    fetchImpl = () => Promise.resolve([])
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    await waitFor(() => expect(screen.queryByText(/couldn.t load attendance/i)).not.toBeInTheDocument())
    expect((await screen.findAllByText(/Chikondi/)).length).toBeGreaterThan(0)
  })
})

describe('AttendanceSheet — read-only view', () => {
  it('shows the roster, names the class teacher and offers no marking controls', async () => {
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} readOnly classTeacherName="Hilda Kayira" />)

    expect(await screen.findByText(/Hilda Kayira/)).toBeInTheDocument()
    expect(screen.getByText(/view only/i)).toBeInTheDocument()
    expect((await screen.findAllByText(/Chikondi/)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /mark all present/i })).not.toBeInTheDocument()
  })

  it('explains when the class has no teacher assigned', async () => {
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} readOnly classTeacherName={null} />)
    expect(await screen.findByText(/no teacher assigned yet/i)).toBeInTheDocument()
  })
})

// Student 360 SIS-1.5 (parity rows 6A-12 and 6B-13).
describe('AttendanceSheet — the class list changed while marking', () => {
  it('keeps the refused marks, reloads the list, then saves them', async () => {
    const posts: unknown[] = []
    let refuse = true
    fetchImpl = (_path, init) => {
      if (init?.method !== 'POST') return Promise.resolve([])
      posts.push(JSON.parse(String(init.body)))
      return refuse ? Promise.reject(new ApiError('The class list changed. Reload to continue.', 409)) : Promise.resolve({})
    }
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} />)

    fireEvent.click(await screen.findByRole('button', { name: /mark all present/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The class list changed. Reload to continue.')

    fireEvent.click(screen.getByRole('button', { name: 'Reload class list' }))
    expect(await screen.findByText('2 marks are not saved yet.')).toBeInTheDocument()

    refuse = false
    fireEvent.click(screen.getByRole('button', { name: 'Save marks' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save marks' })).not.toBeInTheDocument())
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual(posts[0])
  })

  it('saving one student does not drop the other refused marks', async () => {
    let refuse = true
    fetchImpl = (_path, init) => {
      if (init?.method !== 'POST') return Promise.resolve([])
      return refuse ? Promise.reject(new ApiError('The class list changed. Reload to continue.', 409)) : Promise.resolve({})
    }
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} />)

    fireEvent.click(await screen.findByRole('button', { name: /mark all present/i }))
    await screen.findByRole('button', { name: 'Reload class list' })
    refuse = false
    fireEvent.click(screen.getByRole('button', { name: 'Mark Chikondi Banda as Late' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Reload class list' }))
    expect(await screen.findByText('1 mark is not saved yet.')).toBeInTheDocument()
  })
})

// Student 360 SIS-2.9 (parity row 6A-12): a register for a past date.
describe('AttendanceSheet — a student who was not in the class on that date', () => {
  it('names them, then saves everyone else', async () => {
    const posts: Array<{ entries: Array<{ studentId: string }> }> = []
    const [first, second] = STUDENTS
    fetchImpl = (_path, init) => {
      if (init?.method !== 'POST') return Promise.resolve([])
      const body = JSON.parse(String(init.body)) as { entries: Array<{ studentId: string }> }
      posts.push(body)
      return body.entries.some((e) => e.studentId === first!.id)
        ? Promise.reject(new ApiError('The class list changed. Reload to continue.', 409, { offenders: [first!.id] }))
        : Promise.resolve({})
    }
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} />)

    fireEvent.click(await screen.findByRole('button', { name: /mark all present/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reload class list' }))

    expect(await screen.findByText('1 mark is not saved yet.')).toBeInTheDocument()
    expect(screen.getByText(new RegExp(`${first!.firstName} ${first!.lastName} was not in this class`))).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save marks' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]!.entries.map((e) => e.studentId)).toEqual([second!.id])

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss message' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})

// SIS-1.5 with HC-1.2: marks held after a class-list refusal are sent again, and a past day may then ask why.
describe('AttendanceSheet — held marks of an earlier day that then need a reason', () => {
  type Post = { date: string; reasonCode?: string; entries: Array<{ studentId: string }> }

  /** Marks yesterday, is refused for the class list, comes back to today and reloads the list. */
  async function holdYesterday() {
    const posts: Post[] = []
    fetchImpl = (_path, init) => {
      if (init?.method !== 'POST') return Promise.resolve([])
      const body = JSON.parse(String(init.body)) as Post
      posts.push(body)
      if (posts.length === 1) return Promise.reject(new ApiError('The class list changed. Reload to continue.', 409))
      if (body.reasonCode) return Promise.resolve({})
      return Promise.reject(new ApiError('A reason is needed.', 422, {
        code: 'REASON_REQUIRED',
        changes: [{ studentId: 'st1', from: 'ABSENT', to: 'PRESENT' }],
      }))
    }
    wrap(<AttendanceSheet classId="c1" students={STUDENTS} />)
    fireEvent.click(screen.getByRole('button', { name: /previous day/i }))
    fireEvent.click(await screen.findByRole('button', { name: /mark all present/i }))
    await screen.findByRole('button', { name: 'Reload class list' })
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reload class list' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save marks' }))
    await screen.findByRole('button', { name: /keep it as it was/i })
    return posts
  }

  it('saves them for their own day once the reason is given', async () => {
    const posts = await holdYesterday()
    fireEvent.click(screen.getByRole('button', { name: ATTENDANCE_REASON_LABELS.MARKED_IN_ERROR }))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save marks' })).not.toBeInTheDocument())
    expect(posts).toHaveLength(3)
    expect(new Set(posts.map((p) => p.date)).size).toBe(1)
    expect(posts[2]!.reasonCode).toBe('MARKED_IN_ERROR')
  })

  it('gives them up when the old marks are kept', async () => {
    const posts = await holdYesterday()
    fireEvent.click(screen.getByRole('button', { name: /keep it as it was/i }))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save marks' })).not.toBeInTheDocument())
    expect(screen.queryByText(/not saved yet/)).not.toBeInTheDocument()
    expect(posts).toHaveLength(2)
  })
})
