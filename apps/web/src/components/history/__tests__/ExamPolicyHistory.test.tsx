/**
 * Historical Continuity HC-1.3 — Exam and grading settings: what one save sends, the reason for a change, and the
 * Policy history drawer.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('@/lib/api-client', () => ({
  apiFetch: h.apiFetch,
  ApiError: class extends Error {
    constructor(message: string, public readonly status: number) { super(message) }
  },
}))

import { ApiError } from '@/lib/api-client'
import { ExamGradingSettings } from '@/components/settings/ExamGradingSettings'

const row = (id: string, examType: string, grade: string, minPercent: number) =>
  ({ id, examType, grade, minPercent, maxPercent: 100, pass: true, label: 'Distinction', displayOrder: 1 })
const SCALES = [row('m1', 'MSCE', '1', 75), row('j1', 'JCE', 'A', 75)]
const EXAM = { promotion_min_average: 35, promotion_required_passes: 5, ca_aggregate_enabled: false, ca_count: 2, ca_weights: [15, 15] }
const before = { minPercent: 75, maxPercent: 100, pass: true, label: 'Distinction' }

type Call = [string, { method?: string; body?: string } | undefined]
const writes = () => (h.apiFetch.mock.calls as Call[]).filter(([, init]) => init?.method)
const sent = (i = 0) => JSON.parse(writes()[i]![1]!.body!) as unknown

/** Answers reads; `onWrite` decides each save. */
let onWrite: (path: string) => unknown
let history: (path: string) => unknown

beforeEach(() => {
  onWrite = (path) => (path.startsWith('/settings/grading-scales') ? SCALES : { ok: true })
  history = () => []
  h.apiFetch.mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method) return onWrite(path)
    if (path === '/settings/grading-scales') return SCALES
    if (path === '/settings/exam') return EXAM
    return history(path)
  })
})

const open = async () => {
  render(<ExamGradingSettings />)
  await screen.findByLabelText('Grade 1 lowest mark')
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const tab = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }))

describe('saving', () => {
  it('sends the changed rows of every exam type in one request, with the reason and what was loaded', async () => {
    await open()
    type('Grade 1 lowest mark', '70')
    tab(/JCE \(Form 2\)/)
    type('Grade A lowest mark', '72')
    type('Reason for change (optional)', 'Board decision')
    save()

    await screen.findByText('Saved')
    expect(writes()).toHaveLength(1)
    expect(writes()[0]![0]).toBe('/settings/grading-scales')
    expect(writes()[0]![1]!.method).toBe('PATCH')
    expect(sent()).toEqual({
      reason: 'Board decision',
      changes: [
        { id: 'm1', ...before, minPercent: 70, expected: before },
        { id: 'j1', ...before, minPercent: 72, expected: before },
      ],
    })
    expect((screen.getByLabelText('Reason for change (optional)') as HTMLInputElement).value).toBe('')
  })

  it('sends only the promotion field that changed', async () => {
    await open()
    type('Minimum average (%)', '40')
    save()

    await screen.findByText('Saved')
    expect(writes()).toHaveLength(1)
    expect(writes()[0]![0]).toBe('/settings/exam')
    expect(sent()).toEqual({ promotion_min_average: 40 })
  })

  it('sends the weights along when continuous assessment is switched on', async () => {
    await open()
    fireEvent.click(screen.getByLabelText(/Aggregate continuous assessments/))
    save()

    await screen.findByText('Saved')
    expect(sent()).toEqual({ ca_aggregate_enabled: true, ca_count: 2, ca_weights: [15, 15] })
  })

  it('sends nothing when nothing changed', async () => {
    await open()
    save()

    expect(await screen.findByText('No changes to save')).toBeTruthy()
    expect(writes()).toHaveLength(0)
  })

  it('names what is not saved yet, including a tab that is not showing', async () => {
    await open()
    type('Grade 1 lowest mark', '70')
    tab(/JCE \(Form 2\)/)

    expect(screen.getByText(/^Not saved yet: MANEB MSCE \(Form 4\)$/)).toBeTruthy()
  })

  it('offers to reload after someone else changed the scale', async () => {
    onWrite = () => { throw new ApiError('Someone else changed the grading scale. Reload and try again.', 409) }
    await open()
    type('Grade 1 lowest mark', '70')
    save()

    expect((await screen.findByRole('alert')).textContent).toContain('Someone else changed the grading scale')
    fireEvent.click(screen.getByRole('button', { name: 'Reload settings' }))
    await waitFor(() => expect((screen.getByLabelText('Grade 1 lowest mark') as HTMLInputElement).value).toBe('75'))
  })

  it('does not send the grading scale again when only the other save failed', async () => {
    const stored = [{ ...SCALES[0]!, minPercent: 70 }, SCALES[1]!]
    onWrite = (path) => {
      if (path === '/settings/grading-scales') return stored
      throw new Error('No connection')
    }
    await open()
    type('Grade 1 lowest mark', '70')
    type('Minimum average (%)', '40')
    save()
    await screen.findByRole('alert')
    save()

    await waitFor(() => expect(writes()).toHaveLength(3))
    expect(writes().map(([path]) => path)).toEqual(['/settings/grading-scales', '/settings/exam', '/settings/exam'])
  })

  it('locks the grade table while saving, so the reply cannot overwrite something typed meanwhile', async () => {
    let finish: (rows: unknown) => void = () => {}
    onWrite = () => new Promise((resolve) => { finish = resolve })
    await open()
    type('Grade 1 lowest mark', '70')
    save()

    const table = screen.getByLabelText('Grade 1 lowest mark').closest('fieldset')!
    await waitFor(() => expect(table.disabled).toBe(true))
    finish(SCALES)
    await waitFor(() => expect(table.disabled).toBe(false))
  })

  it('sends the reason with a reset', async () => {
    await open()
    type('Reason for change (optional)', 'Back to MANEB')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to MANEB defaults' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to defaults' }))

    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(writes()[0]![0]).toBe('/settings/grading-scales/reset')
    expect(sent()).toEqual({ reason: 'Back to MANEB' })
  })
})

