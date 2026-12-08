/**
 * payrollApprovalService.lockBalance.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-03: with the 0.01 balancing tolerance removed,
 * the payroll journal must balance to the cent on its own. Before, `lock` skipped the deductions
 * line when gross - net was exactly 0.01 and the old tolerance hid the resulting 0.01 imbalance.
 * [P1-05] A journal line cannot be zero, so `lock` writes no zero line, and no entry at all for a
 * run with nothing to pay; `rollback` of such a run reverses nothing.
 *
 * This test uses the REAL createJournalEntry's balance rule (accountingService is only mocked at
 * its database edge), so it fails if the lines the payroll builds do not balance exactly.
 * [P1-08] lock and rollback now run in one transaction and go through the REAL financial register,
 * which is mocked at its database edge too.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(async () => []),
    payrollRun: { findUnique: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
    // [P5-03] What a rollback looks at before it moves a run back: nothing was paid, no loan repayments, no remittances.
    payslipPayment: { count: vi.fn(async () => 0) },
    statutoryRemittance: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
    staffLoanRepayment: { findMany: vi.fn(async () => []) },
    fineDeductionConsent: { findMany: vi.fn(async () => []) }, // [P5-08] a rollback also looks for fines payroll settled
    financialTransaction: {
      count: vi.fn(async () => 0), findFirst: vi.fn(),
      create: vi.fn(async () => ({ id: 'ft1', transactionNumber: 'TXN-2026-000001' })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    chartOfAccount: {
      findMany: vi.fn(async () => [
        { id: 'a5000', code: '5000' }, { id: 'a2100', code: '2100' }, { id: 'a2000', code: '2000' },
      ]),
      update: vi.fn(),
    },
    journalEntry: {
      create: vi.fn(async () => ({ id: 'je1' })), findUnique: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  }
  prisma.$transaction = vi.fn(async (fn: (c: unknown) => unknown) => fn(prisma))
  return { prisma }
})
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({ log: vi.fn(), logAfterCommit: vi.fn(), recordFinancial: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/lib/selfReview', () => ({ assertNotSelfReview: vi.fn() }))

import { lock, rollback } from '../payrollApprovalService'

const run = (gross: string, net: string) => ({
  id: 'run1', status: 'APPROVED', month: 11, year: 2026,
  totalGross: new Decimal(gross), totalNet: new Decimal(net),
})

/** Lines the payroll handed to the journal, as [code, debit, credit]. */
const registered = () => h.prisma.financialTransaction.create.mock.calls[0]![0].data
/** The status change the lock or rollback claimed. */
// [P5-03] The lock also records when and by whom, and a rollback counts itself: only the status change is checked here.
const claimOf = (from: string, to: string) => ({ where: { id: 'run1', status: from }, data: expect.objectContaining({ status: to }) })
const postedLines = () =>
  (h.prisma.journalEntry.create.mock.calls[0]![0].data.lines.create as Array<{ accountId: string; debit: Decimal; credit: Decimal }>)
    .map((l) => [l.accountId, String(l.debit), String(l.credit)])

beforeEach(() => {
  vi.clearAllMocks()
  h.prisma.journalEntry.findUnique.mockResolvedValue({
    id: 'je1', status: 'DRAFT', isPosted: false,
    lines: [
      { accountId: 'a5000', debit: new Decimal('1'), credit: new Decimal('0'), account: { type: 'EXPENSE' } },
      { accountId: 'a2100', debit: new Decimal('0'), credit: new Decimal('1'), account: { type: 'LIABILITY' } },
    ],
  })
})

