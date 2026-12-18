/**
 * CashbookTab.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-04: what each person is offered for a cash count, what every dialog
 *   sends (parsed with the server's own Zod rules), what the cashbook shows and what the download asks for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const h = vi.hoisted(() => ({
  gates: new Set<string>(),
  uid: 'finance-1',
  accounts: [] as unknown[],
  book: null as unknown,
  bookArgs: [] as unknown[][],
  counts: [] as unknown[],
  options: null as unknown,
  record: vi.fn(),
  decide: vi.fn(),
  exporting: vi.fn(),
  exportResult: null as unknown,
  download: vi.fn(),
}))

vi.mock('@/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ user: { uid: h.uid } }) }))
vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ can: (g: string) => h.gates.has(g) }) }))
vi.mock('@/lib/csv', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/csv')>()),
  downloadCsv: (...args: unknown[]) => h.download(...args),
}))
vi.mock('@/hooks/useCashbook', () => {
  const query = (data: unknown) => ({ data, isLoading: false, isError: false, refetch: vi.fn() })
  return {
    CASHBOOK_PAGE_SIZE: 50,
    CASH_COUNT_PAGE_SIZE: 25,
    useCashbookAccounts: () => query(h.accounts),
    useCashbook: (...args: unknown[]) => { h.bookArgs.push(args); return query(h.book) },
    useCashbookExport: () => ({
      mutate: (vars: unknown, options?: { onSuccess?: (r: unknown) => void }) => { h.exporting(vars); options?.onSuccess?.(h.exportResult) },
      isPending: false,
    }),
    useCashCounts: () => query({ rows: h.counts, total: h.counts.length, page: 1, pageSize: 25 }),
    useCashCountOptions: () => query(h.options),
    useRecordCashCount: () => ({ mutate: h.record, isPending: false }),
    useDecideCashCount: (decision: string) => ({
      mutate: (vars: unknown, options?: unknown) => h.decide(decision, vars, options), isPending: false,
    }),
  }
})

import { CashbookTab } from '@/components/finances/CashbookTab'
import { CashbookQuerySchema, CashCountReasonSchema, DecideCashCountSchema, RecordCashCountSchema } from '@shared/schemas/finance'

const FINANCE = ['cashbook.view', 'cashCount.view', 'cashCount.record']
const HIGH_RANK = ['cashbook.view', 'cashCount.view', 'cashCount.approve']
const BOTH = [...FINANCE, 'cashCount.approve']

const count = (over: Record<string, unknown> = {}) => ({
  id: 'c1', countNumber: 'CC-2026-001', financialAccountId: 'box-1', accountName: 'Office cash box',
  countDate: '2026-12-10', countedAt: '2026-12-10T08:00:00.000Z', countedAmount: '900.00', ledgerBalance: '1150.00',
  variance: '-250.00', varianceReason: 'A receipt is missing', status: 'IN_REVIEW',
  countedByUid: 'finance-1', countedByName: 'Grace Banda', witnessUid: 'staff-2', witnessName: 'John Phiri',
  approvedByUid: null, approvedByName: null, approvedAt: null, approvalNote: null,
  closedByUid: null, closedByName: null, closedAt: null, closedReason: null, version: 1, ...over,
})

function as(gates: string[], uid: string) {
  h.gates = new Set(gates)
  h.uid = uid
  return render(<CashbookTab />)
}

const row = () => within(screen.getByTestId('cash-count-row'))

beforeEach(() => {
  h.accounts = [{ id: 'box-1', displayName: 'Office cash box', category: 'CASH', status: 'ACTIVE', accountNumberMasked: null }]
  h.book = {
    account: h.accounts[0], from: '2026-12-01', to: '2026-12-17',
    openingBalance: '1000.00', moneyIn: '325.50', moneyOut: '400.00', closingBalance: '925.50', total: 2, page: 1, pageSize: 50,
    rows: [
      { id: 'l1', date: '2026-12-03', entryNumber: 'JE-1', transactionNumber: 'FT-1', reference: 'R-1', description: 'School fees', moneyIn: '325.50', moneyOut: '0.00', balance: '1325.50', reversed: false, reversal: false },
      { id: 'l2', date: '2026-12-09', entryNumber: 'JE-2', transactionNumber: null, reference: 'R-2', description: 'Chalk', moneyIn: '0.00', moneyOut: '400.00', balance: '925.50', reversed: true, reversal: false },
    ],
  }
  h.bookArgs = []
  h.counts = []
  h.options = {
    accounts: [{ id: 'box-1', displayName: 'Office cash box', accountNumberMasked: null, bookBalance: '1150.00' }],
    witnesses: [{ uid: 'staff-2', name: 'John Phiri' }],
  }
  h.record.mockReset()
  h.decide.mockReset()
  h.exporting.mockReset()
  h.download.mockReset()
  h.download.mockReturnValue(true)
  h.exportResult = h.book
})
afterEach(cleanup)

describe('cashbook', () => {
  it('shows the balances of the period and the balance after each line', () => {
    as(FINANCE, 'finance-1')
    expect(screen.getByText('Balance at the start')).toBeTruthy()
    expect(screen.getByText('Balance at the end')).toBeTruthy()
    const lines = screen.getAllByTestId('cashbook-line')
    expect(lines).toHaveLength(2)
    expect(lines[0]!.textContent).toContain('School fees')
    expect(lines[0]!.textContent).toContain('1,325')
    expect(lines[1]!.textContent).toContain('Reversed later')
  })

  it('asks for a period the server accepts', () => {
    as(FINANCE, 'finance-1')
    const [accountId, from, to, page] = h.bookArgs.at(-1)!
    expect(accountId).toBe('box-1')
    expect(CashbookQuerySchema.safeParse({ from, to, page }).success).toBe(true)
  })

  it('says so when the days are the wrong way round', () => {
    as(FINANCE, 'finance-1')
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-10' } })
    expect(screen.getByRole('alert').textContent).toContain('must not be after')
    expect(screen.queryByTestId('cashbook-line')).toBeNull()
  })

  it('downloads every line of the period', () => {
    as(FINANCE, 'finance-1')
    fireEvent.click(screen.getByRole('button', { name: 'Download (CSV)' }))
    expect(h.exporting).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'box-1' }))
    expect(h.download).toHaveBeenCalledTimes(1)
    expect(h.download.mock.calls[0]![0]).toContain('cashbook-office-cash-box')
    expect(h.download.mock.calls[0]![1]).toHaveLength(2)
  })

  it('has nothing to download for a period without lines', () => {
    h.book = { ...(h.book as object), rows: [], total: 0 }
    as(FINANCE, 'finance-1')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Download (CSV)' }).disabled).toBe(true)
    expect(screen.getByText(/Nothing was posted to this account/)).toBeTruthy()
  })

  it('points to settings when there is no payment account', () => {
    h.accounts = []
    as(FINANCE, 'finance-1')
    expect(screen.getByText(/A cashbook appears here for each payment account/)).toBeTruthy()
  })

  it('shows only the part the person may see', () => {
    as(['cashCount.view'], 'x')
    expect(screen.queryByRole('region', { name: 'Cashbook' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Cash counts' })).toBeTruthy()
  })
})

describe('recording a count', () => {
  function open() {
    as(FINANCE, 'finance-1')
    fireEvent.click(screen.getByRole('button', { name: 'Count the cash' }))
  }
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const submit = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

  it('is not offered to someone who only approves', () => {
    as(HIGH_RANK, 'head-1')
    expect(screen.queryByRole('button', { name: 'Count the cash' })).toBeNull()
  })

  it('records a count that agrees without asking for a reason', () => {
    open()
    expect(screen.getByText(/The books say it holds/)).toBeTruthy()
    type('Cash counted (MWK)', '1150')
    expect(submit('Record count').disabled).toBe(true)
    type('Who watched the count?', 'staff-2')
    expect(screen.getByText('The count agrees with the books.')).toBeTruthy()
    expect(screen.queryByLabelText('Why do they differ?')).toBeNull()
    fireEvent.click(submit('Record count'))
    const sent = h.record.mock.calls[0]![0]
    expect(sent).toEqual({ financialAccountId: 'box-1', countedAmount: '1150', witnessUid: 'staff-2' })
    expect(RecordCashCountSchema.safeParse(sent).success).toBe(true)
  })

  it('needs a reason when cash is missing', () => {
    open()
    type('Cash counted (MWK)', '900')
    type('Who watched the count?', 'staff-2')
    expect(screen.getByText(/short\. Count again/)).toBeTruthy()
    expect(submit('Send for approval').disabled).toBe(true)
    type('Why do they differ?', 'A receipt is missing')
    fireEvent.click(submit('Send for approval'))
    const sent = h.record.mock.calls[0]![0]
    expect(sent).toEqual({ financialAccountId: 'box-1', countedAmount: '900', witnessUid: 'staff-2', varianceReason: 'A receipt is missing' })
    expect(RecordCashCountSchema.safeParse(sent).success).toBe(true)
  })

  it('says when there is more cash than the books hold', () => {
    open()
    type('Cash counted (MWK)', '1200.50')
    expect(screen.getByText(/over\. Count again/)).toBeTruthy()
  })

  it('does not take something that is not an amount', () => {
    open()
    type('Who watched the count?', 'staff-2')
    type('Cash counted (MWK)', '12,000')
    expect(screen.getByRole('alert').textContent).toContain('at most 2 decimal places')
    expect(submit('Record count').disabled).toBe(true)
  })

  it('asks which box when there is more than one', () => {
    h.options = {
      accounts: [
        { id: 'box-1', displayName: 'Office cash box', accountNumberMasked: null, bookBalance: '1150.00' },
        { id: 'box-2', displayName: 'Kitchen cash box', accountNumberMasked: null, bookBalance: '0.00' },
      ],
      witnesses: [{ uid: 'staff-2', name: 'John Phiri' }],
    }
    open()
    type('Cash counted (MWK)', '0')
    type('Who watched the count?', 'staff-2')
    expect(submit('Record count').disabled).toBe(true)
    type('Cash box', 'box-2')
    expect(submit('Record count').disabled).toBe(false)
  })
})

describe('deciding a count', () => {
  beforeEach(() => { h.counts = [count()] })

  it('lets the person who counted withdraw it, and nothing else', () => {
    as(BOTH, 'finance-1')
    expect(row().getByRole('button', { name: 'Withdraw CC-2026-001' })).toBeTruthy()
    expect(row().queryByRole('button', { name: /Approve/ })).toBeNull()
    expect(row().queryByRole('button', { name: /Reject/ })).toBeNull()
    expect(row().getByText(/You counted this cash, so someone else approves/)).toBeTruthy()
  })

  it('does not let the witness approve it, but does let them reject it', () => {
    as(HIGH_RANK, 'staff-2')
    expect(row().queryByRole('button', { name: /Approve/ })).toBeNull()
    expect(row().getByRole('button', { name: 'Reject CC-2026-001' })).toBeTruthy()
    expect(row().getByText(/You watched this count/)).toBeTruthy()
  })

  it('does not offer withdrawal to another person in Finance', () => {
    as(FINANCE, 'finance-2')
    expect(row().queryAllByRole('button')).toHaveLength(0)
  })

  it('approves with no note', () => {
    as(HIGH_RANK, 'head-1')
    fireEvent.click(row().getByRole('button', { name: 'Approve the difference on CC-2026-001' }))
    expect(screen.getByText(/take the missing amount out of/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve difference' }))
    expect(h.decide).toHaveBeenCalledWith('approve', { id: 'c1', body: {} }, expect.anything())
    expect(DecideCashCountSchema.safeParse(h.decide.mock.calls[0]![1].body).success).toBe(true)
  })

  it('approves with a note', () => {
    as(HIGH_RANK, 'head-1')
    fireEvent.click(row().getByRole('button', { name: 'Approve the difference on CC-2026-001' }))
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' Checked the box myself ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve difference' }))
    expect(h.decide).toHaveBeenCalledWith('approve', { id: 'c1', body: { notes: 'Checked the box myself' } }, expect.anything())
  })

  it('rejects only with a reason', () => {
    as(HIGH_RANK, 'head-1')
    fireEvent.click(row().getByRole('button', { name: 'Reject CC-2026-001' }))
    const reject = screen.getByRole<HTMLButtonElement>('button', { name: 'Reject count' })
    expect(reject.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('What is wrong with it?'), { target: { value: 'Counted the wrong box' } })
    fireEvent.click(reject)
    expect(h.decide).toHaveBeenCalledWith('reject', { id: 'c1', body: { reason: 'Counted the wrong box' } }, expect.anything())
    expect(CashCountReasonSchema.safeParse(h.decide.mock.calls[0]![1].body).success).toBe(true)
  })

  it('withdraws with a reason', () => {
    as(FINANCE, 'finance-1')
    fireEvent.click(row().getByRole('button', { name: 'Withdraw CC-2026-001' }))
    fireEvent.change(screen.getByLabelText('Why is it withdrawn?'), { target: { value: 'Found the receipt' } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw count' }))
    expect(h.decide).toHaveBeenCalledWith('cancel', { id: 'c1', body: { reason: 'Found the receipt' } }, expect.anything())
  })

  it.each([
    ['BALANCED', 'Agrees with the books'],
    ['APPROVED', 'Difference approved'],
    ['REJECTED', 'Rejected'],
    ['CANCELLED', 'Withdrawn'],
  ])('offers nothing on a count that is %s and names the state in words', (status, word) => {
    h.counts = [count(status === 'BALANCED' ? { status, variance: '0.00', varianceReason: null } : { status })]
    as(BOTH, 'head-1')
    expect(row().getByText(word)).toBeTruthy()
    expect(row().queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByTestId('cash-count-row').textContent).not.toContain(status)
  })
})
