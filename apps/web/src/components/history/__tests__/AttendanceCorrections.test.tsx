/**
 * Historical Continuity HC-1.2 — attendance corrections on the class register: the "Edited" marker and its history,
 * the reason dialog for a past day, and what happens to the marks while a reason is being asked for.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Call { url: string; method: string; body?: Record<string, unknown> }

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
  handler: null as null | ((url: string, method: string, body?: Record<string, unknown>) => Promise<unknown>),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

// A plain function stands in for apiFetch (see AttendanceSheet.test.tsx for why it is not a vi.fn).
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>()
  return {
    ...actual,
    apiFetch: (url: string, init?: { method?: string; body?: string }) => {
      const call = { url, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) }
      h.calls.push(call)
      return h.handler!(call.url, call.method, call.body)
    },
  }
})
// The devtools panel needs browser features jsdom does not have, and is not what is under test.
vi.mock('@tanstack/react-query-devtools', () => ({ ReactQueryDevtools: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.toastError, success: h.toastSuccess, info: vi.fn() } }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2026/2027', term: 1 }) }))

import { ApiError } from '@/lib/api-client'
import { QueryProvider } from '@/components/providers/QueryProvider'
import { AttendanceSheet } from '@/components/classes/AttendanceSheet'
import type { AttendanceCorrectionDay } from '@shared/schemas/history'

const STUDENTS = [
  { id: 'st1', firstName: 'Chikondi', lastName: 'Banda' },
  { id: 'st2', firstName: 'Tadala', lastName: 'Phiri' },
]

const edited: AttendanceCorrectionDay = {
  attendanceId: 'a1', studentId: 'st1', date: '2026-10-16',
  original: { status: 'ABSENT', byName: 'Grace Banda', at: '2026-10-16T06:05:00.000Z' },
  changes: [
    { id: 'c1', from: 'ABSENT', to: 'PRESENT', byName: 'John Phiri', at: '2026-10-17T08:00:00.000Z', reasonCode: 'ARRIVED_LATE', reasonText: null },
    { id: 'c2', from: 'PRESENT', to: 'LATE', byName: 'Grace Banda', at: '2026-10-18T08:00:00.000Z', reasonCode: 'OTHER', reasonText: 'Gate list was wrong' },
  ],
}

/** The server as the screen sees it. Marks are absent until a test says otherwise. */
const server = {
  marks: {} as Record<string, string>,
  classDays: [] as AttendanceCorrectionDay[],
  termDays: [] as AttendanceCorrectionDay[],
  classError: null as ApiError | null,
  post: null as null | ((body: Record<string, unknown>) => Promise<unknown>),
}

const reasonRequired = (changes: Array<{ studentId: string; from: string; to: string }>) =>
  new ApiError('A reason is needed to change attendance for a past day.', 422,
    { error: 'A reason is needed to change attendance for a past day.', code: 'REASON_REQUIRED', changes })

type Entry = { studentId: string; status: string }
/** Behaves like a past day: any change of an existing mark needs a reason. */
const pastDay = async (body: Record<string, unknown>) => {
  const entries = body['entries'] as Entry[]
  const changes = entries
    .filter((e) => server.marks[e.studentId] && server.marks[e.studentId] !== e.status)
    .map((e) => ({ studentId: e.studentId, from: server.marks[e.studentId]!, to: e.status }))
  if (changes.length && !body['reasonCode']) throw reasonRequired(changes)
  entries.forEach((e) => { server.marks[e.studentId] = e.status })
  return { message: 'Attendance recorded.' }
}

let classNumber = 0
let classId = ''
beforeEach(() => {
  h.calls.length = 0
  h.toastError.mockReset()
  h.toastSuccess.mockReset()
  classId = `class-${++classNumber}` // QueryProvider keeps one cache in the browser
  Object.assign(server, { marks: { st1: 'ABSENT', st2: 'ABSENT' }, classDays: [], termDays: [], classError: null, post: pastDay })
  h.handler = async (url, method, body) => {
    if (method === 'POST') return server.post!(body!)
    if (url.startsWith('/attendance/corrections')) {
      if (server.classError) throw server.classError
      return server.classDays
    }
    if (url.includes('/attendance-corrections')) return server.termDays
    return Object.entries(server.marks).map(([studentId, status]) => ({ studentId, status }))
  }
})

const posts = () => (h.calls as Call[]).filter((c) => c.method === 'POST').map((c) => c.body!)
const pressed = (name: string, mark: string) =>
  screen.getByRole('button', { name: `Mark ${name} as ${mark}` }).getAttribute('aria-pressed')
const tap = (name: string, mark: string) => fireEvent.click(screen.getByRole('button', { name: `Mark ${name} as ${mark}` }))
const dialog = () => screen.findByRole('dialog', { name: 'Why is this changing?' })

async function open(props: { readOnly?: boolean } = {}) {
  render(<QueryProvider><AttendanceSheet classId={classId} students={STUDENTS} {...props} /></QueryProvider>)
  if (props.readOnly) await screen.findAllByText('Absent')
  else await waitFor(() => expect(pressed('Chikondi Banda', 'Absent')).toBe('true'))
}

