// @vitest-environment node
/**
 * financeSegregation.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-10 (Part 5 §2, segregation of duties).
 *
 * With `finance.v2.permissions` on, one person cannot take both sides of a money decision: SoD-05, SoD-06, SoD-07,
 * SoD-08 and SoD-14. With it off, the services behave as before. Prisma and the register are mocked: these prove who
 * is refused inside the transaction. That a refusal undoes the claim made before it is the database's job.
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
    libraryFine: model(), fineWaiverRequest: model(), assetAdvance: model(),
    staffLoan: model(), salaryStructure: model(), staffProfile: model(), payrollRun: model(),
  }
  prisma.$transaction = vi.fn()
  return { prisma, recordAndPost: vi.fn(), permissionsV2: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({
  log: vi.fn(), logAfterCommit: vi.fn(), logAsync: vi.fn(), recordFinancial: vi.fn(),
}))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: h.permissionsV2, get: vi.fn(async () => 0), getMany: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/tempPassword', () => ({ generateTempPassword: vi.fn() }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/algoliaService', () => ({ bulkIndexAssets: vi.fn(), indexAsset: vi.fn(), indexStaff: vi.fn(), updateAsset: vi.fn(), updateStaff: vi.fn() }))
vi.mock('@/server/services/leaveConflictService', () => ({ checkLeaveConflicts: vi.fn() }))
vi.mock('@/server/services/notificationService', () => ({ sendLeaveUpdate: vi.fn() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import { payLibraryFine, approveFineWaiver } from '../libraryWorkflowService'
import { reconcileAdvance, writeOffAdvance } from '../assetService'
import { disburseLoan, recordLoanRepayment } from '../hrService'
import { lock } from '../payrollApprovalService'

/** Uid → staff profile id. */
const STAFF: Record<string, string> = { borrower: 'sp-borrower', approver: 'sp-approver', other: 'sp-other', marker: 'sp-marker' }
const refusedBy = (rule: string) => ({ code: 'SEGREGATION_VIOLATION', status: 403, details: { rule } })

beforeEach(() => {
  vi.resetAllMocks()
  h.permissionsV2.mockResolvedValue(true)
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.staffProfile.findUnique.mockImplementation(async ({ where }: { where: { uid: string } }) =>
    STAFF[where.uid] ? { id: STAFF[where.uid] } : null)
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
})

describe('staff loan disbursement (SoD-05, SoD-14)', () => {
  beforeEach(() => {
    h.prisma.staffLoan.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.staffLoan.findUniqueOrThrow.mockResolvedValue({
      id: 'l1', staffId: 'sp-borrower', staff: { uid: 'borrower' }, approvedByUid: 'approver',
      status: 'DISBURSED', amount: new Decimal('1000'), monthlyDeduction: new Decimal('100'),
      totalRepaid: new Decimal('0'), balance: new Decimal('1000'),
    })
    h.prisma.salaryStructure.updateMany.mockResolvedValue({ count: 1 })
  })

  it.each([['borrower', 'SoD-14'], ['approver', 'SoD-05']])('refuses the %s (%s) and sets no deduction', async (actor, rule) => {
    await expect(disburseLoan('l1', actor)).rejects.toMatchObject(refusedBy(rule))
    expect(h.prisma.salaryStructure.updateMany).not.toHaveBeenCalled()
  })

  it('lets a third person disburse', async () => {
    await expect(disburseLoan('l1', 'other')).resolves.toBeDefined()
    expect(h.prisma.salaryStructure.updateMany).toHaveBeenCalledTimes(1)
  })

  it('with the flag off, the approver may still disburse', async () => {
    h.permissionsV2.mockResolvedValue(false)
    await expect(disburseLoan('l1', 'approver')).resolves.toBeDefined()
  })
})