describe('payroll lock balances exactly (P1-03)', () => {
  it('deductions of exactly 0.01 are booked (this used to be skipped and hidden by the tolerance)', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('1000.01', '1000.00'))
    await expect(lock('run1', 'u1', 'finance' as never)).resolves.toBeDefined()
    expect(postedLines()).toEqual([
      ['a5000', '1000.01', '0'],
      ['a2100', '0', '1000'],
      ['a2000', '0', '0.01'],
    ])
  })

  it('a float-unfriendly difference is exact: 0.3 - 0.1 style amounts book 0.20, not 0.19999…', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('1234567.89', '1000000.10'))
    await lock('run1', 'u1', 'finance' as never)
    expect(postedLines()).toEqual([
      ['a5000', '1234567.89', '0'],
      ['a2100', '0', '1000000.1'],
      ['a2000', '0', '234567.79'],
    ])
  })

  it('no deductions: no third line, and still balanced', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('500.00', '500.00'))
    await lock('run1', 'u1', 'finance' as never)
    expect(postedLines()).toEqual([
      ['a5000', '500', '0'],
      ['a2100', '0', '500'],
    ])
  })

  it('net pay above gross cannot be booked: refused as UNBALANCED, nothing written', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('100.00', '100.01'))
    await expect(lock('run1', 'u1', 'finance' as never)).rejects.toMatchObject({ code: 'UNBALANCED', status: 422 })
    // The claim is inside the same transaction as the entry, so the database undoes it with the rest.
    expect(h.prisma.journalEntry.create).not.toHaveBeenCalled()
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
  })
})

describe('payroll runs with a zero amount (P1-05)', () => {
  it('everything deducted: no net-pay line, gross against deductions', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('250.00', '0'))
    await lock('run1', 'u1', 'finance' as never)
    expect(postedLines()).toEqual([
      ['a5000', '250', '0'],
      ['a2000', '0', '250'],
    ])
  })

  it.each([
    ['with some gross pay', '100.00', '-20.00', [['a5000', '100', '0'], ['a2100', '20', '0'], ['a2000', '0', '120']]],
    ['with no gross pay', '0', '-75.50', [['a2100', '75.5', '0'], ['a2000', '0', '75.5']]],
  ])('negative net pay %s is a debit on salaries payable, never a negative line', async (_n, gross, net, expected) => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run(gross, net))
    await expect(lock('run1', 'u1', 'finance' as never)).resolves.toBeDefined()
    expect(postedLines()).toEqual(expected)
  })

  it('nothing to pay: the run locks without a journal entry or a register row', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('0', '0'))
    await expect(lock('run1', 'u1', 'finance' as never)).resolves.toBeDefined()
    expect(h.prisma.journalEntry.create).not.toHaveBeenCalled()
    expect(h.prisma.financialTransaction.create).not.toHaveBeenCalled()
    expect(h.prisma.payrollRun.updateMany).toHaveBeenCalledWith(claimOf('APPROVED', 'LOCKED'))
  })

  it('rolling back a run with nothing to pay does not go looking for an older entry', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('0', '0'), status: 'LOCKED' })
    await rollback('run1', 'wrong month', 'u1', 'finance' as never)
    expect(h.prisma.financialTransaction.findFirst).not.toHaveBeenCalled()
    expect(h.prisma.journalEntry.findFirst).not.toHaveBeenCalled()
    expect(h.prisma.journalEntry.updateMany).not.toHaveBeenCalled()
    expect(h.prisma.payrollRun.updateMany).toHaveBeenCalledWith(claimOf('LOCKED', 'PENDING_APPROVAL'))
  })

  it('rolling back a run with amounts still looks up its entry', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('250.00', '200.00'), status: 'LOCKED' })
    h.prisma.financialTransaction.findFirst.mockResolvedValue(null)
    h.prisma.journalEntry.findFirst.mockResolvedValue(null)
    await rollback('run1', 'wrong month', 'u1', 'finance' as never)
    expect(h.prisma.journalEntry.findFirst).toHaveBeenCalledTimes(1)
    expect(h.prisma.financialTransaction.create).not.toHaveBeenCalled()
  })
})