describe('the "Edited" marker', () => {
  it('marks only a corrected student, and opens the history of that day', async () => {
    server.classDays = [edited]
    await open()

    const marker = await screen.findByRole('button', { name: 'Edited: show changes for Chikondi Banda' })
    expect(screen.queryByRole('button', { name: /changes for Tadala/ })).not.toBeInTheDocument()
    expect(marker.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(marker)

    const history = screen.getByRole('region', { name: 'Changes for Chikondi Banda' })
    const lines = within(history).getAllByRole('listitem').map((li) => li.textContent)
    expect(lines).toEqual([
      'First marked Absent by Grace Banda, Fri 16 Oct, 08:05',
      'Changed to Present by John Phiri, Sat 17 Oct, 10:00 · Arrived late',
      'Changed to Late by Grace Banda, Sun 18 Oct, 10:00 · Other: Gate list was wrong',
    ])
    fireEvent.click(marker)
    expect(screen.queryByRole('region', { name: 'Changes for Chikondi Banda' })).not.toBeInTheDocument()
  })

  it('shows on the view-only register too', async () => {
    server.classDays = [edited]
    await open({ readOnly: true })
    expect(await screen.findByRole('button', { name: 'Edited: show changes for Chikondi Banda' })).toBeInTheDocument()
  })

  it('lists the student’s other corrected days for the term picked in the header', async () => {
    server.classDays = [edited]
    server.termDays = [edited, { ...edited, attendanceId: 'a9', date: '2026-10-02', changes: [edited.changes[0]!] }]
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Edited: show changes for Chikondi Banda' }))
    fireEvent.click(screen.getByRole('button', { name: 'All changes in Term 1, 2026/2027' }))

    expect(await screen.findByText('Fri 2 Oct: Absent → Present by John Phiri · Arrived late')).toBeInTheDocument()
    expect((h.calls as Call[]).some((c) => c.url === '/students/st1/attendance-corrections?year=2026%2F2027&term=1')).toBe(true)
  })

  it('says when the term has no changes', async () => {
    server.classDays = [edited]
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Edited: show changes for Chikondi Banda' }))
    fireEvent.click(screen.getByRole('button', { name: 'All changes in Term 1, 2026/2027' }))
    expect(await screen.findByText('No changes in Term 1, 2026/2027.')).toBeInTheDocument()
  })

  it('says nothing about history to someone who may not read it', async () => {
    server.classError = new ApiError('Forbidden', 403)
    await open()
    await waitFor(() => expect((h.calls as Call[]).some((c) => c.url.startsWith('/attendance/corrections'))).toBe(true))
    expect(screen.queryByText(/change history/)).not.toBeInTheDocument()
  })

  it('offers to try again when the history cannot load', async () => {
    server.classError = new ApiError('Boom', 500)
    await open()
    expect(await screen.findByText('Couldn’t load the change history.', {}, { timeout: 6000 })).toBeInTheDocument()
    server.classError = null
    server.classDays = [edited]
    fireEvent.click(screen.getByRole('button', { name: 'Retry history' }))
    expect(await screen.findByRole('button', { name: 'Edited: show changes for Chikondi Banda' })).toBeInTheDocument()
  }, 10_000)
})

describe('changing a past day', () => {
  it('asks why, saves with the chosen reason, and shows no error', async () => {
    await open()
    tap('Chikondi Banda', 'Present')

    const box = await dialog()
    expect(within(box).getByText('Chikondi Banda: Absent → Present')).toBeInTheDocument()
    fireEvent.click(within(box).getByRole('button', { name: 'Arrived late' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(2)
    expect(posts()[1]).toMatchObject({ entries: [{ studentId: 'st1', status: 'PRESENT' }], reasonCode: 'ARRIVED_LATE' })
    expect(posts()[1]).not.toHaveProperty('reasonText')
    expect(h.toastError).not.toHaveBeenCalled()
    expect(screen.queryByText(/Failed to save/)).not.toBeInTheDocument()
    await waitFor(() => expect(pressed('Chikondi Banda', 'Present')).toBe('true'))
  })

  it('wants a note for "Other"', async () => {
    await open()
    tap('Chikondi Banda', 'Late')
    const box = await dialog()
    fireEvent.click(within(box).getByRole('button', { name: 'Other' }))

    const save = within(box).getByRole('button', { name: 'Save change' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(within(box).getByLabelText('What is the reason?'), { target: { value: '  Bus broke down ' } })
    fireEvent.click(save)

    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(posts()[1]).toMatchObject({ reasonCode: 'OTHER', reasonText: 'Bus broke down' })
  })

  it('puts the register back as saved when the person cancels', async () => {
    await open()
    tap('Chikondi Banda', 'Present')
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Keep it as it was' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(pressed('Chikondi Banda', 'Absent')).toBe('true')
    expect(pressed('Chikondi Banda', 'Present')).toBe('false')
    expect(posts()).toHaveLength(1)
  })

  it('keeps both of two quick taps and asks once', async () => {
    await open()
    tap('Chikondi Banda', 'Present')
    tap('Tadala Phiri', 'Late')

    const box = await dialog()
    await waitFor(() => expect(within(box).getByText('Tadala Phiri: Absent → Late')).toBeInTheDocument())
    expect(within(box).getByText('Chikondi Banda: Absent → Present')).toBeInTheDocument()
    fireEvent.click(within(box).getByRole('button', { name: 'Marked in error' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(server.marks).toEqual({ st1: 'PRESENT', st2: 'LATE' })
  })

  it('takes the later of two taps on one student, even when the answers come back out of order', async () => {
    const answers: Array<() => void> = []
    server.post = (body) => new Promise((resolve, reject) => { answers.push(() => { pastDay(body).then(resolve, reject) }) })
    await open()
    tap('Chikondi Banda', 'Present')
    tap('Chikondi Banda', 'Late')
    await waitFor(() => expect(answers).toHaveLength(2))
    await act(async () => { answers[1]!() })
    await act(async () => { answers[0]!() })

    expect(within(await dialog()).getByText('Chikondi Banda: Absent → Late')).toBeInTheDocument()
  })

  /** Holds every POST back until the test lets it through, so answers can arrive late or out of order. */
  function holdAnswers() {
    const answers: Array<() => Promise<void>> = []
    server.post = (body) => new Promise((resolve, reject) => {
      answers.push(() => act(async () => { await pastDay(body).then(resolve, reject) }))
    })
    return answers
  }

  it('still asks about a mark whose answer arrives while the reason is being saved', async () => {
    const answers = holdAnswers()
    await open()
    tap('Chikondi Banda', 'Present')
    tap('Tadala Phiri', 'Late')
    await waitFor(() => expect(answers).toHaveLength(2))
    await answers[0]!()
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Marked in error' }))
    await waitFor(() => expect(answers).toHaveLength(3))
    await answers[1]!() // the second tap is refused only now
    await answers[2]!() // the first one is saved with its reason

    const box = await dialog()
    expect(within(box).getByText('Tadala Phiri: Absent → Late')).toBeInTheDocument()
    expect(within(box).queryByText(/Chikondi Banda/)).not.toBeInTheDocument()
    fireEvent.click(within(box).getByRole('button', { name: 'Arrived late' }))
    await waitFor(() => expect(answers).toHaveLength(4))
    await answers[3]!()

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(server.marks).toEqual({ st1: 'PRESENT', st2: 'LATE' })
  })

  it.each([
    ['the same student', 'Chikondi Banda'],
    ['another student', 'Tadala Phiri'],
  ])('keeps each day’s question apart when %s is tapped on a second day before the answer', async (_, name) => {
    const answers = holdAnswers()
    await open()
    tap('Chikondi Banda', 'Present')
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }))
    await waitFor(() => expect(pressed(name, 'Absent')).toBe('true'))
    tap(name, 'Late')
    await waitFor(() => expect(answers).toHaveLength(2))
    const [firstDay, secondDay] = posts().map((p) => p['date'])
    expect(secondDay).not.toBe(firstDay)
    await answers[0]!()
    await answers[1]!()

    const first = await dialog()
    expect(within(first).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Chikondi Banda: Absent → Present'])
    fireEvent.click(within(first).getByRole('button', { name: 'Marked in error' }))
    await waitFor(() => expect(answers).toHaveLength(3))
    await answers[2]!()
    expect(posts()[2]).toMatchObject({ date: firstDay, entries: [{ studentId: 'st1', status: 'PRESENT' }] })

    const second = await dialog()
    await waitFor(() => expect(within(second).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual([`${name}: Absent → Late`]))
  })

  it('sends the whole of "Mark all present" again, including students not yet marked', async () => {
    server.marks = { st1: 'ABSENT' }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Mark all present' }))
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Marked in error' }))

    await waitFor(() => expect(posts()).toHaveLength(2))
    expect((posts()[1]!['entries'] as Entry[]).map((e) => e.studentId)).toEqual(['st1', 'st2'])
  })

  it('stays open with the message when saving the reason fails', async () => {
    await open()
    tap('Chikondi Banda', 'Present')
    const box = await dialog()
    server.post = async () => { throw new ApiError('An internal server error occurred.', 500) }
    fireEvent.click(within(box).getByRole('button', { name: 'Arrived late' }))

    expect(await within(box).findByRole('alert')).toHaveTextContent('Not saved. Please try again.')
    server.post = pastDay
    fireEvent.click(within(box).getByRole('button', { name: 'Arrived late' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('still rolls the mark back and says so on any other failure', async () => {
    server.post = async () => { throw new ApiError('An internal server error occurred.', 500) }
    await open()
    tap('Chikondi Banda', 'Present')
    expect(await screen.findByText('Failed to save attendance. Please try again.')).toBeInTheDocument()
    expect(pressed('Chikondi Banda', 'Absent')).toBe('true')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(h.toastError).toHaveBeenCalled()
  })
})
