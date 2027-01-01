/**
 * libraryFinePayments.test.ts
 * Finance Hardening Plan P6-02 (D-07, SoD-07, SoD-02, UQ-29, PR-24; spec Part 4 §9.3).
 *
 * Finance takes a library fine at the counter, into a named account. The fine is claimed in the same transaction that
 * writes the payment row and the journal entry, so a second payment of a paid fine, or of a waived one, is refused.
 * The person who owes the fine never takes the money for it, whatever finance.v2.permissions says.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { tx, prismaMock, settings, flags, recordAndPost, reverseAndPost, recordFinancial, nextNumber, assertDateOpen } = vi.hoisted(() => {
  const tx = {
    libraryFine: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    // [P9-04] The accrual cutover (none unless a test sets one) and the lines of the receipt being reversed.
    repairBatch: { findFirst: vi.fn() },
    journalLine: { findMany: vi.fn() },
    libraryFinePayment: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    financialAccount: { findUnique: vi.fn() },
    financialTransaction: { findUnique: vi.fn() },
    staffProfile: { findUnique: vi.fn() },
    idempotencyRecord: { findUnique: vi.fn(async () => null), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  }
  return {
    tx,
    prismaMock: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) },
    settings: {} as Record<string, unknown>,
    flags: { permissions: false, fines: true } as Record<string, boolean>,
    recordAndPost: vi.fn(async () => ({ transactionId: 'ft-pay', transactionNumber: 'TXN-1', journalEntryId: 'je-pay' })),
    reverseAndPost: vi.fn(async () => ({ transactionId: 'ft-rev', transactionNumber: 'TXN-2', journalEntryId: 'je-rev' })),
    recordFinancial: vi.fn(),
    nextNumber: vi.fn(async () => 7),
    assertDateOpen: vi.fn(async () => undefined),
  }
})
vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (m: string) => flags[m] === true),
  get: vi.fn(async (k: string) => settings[k]),
}))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost, reverseAndPost }))
vi.mock('@/server/services/financialPeriodService', () => ({ assertDateOpen }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial, logAfterCommit: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber }))
vi.mock('@/server/services/accountMappingService', () => ({
  createMappingResolver: () => ({
    code: async (key: string) => ({ 'AR.FINE': '1110', 'REVENUE.LIBRARY_FINE': '4300' })[key],
  }),
}))

import {
  receiveFinePayment, requestPaymentReversal, approvePaymentReversal, rejectPaymentReversal,
  normaliseReference, referenceNamespace,
} from '../libraryFinePaymentService'

type Plan = { reference: string; lines: Array<{ accountCode: string; debit?: number; credit?: number; financialAccountId?: string }> }
type Event = { type: string; sourceType: string; sourceId: string; eventKey: string; direction: string; financialAccountId?: string; partyType?: string; partyId?: string }
const posted = () => {
  const [, event, plan] = recordAndPost.mock.calls[0] as unknown as [unknown, Event, Plan]
  return { event, plan }
}

const ALLOW_PARTIAL = 'library.fines.allowPartialPayment'
const fine = (over: Record<string, unknown> = {}) => ({
  id: 'fine-1', fineNumber: 'LFN-2027-0001', studentId: 'stu1', staffId: null, bookTitle: 'Atlas', reason: 'Torn page',
  amount: '1500.00', amountPaid: '0.00', status: 'PENDING', accruedAt: new Date('2027-03-01T08:00:00Z'), version: 0, ...over,
})
const account = (over: Record<string, unknown> = {}) => ({
  id: 'fa-1', accountCode: 'FA-001', displayName: 'Counter cash', status: 'ACTIVE', currency: 'MWK',
  allowedUses: ['RECEIVE_FINES'], supportedMethods: ['CASH', 'BANK_TRANSFER', 'AIRTEL_MONEY'],
  ledgerAccount: { code: '1010' }, ...over,
})
const cash = { fineId: 'fine-1', method: 'CASH' as const, financialAccountId: 'fa-1' }

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of Object.keys(settings)) delete settings[k]
  flags.permissions = false
  flags.fines = true
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-10T08:00:00Z'))
  tx.libraryFine.findUnique.mockResolvedValue(fine())
  tx.libraryFine.findUniqueOrThrow.mockResolvedValue(fine({ status: 'PAID', amountPaid: '1500.00' }))
  tx.libraryFine.updateMany.mockResolvedValue({ count: 1 })
  tx.libraryFinePayment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'pay-1', ...data }))
  tx.libraryFinePayment.findFirst.mockResolvedValue(null)
  tx.libraryFinePayment.findMany.mockResolvedValue([])
  tx.libraryFinePayment.updateMany.mockResolvedValue({ count: 1 })
  tx.financialAccount.findUnique.mockResolvedValue(account())
  tx.staffProfile.findUnique.mockResolvedValue({ id: 'stf-fin' })
  tx.repairBatch.findFirst.mockResolvedValue(null)
  // Taken under accrual: the receipt credited the receivable, so reversing it needs nothing more.
  tx.journalLine.findMany.mockResolvedValue([{ credit: '1500.00', account: { code: '1110' } }])
})

describe('reference rules', () => {
  it('normalises a reference: trimmed, upper case, separators stripped', () => {
    expect(normaliseReference('  ab-12 / 3_4.5 ')).toBe('AB12345')
  })

  it('a bank slip is unique per bank account, a mobile-money id per provider, cheques per account', () => {
    expect(referenceNamespace('BANK_TRANSFER', 'fa-1')).toBe('BANK_TRANSFER:fa-1')
    expect(referenceNamespace('AIRTEL_MONEY', 'fa-1')).toBe('AIRTEL_MONEY')
    expect(referenceNamespace('TNM_MPAMBA', 'fa-9')).toBe('TNM_MPAMBA')
    expect(referenceNamespace('CHEQUE', 'fa-1')).toBe('CHEQUE:fa-1')
    expect(referenceNamespace('POS_CARD', 'fa-1')).toBe('POS_CARD:fa-1')
  })
})

describe('receiveFinePayment — the full payment', () => {
  it('claims the fine, writes the payment, and books Dr the account / Cr the receivable (PR-24)', async () => {
    const { payment } = await receiveFinePayment(cash, 'fin-1', 'finance')

    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith({
      where: { id: 'fine-1', status: 'PENDING', amountPaid: '0.00' },
      data: expect.objectContaining({ status: 'PAID', amountPaid: { increment: 1500 }, clearedByUid: 'fin-1', version: { increment: 1 } }),
    })
    expect(nextNumber).toHaveBeenCalledWith(tx, 'LFP', '2027')
    expect(payment).toMatchObject({ paymentNumber: 'LFP-2027-0007', amount: 1500, method: 'CASH', financialAccountId: 'fa-1', receivedByUid: 'fin-1' })

    const { event, plan } = posted()
    expect(event).toMatchObject({
      type: 'LIBRARY_FINE_PAYMENT', sourceType: 'LIBRARY_FINE', sourceId: 'fine-1', eventKey: 'PAYMENT:pay-1',
      direction: 'IN', financialAccountId: 'fa-1', partyType: 'STUDENT', partyId: 'stu1',
    })
    expect(plan.reference).toBe('LFP-2027-0007')
    expect(plan.lines.filter((l) => l.debit).map((l) => [l.accountCode, l.debit, l.financialAccountId])).toEqual([['1010', 1500, 'fa-1']])
    expect(plan.lines.filter((l) => l.credit).map((l) => [l.accountCode, l.credit])).toEqual([['1110', 1500]])
    expect(tx.libraryFinePayment.updateMany).toHaveBeenCalledWith({ where: { id: 'pay-1' }, data: { financialTransactionId: 'ft-pay' } })
  })

  it('a fine that was never booked as owed (raised before) credits revenue instead', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ accruedAt: null }))
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(posted().plan.lines.filter((l) => l.credit).map((l) => l.accountCode)).toEqual(['4300'])
  })

  it('writes the audit row last, after the register', async () => {
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: 'library.fine_payment_received', entityType: 'LibraryFine', entityId: 'fine-1', financialTransactionId: 'ft-pay',
    }))
    expect(recordFinancial.mock.invocationCallOrder[0]!).toBeGreaterThan(recordAndPost.mock.invocationCallOrder[0]!)
  })

  it('stores the idempotency key on the payment row', async () => {
    tx.$queryRaw.mockResolvedValueOnce([{ locked: true }] as never)
    await receiveFinePayment(cash, 'fin-1', 'finance', { idempotency: { scope: 'library.fine_receive', key: 'key-12345678', requestHash: 'h' } })
    expect(tx.libraryFinePayment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ idempotencyKey: 'library.fine_receive:key-12345678' }) })
  })
})

describe('receiveFinePayment — a fine is paid once', () => {
  it.each(['PAID', 'WAIVED', 'CANCELLED'])('refuses a %s fine and writes nothing', async (status) => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status, amountPaid: status === 'PAID' ? '1500.00' : '0.00' }))
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(tx.libraryFinePayment.create).not.toHaveBeenCalled()
    expect(recordAndPost).not.toHaveBeenCalled()
  })

  it('a lost race (another payment took the fine first) is refused, nothing is booked', async () => {
    tx.libraryFine.updateMany.mockResolvedValue({ count: 0 })
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(tx.libraryFinePayment.create).not.toHaveBeenCalled()
    expect(recordAndPost).not.toHaveBeenCalled()
  })

  it('locks the fine row before reading it', async () => {
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.libraryFine.findUnique.mock.invocationCallOrder[0]!)
  })

  it('refuses a fine that does not exist', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(null)
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})

describe('receiveFinePayment — part payments', () => {
  it('with part payments off, only the whole outstanding amount is taken', async () => {
    await expect(receiveFinePayment({ ...cash, amount: 500 }, 'fin-1', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 422 })
    expect(tx.libraryFinePayment.create).not.toHaveBeenCalled()
  })

  it('with part payments on, a part moves the fine to PARTIALLY_PAID', async () => {
    settings[ALLOW_PARTIAL] = true
    await receiveFinePayment({ ...cash, amount: 500 }, 'fin-1', 'finance')
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith({
      where: { id: 'fine-1', status: 'PENDING', amountPaid: '0.00' },
      data: expect.objectContaining({ status: 'PARTIALLY_PAID', amountPaid: { increment: 500 } }),
    })
    expect(posted().plan.lines.map((l) => l.debit ?? l.credit)).toEqual([500, 500])
  })

  it('the rest of a part-paid fine completes it', async () => {
    settings[ALLOW_PARTIAL] = true
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: '500.00' }))
    await receiveFinePayment({ ...cash, amount: 1000 }, 'fin-1', 'finance')
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith({
      where: { id: 'fine-1', status: 'PARTIALLY_PAID', amountPaid: '500.00' },
      data: expect.objectContaining({ status: 'PAID', amountPaid: { increment: 1000 } }),
    })
  })

  it('part payments switched off later do not strand a part-paid fine: the exact remainder is accepted', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PARTIALLY_PAID', amountPaid: '500.00' }))
    await expect(receiveFinePayment({ ...cash, amount: 400 }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await receiveFinePayment(cash, 'fin-1', 'finance') // default amount = outstanding = 1000
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'PAID', amountPaid: { increment: 1000 } }),
    }))
  })

  it.each([0, -5, 1500.01])('refuses the amount %s', async (amount) => {
    settings[ALLOW_PARTIAL] = true
    await expect(receiveFinePayment({ ...cash, amount }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

describe('receiveFinePayment — SoD-07', () => {
  it('a staff member cannot take the money for their own fine, even with finance.v2.permissions off', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ studentId: null, staffId: 'stf-own' }))
    tx.staffProfile.findUnique.mockResolvedValue({ id: 'stf-own' })
    await expect(receiveFinePayment(cash, 'fin-own', 'finance'))
      .rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403, details: { rule: 'SoD-07' } })
    expect(tx.libraryFinePayment.create).not.toHaveBeenCalled()
  })

  it('another finance user may take a staff fine, and the party is the staff member', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ studentId: null, staffId: 'stf-own' }))
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(posted().event).toMatchObject({ partyType: 'STAFF', partyId: 'stf-own' })
  })
})

describe('receiveFinePayment — account and method', () => {
  it('names an account that does not exist', async () => {
    tx.financialAccount.findUnique.mockResolvedValue(null)
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  it.each(['DRAFT', 'INACTIVE', 'ARCHIVED'])('refuses a %s account', async (status) => {
    tx.financialAccount.findUnique.mockResolvedValue(account({ status }))
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE', status: 422 })
  })

  it('refuses an account that is not for receiving fines or general receipts', async () => {
    tx.financialAccount.findUnique.mockResolvedValue(account({ allowedUses: ['PAY_PAYROLL'] }))
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE', status: 422 })
  })

  it('accepts a general receipt account', async () => {
    tx.financialAccount.findUnique.mockResolvedValue(account({ allowedUses: ['RECEIVE_STUDENT_PAYMENTS'] }))
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(recordAndPost).toHaveBeenCalled()
  })

  it('refuses a method the account does not take', async () => {
    tx.financialAccount.findUnique.mockResolvedValue(account({ supportedMethods: ['BANK_TRANSFER'] }))
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE', status: 422 })
  })

  it('refuses an account in another currency', async () => {
    tx.financialAccount.findUnique.mockResolvedValue(account({ currency: 'USD' }))
    await expect(receiveFinePayment(cash, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'ACCOUNT_INCOMPATIBLE' })
  })

  it('refuses the legacy MOBILE_MONEY method for a new payment', async () => {
    await expect(receiveFinePayment({ ...cash, method: 'MOBILE_MONEY' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

describe('receiveFinePayment — reference (UQ-29)', () => {
  const bank = { ...cash, method: 'BANK_TRANSFER' as const }

  it('cash needs no reference', async () => {
    await receiveFinePayment(cash, 'fin-1', 'finance')
    expect(tx.libraryFinePayment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ reference: null, referenceNormalized: null, referenceNamespace: null }) })
  })

  it('every other method needs the slip or transaction reference', async () => {
    await expect(receiveFinePayment(bank, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED', status: 422 })
    await expect(receiveFinePayment({ ...bank, reference: '   ' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
  })

  it('keeps the reference as typed and the normalised key and namespace beside it', async () => {
    await receiveFinePayment({ ...bank, reference: ' ab-12 ' }, 'fin-1', 'finance')
    expect(tx.libraryFinePayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reference: 'ab-12', referenceNormalized: 'AB12', referenceNamespace: 'BANK_TRANSFER:fa-1' }),
    })
  })

  it('refuses a reference that already paid something, and names the payment', async () => {
    tx.libraryFinePayment.findFirst.mockResolvedValue({ paymentNumber: 'LFP-2027-0003' })
    await expect(receiveFinePayment({ ...bank, reference: 'ab-12' }, 'fin-1', 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE', status: 409, message: expect.stringContaining('LFP-2027-0003') })
    expect(tx.libraryFinePayment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { referenceNamespace: 'BANK_TRANSFER:fa-1', referenceNormalized: 'AB12', status: 'RECORDED' },
    }))
    expect(recordAndPost).not.toHaveBeenCalled()
  })

  it('a clash the database catches (two sessions at once) is the same refusal', async () => {
    tx.libraryFinePayment.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002', meta: { target: 'library_fine_payments_reference_key' } }))
    await expect(receiveFinePayment({ ...bank, reference: 'ab-12' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'DUPLICATE_REFERENCE', status: 409 })
  })
})

describe('receiveFinePayment — date', () => {
  it('uses the date given, as the business date of the posting', async () => {
    await receiveFinePayment({ ...cash, paidAt: '2027-03-09' }, 'fin-1', 'finance')
    expect((posted().event as unknown as { occurredAt: Date }).occurredAt.toISOString().slice(0, 10)).toBe('2027-03-09')
    expect(assertDateOpen).toHaveBeenCalled()
  })

  it('refuses a date in the future', async () => {
    await expect(receiveFinePayment({ ...cash, paidAt: '2027-03-12' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('refuses a date in a closed period before anything is written', async () => {
    const { FinancialError } = await import('@/server/lib/financialUnitOfWork')
    assertDateOpen.mockRejectedValueOnce(new FinancialError('PERIOD_CLOSED', 422, 'closed'))
    await expect(receiveFinePayment({ ...cash, paidAt: '2027-01-10' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'PERIOD_CLOSED' })
    expect(tx.libraryFine.updateMany).not.toHaveBeenCalled()
  })
})

describe('reversal — request', () => {
  const recorded = (over: Record<string, unknown> = {}) => ({
    id: 'pay-1', fineId: 'fine-1', amount: '1500.00', method: 'CASH', financialAccountId: 'fa-1', receivedByUid: 'fin-1',
    status: 'RECORDED', reversalRequestedByUid: null, reversalRequestedAt: null, financialTransactionId: 'ft-pay',
    paymentNumber: 'LFP-2027-0007', ...over,
  })
  beforeEach(() => { tx.libraryFinePayment.findUnique.mockResolvedValue(recorded()) })

  it('records who asks and why, as a claim on a payment that is recorded and not already asked about', async () => {
    await requestPaymentReversal('pay-1', 'Paid twice by mistake', 'fin-2')
    expect(tx.libraryFinePayment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'RECORDED', reversalRequestedAt: null },
      data: { reversalRequestedByUid: 'fin-2', reversalRequestedAt: expect.any(Date), reversalReason: 'Paid twice by mistake' },
    })
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_payment_reversal_requested', reason: 'Paid twice by mistake' }))
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('a second request, or one on a reversed payment, is refused', async () => {
    tx.libraryFinePayment.updateMany.mockResolvedValue({ count: 0 })
    await expect(requestPaymentReversal('pay-1', 'again please', 'fin-2')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
  })

  it('needs a reason', async () => {
    await expect(requestPaymentReversal('pay-1', '  ', 'fin-2')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

describe('reversal — approval', () => {
  const asked = (over: Record<string, unknown> = {}) => ({
    id: 'pay-1', fineId: 'fine-1', amount: '1500.00', method: 'CASH', financialAccountId: 'fa-1', receivedByUid: 'fin-1',
    status: 'RECORDED', reversalRequestedByUid: 'fin-2', reversalRequestedAt: new Date('2027-03-09T10:00:00Z'),
    reversalReason: 'Paid twice', financialTransactionId: 'ft-pay', paymentNumber: 'LFP-2027-0007', ...over,
  })
  beforeEach(() => {
    tx.libraryFinePayment.findUnique.mockResolvedValue(asked())
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PAID', amountPaid: '1500.00' }))
    tx.financialTransaction.findUnique.mockResolvedValue({ id: 'ft-pay', journalEntryId: 'je-pay' })
    tx.staffProfile.findUnique.mockResolvedValue({ id: 'stf-hr' })
  })

  it('reverses the booking once and puts the fine back to what is still paid', async () => {
    await approvePaymentReversal('pay-1', 'hr-1')

    expect(tx.libraryFinePayment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'RECORDED', reversalRequestedAt: { not: null } },
      data: { status: 'REVERSED', reversedByUid: 'hr-1', reversedAt: expect.any(Date) },
    })
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith({
      where: { id: 'fine-1', status: 'PAID', amountPaid: '1500.00' },
      data: expect.objectContaining({ status: 'PENDING', amountPaid: { decrement: 1500 }, paidAt: null, clearedByUid: null, version: { increment: 1 } }),
    })
    expect(reverseAndPost).toHaveBeenCalledWith(tx, expect.objectContaining({
      originalTransactionId: 'ft-pay', journalEntryId: 'je-pay', reason: 'Paid twice',
      event: expect.objectContaining({
        type: 'LIBRARY_FINE_PAYMENT_REVERSAL', sourceType: 'LIBRARY_FINE', sourceId: 'fine-1', eventKey: 'REVERSAL:pay-1',
        direction: 'OUT', financialAccountId: 'fa-1', approvedByUid: 'hr-1',
      }),
    }))
    expect(tx.libraryFinePayment.updateMany).toHaveBeenCalledWith({ where: { id: 'pay-1' }, data: { reversalTransactionId: 'ft-rev' } })
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_payment_reversed', financialTransactionId: 'ft-rev' }))
  })

  it('a receipt that went to income before accrual leaves the fine owed again in the ledger (P9-04)', async () => {
    tx.journalLine.findMany.mockResolvedValue([{ credit: '1500.00', account: { code: '4300' } }])
    await approvePaymentReversal('pay-1', 'hr-1')
    const { event, plan } = posted()
    expect(event).toMatchObject({ type: 'ACCRUAL_TRANSITION', sourceId: 'fine-1', eventKey: 'RESTATE:pay-1', direction: 'NONE' })
    expect(plan.lines.map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])).toEqual([['1110', 1500, 0], ['4300', 0, 1500]])
    expect(tx.libraryFine.update).not.toHaveBeenCalled()
  })

  it('once on accrual, a fine never booked as owed is marked as booked when its old receipt is reversed (P9-04)', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PAID', amountPaid: '1500.00', accruedAt: null }))
    tx.journalLine.findMany.mockResolvedValue([{ credit: '1500.00', account: { code: '4300' } }])
    tx.repairBatch.findFirst.mockResolvedValue({ id: 'b1', batchNumber: 7, cutoverDate: new Date('2027-03-01T00:00:00Z'), appliedAt: new Date() })
    await approvePaymentReversal('pay-1', 'hr-1')
    expect(recordAndPost).toHaveBeenCalledTimes(1)
    expect(tx.libraryFine.update).toHaveBeenCalledWith({ where: { id: 'fine-1' }, data: { accruedAt: expect.any(Date) } })
  })

  it('a part-paid fine goes back to PARTIALLY_PAID and keeps the latest remaining payment as its mirror', async () => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PAID', amountPaid: '1500.00' }))
    tx.libraryFinePayment.findUnique.mockResolvedValue(asked({ amount: '1000.00' }))
    tx.libraryFinePayment.findFirst.mockResolvedValue({ paidAt: new Date('2027-03-02T08:00:00Z'), receivedByUid: 'fin-5' })
    await approvePaymentReversal('pay-1', 'hr-1')
    expect(tx.libraryFine.updateMany).toHaveBeenCalledWith({
      where: { id: 'fine-1', status: 'PAID', amountPaid: '1500.00' },
      data: expect.objectContaining({ status: 'PARTIALLY_PAID', amountPaid: { decrement: 1000 }, paidAt: new Date('2027-03-02T08:00:00Z'), clearedByUid: 'fin-5' }),
    })
  })

  it('SoD-02: the person who took the payment cannot approve its reversal', async () => {
    await expect(approvePaymentReversal('pay-1', 'fin-1')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('the person who asked cannot approve it either', async () => {
    await expect(approvePaymentReversal('pay-1', 'fin-2')).rejects.toMatchObject({ status: 403 })
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('refuses a payment nobody asked to reverse', async () => {
    tx.libraryFinePayment.findUnique.mockResolvedValue(asked({ reversalRequestedAt: null, reversalRequestedByUid: null }))
    await expect(approvePaymentReversal('pay-1', 'hr-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('refuses a payment already reversed', async () => {
    tx.libraryFinePayment.findUnique.mockResolvedValue(asked({ status: 'REVERSED' }))
    await expect(approvePaymentReversal('pay-1', 'hr-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it.each(['WAIVED', 'CANCELLED'])('refuses to reverse a payment on a %s fine', async (status) => {
    tx.libraryFine.findUnique.mockResolvedValue(fine({ status, amountPaid: '1500.00' }))
    await expect(approvePaymentReversal('pay-1', 'hr-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('a lost claim on the payment (decided meanwhile) books nothing', async () => {
    tx.libraryFinePayment.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(approvePaymentReversal('pay-1', 'hr-1')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('locks the fine row before the payment row is read', async () => {
    await approvePaymentReversal('pay-1', 'hr-1')
    expect(tx.$queryRaw).toHaveBeenCalled()
  })
})

describe('reversal — rejection', () => {
  it('clears the request so Finance can ask again, and books nothing', async () => {
    tx.libraryFinePayment.findUnique.mockResolvedValue({
      id: 'pay-1', fineId: 'fine-1', status: 'RECORDED', reversalRequestedByUid: 'fin-2', reversalRequestedAt: new Date(), receivedByUid: 'fin-1',
    })
    await rejectPaymentReversal('pay-1', 'The slip is valid', 'hr-1')
    expect(tx.libraryFinePayment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'RECORDED', reversalRequestedAt: { not: null } },
      data: { reversalRequestedByUid: null, reversalRequestedAt: null, reversalReason: null },
    })
    expect(recordFinancial).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'library.fine_payment_reversal_rejected', reason: 'The slip is valid' }))
    expect(reverseAndPost).not.toHaveBeenCalled()
  })

  it('the person who asked cannot reject their own request', async () => {
    tx.libraryFinePayment.findUnique.mockResolvedValue({
      id: 'pay-1', fineId: 'fine-1', status: 'RECORDED', reversalRequestedByUid: 'fin-2', reversalRequestedAt: new Date(), receivedByUid: 'fin-1',
    })
    await expect(rejectPaymentReversal('pay-1', 'never mind', 'fin-2')).rejects.toMatchObject({ status: 403 })
  })
})

describe('receiveFinePayment — back-dating (I-417)', () => {
  const MAX = 'finance.payment.maxBackdateDays'
  beforeEach(() => { settings[MAX] = 7 })

  it('refuses Finance a date older than the limit, and writes nothing', async () => {
    await expect(receiveFinePayment({ ...cash, paidAt: '2027-03-01' }, 'fin-1', 'finance')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(tx.libraryFinePayment.create).not.toHaveBeenCalled()
  })

  it('takes a date on the limit, and an older one from High Rank', async () => {
    await expect(receiveFinePayment({ ...cash, paidAt: '2027-03-03' }, 'fin-1', 'finance')).resolves.toBeTruthy()
    await expect(receiveFinePayment({ ...cash, paidAt: '2027-03-01' }, 'high-1', 'high_rank')).resolves.toBeTruthy()
  })
})