describe('when the saved settings cannot be loaded', () => {
  it('shows no made-up values, allows no change, and offers to try again', async () => {
    let failing = true
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method) return onWrite(path)
      if (path === '/settings/grading-scales') return SCALES
      if (failing) throw new Error('Settings are unavailable.')
      return EXAM
    })
    render(<ExamGradingSettings />)

    expect((await screen.findByRole('alert')).textContent).toContain('Settings are unavailable.')
    expect(screen.queryByRole('button', { name: 'Save Settings' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reset to MANEB defaults' })).toBeNull()
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0)

    failing = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload settings' }))
    await screen.findByLabelText('Grade 1 lowest mark')
    expect((screen.getByRole('button', { name: 'Save Settings' }) as HTMLButtonElement).disabled).toBe(false)
    expect(writes()).toHaveLength(0)
  })
})

describe('Policy history', () => {
  const entries = [
    {
      id: 'r2', at: '2026-12-24T08:30:00.000Z', byName: 'Grace Banda', reason: 'Board decision',
      changes: ['MANEB MSCE (Form 4) grade 1 lowest mark: 75% to 70%'],
      sections: [{ title: 'MANEB MSCE (Form 4)', lines: ['Grade 1: 70% to 100%, pass, Distinction'] }],
    },
    {
      id: 'r1', at: '2026-12-24T08:30:00.000Z', byName: null, reason: null, changes: [],
      sections: [{ title: 'MANEB MSCE (Form 4)', lines: ['Grade 1: 75% to 100%, pass, Distinction'] }],
    },
  ]
  const openHistory = async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Policy history' }))
    return screen.findByRole('dialog', { name: 'Policy history' })
  }

  it('shows each version with who, why and what changed', async () => {
    history = () => entries
    const dialog = await openHistory()

    expect(await within(dialog).findByText('Grace Banda', { exact: false })).toBeTruthy()
    expect(within(dialog).getByText('Reason: Board decision')).toBeTruthy()
    expect(within(dialog).getByText('MANEB MSCE (Form 4) grade 1 lowest mark: 75% to 70%')).toBeTruthy()
    expect(within(dialog).getByText('Already in use before changes were recorded')).toBeTruthy()
    expect(within(dialog).getByText('Grade 1: 75% to 100%, pass, Distinction')).toBeTruthy()
    // Malawi time, two hours ahead of the stored time.
    expect(within(dialog).getAllByText(/24 Dec 2026, 10:30/)).toHaveLength(2)
    expect(h.apiFetch).toHaveBeenCalledWith('/grading/policy-revisions?kind=GRADING_SCALE')
  })

  it('switches between the kinds of policy', async () => {
    const dialog = await openHistory()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Promotion rules' }))

    await waitFor(() => expect(h.apiFetch).toHaveBeenCalledWith('/grading/policy-revisions?kind=PROMOTION_RULES'))
  })

  it('says so when nothing has been recorded', async () => {
    const dialog = await openHistory()

    expect(await within(dialog).findByText(/No changes recorded yet/)).toBeTruthy()
  })

  it('offers to try again when it cannot be loaded', async () => {
    history = () => { throw new Error('No connection') }
    const dialog = await openHistory()
    expect((await within(dialog).findByRole('alert')).textContent).toContain('No connection')

    history = () => entries
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))

    expect(await within(dialog).findByText('Reason: Board decision')).toBeTruthy()
  })
})