describe('payroll lock and rollback go through the register (P1-08)', () => {
  it('lock claims APPROVED and registers RECOGNITION:v1, moving no cash', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('250.00', '200.00'), approvedByUid: 'boss' })
    await lock('run1', 'u1', 'finance' as never)
    expect(h.prisma.payrollRun.updateMany).toHaveBeenCalledWith(claimOf('APPROVED', 'LOCKED'))
    expect(registered()).toMatchObject({
      type: 'PAYROLL_RECOGNITION', sourceType: 'PAYROLL_RUN', sourceId: 'run1', eventKey: 'RECOGNITION:v1',
      direction: 'NONE', actorUid: 'u1', approvedByUid: 'boss',
    })
    expect(String(registered().amount)).toBe('250')
  })

  it('a run locked again after a rollback is the next version', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('250.00', '200.00'))
    h.prisma.financialTransaction.count.mockResolvedValueOnce(1)
    await lock('run1', 'u1', 'finance' as never)
    expect(registered().eventKey).toBe('RECOGNITION:v2')
  })

  it('a second lock is refused before anything is written', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('250.00', '200.00'), status: 'LOCKED' })
    await expect(lock('run1', 'u1', 'finance' as never)).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.prisma.payrollRun.updateMany).not.toHaveBeenCalled()
    expect(h.prisma.financialTransaction.create).not.toHaveBeenCalled()
  })

  it('losing the claim to another request is 409, with nothing written', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue(run('250.00', '200.00'))
    h.prisma.payrollRun.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(lock('run1', 'u1', 'finance' as never)).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.financialTransaction.create).not.toHaveBeenCalled()
  })

  it('rollback reverses the registered recognition as REVERSAL of the same version', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('250.00', '200.00'), status: 'LOCKED' })
    h.prisma.financialTransaction.findFirst.mockResolvedValue({
      id: 'ft0', journalEntryId: 'je0', eventKey: 'RECOGNITION:v2', amount: new Decimal('250'),
    })
    h.prisma.journalEntry.findUniqueOrThrow.mockResolvedValue({
      id: 'je0', status: 'POSTED', reference: 'PAY-2026-11', description: 'Payroll', sourceType: 'PAYROLL_RUN', sourceId: 'run1',
      lines: [
        { debit: new Decimal('250'), credit: new Decimal('0'), account: { code: '5000' } },
        { debit: new Decimal('0'), credit: new Decimal('250'), account: { code: '2100' } },
      ],
    })
    await rollback('run1', 'wrong month', 'u1', 'finance' as never)
    // The register's creation time is `recordedAt`; it has no `createdAt`.
    expect(h.prisma.financialTransaction.findFirst.mock.calls[0]![0].orderBy).toEqual({ recordedAt: 'desc' })
    expect(h.prisma.financialTransaction.updateMany).toHaveBeenCalledWith({
      where: { id: 'ft0', status: 'POSTED' }, data: { status: 'REVERSED' },
    })
    expect(registered()).toMatchObject({
      type: 'PAYROLL_REVERSAL', eventKey: 'REVERSAL:v2', reversalOfId: 'ft0', direction: 'NONE',
    })
    expect(h.prisma.journalEntry.findFirst).not.toHaveBeenCalled()
  })

  it('a run locked before the register existed is reversed by its reference', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({ ...run('250.00', '200.00'), status: 'LOCKED' })
    h.prisma.financialTransaction.findFirst.mockResolvedValue(null)
    h.prisma.journalEntry.findFirst.mockResolvedValue({ id: 'old1' })
    h.prisma.journalEntry.findUniqueOrThrow.mockResolvedValue({
      id: 'old1', status: 'POSTED', reference: 'PAY-2026-11', description: 'Payroll', sourceType: null, sourceId: null,
      lines: [
        { debit: new Decimal('250'), credit: new Decimal('0'), account: { code: '5000' } },
        { debit: new Decimal('0'), credit: new Decimal('250'), account: { code: '2100' } },
      ],
    })
    await rollback('run1', 'wrong month', 'u1', 'finance' as never)
    expect(h.prisma.journalEntry.findFirst.mock.calls[0]![0].where).toEqual({ reference: 'PAY-2026-11', status: 'POSTED' })
    expect(registered()).toMatchObject({ type: 'PAYROLL_REVERSAL', eventKey: 'REVERSAL:old1' })
    expect(registered().reversalOfId).toBeUndefined()
  })
})
