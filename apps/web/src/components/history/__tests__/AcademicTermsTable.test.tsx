/**
 * Historical Continuity HC-1.1 — the Terms table in Academic policy settings (Part 6 row B1): what it shows, what it
 * saves, and its loading, empty, error and denied states.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('@/lib/api-client', () => ({
  apiFetch: h.apiFetch,
  ApiError: class extends Error {
    constructor(message: string, public readonly status: number) { super(message) }
  },
}))
vi.mock('@/hooks/usePublic', () => ({ usePublicSchoolInfo: () => ({ data: { currentYear: '2025/2026' } }) }))

import { ApiError } from '@/lib/api-client'
import { AcademicTermsTable } from '../AcademicTermsTable'

const DEFAULTS = [['2025-09-01', '2025-12-15'], ['2026-01-10', '2026-04-15'], ['2026-05-05', '2026-07-25']]
const calendar = (entered: Record<number, [string, string]> = {}, academicYear = '2025/2026') => ({
  academicYear,
  terms: DEFAULTS.map(([start, end], i) => ({
    term: i + 1,
    startDate: entered[i + 1]?.[0] ?? start,
    endDate: entered[i + 1]?.[1] ?? end,
    source: entered[i + 1] ? 'entered' : 'default',
    defaultStartDate: start,
    defaultEndDate: end,
  })),
})

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const save = () => screen.getByRole('button', { name: 'Save term dates' }) as HTMLButtonElement
const sentTerms = () => JSON.parse((h.apiFetch.mock.calls.at(-1)![1] as { body: string }).body) as unknown
const open = async (entered: Record<number, [string, string]> = {}) => {
  h.apiFetch.mockResolvedValueOnce(calendar(entered))
  render(<AcademicTermsTable currentYear="2025/2026" />)
  await screen.findByLabelText('Term 1 start date')
}

beforeEach(() => { h.apiFetch.mockReset() })

describe('AcademicTermsTable', () => {
  it('says it is loading', () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}))
    render(<AcademicTermsTable currentYear="2025/2026" />)
    expect(screen.getByText('Loading term dates…')).toBeInTheDocument()
  })

  it('shows the default dates and says none have been entered', async () => {
    await open()
    expect(h.apiFetch).toHaveBeenCalledWith('/settings/academic-terms?year=2025%2F2026')
    expect(input('Term 1 start date').value).toBe('2025-09-01')
    expect(input('Term 3 end date').value).toBe('2026-07-25')
    expect(screen.getByText('No dates entered for 2025/2026. The default dates below are in use.')).toBeInTheDocument()
    expect(screen.getAllByText('Default')).toHaveLength(3)
    expect(save().disabled).toBe(true)
  })

  it('saves only the terms the school has entered', async () => {
    await open()
    fireEvent.change(input('Term 1 start date'), { target: { value: '2025-09-08' } })
    h.apiFetch.mockResolvedValueOnce(calendar({ 1: ['2025-09-08', '2025-12-15'] }))
    fireEvent.click(save())

    await screen.findByText('Saved')
    expect(h.apiFetch.mock.calls.at(-1)![0]).toBe('/settings/academic-terms?year=2025%2F2026')
    expect((h.apiFetch.mock.calls.at(-1)![1] as { method: string }).method).toBe('PUT')
    expect(sentTerms()).toEqual({ terms: [{ term: 1, startDate: '2025-09-08', endDate: '2025-12-15' }], expected: [] })
    expect(screen.getByText('Entered')).toBeInTheDocument()
    expect(save().disabled).toBe(true)
  })

  it('can enter a term with its default dates unchanged', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm dates for Term 2' }))
    h.apiFetch.mockResolvedValueOnce(calendar({ 2: ['2026-01-10', '2026-04-15'] }))
    fireEvent.click(save())
    await screen.findByText('Saved')
    expect(sentTerms()).toEqual({ terms: [{ term: 2, startDate: '2026-01-10', endDate: '2026-04-15' }], expected: [] })
  })

  it('removes an entered term so the default dates apply again', async () => {
    await open({ 1: ['2025-09-08', '2025-12-19'] })
    fireEvent.click(screen.getByRole('button', { name: 'Use default dates for Term 1' }))
    expect(input('Term 1 start date').value).toBe('2025-09-01')
    h.apiFetch.mockResolvedValueOnce(calendar())
    fireEvent.click(save())
    await screen.findByText('Saved')
    expect(sentTerms()).toEqual({ terms: [], expected: [{ term: 1, startDate: '2025-09-08', endDate: '2025-12-19' }] })
  })

  it('keeps what was typed and shows the reason when the server refuses', async () => {
    await open()
    fireEvent.change(input('Term 1 end date'), { target: { value: '2026-01-20' } })
    h.apiFetch.mockRejectedValueOnce(new ApiError('Term 2 must start after Term 1 ends.', 400))
    fireEvent.click(save())

    expect((await screen.findByRole('alert')).textContent).toBe('Term 2 must start after Term 1 ends.')
    expect(input('Term 1 end date').value).toBe('2026-01-20')
    expect(save().disabled).toBe(false)
  })

  it('offers to reload when someone else saved first', async () => {
    await open()
    fireEvent.change(input('Term 1 start date'), { target: { value: '2025-09-08' } })
    h.apiFetch.mockRejectedValueOnce(new ApiError('Someone else changed these term dates. Reload and try again.', 409))
    fireEvent.click(save())
    h.apiFetch.mockResolvedValueOnce(calendar({ 2: ['2026-01-05', '2026-04-03'] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reload term dates' }))
    await waitFor(() => expect(input('Term 2 start date').value).toBe('2026-01-05'))
    expect(input('Term 1 start date').value).toBe('2025-09-01')
  })

  it('holds the year while there are unsaved changes, and can undo them', async () => {
    await open()
    const year = screen.getByLabelText('Academic year for term dates') as HTMLSelectElement
    fireEvent.change(input('Term 1 start date'), { target: { value: '2025-09-08' } })
    expect(year.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }))
    expect(input('Term 1 start date').value).toBe('2025-09-01')
    expect(year.disabled).toBe(false)
  })

  it('loads another year when one is chosen', async () => {
    await open()
    h.apiFetch.mockResolvedValueOnce(calendar({}, '2024/2025'))
    fireEvent.change(screen.getByLabelText('Academic year for term dates'), { target: { value: '2024/2025' } })
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith('/settings/academic-terms?year=2024%2F2025'))
    expect(await screen.findByText('No dates entered for 2024/2025. The default dates below are in use.')).toBeInTheDocument()
  })

  it('says so when the person may not see term dates', async () => {
    h.apiFetch.mockRejectedValueOnce(new ApiError('Access denied for your role', 403))
    render(<AcademicTermsTable currentYear="2025/2026" />)
    expect(await screen.findByText('You do not have access to term dates.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('offers to try again when loading fails', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('Network error'))
    render(<AcademicTermsTable currentYear="2025/2026" />)
    expect((await screen.findByRole('alert')).textContent).toContain('Network error')
    h.apiFetch.mockResolvedValueOnce(calendar())
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Term 1 start date')).toBeInTheDocument()
  })

  it('falls back to this year when the stored current year is blank', async () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}))
    render(<AcademicTermsTable currentYear="" />)
    expect(h.apiFetch.mock.calls[0]![0]).toMatch(/year=\d{4}%2F\d{4}$/)
  })
})

describe('AcademicTermsTable follows the saved current year', () => {
  const chosen = () => (screen.getByLabelText('Academic year for term dates') as HTMLSelectElement).value
  const openFollowing = async () => {
    h.apiFetch.mockResolvedValueOnce(calendar())
    const view = render(<AcademicTermsTable currentYear="2025/2026" />)
    await screen.findByLabelText('Term 1 start date')
    return (year: string) => view.rerender(<AcademicTermsTable currentYear={year} />)
  }
  const next = () => calendar({}, '2027/2028')

  it('moves to the new year and loads its dates', async () => {
    const setCurrent = await openFollowing()
    h.apiFetch.mockResolvedValueOnce(next())
    setCurrent('2027/2028')

    expect(chosen()).toBe('2027/2028')
    expect(await screen.findByText('No dates entered for 2027/2028. The default dates below are in use.')).toBeInTheDocument()
    expect(h.apiFetch).toHaveBeenLastCalledWith('/settings/academic-terms?year=2027%2F2028')
  })

  it('waits while dates are unsaved, and moves once they are undone', async () => {
    const setCurrent = await openFollowing()
    fireEvent.change(input('Term 1 start date'), { target: { value: '2025-09-08' } })
    setCurrent('2027/2028')

    expect(chosen()).toBe('2025/2026')
    expect(input('Term 1 start date').value).toBe('2025-09-08')
    h.apiFetch.mockResolvedValueOnce(next())
    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }))
    await waitFor(() => expect(chosen()).toBe('2027/2028'))
  })

  it('moves once unsaved dates are saved', async () => {
    const setCurrent = await openFollowing()
    fireEvent.change(input('Term 1 start date'), { target: { value: '2025-09-08' } })
    setCurrent('2027/2028')
    h.apiFetch.mockResolvedValueOnce(calendar({ 1: ['2025-09-08', '2025-12-15'] })).mockResolvedValueOnce(next())
    fireEvent.click(save())

    await waitFor(() => expect(chosen()).toBe('2027/2028'))
    expect(h.apiFetch.mock.calls.map((c) => c[0])).toEqual([
      '/settings/academic-terms?year=2025%2F2026', '/settings/academic-terms?year=2025%2F2026', '/settings/academic-terms?year=2027%2F2028',
    ])
  })

  it('leaves a year the person picked when the current year has not changed', async () => {
    const setCurrent = await openFollowing()
    h.apiFetch.mockResolvedValueOnce(calendar({}, '2024/2025'))
    fireEvent.change(screen.getByLabelText('Academic year for term dates'), { target: { value: '2024/2025' } })
    setCurrent('2025/2026')
    expect(chosen()).toBe('2024/2025')
  })
})

