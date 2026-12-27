/**
 * ExitRecord.test.tsx
 * Student 360 SIS-4.2 / 4.4: the profile's Exit record card and the login-sync warning.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const mutate = vi.fn()
let role = 'admin'
let mayView = true

vi.mock('@/hooks/useStudents', () => ({ useResyncStudentLogin: () => ({ mutate, isPending: false }) }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => mayView }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: { role: string }) => unknown) => select({ role }) }))

import { ExitRecordCard } from '../ExitRecordCard'
import { LoginSyncBanner } from '../LoginSyncBanner'

describe('ExitRecordCard', () => {
  it('shows the reason, date, note and what was outstanding, and keeps the note off paper', () => {
    render(
      <ExitRecordCard
        record={{
          reason: 'TRANSFERRED_OUT', date: '2026-03-02', note: 'Moved to Mzuzu',
          clearance: { asOf: '2026-03-02T08:00:00.000Z', fees: { outstanding: '45000.00', openInvoices: 1, unappliedCredit: '0.00' } },
        }}
      />,
    )
    expect(screen.getByText('2 Mar 2026')).toBeTruthy()
    expect(screen.getByText('Moved to Mzuzu').className).toContain('print:hidden')
    expect(screen.getByText(/in unpaid fees/)).toBeTruthy()
  })

  it('says "Not recorded" for an exit with no saved clearance, and leaves out a note the viewer may not see', () => {
    render(<ExitRecordCard record={{ reason: 'OTHER', date: '2026-03-02', clearance: null }} />)
    expect(screen.queryByText('Note')).toBeNull()
    expect(screen.getByText('Not recorded')).toBeTruthy()
  })
})

describe('ExitRecordCard for someone who may not see fees or library loans', () => {
  it('leaves the clearance out rather than calling it "Not recorded"', () => {
    mayView = false
    render(<ExitRecordCard record={{ reason: 'OTHER', date: '2026-03-02', clearance: null }} />)
    expect(screen.queryByText('Outstanding at exit')).toBeNull()
    expect(screen.queryByText('Not recorded')).toBeNull()
    mayView = true
  })
})

describe('LoginSyncBanner', () => {
  beforeEach(() => { mutate.mockReset() })

  it('lets an admin re-sync', () => {
    role = 'admin'
    render(<LoginSyncBanner studentId="s1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Re-sync login' }))
    expect(mutate).toHaveBeenCalled()
  })

  it('tells anyone else to ask an administrator', () => {
    role = 'high_rank'
    render(<LoginSyncBanner studentId="s1" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Ask an administrator')
  })
})
