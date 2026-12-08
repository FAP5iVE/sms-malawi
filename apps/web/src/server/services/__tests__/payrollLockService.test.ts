/**
 * P5-03, P5-05, P5-07: what locking a payroll run books, what it repays on loans, and what rolling it back undoes.
 * The transaction is a hand-made stand-in; the arithmetic is the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => ({ v2: true, posted: [] as Array<{ event: Record<string, unknown>; plan: { lines: Array<Record<string, unknown>> } }> }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.v2) }))
vi.mock('@/server/services/accountMappingService', () => ({
  createMappingResolver: () => ({ code: async (key: string) => `ACC:${key}` }),
}))
vi.mock('@/server/services/invoiceNumberService', () => {
  let n = 0
  return { nextNumber: vi.fn(async () => ++n) }
})
vi.mock('@/server/services/financialRegisterService', () => ({
  recordAndPost: vi.fn(async (_tx: unknown, event: Record<string, unknown>, plan: { lines: Array<Record<string, unknown>> }) => {
    h.posted.push({ event, plan })
    return { transactionId: 'ft1', journalEntryId: 'je1' }
  }),
}))

import { lockV2, assertNothingPaid, undoV2, remittanceDueDate, REMITTANCE_DUE_DAY } from '../payrollLockService'

const D = (x: number | string) => new Decimal(x)

function payslip(over: Record<string, unknown> = {}) {
  return {
    id: 'ps1', payrollRunId: 'run1', staffUid: 'u1', staffId: 's1', staffName: 'Ann Banda', calcVersion: 2,
    grossSalary: D(1000), paye: D(100), pension: D(50), employerPension: D(100), employerOther: D(0),
    loanDeduction: D(0), otherDeduction: D(0), fineDeduction: D(0), netSalary: D(850), ...over,
  }
}

function makeTx(payslips: unknown[], loan?: Record<string, unknown>) {
  const loanRow = loan ?? { id: 'l1', staffId: 's1', amount: D(1000), interestAmount: D(100), balance: D(1100), totalRepaid: D(0), status: 'DISBURSED', monthlyDeduction: D(100) }
  return {
    payslip: { findMany: vi.fn(async () => payslips), update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })) },
    staffLoan: {
      findMany: vi.fn(async (args: { select?: unknown }) => (args.select ? [{ id: 'l1' }] : [loanRow])),
      updateMany: vi.fn(async () => ({ count: 1 })), findUniqueOrThrow: vi.fn(async () => loanRow), update: vi.fn(async () => ({})),
    },
    staffLoanRepayment: {
      aggregate: vi.fn(async () => ({ _sum: { principalPortion: null, interestPortion: null } })),
      create: vi.fn(async () => ({ id: 'rep1' })), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 1 })),
    },
    salaryStructure: { updateMany: vi.fn(async () => ({ count: 1 })) },
    fineDeductionConsent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 1 })), update: vi.fn(async () => ({})) },
    libraryFine: { findUnique: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 1 })) },
    statutoryRemittance: { create: vi.fn(async () => ({})), count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 1 })) },
    financialTransaction: { count: vi.fn(async () => 0) },
    payslipPayment: { count: vi.fn(async () => 0) },
    staffProfile: { findUnique: vi.fn(async () => ({ uid: 'u1' })) },
    $queryRaw: vi.fn(async () => []),
  }
}

const run = { id: 'run1', month: 11, year: 2026, approvedByUid: 'hr1', totalGross: D(1000), totalNet: D(850) }
const actor = { actorUid: 'fin1', actorRole: 'finance' as never }

beforeEach(() => { h.v2 = true; h.posted.length = 0 })

describe('lockV2', () => {
  it('does nothing when payroll v2 is off or a payslip was made by the old calculation', async () => {
    h.v2 = false
    expect(await lockV2(makeTx([payslip()]) as never, run, actor, 'PAY-2026-11')).toBeNull()
    h.v2 = true
    expect(await lockV2(makeTx([payslip({ calcVersion: 1 })]) as never, run, actor, 'PAY-2026-11')).toBeNull()
    expect(h.posted).toHaveLength(0)
  })

  it('books one balanced entry with a line for each component (PR-16)', async () => {
    const tx = makeTx([payslip()])
    const booked = await lockV2(tx as never, run, actor, 'PAY-2026-11')
    expect(booked).toEqual({ registerId: 'ft1', journalEntryId: 'je1' })
    const lines = h.posted[0]!.plan.lines
    const by = (code: string) => lines.find((l) => l.accountCode === code)
    expect(by('ACC:EXPENSE.PAYROLL')?.debit).toBe(1000)
    expect(by('ACC:EXPENSE.EMPLOYER_PENSION')?.debit).toBe(100)
    expect(by('ACC:LIAB.SALARIES')?.credit).toBe(850)
    expect(by('ACC:LIAB.PAYE')?.credit).toBe(100)
    expect(by('ACC:LIAB.PENSION_EE')?.credit).toBe(50)
    expect(by('ACC:LIAB.PENSION_ER')?.credit).toBe(100)
    expect(by('ACC:EXPENSE.EMPLOYER_OTHER')).toBeUndefined() // a zero amount gets no line
    const debit = lines.reduce((a, l) => a + Number(l.debit ?? 0), 0)
    const credit = lines.reduce((a, l) => a + Number(l.credit ?? 0), 0)
    expect(debit).toBe(credit)
    expect(h.posted[0]!.event.eventKey).toBe('RECOGNITION:v1')
  })

  it('repays a loan from the payslip, split between principal and interest, and books both (OQ-09)', async () => {
    // 1000 principal + 100 interest owed; 110 deducted -> 100 principal + 10 interest.
    const tx = makeTx([payslip({ loanDeduction: D(110), netSalary: D(740) })])
    await lockV2(tx as never, { ...run, totalNet: D(740) }, actor, 'PAY-2026-11')
    const created = (tx.staffLoanRepayment.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(created).toMatchObject({ loanId: 'l1', source: 'PAYROLL', payslipId: 'ps1', payrollRunId: 'run1' })
    expect(String(created.principalPortion)).toBe('100')
    expect(String(created.interestPortion)).toBe('10')
    expect(String(created.balanceAfter)).toBe('990')
    const lines = h.posted[0]!.plan.lines
    expect(lines.find((l) => l.accountCode === 'ACC:ASSET.LOAN_RECEIVABLE')?.credit).toBe(100)
    expect(lines.find((l) => l.accountCode === 'ACC:REVENUE.LOAN_INTEREST')?.credit).toBe(10)
    expect(tx.payslip.update).toHaveBeenCalledWith({ where: { id: 'ps1' }, data: { loanRepaymentId: 'rep1' } })
    expect(tx.staffLoan.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'l1', balance: D(1100) } }))
  })

  it('refuses a payslip whose loan balance is now smaller than its deduction', async () => {
    const tx = makeTx([payslip({ loanDeduction: D(200), netSalary: D(650) })], { id: 'l1', staffId: 's1', amount: D(100), interestAmount: D(0), balance: D(100), totalRepaid: D(0), status: 'REPAYING', monthlyDeduction: D(100) })
    await expect(lockV2(tx as never, { ...run, totalNet: D(650) }, actor, 'PAY-2026-11')).rejects.toMatchObject({ status: 409 })
    expect(h.posted).toHaveLength(0)
  })

  it('refuses when the run totals are not the sums of its payslips', async () => {
    await expect(lockV2(makeTx([payslip()]) as never, { ...run, totalGross: D(999) }, actor, 'PAY-2026-11')).rejects.toMatchObject({ status: 409 })
  })

  it('creates a due row for each body that is owed something, due on the 14th of the next month', async () => {
    const tx = makeTx([payslip()])
    await lockV2(tx as never, run, actor, 'PAY-2026-11')
    const kinds = tx.statutoryRemittance.create.mock.calls.map((c) => (c as unknown as [{ data: { kind: string } }])[0].data.kind)
    expect(kinds).toEqual(['PAYE', 'PENSION_EMPLOYEE', 'PENSION_EMPLOYER'])
    const first = (tx.statutoryRemittance.create.mock.calls[0] as unknown as [{ data: { dueDate: Date; remittanceNumber: string } }])[0].data
    expect(first.dueDate.toISOString().slice(0, 10)).toBe('2026-12-14')
    expect(first.remittanceNumber).toMatch(/^REM-2026-\d{6}$/)
  })
})

describe('remittanceDueDate', () => {
  it('rolls December over into January of the next year', () => {
    expect(remittanceDueDate(12, 2026).toISOString().slice(0, 10)).toBe(`2027-01-${REMITTANCE_DUE_DAY}`)
  })
})

describe('assertNothingPaid and undoV2', () => {
  it('stops a rollback once a salary is paid or waiting, or tax has been paid', async () => {
    const paid = makeTx([])
    paid.payslipPayment.count.mockResolvedValueOnce(1)
    await expect(assertNothingPaid(paid as never, 'run1')).rejects.toMatchObject({ status: 409 })
    const remitted = makeTx([])
    remitted.statutoryRemittance.count.mockResolvedValueOnce(1)
    await expect(assertNothingPaid(remitted as never, 'run1')).rejects.toMatchObject({ status: 409 })
    await expect(assertNothingPaid(makeTx([]) as never, 'run1')).resolves.toBeUndefined()
  })

  it('reverses the loan repayments, restores the loan and cancels the remittance rows', async () => {
    const tx = makeTx([])
    tx.staffLoanRepayment.findMany.mockResolvedValueOnce([{ id: 'rep1', loanId: 'l1', amount: D(110) }] as never)
    tx.staffLoan.findUniqueOrThrow.mockResolvedValueOnce({ id: 'l1', staffId: 's1', status: 'SETTLED', balance: D(0), totalRepaid: D(1100), monthlyDeduction: D(110) } as never)
    await undoV2(tx as never, 'run1', 'wrong rate', 'fin1')
    expect(tx.staffLoanRepayment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'rep1', reversedAt: null } }))
    const restored = (tx.staffLoan.update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(String(restored.balance)).toBe('110')
    expect(restored.status).toBe('REPAYING')
    expect(restored.settledAt).toBeNull()
    expect(tx.salaryStructure.updateMany).toHaveBeenCalledWith({ where: { staffUid: 'u1' }, data: { monthlyLoanDeduction: D(110) } })
    expect(tx.payslip.updateMany).toHaveBeenCalledWith({ where: { loanRepaymentId: 'rep1' }, data: { loanRepaymentId: null } })
    expect(tx.statutoryRemittance.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'CANCELLED' }) }))
  })
})

describe('componentLines', () => {
  it('is the one list the lock books and the preview shows: zero amounts are left out and debits equal credits', async () => {
    const { componentLines } = await import('../payrollLockService')
    const t = { gross: D(1000), net: D(740), paye: D(100), pensionEmployee: D(50), pensionEmployer: D(100), employerOther: D(0),
      otherDeduction: D(0), fineDeduction: D(0), loanPrincipal: D(100), loanInterest: D(10) }
    const lines = componentLines(t)
    expect(lines.map((l) => l.key)).toEqual([
      'EXPENSE.PAYROLL', 'EXPENSE.EMPLOYER_PENSION', 'LIAB.SALARIES', 'LIAB.PAYE', 'LIAB.PENSION_EE', 'LIAB.PENSION_ER',
      'ASSET.LOAN_RECEIVABLE', 'REVENUE.LOAN_INTEREST',
    ])
    const dr = lines.filter((l) => l.side === 'debit').reduce((a, l) => a + Number(l.amount), 0)
    const cr = lines.filter((l) => l.side === 'credit').reduce((a, l) => a + Number(l.amount), 0)
    expect(dr).toBe(cr)
  })
})
