/**
 * Historical Continuity HC-1.1 — Academic policy settings holds two sets of term dates for different purposes;
 * each must say what it drives, and the per-year table must open on the school's current year.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ table: vi.fn() }))

// A plain function: the shared setup resets vi.fn implementations between tests.
vi.mock('@/lib/api-client', () => ({ apiFetch: async () => ({ current_academic_year: '2024/2025' }) }))
vi.mock('@/components/shared/AcademicYearSelect', () => ({ AcademicYearSelect: () => null }))
vi.mock('@/components/history/AcademicTermsTable', () => ({
  AcademicTermsTable: (props: { initialYear: string }) => { h.table(props); return <div data-testid="terms-table" /> },
}))

import { AcademicPolicySettings } from '@/components/settings/AcademicPolicySettings'

describe('AcademicPolicySettings term dates', () => {
  it('names what the older fields drive and hosts the per-year table outside the policy form', async () => {
    render(<AcademicPolicySettings />)
    const table = await screen.findByTestId('terms-table')

    expect(screen.getByRole('heading', { name: 'Calendar, report card and finance term dates' })).toBeInTheDocument()
    // "Registers" would read as attendance registers, which do not use these dates.
    expect(screen.queryByText(/register/i)).not.toBeInTheDocument()
    expect(screen.getByText(/fee revenue recognition and finance reports\./)).toBeInTheDocument()
    expect(screen.getByText(/Attendance totals use the academic term dates by year, below\./)).toBeInTheDocument()
    expect(table.closest('form')).toBeNull()
    expect(h.table).toHaveBeenLastCalledWith({ initialYear: '2024/2025' })
  })
})
