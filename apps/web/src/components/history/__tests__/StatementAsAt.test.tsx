/**
 * Historical Continuity HC-4.1: the as-at statement picker on the Accounts tab.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ v2: true as boolean | undefined, may: true, open: vi.fn(), notify: vi.fn() }))
vi.mock('@/hooks/useReceivables', () => ({ useReceivablesV2: () => h.v2 }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => gate === 'balance.view' && h.may }) }))
vi.mock('@/hooks/useViewingPeriod', () => ({ useEffectiveViewingPeriod: () => ({ academicYear: '2025/2026', term: 2 }) }))
vi.mock('@/hooks/usePublic', () => ({ usePublicSchoolInfo: () => ({ data: { currentYear: '2026/2027' } }) }))
vi.mock('@/lib/openFinancePdf', () => ({ openFinancePdf: h.open }))
vi.mock('@/lib/feedback', () => ({ notifyError: h.notify }))

import { todayInSchool } from '@shared/utils/assignment'
import { StatementAsAt } from '../StatementAsAt'

beforeEach(() => {
  h.v2 = true
  h.may = true
  h.open.mockReset().mockResolvedValue(undefined)
  h.notify.mockReset()
})

const draw = () => render(<StatementAsAt studentId="s 1" />)
const button = () => screen.getByRole('button', { name: /Statement on this date/ }) as HTMLButtonElement
const date = () => screen.getByLabelText('As at') as HTMLInputElement

describe('StatementAsAt', () => {
  it.each([
    ['the new receivables rules are off', () => { h.v2 = false }],
    ['the rules are not known yet', () => { h.v2 = undefined }],
    ['the viewer may not see balances', () => { h.may = false }],
  ])('draws nothing when %s', (_name, arrange) => {
    arrange()
    expect(draw().container.innerHTML).toBe('')
  })

  it('starts on today and the term being viewed', async () => {
    draw()
    expect(date().value).toBe(todayInSchool())
    expect(date().max).toBe(todayInSchool())
    fireEvent.click(button())
    await waitFor(() => expect(h.open).toHaveBeenCalledWith(
      `/finances/statements/s%201?academicYear=2025%2F2026&term=2&asAt=${todayInSchool()}`,
    ))
  })

  it('asks for the date, year and term chosen', async () => {
    draw()
    fireEvent.change(date(), { target: { value: '2025-03-01' } })
    fireEvent.change(screen.getByLabelText('Academic year'), { target: { value: '2024/2025' } })
    fireEvent.change(screen.getByLabelText('Term'), { target: { value: '3' } })
    fireEvent.click(button())
    await waitFor(() => expect(h.open).toHaveBeenCalledWith(
      '/finances/statements/s%201?academicYear=2024%2F2025&term=3&asAt=2025-03-01',
    ))
  })

  it('will not ask without a date', () => {
    draw()
    fireEvent.change(date(), { target: { value: '' } })
    expect(button().disabled).toBe(true)
  })

  it('will not ask for a day that has not come', () => {
    draw()
    fireEvent.change(date(), { target: { value: '2999-01-01' } })
    expect(button().disabled).toBe(true)
    expect(screen.getByText('Choose today or an earlier day.')).toBeTruthy()
  })

  it('says why when the statement cannot be opened, and can be tried again', async () => {
    const failure = new Error('That term had not been invoiced for this student by that date.')
    h.open.mockRejectedValue(failure)
    draw()
    fireEvent.click(button())
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith('Could not open the statement', failure))
    await waitFor(() => expect(button().disabled).toBe(false))
  })
})
