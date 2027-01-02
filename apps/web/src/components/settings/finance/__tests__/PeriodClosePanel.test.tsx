/**
 * apps/web/src/components/settings/finance/__tests__/PeriodClosePanel.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P8-03 (Part 5 §4.3). The close panel against a stand-in API: the checklist and what
 *   blocks the close, who is offered which action, the reason the closer must give when they prepared work in the
 *   month, accepted unpaid payroll, and the reopen reason.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn(), pdf: vi.fn() }))
const rights = vi.hoisted(() => ({ gates: new Set<string>() }))

vi.mock('@/lib/api-client', async (original) => ({ ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch }))
vi.mock('@/lib/openFinancePdf', () => ({ openFinancePdf: api.pdf }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (gate: string) => rights.gates.has(gate) }) }))

import type { FinancialPeriodRow } from '@/hooks/useFinanceLedger'
import type { CloseChecklist } from '@shared/types/finance-period-close'
import { PeriodClosePanel } from '../PeriodClosePanel'

const period = (status: FinancialPeriodRow['status']): FinancialPeriodRow => ({
  id: 'p1', startDate: '2026-10-01', endDate: '2026-10-31', fiscalYear: 2026, status,
  closedAt: status === 'CLOSED' ? '2026-11-05T08:00:00Z' : null, reopenReason: null, reopenedAt: null,
})

const checklist = (over: Partial<CloseChecklist> = {}): CloseChecklist => ({
  periodId: 'p1', startDate: '2026-10-01', endDate: '2026-10-31', status: 'OPEN',
  items: [
    { key: 'PERIOD_ENDED', label: 'The month has ended', status: 'PASS', blocking: true, detail: 'The month ended on 2026-10-31.', screen: 'periods' },
    { key: 'RECONCILED', label: 'Bank and mobile money accounts reconciled to the month end', status: 'FAIL', blocking: true, detail: 'Not reconciled to 2026-10-31: Airtel Money.', screen: 'reconciliation' },
  ],
  unpaidPayrollRuns: [], canSoftClose: true, canClose: false, blockers: ['Not reconciled to 2026-10-31: Airtel Money.'],
  evaluatedAt: '2026-11-05T08:00:00Z', preparedBySelf: null, ...over,
})

function mount(status: FinancialPeriodRow['status'], data: CloseChecklist) {
  api.fetch.mockImplementation(async (path: string) => (path.endsWith('/checklist') ? data : { periodId: 'p1', status: 'CLOSED' }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><PeriodClosePanel period={period(status)} monthLabel="October 2026" /></QueryClientProvider>)
}
const posts = () => api.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')

beforeEach(() => {
  vi.clearAllMocks()
  rights.gates = new Set(['period.softClose', 'period.close', 'period.reopen'])
})

describe('Period close panel', () => {
  it('lists the checklist and keeps Close month off while something blocks it', async () => {
    mount('OPEN', checklist())
    expect(await screen.findByText(/Airtel Money/)).toBeTruthy()
    expect(screen.getByText(/Go to Reconciliation/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close month' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Start closing' })).toHaveProperty('disabled', false)
  })

  it('links each open item to its screen, and runs the fee income release from the checklist', async () => {
    rights.gates = new Set(['revenue.release'])
    mount('OPEN', checklist({
      items: [
        { key: 'RECONCILED', label: 'Accounts reconciled', status: 'FAIL', blocking: true, detail: 'Not reconciled.', screen: 'reconciliation' },
        { key: 'DEFERRED_INCOME', label: 'Deferred income released', status: 'FAIL', blocking: true, detail: '2 fee lines still to recognise.', screen: 'receivables' },
        { key: 'TRIAL_BALANCE', label: 'Trial balance', status: 'PASS', blocking: true, detail: 'Balanced.', screen: 'ledger' },
      ],
    }))
    expect((await screen.findByRole('link', { name: 'Go to Reconciliation' })).getAttribute('href')).toBe('/finances?tab=reconciliation')
    expect(screen.getByRole('link', { name: 'Go to Invoices' }).getAttribute('href')).toBe('/finances?tab=invoices')
    expect(screen.queryByRole('link', { name: 'Go to Ledger' })).toBeNull() // passed
    fireEvent.click(screen.getByRole('button', { name: 'Recognise due fee income now' }))
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]![0]).toBe('/finance-ledger/periods/release-deferred')
  })

  it('offers no action to someone without the gates', async () => {
    rights.gates = new Set()
    mount('OPEN', checklist())
    await screen.findByText(/Airtel Money/)
    expect(screen.queryByRole('button', { name: 'Close month' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start closing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull()
  })

  it('closes with a click when everything has passed', async () => {
    mount('SOFT_CLOSED', checklist({ status: 'SOFT_CLOSED', canClose: true, blockers: [], items: [] }))
    const close = await screen.findByRole('button', { name: 'Close month' })
    await waitFor(() => expect(close).toHaveProperty('disabled', false))
    fireEvent.click(close)
    fireEvent.submit((await screen.findByText('Every item on the checklist has passed.')).closest('form')!)
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]![0]).toBe('/finance-ledger/periods/p1/close')
    expect(JSON.parse(posts()[0]![1].body)).toEqual({})
  })

  it('asks the closer for a reason when they prepared work in the month, and for a note on unpaid payroll', async () => {
    mount('SOFT_CLOSED', checklist({
      status: 'SOFT_CLOSED', canClose: true, blockers: [], items: [],
      preparedBySelf: { reconciliations: 1, manualJournals: 0 },
      unpaidPayrollRuns: [{ runId: 'r1', month: 10, year: 2026, version: 1, toPay: '150.00' }],
    }))
    const close = await screen.findByRole('button', { name: 'Close month' })
    await waitFor(() => expect(close).toHaveProperty('disabled', false))
    fireEvent.click(close)

    const submit = (await screen.findAllByRole('button', { name: 'Close month' })).find((b) => b.getAttribute('type') === 'submit')!
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText(/Why is it left unpaid/), { target: { value: 'Paid by cash next week' } })
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText(/Why are you closing it yourself/), { target: { value: 'Only High Rank on leave cover' } })
    await waitFor(() => expect(submit).toHaveProperty('disabled', false))
    fireEvent.submit(submit.closest('form')!)

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(JSON.parse(posts()[0]![1].body)).toEqual({
      acceptUnpaidRuns: [{ runId: 'r1', note: 'Paid by cash next week' }],
      overrideReason: 'Only High Rank on leave cover',
    })
  })

  it('reopens a closed month only with a reason, and offers the close report', async () => {
    mount('CLOSED', checklist({ status: 'CLOSED' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download close report' }))
    expect(api.pdf).toHaveBeenCalledWith('/finance-ledger/periods/p1/report.pdf')
    expect(screen.queryByRole('button', { name: 'Close month' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    const submit = (await screen.findByRole('button', { name: 'Reopen month' }))
    expect(submit).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText('Why is it being reopened?'), { target: { value: 'Waiver posted to the wrong month' } })
    await waitFor(() => expect(submit).toHaveProperty('disabled', false))
    fireEvent.submit(submit.closest('form')!)
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]![0]).toBe('/finance-ledger/periods/p1/reopen')
    expect(JSON.parse(posts()[0]![1].body)).toEqual({ reason: 'Waiver posted to the wrong month' })
  })
})
