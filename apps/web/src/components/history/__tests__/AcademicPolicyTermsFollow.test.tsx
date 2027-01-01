/**
 * Academic policy settings: the term dates table follows the current academic year once it is saved, not while the
 * dropdown merely shows a new one.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('@/lib/api-client', () => ({ apiFetch: h.apiFetch, ApiError: class extends Error {} }))
vi.mock('@/hooks/usePublic', () => ({ usePublicSchoolInfo: () => ({ data: { currentYear: '2025/2026' } }) }))

import { AcademicPolicySettings } from '@/components/settings/AcademicPolicySettings'

let failSave = false
beforeEach(() => {
  failSave = false
  h.apiFetch.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url === '/settings/academic-policy') {
      if (init?.method === 'PATCH' && failSave) throw new Error('Save failed')
      return { current_academic_year: '2025/2026', current_term: '1' }
    }
    return { academicYear: decodeURIComponent(url.split('=')[1]!), terms: [] }
  })
})

const termsRequests = () => h.apiFetch.mock.calls.map((c) => c[0] as string).filter((u) => u.startsWith('/settings/academic-terms'))
const termsYear = () => (screen.getByLabelText('Academic year for term dates') as HTMLSelectElement).value
const pickCurrentYear = async (year: string) => {
  render(<AcademicPolicySettings />)
  await waitFor(() => expect(termsRequests()).toHaveLength(1))
  const current = screen.getByText('Current academic year').parentElement!.querySelector('select')!
  fireEvent.change(current, { target: { value: year } })
}

describe('term dates table and the current academic year', () => {
  it('does not move while the new year is only picked', async () => {
    await pickCurrentYear('2026/2027')
    expect(termsYear()).toBe('2025/2026')
    expect(termsRequests()).toHaveLength(1)
  })

  it('moves as soon as the new year is saved', async () => {
    await pickCurrentYear('2026/2027')
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/ }))
    await waitFor(() => expect(termsYear()).toBe('2026/2027'))
    expect(termsRequests().at(-1)).toBe('/settings/academic-terms?year=2026%2F2027')
  })

  it('stays put when the save fails', async () => {
    failSave = true
    await pickCurrentYear('2026/2027')
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/ }))
    await screen.findByText('Save failed')
    expect(termsYear()).toBe('2025/2026')
  })
})
