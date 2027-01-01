// @vitest-environment node
/**
 * expensePaymentService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9, CT-04/05; PR-12; UQ-24; INV-21; SoD-04; OQ-05).
 *
 * Prisma, storage and the register are mocked. These prove the rules of a payment voucher: the amount cannot exceed what is owed,
 * partial payments move the totals correctly, a voucher waits for an approver who is not its preparer, and the entry booked is
 * Dr Accounts Payable / Cr the payment account. Two payments racing for the last of an expense are tested on a real Postgres in
 * `expensePayments.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    expense: model(), expensePayment: model(), expensePaymentAllocation: model(), financialAccount: model(), financialEvidence: model(),
    supplier: model(), staffProfile: model(), supplierInvoice: model(),
  }
  prisma.$transaction = vi.fn()
  return {
    prisma, v2: { expenses: true, registry: true }, threshold: 0, audit: vi.fn(),
    uploadFile: vi.fn(), assertUploadAllowed: vi.fn(), recordAndPost: vi.fn(), nextNumber: vi.fn(),
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' }, assertUploadAllowed: h.assertUploadAllowed, uploadFile: h.uploadFile,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: h.nextNumber }))
vi.mock('@/server/services/accountMappingService', () => ({
  assertRegistryOn: vi.fn(async () => {
    if (!h.v2.registry) throw Object.assign(new Error('registry off'), { code: 'NOT_CONFIGURED', status: 409 })
  }),
  createMappingResolver: () => ({ code: async (key: string) => (key === 'LIAB.AP' ? '2000' : '9999') }),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (module: string) => module === 'expenses' && h.v2.expenses),
  get: vi.fn(async () => h.threshold),
}))

import {
  approveExpensePayment, formatVoucherNumber, normalizeReference, outstandingAmount, recordExpensePayment, rejectExpensePayment,
} from '../expensePaymentService'

const dec = (v: string | number) => new Decimal(v)

const expense = (over: Record<string, unknown> = {}) => ({
  id: 'e1', status: 'APPROVED', amount: dec('1000'), paidTotal: dec('0'), heldTotal: dec('0'), description: 'Chalk',
  supplierId: null, payeeName: 'Mr Banda', ...over,
})
const input = (over: Record<string, unknown> = {}) => ({
  amount: 1000, method: 'BANK_TRANSFER', financialAccountId: 'fa1', reference: 'TT 123-45', paidAt: '2026-12-01',
  evidenceKind: 'BANK_SLIP', ...over,
}) as never
const file = { buffer: Buffer.from('slip'), originalname: 'slip.pdf', mimetype: 'application/pdf' }
const voucher = (over: Record<string, unknown> = {}) => ({
  id: 'p1', voucherNumber: 'EPV-2026-000001', supplierId: null, payeeName: 'Mr Banda', amount: dec('1000'), method: 'BANK_TRANSFER',
  financialAccountId: 'fa1', paidAt: new Date('2026-12-01'), status: 'PENDING_APPROVAL', preparedByUid: 'cashier',
  allocations: [{ expenseId: 'e1', amount: dec('1000') }], ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  h.v2.expenses = true
  h.v2.registry = true
  h.threshold = 0
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.staffProfile.findUnique.mockResolvedValue(null)
  h.prisma.expense.findUnique.mockResolvedValue(expense())
  h.prisma.expense.updateMany.mockResolvedValue({ count: 1 })
  h.prisma.financialAccount.findUnique.mockImplementation(async (args: { select?: { ledgerAccount?: unknown } }) =>
    (args.select?.ledgerAccount
      ? { displayName: 'Main bank', ledgerAccount: { code: '1010' } }
      : { status: 'ACTIVE', currency: 'MWK', allowedUses: ['PAY_EXPENSES'], supportedMethods: ['BANK_TRANSFER', 'CASH'] }))
  h.prisma.expensePayment.findFirst.mockResolvedValue(null)
  h.prisma.expensePayment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
  h.prisma.expensePayment.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...voucher(), ...data }))
  h.prisma.financialEvidence.create.mockResolvedValue({ id: 'ev1' })
  h.uploadFile.mockResolvedValue({ fileId: 'finance/evidence/slip.pdf' })
  h.nextNumber.mockResolvedValue(1)
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
})

describe('helpers', () => {
  it('compares references without case, spaces or punctuation (UQ-24)', () => {
    expect(normalizeReference(' tt 123-45 ')).toBe('TT12345')
    expect(normalizeReference('TT12345')).toBe('TT12345')
    expect(normalizeReference('  --  ')).toBeNull()
    expect(normalizeReference(undefined)).toBeNull()
  })

  it('numbers vouchers EPV-year-six digits', () => {
    expect(formatVoucherNumber(2026, 7)).toBe('EPV-2026-000007')
  })

  it('works out what an expense still owes', () => {
    expect(outstandingAmount({ amount: dec('1000'), paidTotal: dec('250'), heldTotal: dec('100') })).toBe(650)
    expect(outstandingAmount({ amount: dec('1000'), paidTotal: dec('1000'), heldTotal: dec('0') })).toBe(0)
  })
})

describe('recording a payment', () => {
  it('needs both finance.v2.expenses and the accounts registry', async () => {
    h.v2.expenses = false
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    h.v2.expenses = true
    h.v2.registry = false
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(h.uploadFile).not.toHaveBeenCalled()
  })

  it('with the default limit of 0 every payment waits for an approver: it holds the amount and books nothing', async () => {
    const payment = await recordExpensePayment('e1', input(), file, 'cashier', 'finance')
    expect(payment).toMatchObject({ status: 'PENDING_APPROVAL', voucherNumber: 'EPV-2026-000001', preparedByUid: 'cashier', payeeName: 'Mr Banda' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ heldTotal: dec('1000'), paidTotal: dec('0'), paymentStatus: 'UNPAID' })
    expect(h.prisma.expensePaymentAllocation.create).toHaveBeenCalledWith({ data: { expensePaymentId: payment.id, expenseId: 'e1', amount: dec('1000') } })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.expense_payment_prepared' })
  })

  it('the claim on the expense checks the totals it read', async () => {
    await recordExpensePayment('e1', input(), file, 'cashier', 'finance')
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].where).toEqual({
      id: 'e1', status: 'APPROVED', paidTotal: dec('0'), heldTotal: dec('0'),
    })
    // The expense is locked before it is read.
    expect(h.prisma.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(h.prisma.expense.findUnique.mock.invocationCallOrder[1]!)
  })

  it('an amount at or below a raised limit is booked at once: Dr Accounts Payable / Cr the payment account (PR-12)', async () => {
    h.threshold = 5000
    const payment = await recordExpensePayment('e1', input({ amount: 400 }), file, 'cashier', 'finance')
    expect(payment).toMatchObject({ status: 'RECORDED', financialTransactionId: 'ft1' })
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({
      type: 'EXPENSE_PAYMENT', sourceType: 'EXPENSE_PAYMENT', eventKey: 'PAYMENT', direction: 'OUT',
      financialAccountId: 'fa1', approvedByUid: null,
    })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['2000', 400, 0], ['1010', 0, 400]])
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ paidTotal: dec('400'), heldTotal: dec('0'), paymentStatus: 'PARTIALLY_PAID' })
  })

  it('paying all that is owed makes the expense PAID and dates it', async () => {
    h.threshold = 5000
    await recordExpensePayment('e1', input({ amount: 1000 }), file, 'cashier', 'finance')
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({
      paidTotal: dec('1000'), paymentStatus: 'PAID', paidAt: new Date('2026-12-01'), paidByUid: 'cashier',
    })
    // The supplier invoice it came from is PAID with it [P4-06].
    expect(h.prisma.supplierInvoice.updateMany).toHaveBeenCalledWith({
      where: { status: 'APPROVED', expense: { is: { id: 'e1' } } }, data: { status: 'PAID' },
    })
  })

  it('a part payment leaves the supplier invoice alone', async () => {
    h.threshold = 5000
    await recordExpensePayment('e1', input({ amount: 400 }), file, 'cashier', 'finance')
    // Still owed, so it has no payment date and stays on the debts list.
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ paidAt: null, paidByUid: null })
    expect(h.prisma.supplierInvoice.updateMany).not.toHaveBeenCalled()
  })

  it('cannot pay more than is still owed, counting what is recorded and what waits for approval', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ paidTotal: dec('600'), heldTotal: dec('300') }))
    await expect(recordExpensePayment('e1', input({ amount: 150 }), file, 'cashier', 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409, details: { outstanding: 100, amount: 150 } })
    expect(h.prisma.expensePayment.create).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
    // The last of it can be paid.
    await expect(recordExpensePayment('e1', input({ amount: 100, reference: 'TT 999' }), file, 'cashier', 'finance')).resolves.toBeDefined()
  })

  it('an expense that is already fully paid says so', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ paidTotal: dec('1000') }))
    await expect(recordExpensePayment('e1', input({ amount: 1 }), file, 'cashier', 'finance'))
      .rejects.toMatchObject({ code: 'STATE_CONFLICT', message: expect.stringContaining('already paid') })
  })

  it('only an approved expense can be paid, and no file is stored for one that cannot', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ status: 'PENDING' }))
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.uploadFile).not.toHaveBeenCalled()
    h.prisma.expense.findUnique.mockResolvedValue(null)
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it.each([
    ['an inactive account', { status: 'ARCHIVED', currency: 'MWK', allowedUses: ['PAY_EXPENSES'], supportedMethods: ['BANK_TRANSFER'] }],
    ['an account not allowed to pay expenses', { status: 'ACTIVE', currency: 'MWK', allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], supportedMethods: ['BANK_TRANSFER'] }],
    ['an account that does not take the method', { status: 'ACTIVE', currency: 'MWK', allowedUses: ['PAY_EXPENSES'], supportedMethods: ['CASH'] }],
    ['an account in another currency', { status: 'ACTIVE', currency: 'USD', allowedUses: ['PAY_EXPENSES'], supportedMethods: ['BANK_TRANSFER'] }],
  ])('refuses %s', async (_name, account) => {
    h.prisma.financialAccount.findUnique.mockResolvedValue(account)
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.prisma.expensePayment.create).not.toHaveBeenCalled()
  })

  it('a supplier expense may be paid from an account allowed for supplier payments', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ supplierId: 's1' }))
    h.prisma.supplier.findUnique.mockResolvedValue({ name: 'Zomba Stationers' })
    h.prisma.financialAccount.findUnique.mockImplementation(async (args: { select?: { ledgerAccount?: unknown } }) =>
      (args.select?.ledgerAccount ? { displayName: 'Main bank', ledgerAccount: { code: '1010' } }
        : { status: 'ACTIVE', currency: 'MWK', allowedUses: ['PAY_SUPPLIERS'], supportedMethods: ['BANK_TRANSFER'] }))
    const payment = await recordExpensePayment('e1', input(), file, 'cashier', 'finance')
    expect(payment).toMatchObject({ supplierId: 's1', payeeName: 'Zomba Stationers' })
  })

  it('a reference already used on that payment account is refused (UQ-24); cash needs no reference', async () => {
    h.prisma.expensePayment.findFirst.mockResolvedValue({ voucherNumber: 'EPV-2026-000009' })
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(h.prisma.expensePayment.findFirst.mock.calls[0]![0].where).toEqual({
      financialAccountId: 'fa1', referenceNormalized: 'TT12345', status: { in: ['PENDING_APPROVAL', 'RECORDED'] },
    })
    h.prisma.expensePayment.findFirst.mockResolvedValue(null)
    await expect(recordExpensePayment('e1', input({ method: 'CASH', reference: undefined }), file, 'cashier', 'finance')).resolves.toBeDefined()
    await expect(recordExpensePayment('e1', input({ method: 'BANK_TRANSFER', reference: undefined }), file, 'cashier', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('the proof is stored as evidence of the voucher, with its hash', async () => {
    await recordExpensePayment('e1', input({ evidenceKind: 'MOBILE_MONEY_SMS' }), file, 'cashier', 'finance')
    const data = h.prisma.financialEvidence.create.mock.calls[0]![0].data
    expect(data).toMatchObject({ ownerType: 'EXPENSE_PAYMENT', kind: 'MOBILE_MONEY_SMS', fileKey: 'finance/evidence/slip.pdf', uploadedByUid: 'cashier' })
    expect(data.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(h.prisma.expensePayment.create.mock.calls[0]![0].data).toMatchObject({ evidenceId: 'ev1' })
  })

  it('a payment dated in the future is refused', async () => {
    await expect(recordExpensePayment('e1', input({ paidAt: '2999-01-01' }), file, 'cashier', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('an expense with no supplier and no payee needs one named', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ payeeName: null }))
    await expect(recordExpensePayment('e1', input(), file, 'cashier', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(recordExpensePayment('e1', input({ payeeName: 'Mrs Phiri' }), file, 'cashier', 'finance')).resolves.toMatchObject({ payeeName: 'Mrs Phiri' })
  })
})

describe('approving a waiting voucher (SoD-04)', () => {
  beforeEach(() => {
    h.prisma.expensePayment.findUnique.mockResolvedValue(voucher())
    h.prisma.expensePayment.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.expense.findUnique.mockResolvedValue(expense({ heldTotal: dec('1000') }))
  })

  it('books Dr Accounts Payable / Cr the payment account, moves held to paid, and records the approver', async () => {
    const saved = await approveExpensePayment('p1', 'boss', 'high_rank')
    expect(h.prisma.expensePayment.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'p1', status: 'PENDING_APPROVAL', approvedByUid: null }, data: { approvedByUid: 'boss' },
    })
    // The database refuses RECORDED without a register row, so the two are written together.
    expect(h.prisma.expensePayment.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { status: 'RECORDED', financialTransactionId: 'ft1' } })
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'EXPENSE_PAYMENT', sourceId: 'p1', approvedByUid: 'boss', actorUid: 'boss' })
    expect(plan.lines.map((l: { accountCode: string; debit?: number; credit?: number }) => [l.accountCode, l.debit ?? 0, l.credit ?? 0]))
      .toEqual([['2000', 1000, 0], ['1010', 0, 1000]])
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ heldTotal: dec('0'), paidTotal: dec('1000'), paymentStatus: 'PAID' })
    expect(saved).toMatchObject({ financialTransactionId: 'ft1' })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.expense_payment_approved', financialTransactionId: 'ft1' })
  })

  it('the person who prepared the voucher cannot approve it, also under another login with the same staff profile', async () => {
    await expect(approveExpensePayment('p1', 'cashier', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    h.prisma.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid: string } }) => ({ id: where.uid === 'boss' || where.uid === 'cashier' ? 's1' : 's2' }))
    await expect(approveExpensePayment('p1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.prisma.expensePayment.updateMany).not.toHaveBeenCalled()
  })

  it('approving twice books once: the second finds the voucher already decided', async () => {
    h.prisma.expensePayment.findUnique.mockResolvedValue(voucher({ status: 'RECORDED' }))
    await expect(approveExpensePayment('p1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    h.prisma.expensePayment.findUnique.mockResolvedValue(voucher())
    h.prisma.expensePayment.updateMany.mockResolvedValue({ count: 0 })
    await expect(approveExpensePayment('p1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('an unknown voucher is NOT_FOUND', async () => {
    h.prisma.expensePayment.findUnique.mockResolvedValue(null)
    await expect(approveExpensePayment('p1', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('rejecting a waiting voucher', () => {
  beforeEach(() => {
    h.prisma.expensePayment.findUnique.mockResolvedValue(voucher())
    h.prisma.expensePayment.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.expensePayment.findUniqueOrThrow.mockResolvedValue(voucher({ status: 'REJECTED' }))
    h.prisma.expense.findUnique.mockResolvedValue(expense({ heldTotal: dec('1000') }))
  })

  it('needs a reason, releases what the voucher held, and books nothing', async () => {
    await expect(rejectExpensePayment('p1', '  ', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await rejectExpensePayment('p1', ' Wrong account ', 'boss', 'high_rank')
    expect(h.prisma.expensePayment.updateMany.mock.calls[0]![0].data).toEqual({ status: 'REJECTED', decisionReason: 'Wrong account' })
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).toMatchObject({ heldTotal: dec('0'), paidTotal: dec('0'), paymentStatus: 'UNPAID' })
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.expense_payment_rejected', reason: 'Wrong account' })
  })
})
