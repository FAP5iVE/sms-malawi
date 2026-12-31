/**
 * Historical Continuity HC-3.1 — the History list of a staff member, user account or asset.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))

import { EntityHistoryList } from '@/components/history/EntityHistoryList'

const entry = (id: string, sentence: string, changes: unknown[] = []) => ({
  id, at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher', byRole: 'High Rank Staff', sentence, changes,
})
const page = (entries: unknown[], nextCursor: string | null = null) => ({ entries, nextCursor })

const show = () => render(<EntityHistoryList url="/hr/st1/history" />)

beforeEach(() => { h.apiFetch.mockReset().mockResolvedValue(page([])) })

describe('EntityHistoryList', () => {
  it('says who did what and when, with the old and new value', async () => {
    h.apiFetch.mockResolvedValue(page([entry('e1', 'Job title changed: Teacher → Bursar', [
      { field: 'jobTitle', label: 'Job title', from: 'Teacher', to: 'Bursar' },
    ])]))
    show()

    expect(screen.getByText('Loading history…')).toBeTruthy()
    expect(await screen.findByText('Job title changed: Teacher → Bursar')).toBeTruthy()
    expect(h.apiFetch).toHaveBeenCalledWith('/hr/st1/history')
    expect(screen.getByText(/Head Teacher, High Rank Staff · 2 Mar 2026/)).toBeTruthy()
    expect(screen.getByRole('listitem').textContent).toContain('Job title: Teacher→ changed to Bursar')
    expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull()
  })

  it('shows only the new value when there is no old one', async () => {
    h.apiFetch.mockResolvedValue(page([entry('e1', 'Account created', [{ field: 'role', label: 'Role', from: null, to: 'Student' }])]))
    show()

    expect((await screen.findByRole('listitem')).textContent).toContain('Role: Student')
    expect(screen.queryByText(/changed to/)).toBeNull()
  })

  it('says so when nothing is recorded', async () => {
    show()
    expect(await screen.findByText('Nothing recorded yet.')).toBeTruthy()
  })

  it('adds older entries below the ones already shown', async () => {
    h.apiFetch.mockResolvedValueOnce(page([entry('e2', 'Newer')], '2026-03-02T08:00:00.000Z_e2'))
      .mockResolvedValueOnce(page([entry('e1', 'Older')]))
    show()

    fireEvent.click(await screen.findByRole('button', { name: 'Load older' }))

    expect(await screen.findByText('Older')).toBeTruthy()
    expect(screen.getByText('Newer')).toBeTruthy()
    expect(h.apiFetch).toHaveBeenLastCalledWith('/hr/st1/history?before=2026-03-02T08%3A00%3A00.000Z_e2')
    expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull()
  })

  it('keeps the list and lets the older page be asked for again when it fails', async () => {
    h.apiFetch.mockResolvedValueOnce(page([entry('e2', 'Newer')], 'c_e2'))
      .mockRejectedValueOnce(new Error('Offline.'))
      .mockResolvedValueOnce(page([entry('e1', 'Older')]))
    show()

    fireEvent.click(await screen.findByRole('button', { name: 'Load older' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Offline.')
    expect(screen.getByText('Newer')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Load older' }))
    expect(await screen.findByText('Older')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers to try again when it cannot be loaded', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('Offline.')).mockResolvedValueOnce(page([entry('e1', 'Disposed of')]))
    show()

    expect((await screen.findByRole('alert')).textContent).toContain('The history could not be loaded. Offline.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Disposed of')).toBeTruthy()
  })

  it('says it is not allowed, with no retry, when the server refuses', async () => {
    h.apiFetch.mockRejectedValue(Object.assign(new Error('Access denied'), { status: 403 }))
    show()

    expect(await screen.findByText('You do not have permission to see this history.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
