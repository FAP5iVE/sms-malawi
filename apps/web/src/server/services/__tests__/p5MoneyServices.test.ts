/**
 * P5-04, P5-05, P5-06, P5-07: the services that move money out or in after a payroll run is locked, and the staff loan
 * money records. The transaction and the register are stand-ins; the rules and arithmetic are the real ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({
  flags: { payroll: true, loans: true, accountsRegistry: true, permissions: false } as Record<string, boolean>,
  posted: [] as Array<{ event: Record<string, unknown>; plan: { lines: Array<Record<string, unknown>> } }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a hand-made transaction stand-in
  tx: {} as Record<string, any>,
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' },
  assertUploadAllowed: vi.fn(), uploadFile: vi.fn(async () => ({ fileId: 'file1' })),
}))
vi.mock('@/server/lib/financialUnitOfWork', () => {
  class FinancialError extends Error {
    constructor(public code: string, public status: number, message: string, public details?: unknown) { super(message) }
  }
  return { FinancialError, runFinancialTransaction: vi.fn(async (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx)) }
})
vi.mock('@/server/lib/selfReview', () => ({ assertSegregation: vi.fn(), resolvePerson: vi.fn(async (_tx: unknown, uid: string) => ({ uid })) }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async (m: string) => h.flags[m] === true) }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: vi.fn(async () => undefined) }))
vi.mock('@/server/services/accountMappingService', () => ({ createMappingResolver: () => ({ code: async (key: string) => `ACC:${key}` }) }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextNumber: vi.fn(async () => 7) }))
vi.mock('@/server/services/financialRegisterService', () => ({
  recordAndPost: vi.fn(async (_tx: unknown, event: Record<string, unknown>, plan: { lines: Array<Record<string, unknown>> }) => {
    h.posted.push({ event, plan })
    return { transactionId: `ft${h.posted.length}`, journalEntryId: 'je1' }
  }),
}))

import * as disbursements from '../payrollDisbursementService'
import * as remittances from '../statutoryRemittanceService'
import * as loans from '../staffLoanService'
import { resolvePayingAccount } from '../payrollSupport'

const D = (x: number | string) => new Decimal(x)
const file = { originalname: 'slip.pdf', mimetype: 'application/pdf', buffer: Buffer.from('x') }
const account = (over: Record<string, unknown> = {}) => ({
  id: 'fa1', accountCode: 'BANK-01', displayName: 'School bank', status: 'ACTIVE', currency: 'MWK',
  allowedUses: ['PAY_PAYROLL', 'PAY_STATUTORY', 'DISBURSE_LOANS'], supportedMethods: ['BANK_TRANSFER'],
  ledgerAccount: { code: '1050', isActive: true, isPostable: true }, ...over,
})

function baseTx() {
  return {
    $queryRaw: vi.fn(async () => []),
    financialAccount: { findUnique: vi.fn(async () => account()), findUniqueOrThrow: vi.fn(async () => ({ id: 'fa1', ledgerAccount: { code: '1050' } })) },
    financialEvidence: { create: vi.fn(async () => ({})) },
    financialTransaction: { count: vi.fn(async () => 0) },
    // [P9-03] No repair batch has recorded this run's salaries as paid.
    repairBatchItem: { findFirst: vi.fn(async (): Promise<{ batch: { batchNumber: number } } | null> => null) },
  }
}

beforeEach(() => {
  h.flags = { payroll: true, loans: true, accountsRegistry: true, permissions: false }
  h.posted.length = 0
})

describe('resolvePayingAccount', () => {
  it('accepts an active kwacha account open for the use and the method', async () => {
    const tx = baseTx()
    expect(await resolvePayingAccount(tx as never, 'fa1', 'PAY_PAYROLL', 'BANK_TRANSFER')).toMatchObject({ id: 'fa1', ledgerCode: '1050' })
  })
  it.each([
    ['not active', { status: 'DRAFT' }],
    ['not kwacha', { currency: 'USD' }],
    ['not open for the use', { allowedUses: ['PAY_EXPENSES'] }],
    ['not taking the method', { supportedMethods: ['CASH'] }],
    ['on a ledger account that takes no postings', { ledgerAccount: { code: '1050', isActive: true, isPostable: false } }],
  ])('refuses an account that is %s', async (_name, over) => {
    const tx = baseTx()
    tx.financialAccount.findUnique.mockResolvedValueOnce(account(over) as never)
    await expect(resolvePayingAccount(tx as never, 'fa1', 'PAY_PAYROLL', 'BANK_TRANSFER')).rejects.toMatchObject({ status: 400 })
  })
})

describe('salary disbursement (P5-04)', () => {
  it('refuses to start while payroll v2 or the registry is off', async () => {
    h.flags.accountsRegistry = false
    await expect(disbursements.createDisbursement('run1', { financialAccountId: 'fa1', method: 'BANK_TRANSFER', reference: 'R' }, file, 'u', 'finance' as never))
      .rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  })

  it('refuses a run whose salaries a repair batch recorded as already paid', async () => {
    h.tx = {
      ...baseTx(),
      payrollRun: { findUnique: vi.fn(async () => ({ id: 'run1', status: 'LOCKED' })) },
      repairBatchItem: { findFirst: vi.fn(async () => ({ batch: { batchNumber: 7 } })) },
    }
    await expect(disbursements.createDisbursement('run1', { financialAccountId: 'fa1', method: 'BANK_TRANSFER', reference: 'R' }, file, 'u', 'finance' as never))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('repair batch 7') })
  })

  it('refuses a run that is not locked', async () => {
    h.tx = { ...baseTx(), payrollRun: { findUnique: vi.fn(async () => ({ id: 'run1', status: 'APPROVED' })) } }
    await expect(disbursements.createDisbursement('run1', { financialAccountId: 'fa1', method: 'BANK_TRANSFER', reference: 'R' }, file, 'u', 'finance' as never))
      .rejects.toMatchObject({ status: 409 })
  })

  it('creates a batch for every payslip that still has net pay, and attaches the evidence', async () => {
    h.tx = {
      ...baseTx(),
      payrollRun: { findUnique: vi.fn(async () => ({ id: 'run1', status: 'LOCKED' })) },
      payslip: { findMany: vi.fn(async () => [
        { id: 'a', staffUid: 'u1', staffName: 'A', netSalary: D(700), payments: [] },
        { id: 'b', staffUid: 'u2', staffName: 'B', netSalary: D(300), payments: [{ amount: D(300) }] }, // already paid
      ]) },
      payrollDisbursement: { create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'pd1', reference: 'R', disbursementNumber: 'PD-X', payments: [{}], ...args.data })) },
    }
    const row = await disbursements.createDisbursement('run1', { financialAccountId: 'fa1', method: 'BANK_TRANSFER', reference: ' R ' }, file, 'u', 'finance' as never)
    const data = h.tx.payrollDisbursement.create.mock.calls[0][0].data
    expect(String(data.totalAmount)).toBe('700')
    expect(data.payments.create).toHaveLength(1)
    expect(data.reference).toBe('R')
    expect(h.tx.financialEvidence.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerType: 'PayrollDisbursement', ownerId: 'pd1', fileKey: 'file1' }) })
    expect(row.id).toBe('pd1')
  })

  it('posts Dr salaries payable, Cr the paying account for what was paid, and marks the batch PARTIAL when one failed', async () => {
    h.tx = {
      ...baseTx(),
      payrollDisbursement: {
        findUnique: vi.fn(async () => ({ payrollRunId: 'run1' })),
        findUniqueOrThrow: vi.fn(async () => ({ id: 'pd1', payrollRunId: 'run1', financialAccountId: 'fa1', disbursementNumber: 'PD-X', reference: 'R', status: 'PENDING', version: 0,
          payments: [{ id: 'p1', status: 'PENDING', amount: D(700) }, { id: 'p2', status: 'PENDING', amount: D(300) }] })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      payslipPayment: {
        updateMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(async () => [{ status: 'PAID' }, { status: 'FAILED' }]),
      },
    }
    await disbursements.confirmDisbursement('pd1', [{ paymentId: 'p1', status: 'PAID' }, { paymentId: 'p2', status: 'FAILED' }], 'u', 'finance' as never)
    const lines = h.posted[0]!.plan.lines
    expect(lines).toEqual([
      expect.objectContaining({ accountCode: 'ACC:LIAB.SALARIES', debit: 700 }),
      expect.objectContaining({ accountCode: '1050', credit: 700 }),
    ])
    expect(h.posted[0]!.event.eventKey).toBe('DISBURSEMENT:pd1:1')
    expect(h.tx.payrollDisbursement.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PARTIAL' }) }))
  })

  it('refuses to confirm a payment twice', async () => {
    h.tx = {
      ...baseTx(),
      payrollDisbursement: {
        findUnique: vi.fn(async () => ({ payrollRunId: 'run1' })),
        findUniqueOrThrow: vi.fn(async () => ({ id: 'pd1', payrollRunId: 'run1', financialAccountId: 'fa1', version: 0, status: 'PARTIAL', payments: [{ id: 'p1', status: 'PAID', amount: D(700) }] })),
      },
    }
    await expect(disbursements.confirmDisbursement('pd1', [{ paymentId: 'p1', status: 'PAID' }], 'u', 'finance' as never)).rejects.toMatchObject({ status: 409 })
    expect(h.posted).toHaveLength(0)
  })
})

describe('statutory remittances (P5-05)', () => {
  const rem = (over: Record<string, unknown> = {}) => ({
    id: 'rem1', remittanceNumber: 'REM-2026-000001', payrollRunId: 'run1', kind: 'PAYE', periodMonth: 11, periodYear: 2026,
    payeeName: 'MRA', amountDue: D(1000), amountPaid: D(0), dueDate: new Date('2099-01-14'), status: 'DUE', version: 0, ...over,
  })
  const input = { amount: '400.00', financialAccountId: 'fa1', method: 'BANK_TRANSFER' as const, reference: 'MRA-1' }

  it('posts Dr the liability, Cr the paying account, and leaves the row PARTIAL', async () => {
    h.tx = {
      ...baseTx(),
      statutoryRemittance: { findUnique: vi.fn(async () => rem()), updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => rem()) },
      statutoryRemittancePayment: { count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: 'rp1' })) },
    }
    await remittances.pay('rem1', input, file, 'u', 'finance' as never)
    expect(h.posted[0]!.plan.lines).toEqual([
      expect.objectContaining({ accountCode: 'ACC:LIAB.PAYE', debit: 400 }),
      expect.objectContaining({ accountCode: '1050', credit: 400 }),
    ])
    expect(h.tx.statutoryRemittance.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PARTIAL' }) }))
    expect(h.tx.financialEvidence.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerType: 'StatutoryRemittancePayment', ownerId: 'rp1' }) })
  })

  it('marks the row PAID when the last of it is paid, and refuses more than is due', async () => {
    h.tx = {
      ...baseTx(),
      statutoryRemittance: { findUnique: vi.fn(async () => rem({ amountPaid: D(600), status: 'PARTIAL' })), updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => rem()) },
      statutoryRemittancePayment: { count: vi.fn(async () => 1), create: vi.fn(async () => ({ id: 'rp2' })) },
    }
    await remittances.pay('rem1', input, file, 'u', 'finance' as never)
    expect(h.tx.statutoryRemittance.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PAID' }) }))
    expect(h.posted[0]!.event.eventKey).toBe('REMITTANCE:rem1:2')
    await expect(remittances.pay('rem1', { ...input, amount: '400.01' }, file, 'u', 'finance' as never)).rejects.toMatchObject({ status: 400 })
  })

  it('refuses a cancelled or already paid row', async () => {
    h.tx = { ...baseTx(), statutoryRemittance: { findUnique: vi.fn(async () => rem({ status: 'CANCELLED' })) } }
    await expect(remittances.pay('rem1', input, file, 'u', 'finance' as never)).rejects.toMatchObject({ status: 409 })
  })
})

describe('staff loans (P5-06, P5-07)', () => {
  const loan = (over: Record<string, unknown> = {}) => ({
    id: 'loan0001abcd', staffId: 's1', amount: D(1000), interestAmount: D(100), balance: D(1100), totalRepaid: D(0), status: 'DISBURSED',
    monthlyDeduction: D(100), approvedByUid: 'hr1', staff: { uid: 'u1', firstName: 'Ann', lastName: 'Banda' }, ...over,
  })
  const money = { financialAccountId: 'fa1', method: 'BANK_TRANSFER' as const, reference: 'LN-1' }

  it('pays out the PRINCIPAL only: interest is income when collected (OQ-09)', async () => {
    h.tx = {
      ...baseTx(),
      staffLoan: { findUnique: vi.fn(async () => loan({ status: 'APPROVED' })), updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => loan()) },
      staffLoanDisbursement: { create: vi.fn(async () => ({ id: 'ld1' })) },
      salaryStructure: { updateMany: vi.fn(async () => ({ count: 1 })) },
    }
    await loans.disburse('loan0001abcd', money, file, 'fin1', 'finance' as never)
    expect(h.posted[0]!.plan.lines).toEqual([
      expect.objectContaining({ accountCode: 'ACC:ASSET.LOAN_RECEIVABLE', debit: 1000 }),
      expect.objectContaining({ accountCode: '1050', credit: 1000 }),
    ])
    expect(h.tx.staffLoanDisbursement.create).toHaveBeenCalled()
  })

  it('refuses to disburse a loan that is not approved', async () => {
    h.tx = { ...baseTx(), staffLoan: { findUnique: vi.fn(async () => loan({ status: 'PENDING' })) } }
    await expect(loans.disburse('loan0001abcd', money, file, 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
  })

  const repayTx = (l = loan()) => ({
    ...baseTx(),
    staffLoan: { findUnique: vi.fn(async () => l), updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => l) },
    staffLoanRepayment: {
      aggregate: vi.fn(async () => ({ _sum: { principalPortion: null, interestPortion: null } })),
      create: vi.fn(async () => ({})),
    },
    salaryStructure: { updateMany: vi.fn(async () => ({ count: 1 })) },
  })

  it('records a repayment: Dr the account, Cr receivable for principal, Cr interest income for interest', async () => {
    h.tx = repayTx()
    await loans.recordRepayment('loan0001abcd', '110.00', money, file, 'fin1', 'finance' as never)
    expect(h.posted[0]!.plan.lines).toEqual([
      expect.objectContaining({ accountCode: '1050', debit: 110 }),
      expect.objectContaining({ accountCode: 'ACC:ASSET.LOAN_RECEIVABLE', credit: 100 }),
      expect.objectContaining({ accountCode: 'ACC:REVENUE.LOAN_INTEREST', credit: 10 }),
    ])
    const created = h.tx.staffLoanRepayment.create.mock.calls[0][0].data
    expect(created).toMatchObject({ source: 'MANUAL', financialTransactionId: 'ft1' })
    expect(String(created.balanceAfter)).toBe('990')
    expect(h.tx.staffLoan.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'loan0001abcd', balance: D(1100) } }))
  })

  it('settles the loan and stops the payroll deduction when the whole balance is repaid', async () => {
    h.tx = repayTx()
    await loans.recordRepayment('loan0001abcd', '1100.00', money, file, 'fin1', 'finance' as never)
    expect(h.tx.staffLoan.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SETTLED' }) }))
    expect(h.tx.salaryStructure.updateMany).toHaveBeenCalledWith({ where: { staffUid: 'u1' }, data: { monthlyLoanDeduction: 0 } })
  })

  it('refuses a repayment larger than the balance, or on a loan that is not being repaid', async () => {
    h.tx = repayTx()
    await expect(loans.recordRepayment('loan0001abcd', '1100.01', money, file, 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 400 })
    h.tx = repayTx(loan({ status: 'SETTLED', balance: D(0) }))
    await expect(loans.recordRepayment('loan0001abcd', '1.00', money, file, 'fin1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
  })

  it('writes off the unpaid principal to bad debt and drops the unpaid interest, never booked (PR-22)', async () => {
    h.tx = repayTx(loan({ balance: D(660), totalRepaid: D(440) }))
    h.tx.staffLoanRepayment.aggregate.mockResolvedValue({ _sum: { principalPortion: D(400), interestPortion: D(40) } })
    await loans.writeOff('loan0001abcd', 'Staff member left, unrecoverable', 'hr1', 'high_rank' as never)
    expect(h.posted[0]!.plan.lines).toEqual([
      expect.objectContaining({ accountCode: 'ACC:EXPENSE.BAD_DEBT', debit: 600 }),
      expect.objectContaining({ accountCode: 'ACC:ASSET.LOAN_RECEIVABLE', credit: 600 }),
    ])
    const row = h.tx.staffLoanRepayment.create.mock.calls[0][0].data
    expect(row).toMatchObject({ source: 'WRITE_OFF' })
    expect(String(row.principalPortion)).toBe('600')
    expect(String(row.interestPortion)).toBe('60')
    expect(h.tx.staffLoan.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SETTLED' }) }))
  })

  it('needs the loans, payroll and registry flags all on', async () => {
    h.flags.loans = false
    await expect(loans.recordRepayment('loan0001abcd', '1.00', money, file, 'fin1', 'finance' as never)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
  })
})

// ── P5-08: built, off ────────────────────────────────────────────────────────────────────────────────────────────
describe('fine deduction from salary (P5-08, off)', () => {
  it('caps a deduction at the smallest of the consent, the unpaid fine and the share of net pay', async () => {
    const { capDeduction } = await import('../fineDeductionService')
    expect(capDeduction(500, 300, 10_000, 10).toFixed(2)).toBe('300.00')
    expect(capDeduction(200, 300, 10_000, 10).toFixed(2)).toBe('200.00')
    expect(capDeduction(5_000, 3_000, 10_000, 10).toFixed(2)).toBe('1000.00')
    expect(capDeduction(500, 300, 0, 10).toFixed(2)).toBe('0.00')
  })
})
