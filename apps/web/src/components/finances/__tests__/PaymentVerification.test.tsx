/**
 * PaymentVerification.test.tsx
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05: what is shown for each state of a payment, who may dispute or clear,
 *   what the dialogs send (parsed with the server's own Zod rules), and that the report shows recorded money in parts that add up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const h = vi.hoisted(() => ({
  gates: new Set<string>(),
  cashControlOn: true,
  report: null as unknown,
  reportArgs: [] as unknown[][],
  change: vi.fn(),
}))

vi.mock('@/hooks/usePermissions', () => ({ useFinanceAccess: () => ({ cashControlOn: h.cashControlOn, can: (g: string) => h.gates.has(g) }) }))
vi.mock('@/hooks/usePaymentVerification', () => ({
  usePaymentVerificationReport: (...args: unknown[]) => {
    h.reportArgs.push(args)
    return { data: h.report, isError: false, refetch: vi.fn() }
  },
  useChangeDispute: (action: string) => ({
    mutate: (vars: unknown, options?: unknown) => h.change(action, vars, options), isPending: false,
  }),
}))

import { PaymentVerificationControls, PaymentVerificationReport, verificationWords, type VerifiablePayment } from '@/components/finances/PaymentVerification'
import { PaymentDisputeSchema, PaymentVerificationReportQuerySchema } from '@shared/schemas/finance'

const FINANCE = ['paymentVerification.view', 'paymentVerification.dispute']
const HIGH_RANK = ['paymentVerification.view']

const pay = (over: Partial<VerifiablePayment> = {}): VerifiablePayment => ({
  id: 'p1', paymentNumber: 'PMT-2026-000001', amount: '5000', method: 'BANK_TRANSFER', status: 'RECORDED', verificationStatus: 'UNVERIFIED', disputeReason: null, ...over,
})

const figures = (over: Record<string, unknown> = {}) => ({
  verified: '3000.00', notVerified: '1000.00', cash: '700.00', disputed: '300.00', recorded: '5000.00',
  verifiedCount: 3, notVerifiedCount: 2, cashCount: 4, disputedCount: 1, recordedCount: 10, ...over,
})

beforeEach(() => {
  h.gates = new Set(FINANCE)
  h.cashControlOn = true
  h.change.mockReset()
  h.reportArgs = []
  h.report = {
    from: '2026-12-01', to: '2026-12-17', totals: figures(),
    accounts: [
      { financialAccountId: 'bank', accountName: 'National Bank', category: 'BANK', ...figures({ cash: '0.00', cashCount: 0, recorded: '4300.00' }) },
      { financialAccountId: 'box', accountName: 'Bursar cash box', category: 'CASH', ...figures({ verified: '0.00', notVerified: '0.00', disputed: '0.00', recorded: '700.00' }) },
    ],
    disputedTotal: 1,
    disputed: [{
      id: 'p9', paymentNumber: 'PMT-2026-000009', amount: '300.00', paidAt: '2026-12-10', payerName: 'Mr Phiri', reference: 'AM123', accountName: 'National Bank',
      studentName: 'Chisomo Phiri', disputeReason: 'Bank says reversed', disputedAt: '2026-12-12T08:00:00.000Z', disputedByName: 'Grace Banda',
    }],
  }
})
afterEach(cleanup)

describe('the words for a payment', () => {
  it.each([
    [{ method: 'BANK_TRANSFER', verificationStatus: 'MATCHED' }, 'Verified on a statement'],
    [{ method: 'BANK_TRANSFER', verificationStatus: 'UNVERIFIED' }, 'Not yet verified'],
    [{ method: 'CASH', verificationStatus: 'UNVERIFIED' }, 'Cash, checked by counting'],
    [{ method: 'AIRTEL_MONEY', verificationStatus: 'DISPUTED' }, 'Disputed'],
  ] as const)('%j reads %s', (payment, word) => {
    expect(verificationWords(payment)?.word).toBe(word)
  })
  it('says nothing for a payment from before verification existed', () => {
    expect(verificationWords({ method: 'CASH', verificationStatus: undefined })).toBeNull()
  })
})

describe('a payment in the payment history', () => {
  it('shows nothing while cash control is off, without the view gate, or for a reversed payment', () => {
    h.cashControlOn = false
    const { container, rerender } = render(<PaymentVerificationControls payment={pay()} />)
    expect(container.textContent).toBe('')
    h.cashControlOn = true; h.gates = new Set()
    rerender(<PaymentVerificationControls payment={pay()} />)
    expect(container.textContent).toBe('')
    h.gates = new Set(FINANCE)
    rerender(<PaymentVerificationControls payment={pay({ status: 'REVERSED' })} />)
    expect(container.textContent).toBe('')
  })

  it('shows the state, and offers Dispute to Finance only', () => {
    const { rerender } = render(<PaymentVerificationControls payment={pay()} />)
    expect(screen.getByText('Not yet verified')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Dispute PMT-2026-000001' })).toBeTruthy()
    h.gates = new Set(HIGH_RANK)
    rerender(<PaymentVerificationControls payment={pay()} />)
    expect(screen.getByText('Not yet verified')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('disputes only with a reason, and sends what the server accepts', () => {
    render(<PaymentVerificationControls payment={pay()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dispute PMT-2026-000001' }))
    const mark = screen.getByRole<HTMLButtonElement>('button', { name: 'Mark as disputed' })
    expect(mark.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('What does not agree with the bank or provider?'), { target: { value: ' Bank shows 4,000 ' } })
    fireEvent.click(mark)
    expect(h.change).toHaveBeenCalledWith('dispute', { paymentId: 'p1', reason: 'Bank shows 4,000' }, expect.anything())
    expect(PaymentDisputeSchema.safeParse({ reason: h.change.mock.calls[0]![1].reason }).success).toBe(true)
  })

  it('shows a disputed payment with its reason, and clears it with a reason', () => {
    render(<PaymentVerificationControls payment={pay({ verificationStatus: 'DISPUTED', disputeReason: 'Bank shows 4,000' })} />)
    expect(screen.getByText('Disputed')).toBeTruthy()
    expect(screen.getByText('Bank shows 4,000')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Dispute / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the dispute on PMT-2026-000001' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear dispute', hidden: false }).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Why is the dispute cleared?'), { target: { value: 'Bank confirmed' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear dispute' }))
    expect(h.change).toHaveBeenCalledWith('clear-dispute', { paymentId: 'p1', reason: 'Bank confirmed' }, expect.anything())
  })
})

describe('the verification report', () => {
  it('asks for a period the server accepts', () => {
    render(<PaymentVerificationReport />)
    const [from, to] = h.reportArgs.at(-1)!
    expect(PaymentVerificationReportQuerySchema.safeParse({ from, to }).success).toBe(true)
  })

  it('shows recorded money in parts that add up, and cash on its own', () => {
    render(<PaymentVerificationReport />)
    const totals = within(screen.getByRole('region', { name: 'Payment verification' }).querySelector('dl') as HTMLElement)
    expect(totals.getByText('Recorded')).toBeTruthy()
    expect(totals.getByText('Cash, checked by counting')).toBeTruthy()
    const rows = screen.getAllByTestId('verification-account')
    expect(rows).toHaveLength(2)
    expect(rows[1]!.textContent).toContain('Bursar cash box')
  })

  it('lists the open disputes with the reason and who raised it, and offers clearing to Finance only', () => {
    const { unmount } = render(<PaymentVerificationReport />)
    const item = within(screen.getByTestId('open-dispute'))
    expect(item.getByText('Chisomo Phiri')).toBeTruthy()
    expect(screen.getByTestId('open-dispute').textContent).toContain('Bank says reversed')
    expect(screen.getByTestId('open-dispute').textContent).toContain('Grace Banda')
    expect(item.getByRole('button', { name: 'Clear the dispute on PMT-2026-000009' })).toBeTruthy()
    unmount()
    h.gates = new Set(HIGH_RANK)
    render(<PaymentVerificationReport />)
    expect(screen.queryByRole('button', { name: /Clear the dispute/ })).toBeNull()
  })

  it('says when nothing was recorded, and when the days are the wrong way round', () => {
    h.report = { from: '2026-12-01', to: '2026-12-17', totals: figures({ verified: '0.00', notVerified: '0.00', cash: '0.00', disputed: '0.00', recorded: '0.00', recordedCount: 0 }), accounts: [], disputedTotal: 0, disputed: [] }
    render(<PaymentVerificationReport />)
    expect(screen.getByText(/No student payments were recorded/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Paid to'), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText('Paid from'), { target: { value: '2026-12-10' } })
    expect(screen.getByRole('alert').textContent).toContain('must not be after')
  })
})
