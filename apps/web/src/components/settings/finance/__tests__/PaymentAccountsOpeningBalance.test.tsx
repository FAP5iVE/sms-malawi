/**
 * apps/web/src/components/settings/finance/__tests__/PaymentAccountsOpeningBalance.test.tsx
 *
 * [PLAN]: Finance Hardening Plan P2-06 (Part 5 §4.1). The opening balance dialog against a stand-in API: what the
 *   preparer sends, that the preparer is not offered approval, what another approver can do, and that a posted balance
 *   shows its journal entry and no form.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ fetch: vi.fn(), action: vi.fn() }))
const me = vi.hoisted(() => ({ uid: 'finance-1' }))

vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<typeof import('@/lib/api-client')>()), apiFetch: api.fetch, apiAction: api.action,
}))
vi.mock('@/store/authStore', () => ({ useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { uid: me.uid } }) }))
vi.mock('@/lib/pdfPreview', () => ({ openPdfPreview: vi.fn(async () => undefined) }))

import type { FinancialAccount } from '@/hooks/useFinancialAccounts'
import { PaymentAccountsOpeningBalance } from '../PaymentAccountsOpeningBalance'

const account = {
  id: 'a1', accountCode: 'FA-001', category: 'BANK', displayName: 'Fees account', currency: 'MWK', status: 'ACTIVE',
  openingBalanceDate: '2026-11-30T00:00:00.000Z', openingEntryId: null,
} as unknown as FinancialAccount

const pending = {
  id: 'ob1', financialAccountId: 'a1', asOfDate: '2026-11-30', amount: '5000.00', note: null, status: 'PENDING',
  preparedByUid: 'finance-1', preparedByName: 'Grace Phiri', preparedAt: '2026-12-04T08:00:00Z', decidedByUid: null,
  decidedByName: null, decidedAt: null, decisionNote: null, journalEntryId: null, entryNumber: null,
  evidence: [{ fileName: 'june.pdf', mimeType: 'application/pdf', sizeBytes: 10, url: '/api/files/finance_evidence_x' }],
}

const onDone = vi.fn()
function mount(rights: { prepare: boolean; approve: boolean }, over: Partial<FinancialAccount> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <PaymentAccountsOpeningBalance account={{ ...account, ...over }} rights={rights} onClose={vi.fn()} onDone={onDone} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  me.uid = 'finance-1'
  api.fetch.mockResolvedValue([])
  api.action.mockResolvedValue({ id: 'ob1' })
})

describe('Opening balance dialog', () => {
  it('sends the date, the amount without commas and the evidence file', async () => {
    mount({ prepare: true, approve: false })
    const send = await screen.findByRole('button', { name: 'Send for approval' })
    expect(send).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Balance (MWK)'), { target: { value: '1,250,000.50' } })
    const file = new File(['x'], 'june.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText(/Statement showing this balance/), { target: { files: [file] } })
    await waitFor(() => expect(send).toHaveProperty('disabled', false))
    fireEvent.submit(send.closest('form')!)

    await waitFor(() => expect(api.action).toHaveBeenCalledTimes(1))
    const [, path, init] = api.action.mock.calls[0]!
    expect(path).toBe('/finances/opening-balances')
    const body = init.body as FormData
    expect(body.get('amount')).toBe('1250000.50')
    expect(body.get('asOfDate')).toBe('2026-11-30')
    expect((body.get('file') as File).name).toBe('june.pdf')
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('offers the preparer no approval of their own request', async () => {
    api.fetch.mockResolvedValue([pending])
    mount({ prepare: true, approve: true })
    expect(await screen.findByText(/another approver must decide it/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve and post' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull()
  })

  it('lets another approver open the evidence and approve; rejecting needs a note first', async () => {
    api.fetch.mockResolvedValue([pending])
    me.uid = 'high-1'
    mount({ prepare: false, approve: true })
    expect(await screen.findByRole('button', { name: 'View june.pdf' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'Approve and post' }))
    await waitFor(() => expect(api.action).toHaveBeenCalledWith(
      'opening-balance-approve:ob1', '/finances/opening-balances/ob1/approve', expect.objectContaining({ method: 'POST' })))
  })

  it('shows the journal entry of a posted balance and no form', async () => {
    api.fetch.mockResolvedValue([{ ...pending, status: 'APPROVED', entryNumber: 'JE-2026-000007', decidedAt: '2026-12-05T08:00:00Z', decidedByName: 'Head' }])
    mount({ prepare: true, approve: true }, { openingEntryId: 'je1' })
    expect(await screen.findByText('JE-2026-000007')).toBeTruthy()
    expect(screen.queryByLabelText('Balance (MWK)')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send for approval' })).toBeNull()
  })
})