describe('staff loan repayment (SoD-14)', () => {
  const loan = {
    id: 'l1', staffId: 'sp-borrower', staff: { uid: 'borrower' }, status: 'REPAYING',
    balance: new Decimal('1000'), totalRepaid: new Decimal('0'),
  }
  beforeEach(() => {
    h.prisma.staffLoan.findUnique.mockResolvedValue(loan)
    h.prisma.staffLoan.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.staffLoan.findUniqueOrThrow.mockResolvedValue({ ...loan, balance: new Decimal('900') })
  })

  it('refuses the borrower recording a repayment on their own loan', async () => {
    await expect(recordLoanRepayment('l1', 100, { actorUid: 'borrower' })).rejects.toMatchObject(refusedBy('SoD-14'))
    expect(h.prisma.staffLoan.updateMany).not.toHaveBeenCalled()
  })

  it('lets another person record it', async () => {
    await expect(recordLoanRepayment('l1', 100, { actorUid: 'other' })).resolves.toBeDefined()
    expect(h.prisma.staffLoan.updateMany).toHaveBeenCalledTimes(1)
  })

  it('does not stop the payroll run, which is not a person', async () => {
    await expect(recordLoanRepayment('l1', 100)).resolves.toBeDefined()
    expect(h.permissionsV2).not.toHaveBeenCalled()
  })

  it('with the flag off, the borrower may still record one', async () => {
    h.permissionsV2.mockResolvedValue(false)
    await expect(recordLoanRepayment('l1', 100, { actorUid: 'borrower' })).resolves.toBeDefined()
  })
})

describe('library fines (SoD-07, SoD-14)', () => {
  const fine = {
    id: 'f1', status: 'PENDING', amount: new Decimal('0'), studentId: null, staffId: 'sp-borrower', markedByUid: 'marker',
  }
  beforeEach(() => {
    h.prisma.libraryFine.findUnique.mockResolvedValue(fine)
    h.prisma.libraryFine.findUniqueOrThrow.mockResolvedValue({ ...fine, status: 'PAID' })
    h.prisma.libraryFine.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.fineWaiverRequest.findUnique.mockResolvedValue({ id: 'w1', fineId: 'f1', status: 'PENDING', requestedByUid: 'requester' })
    h.prisma.fineWaiverRequest.updateMany.mockResolvedValue({ count: 1 })
  })

  it.each([['borrower', 'SoD-14'], ['marker', 'SoD-07']])('a waiver is refused to the %s (%s)', async (actor, rule) => {
    await expect(approveFineWaiver('w1', actor)).rejects.toMatchObject(refusedBy(rule))
    expect(h.prisma.fineWaiverRequest.updateMany).not.toHaveBeenCalled()
    expect(h.prisma.libraryFine.updateMany).not.toHaveBeenCalled()
  })

  it('a third person may approve the waiver', async () => {
    await expect(approveFineWaiver('w1', 'other')).resolves.toBeUndefined()
    expect(h.prisma.libraryFine.updateMany).toHaveBeenCalledTimes(1)
  })

  it('nobody receives payment of their own fine', async () => {
    await expect(payLibraryFine('f1', 'borrower', 'finance')).rejects.toMatchObject(refusedBy('SoD-07'))
    expect(h.prisma.libraryFine.updateMany).not.toHaveBeenCalled()
  })

  it('even with the flag off, the person who assessed a fine cannot approve its waiver (I-431)', async () => {
    h.permissionsV2.mockResolvedValue(false)
    await expect(approveFineWaiver('w1', 'marker')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
  })
})

describe('asset advances (SoD-08)', () => {
  beforeEach(() => {
    h.prisma.assetAdvance.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.assetAdvance.findUniqueOrThrow.mockResolvedValue({
      id: 'a1', advancedByUid: 'approver', amount: new Decimal('500'), status: 'RECONCILED',
    })
  })

  it('whoever recorded the advance cannot reconcile it or write it off', async () => {
    await expect(reconcileAdvance('a1', {}, 'approver', 'finance')).rejects.toMatchObject(refusedBy('SoD-08'))
    await expect(writeOffAdvance('a1', {}, 'approver', 'high_rank')).rejects.toMatchObject(refusedBy('SoD-08'))
  })

  it('another person can', async () => {
    await expect(reconcileAdvance('a1', {}, 'other', 'finance')).resolves.toBeDefined()
  })

  it('with the flag off, the recorder may still reconcile', async () => {
    h.permissionsV2.mockResolvedValue(false)
    await expect(reconcileAdvance('a1', {}, 'approver', 'finance')).resolves.toBeDefined()
  })
})

describe('payroll lock (SoD-06)', () => {
  it('the person who approved a run cannot also lock it', async () => {
    h.prisma.payrollRun.findUnique.mockResolvedValue({
      id: 'run1', status: 'APPROVED', month: 11, year: 2026, approvedByUid: 'approver',
      totalGross: new Decimal('100'), totalNet: new Decimal('90'),
    })
    await expect(lock('run1', 'approver', 'finance')).rejects.toMatchObject(refusedBy('SoD-06'))
    expect(h.prisma.payrollRun.updateMany).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})
