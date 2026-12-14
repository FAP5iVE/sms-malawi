/**
 * TransfersTab.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-01: which buttons each person is offered for each state, what the
 *   dialogs send, and that no status is ever shown as its stored code.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const h = vi.hoisted(() => ({
  gates: new Set<string>(),
  uid: 'finance-1',
  rows: [] as unknown[],
  accounts: [] as unknown[],
  start: vi.fn(),
  send: vi.fn(),
  receive: vi.fn(),
  decide: vi.fn(),
}))

vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (g: string) => h.gates.has(g) }) }))
vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ user: { uid: h.uid } }) }))
vi.mock('@/lib/openFinancePdf', () => ({ openFinancePdf: vi.fn() }))
vi.mock('@/lib/feedback', () => ({ notifyError: vi.fn() }))
vi.mock('@/hooks/useAccountTransfers', () => ({
  TRANSFER_PAGE_SIZE: 25,
  useAccountTransfers: () => ({ data: { rows: h.rows, total: h.rows.length }, isLoading: false, isError: false, refetch: vi.fn() }),
  useTransferAccounts: () => ({ data: h.accounts, isSuccess: true }),
  useStartTransfer: () => ({ mutate: h.start, isPending: false }),
  useSendTransfer: () => ({ mutate: h.send, isPending: false }),
  useReceiveTransfer: () => ({ mutate: h.receive, isPending: false }),
  useTransferDecision: (decision: string) => ({ mutate: (vars: unknown) => h.decide(decision, vars), isPending: false }),
}))

import { CreateAccountTransferSchema, ReceiveAccountTransferSchema, SendAccountTransferSchema } from '@shared/schemas/finance'
import { TransfersTab, expectedCharge } from '../TransfersTab'

const ref = (id: string, category = 'BANK') => ({ id, displayName: id === 'airtel' ? 'Airtel Money' : 'National Bank', category, accountNumberMasked: null })
const row = (over: Record<string, unknown> = {}) => ({
  id: 't1', transferNumber: 'TRF-2026-00001', status: 'PENDING_APPROVAL', from: ref('airtel', 'MOBILE_MONEY'), to: ref('bank'),
  amountSent: '10000.00', expectedFeeAmount: '200.00', feeAmount: null, amountReceived: null, inTransit: true,
  sentReference: null, receivedReference: null, sentDate: null, receivedDate: null, note: null, initiatedByUid: 'finance-1',
  initiatedByName: 'Grace Banda', initiatedAt: '2026-12-14T08:00:00.000Z', approvedByName: null, closedByName: null,
  closedReason: null, reversedByName: null, reversalReason: null, ...over,
})
const option = (id: string, category: string, over: Record<string, unknown> = {}) => ({
  ...ref(id, category), ledgerBalance: '0.00', settlementAccountId: null, settlementDelayDays: null, expectedFeeRule: null,
  supportedMethods: [], ...over,
})

const finance = () => { h.gates = new Set(['transfer.view', 'transfer.manage']); h.uid = 'finance-1' }
const highRank = () => { h.gates = new Set(['transfer.view', 'transfer.approve']); h.uid = 'head-1' }
const button = (name: RegExp) => screen.queryByRole('button', { name })

beforeEach(() => {
  h.rows = [row()]
  h.accounts = [
    option('airtel', 'MOBILE_MONEY', { ledgerBalance: '10000.00', settlementAccountId: 'bank', settlementDelayDays: 1, expectedFeeRule: { percent: 2 } }),
    option('bank', 'BANK'),
  ]
  finance()
  h.start.mockReset(); h.send.mockReset(); h.receive.mockReset(); h.decide.mockReset()
})
afterEach(cleanup)

describe('what each person is offered', () => {
  it('the person who started it may withdraw but not approve', () => {
    render(<TransfersTab />)
    expect(screen.getByText('Waiting for approval', { selector: 'span span' })).toBeTruthy()
    expect(screen.getByText('Someone else approves this.')).toBeTruthy()
    expect(button(/^Approve transfer/)).toBeNull()
    expect(button(/^Withdraw transfer/)).toBeTruthy()
    expect(button(/Transfer advice/)).toBeNull()
  })

  it('another High Rank person approves or rejects, and records nothing', () => {
    highRank()
    render(<TransfersTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve transfer TRF-2026-00001' }))
    expect(h.decide).toHaveBeenCalledWith('approve', { id: 't1' })
    expect(button(/^Reject transfer/)).toBeTruthy()
    expect(button(/^Start transfer/)).toBeNull()
    expect(button(/^Withdraw transfer/)).toBeNull()
  })

  it.each([
    ['APPROVED', /^Record sending of/],
    ['IN_TRANSIT', /^Record arrival of/],
  ])('Finance records the next step of an %s transfer', (status, name) => {
    h.rows = [row({ status })]
    render(<TransfersTab />)
    expect(button(name)).toBeTruthy()
    expect(button(/Transfer advice/)).toBeTruthy()
  })

  it('never shows a stored status code', () => {
    h.rows = ['PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'COMPLETED', 'REJECTED', 'CANCELLED', 'REVERSED']
      .map((status, i) => row({ id: `t${i}`, status }))
    const { container } = render(<TransfersTab />)
    const list = container.querySelectorAll('[data-testid="transfer-row"]')
    expect(list).toHaveLength(7)
    list.forEach((item) => expect(item.textContent).not.toMatch(/[A-Z]{4,}_|APPROVED|COMPLETED|REJECTED|CANCELLED|REVERSED/))
  })
})

describe('what the dialogs send', () => {
  it('“Settle to” starts with the wallet balance, the wallet’s own charge and arrival later', () => {
    h.rows = []
    render(<TransfersTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Settle to National Bank' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start transfer' }))
    expect(h.start.mock.calls[0]![0]).toEqual({
      fromAccountId: 'airtel', toAccountId: 'bank', amountSent: '10000.00', expectedFeeAmount: '200.00', inTransit: true,
    })
    expect(CreateAccountTransferSchema.safeParse(h.start.mock.calls[0]![0]).error).toBeUndefined()
  })

  it.each([
    [true, /^Record sending of/, 'Record sending'],
    [false, /^Record sending of/, 'Record transfer'],
  ])('what is sent for a transfer (in transit %s) passes the server’s own rules', (inTransit, open, submit) => {
    h.rows = [row({ status: 'APPROVED', inTransit })]
    render(<TransfersTab />)
    fireEvent.click(screen.getByRole('button', { name: inTransit ? open : /^Record sending of/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/reference/i, { selector: '#tr-sent-reference' }), { target: { value: 'MP55' } })
    fireEvent.click(within(dialog).getByRole('button', { name: submit }))
    const { id: _id, ...body } = h.send.mock.calls[0]![0] as Record<string, unknown>
    expect(SendAccountTransferSchema.safeParse(body).error).toBeUndefined()
    expect(body.amountReceived).toBe(inTransit ? undefined : '9800.00')
  })

  it('shows what was expected beside what arrived', () => {
    h.rows = [
      row({ status: 'IN_TRANSIT' }),
      row({ id: 't2', status: 'COMPLETED', amountReceived: '9700.00', feeAmount: '300.00' }),
    ]
    render(<TransfersTab />)
    const [waiting, done] = screen.getAllByTestId('transfer-row')
    expect(waiting!.textContent).toMatch(/9,800(\.00)? expected to arrive/)
    expect(done!.textContent).toMatch(/9,700(\.00)? received.*300(\.00)? charge.*200(\.00)? charge was expected/)
  })

  it('records an arrival with the charge worked out', () => {
    h.rows = [row({ status: 'IN_TRANSIT', sentReference: 'MP55', sentDate: '2026-12-10' })]
    render(<TransfersTab />)
    fireEvent.click(screen.getByRole('button', { name: /^Record arrival of/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Amount that arrived (MWK)'), { target: { value: '9750' } })
    expect(within(dialog).getByText(/Charge:/).textContent).toMatch(/250/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record arrival' }))
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ id: 't1', amountReceived: '9750.00' })
    const { id: _id, ...body } = h.receive.mock.calls[0]![0] as Record<string, unknown>
    expect(ReceiveAccountTransferSchema.safeParse(body).error).toBeUndefined()
  })

  it('asks for a reason before rejecting', () => {
    highRank()
    render(<TransfersTab />)
    fireEvent.click(screen.getByRole('button', { name: /^Reject transfer/ }))
    const dialog = screen.getByRole('dialog')
    const reject = within(dialog).getByRole('button', { name: 'Reject transfer' }) as HTMLButtonElement
    expect(reject.disabled).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('Why is it rejected?'), { target: { value: 'Wrong account' } })
    fireEvent.click(reject)
    expect(h.decide).toHaveBeenCalledWith('reject', { id: 't1', reason: 'Wrong account' })
  })
})

describe('the expected charge', () => {
  it('is the percentage plus the flat charge, to the cent', () => {
    expect(expectedCharge({ percent: 1.5, flatAmount: 100 }, 12345.67)).toBe(285.19)
    expect(expectedCharge(null, 100)).toBe(0)
  })
})
