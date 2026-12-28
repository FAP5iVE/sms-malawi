/**
 * Historical Continuity HC-1.5 — the welfare card: "End this need" instead of remove, and "Past needs".
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))

import { WelfareCard } from '@/components/students/WelfareCard'

const current = {
  id: 'n1', type: 'HARD_OF_HEARING', accommodation: 'Front desk', assistiveDevice: 'Hearing aid',
  identifiedAt: '2025-01-10T00:00:00.000Z', createdAt: '2025-01-10T08:00:00.000Z',
}
const past = {
  id: 'n0', type: 'LOW_VISION', accommodation: 'Large print', assistiveDevice: null, identifiedAt: '2024-02-01T00:00:00.000Z',
  createdAt: '2024-02-01T08:00:00.000Z', endedAt: '2025-06-03T08:00:00.000Z', endedReason: 'New glasses', endedBy: 'Head Teacher',
}
const welfare = (supportNeeds: unknown[]) => ({
  studentId: 's1', orphanStatus: 'UNKNOWN', isVulnerable: false, vulnerabilityNote: null, vulnerabilityReviewedAt: null,
  medicalAlert: null, exitNote: null, supportNeeds,
})

let needs: unknown[] = []
let pastRows: unknown[] = []
beforeEach(() => {
  needs = [current]
  pastRows = [{ ...current, endedAt: null, endedReason: null, endedBy: null }, past]
  h.apiFetch.mockReset().mockImplementation(async (path: string) => {
    if (path === '/students/s1/welfare') return welfare(needs)
    if (path === '/students/s1/support-needs?includeEnded=true') return pastRows
    if (path === '/students/s1/support-needs/n1/end') {
      needs = []
      return { ok: true }
    }
    throw new Error(`unexpected request ${path}`)
  })
})

const show = (canEdit = true) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WelfareCard studentId="s1" canEdit={canEdit} />
  </QueryClientProvider>,
)
const endButton = () => screen.findByRole('button', { name: 'End this need' })
const pastToggle = () => screen.findByRole('button', { name: 'Past needs' })
const posts = () => h.apiFetch.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'POST')

describe('ending a special need', () => {
  it('replaces removing one', async () => {
    show()

    expect(await endButton()).toBeTruthy()
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull()
  })

  it('says the need stays on record, and sends the reason', async () => {
    show()
    fireEvent.click(await endButton())

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/Past needs stay on record/)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Reason for ending'), { target: { value: '  Surgery went well ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'End need' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(posts()).toEqual([['/students/s1/support-needs/n1/end', { method: 'POST', body: '{"endedReason":"Surgery went well"}' }]])
    expect(await screen.findByText('None recorded.')).toBeTruthy()
  })

  it('asks for a reason before sending anything', async () => {
    show()
    fireEvent.click(await endButton())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'End need' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Say why this need is ending.')
    expect(posts()).toEqual([])
  })

  it('keeps the dialog and shows why when it cannot be saved', async () => {
    show()
    fireEvent.click(await endButton())
    h.apiFetch.mockRejectedValueOnce(new Error('This need has already ended.'))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason for ending'), { target: { value: 'Done' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'End need' }))

    expect((await within(dialog).findByRole('alert')).textContent).toBe('This need has already ended.')
  })

  it('refreshes the card when someone else ended it first', async () => {
    show()
    fireEvent.click(await endButton())
    h.apiFetch.mockImplementationOnce(async () => {
      needs = []
      throw new Error('This need has already ended.')
    })
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reason for ending'), { target: { value: 'Done' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'End need' }))

    expect(await screen.findByText('None recorded.')).toBeTruthy()
    expect(within(dialog).getByRole('alert').textContent).toBe('This need has already ended.')
  })

  it('is not offered to someone who may only view', async () => {
    show(false)

    expect(await pastToggle()).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'End this need' })).toBeNull()
  })
})

describe('past needs', () => {
  it('are not fetched until asked for', async () => {
    show()

    expect((await pastToggle()).getAttribute('aria-expanded')).toBe('false')
    expect(h.apiFetch).toHaveBeenCalledTimes(1)
  })

  it('show when each ended, why and by whom, without the current ones', async () => {
    show(false)
    fireEvent.click(await pastToggle())

    const list = await screen.findByRole('list', { name: 'Past needs' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0]!.textContent).toContain('Low vision')
    expect(items[0]!.textContent).toContain('Accommodation: Large print')
    expect(items[0]!.textContent).toContain('Ended 3 Jun 2025 by Head Teacher')
    expect(items[0]!.textContent).toContain('Reason: New glasses')
  })

  it('say so when there are none', async () => {
    pastRows = []
    show()
    fireEvent.click(await pastToggle())

    expect(await screen.findByText('No past needs.')).toBeTruthy()
  })

  it('offer to try again when they cannot be loaded', async () => {
    show()
    const toggle = await pastToggle()
    h.apiFetch.mockRejectedValueOnce(new Error('Offline.'))
    fireEvent.click(toggle)

    expect((await screen.findByRole('alert')).textContent).toContain('Past needs could not be loaded.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Past needs' })).toBeTruthy()
  })
})
