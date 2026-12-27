/**
 * Historical Continuity HC-1.4 — "Edit history" on a student's profile.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch }))

import { IdentityEditHistory } from '@/components/history/IdentityEditHistory'

const change = (field: string, label: string, from: string | null, to: string | null) => ({ field, label, from, to })
const revision = {
  id: 'r1', at: '2026-03-02T08:00:00.000Z', by: 'Head Teacher',
  changes: [
    change('village', 'Village', 'Old village', 'New village'),
    change('email', 'Email', null, 'mary@example.mw'),
    change('dateOfBirth', 'Date of birth', '2009-03-14', '2009-04-14'),
    change('sex', 'Sex', 'MALE', 'FEMALE'),
    change('nrbNumber', 'NRB number', null, null),
  ],
}

beforeEach(() => { h.apiFetch.mockReset().mockResolvedValue([revision]) })

const show = () => render(<IdentityEditHistory studentId="s1" updatedAt="2026-03-02T08:00:00.000Z" />)
const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Edit history' }))

describe('IdentityEditHistory', () => {
  it('reads nothing until it is opened', () => {
    show()
    expect(screen.getByRole('button', { name: 'Edit history' }).getAttribute('aria-expanded')).toBe('false')
    expect(h.apiFetch).not.toHaveBeenCalled()
  })

  it('shows who changed what, from what to what', async () => {
    show()
    toggle()

    expect(await screen.findByText(/Head Teacher/)).toBeTruthy()
    expect(h.apiFetch).toHaveBeenCalledWith('/students/s1/identity-revisions')
    const lines = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(lines).toContain('Village: Old village → changed to New village')
    expect(lines).toContain('Email: Not recorded → changed to mary@example.mw')
    expect(lines).toContain('Date of birth: 14 March 2009 → changed to 14 April 2009')
    expect(lines).toContain('Sex: Male → changed to Female')
    expect(lines).toContain('NRB number changed (the number is not kept here)')
  })

  it('says so when there is nothing to show', async () => {
    h.apiFetch.mockResolvedValue([])
    show()
    toggle()
    expect(await screen.findByText(/No changes recorded yet/)).toBeTruthy()
  })

  it('offers to try again when it cannot be loaded', async () => {
    h.apiFetch.mockRejectedValueOnce(new Error('Offline.'))
    show()
    toggle()

    expect((await screen.findByRole('alert')).textContent).toContain('Offline.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/Head Teacher/)).toBeTruthy()
  })

  it('reads again after the record has been edited', async () => {
    const view = show()
    toggle()
    await screen.findByText(/Head Teacher/)

    view.rerender(<IdentityEditHistory studentId="s1" updatedAt="2026-03-03T09:00:00.000Z" />)

    await vi.waitFor(() => expect(h.apiFetch).toHaveBeenCalledTimes(2))
  })
})
