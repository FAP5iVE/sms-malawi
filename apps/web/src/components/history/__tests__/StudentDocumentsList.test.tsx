/**
 * Historical Continuity HC-2.3 — the documents issued to a student, and issuing one again.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), open: vi.fn(async () => {}), error: vi.fn(), success: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))
vi.mock('@/lib/pdfPreview', () => ({ openPdfPreview: h.open }))
vi.mock('sonner', () => ({ toast: { error: h.error, success: h.success } }))

import { StudentDocumentsList } from '@/components/history/StudentDocumentsList'

const card = {
  id: 'd1', kind: 'REPORT_CARD', academicYear: '2025/2026', term: 1, status: 'CURRENT',
  issuedAt: '2026-01-10T08:00:00.000Z', outdated: false, onHold: false, url: '/api/files/report_card_1',
}
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <StudentDocumentsList studentId="s1" />
  </QueryClientProvider>,
)

beforeEach(() => {
  h.apiFetch.mockReset().mockResolvedValue([card])
  h.open.mockClear()
  h.error.mockClear()
  h.success.mockClear()
})

describe('StudentDocumentsList', () => {
  it('opens a current copy and offers no re-issue', async () => {
    show()

    fireEvent.click(await screen.findByRole('button', { name: /^Open Report card, Term 1, 2025\/2026/ }))

    expect(h.apiFetch).toHaveBeenCalledWith('/students/s1/documents')
    expect(h.open).toHaveBeenCalledWith('/api/files/report_card_1')
    expect(screen.getByText(/· Current$/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /again/ })).toBeNull()
  })

  it('issues an out-of-date report card again for its own term', async () => {
    h.apiFetch.mockResolvedValueOnce([{ ...card, outdated: true }]).mockResolvedValueOnce({})
    show()

    fireEvent.click(await screen.findByRole('button', { name: 'Issue Report card, Term 1, 2025/2026 again' }))

    await waitFor(() => expect(h.success).toHaveBeenCalled())
    expect(h.apiFetch).toHaveBeenCalledWith('/exams/report-card', {
      method: 'POST', body: JSON.stringify({ studentId: 's1', academicYear: '2025/2026', term: 1 }),
    })
  })

  it('says why a copy could not be issued again', async () => {
    h.apiFetch.mockResolvedValueOnce([{ ...card, outdated: true }]).mockResolvedValueOnce({ error: 'Storage is down.' })
    show()

    fireEvent.click(await screen.findByRole('button', { name: /again$/ }))

    await waitFor(() => expect(h.error).toHaveBeenCalledWith('Storage is down.'))
  })

  it('explains a reopened term and a replaced copy', async () => {
    h.apiFetch.mockResolvedValue([{ ...card, onHold: true }, { ...card, id: 'd2', status: 'SUPERSEDED' }])
    show()

    expect(await screen.findByText(/Results reopened/)).toBeTruthy()
    expect(screen.getByText(/Replaced by a newer copy/)).toBeTruthy()
  })

  it('says when nothing has been issued, and offers to try again after a failure', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('Offline.')).mockResolvedValue([])
    show()

    expect((await screen.findByRole('alert')).textContent).toContain('Offline.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Nothing has been issued to this student yet.')).toBeTruthy()
  })
})
