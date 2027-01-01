/**
 * Historical Continuity HC-2.2 — the version history of one student's term results.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), permissions: new Set<string>() }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: (p: string) => h.permissions.has(p) }) }))

import { ResultVersionHistory } from '@/components/history/ResultVersionHistory'

const version = (n: number, over: object = {}) => ({
  version: n, finalisedAt: '2026-01-10T08:00:00.000Z', finalisedBy: 'John Mwale', reasons: [], current: false,
  className: 'Form 3A', ...over,
})
const comparison = {
  from: { version: 1, finalisedAt: '2026-01-10T08:00:00.000Z', className: 'Form 3A', scaleRecordedAt: '2026-01-01T08:00:00.000Z' },
  to: { version: 2, finalisedAt: '2026-02-10T08:00:00.000Z', className: 'Form 3A', scaleRecordedAt: '2026-01-01T08:00:00.000Z' },
  details: [{ label: 'Position', from: '2 of 40', to: '1 of 40' }],
  subjects: [{ subject: 'Mathematics', from: '75%, grade 2, pass', to: '92%, grade 1, pass' }],
  gradingScale: [],
}
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ResultVersionHistory studentId="s1" academicYear="2025/2026" term={1} />
  </QueryClientProvider>,
)

beforeEach(() => {
  h.permissions = new Set(['exam.viewAllResults'])
  h.apiFetch.mockReset().mockImplementation(async (url: string) => (url.includes('/compare')
    ? comparison
    : [version(2, { current: true, reasons: ['Wrong script'] }), version(1)]))
})

const BASE = '/students/s1/result-versions'
const PERIOD = 'academicYear=2025%2F2026&term=1'

describe('ResultVersionHistory', () => {
  it('shows nothing, and asks for nothing, without permission', () => {
    h.permissions = new Set()
    const { container } = show()

    expect(container.textContent).toBe('')
    expect(h.apiFetch).not.toHaveBeenCalled()
  })

  it('lists the versions with who finalised them and why', async () => {
    show()

    expect(await screen.findByText('Version 2 (current)')).toBeTruthy()
    expect(screen.getByText('Version 1')).toBeTruthy()
    expect(screen.getByText('Reason: Wrong script')).toBeTruthy()
    expect(screen.getAllByText('10 Jan 2026 by John Mwale')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /^Compare/ })).toHaveLength(1)
    expect(h.apiFetch).toHaveBeenCalledWith(`${BASE}?${PERIOD}`)
  })

  it('compares a version with the one before it', async () => {
    show()

    fireEvent.click(await screen.findByRole('button', { name: 'Compare with version 1' }))

    expect(await screen.findByText('Mathematics')).toBeTruthy()
    expect(screen.getByText('92%, grade 1, pass')).toBeTruthy()
    expect(screen.getByText('1 of 40')).toBeTruthy()
    expect(screen.getByText('Same grading scale in both versions.')).toBeTruthy()
    expect(h.apiFetch).toHaveBeenCalledWith(`${BASE}/compare?${PERIOD}&from=1&to=2`)
  })

  it('says when the results were reopened and when there are none', async () => {
    h.apiFetch.mockResolvedValue([version(1)])
    const first = show()
    expect(await screen.findByText(/not been finalised again/)).toBeTruthy()
    first.unmount()

    h.apiFetch.mockResolvedValue([])
    show()
    expect(await screen.findByText('No finalised results for this term yet.')).toBeTruthy()
  })

  it('offers to try again after a failure', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('Offline.')).mockResolvedValue([])
    show()

    expect((await screen.findByRole('alert')).textContent).toContain('Offline.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No finalised results for this term yet.')).toBeTruthy()
  })
})
