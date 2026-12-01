// @vitest-environment node
/**
 * Approval parity (Issue 7): the original per-module endpoints must enforce the
 * same separation-of-duties rule as the Approvals Hub — a person may not decide
 * their own request — and loan money may only move through the approved states.
 * Each case is a NEGATIVE test (denied) paired with a positive one (allowed).
 * [P1-08] The decisions are now claims (a conditional updateMany), mostly inside one transaction.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const m = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    update: vi.fn(async (a: unknown) => a), updateMany: vi.fn(), create: vi.fn(), count: vi.fn(),
  })
  const prisma = {
    leaveRequest: model(), staffLoan: model(), expense: model(), payrollRun: model(),
    fineWaiverRequest: model(), libraryFine: model(), assetRequest: model(),
    leaveBalance: model(), salaryStructure: model(), staffProfile: model(), assetAdvance: model(),
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (x: unknown) => (typeof x === 'function' ? (x as (t: unknown) => unknown)(prisma) : Promise.all(x as unknown[]))),
  }
  return { prisma }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: m.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/tempPassword', () => ({ generateTempPassword: vi.fn() }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/auditService', () => {
  const log = vi.fn()
  return { log, logAfterCommit: log, logAsync: vi.fn(), recordFinancial: vi.fn() }
})
vi.mock('@/server/services/algoliaService', () => ({ bulkIndexAssets: vi.fn(), indexAsset: vi.fn(), indexStaff: vi.fn(), updateAsset: vi.fn(), updateStaff: vi.fn() }))
vi.mock('@/server/services/leaveConflictService', () => ({ checkLeaveConflicts: vi.fn(async () => ({ conflicts: [] })) }))
vi.mock('@/server/services/notificationService', () => ({ sendLeaveUpdate: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ get: vi.fn(), getMany: vi.fn(), isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: vi.fn(), reverseAndPost: vi.fn() }))
vi.mock('@/server/services/budgetService', () => ({ updateBudgetSpent: vi.fn() }))
vi.mock('@/server/services/accountingService', () => ({ createJournalEntry: vi.fn(), postEntry: vi.fn(), voidEntry: vi.fn(), seedChartOfAccounts: vi.fn() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import * as hr from '../hrService'
import * as expenses from '../expenseApprovalService'
import * as payroll from '../payrollApprovalService'
import * as waivers from '../libraryWorkflowService'
import * as assets from '../assetService'

const SELF = 'uid-self'
const OTHER = 'uid-reviewer'
const selfError = { status: 403, name: 'SelfReviewError' }

beforeEach(() => vi.clearAllMocks())

describe('leave review', () => {
  const row = (staffUid: string) => ({
    id: 'l1', status: 'PENDING', staffId: 's1', leaveType: 'OTHER', startDate: new Date('2026-11-02'),
    endDate: new Date('2026-11-03'), days: 2, staff: { id: 's1', uid: staffUid, firstName: 'A', lastName: 'B', email: 'a@b.c' },
  })
  it('denies the applicant reviewing their own leave', async () => {
    m.prisma.leaveRequest.findUniqueOrThrow.mockResolvedValue(row(SELF))
    await expect(hr.reviewLeave('l1', { status: 'APPROVED' } as never, SELF)).rejects.toMatchObject(selfError)
    expect(m.prisma.leaveRequest.update).not.toHaveBeenCalled()
  })
  it('allows a different reviewer', async () => {
    m.prisma.leaveRequest.findUniqueOrThrow.mockResolvedValue(row(SELF))
    await hr.reviewLeave('l1', { status: 'REJECTED' } as never, OTHER)
    expect(m.prisma.leaveRequest.update).toHaveBeenCalled()
  })
})

describe('loans', () => {
  const pending = { status: 'PENDING', staffId: 's1', staff: { uid: SELF } }

  it('denies approving / rejecting your own loan, with no write', async () => {
    m.prisma.staffLoan.findUnique.mockResolvedValue(pending)
    await expect(hr.approveLoan('ln1', SELF)).rejects.toMatchObject(selfError)
    await expect(hr.rejectLoan('ln1', SELF, 'hr', 'no')).rejects.toMatchObject(selfError)
    expect(m.prisma.staffLoan.updateMany).not.toHaveBeenCalled()
  })
  it('lets someone else approve a pending loan, claiming it only while it is pending', async () => {
    m.prisma.staffLoan.findUnique.mockResolvedValue(pending)
    m.prisma.staffLoan.findFirst.mockResolvedValue(null)
    m.prisma.staffLoan.updateMany.mockResolvedValue({ count: 1 })
    m.prisma.staffLoan.findUniqueOrThrow.mockResolvedValue({ id: 'ln1', status: 'APPROVED', amount: new Decimal(100) })
    await hr.approveLoan('ln1', OTHER)
    expect(m.prisma.staffLoan.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ln1', status: 'PENDING' } }),
    )
  })

  it('refuses to disburse a loan that is not APPROVED (pending / rejected / already paid out)', async () => {
    for (const status of ['PENDING', 'REJECTED', 'DISBURSED', 'SETTLED']) {
      m.prisma.staffLoan.updateMany.mockResolvedValueOnce({ count: 0 })
      m.prisma.staffLoan.findUnique.mockResolvedValueOnce({ status })
      await expect(hr.disburseLoan('ln1', OTHER), status).rejects.toMatchObject({ status: 409 })
    }
    expect(m.prisma.salaryStructure.updateMany).not.toHaveBeenCalled()
  })
  it('the disburse claim is conditional on status APPROVED, records who, and sets the payroll deduction', async () => {
    m.prisma.staffLoan.updateMany.mockResolvedValue({ count: 1 })
    m.prisma.staffLoan.findUniqueOrThrow.mockResolvedValue({
      id: 'ln1', amount: new Decimal(500), monthlyDeduction: new Decimal(100), staff: { uid: SELF },
    })
    m.prisma.salaryStructure.updateMany.mockResolvedValue({ count: 0 })
    await hr.disburseLoan('ln1', OTHER)
    expect(m.prisma.staffLoan.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'ln1', status: 'APPROVED' },
      data: expect.objectContaining({ status: 'DISBURSED', disbursedByUid: OTHER }),
    }))
    expect(m.prisma.salaryStructure.updateMany).toHaveBeenCalledWith({
      where: { staffUid: SELF }, data: { monthlyLoanDeduction: new Decimal(100) },
    })
  })
  it('disburse of an unknown loan is 404', async () => {
    m.prisma.staffLoan.updateMany.mockResolvedValue({ count: 0 })
    m.prisma.staffLoan.findUnique.mockResolvedValue(null)
    await expect(hr.disburseLoan('nope', OTHER)).rejects.toMatchObject({ status: 404 })
  })

  it.each([['string', 'abc'], ['NaN', NaN], ['zero', 0], ['negative', -5], ['Infinity', Infinity]])(
    'rejects a %s repayment amount before touching the database', async (_n, amount) => {
      await expect(hr.recordLoanRepayment('ln1', amount as never)).rejects.toMatchObject({ status: 400 })
      expect(m.prisma.$transaction).not.toHaveBeenCalled()
    })
  const owing = (status: string) => ({
    id: 'ln1', status, balance: new Decimal(100), totalRepaid: new Decimal(0), staff: { uid: SELF },
  })
  it('rejects repayments against a loan that was never disbursed', async () => {
    m.prisma.staffLoan.findUnique.mockResolvedValue(owing('PENDING'))
    await expect(hr.recordLoanRepayment('ln1', 10)).rejects.toMatchObject({ status: 409 })
    expect(m.prisma.staffLoan.updateMany).not.toHaveBeenCalled()
  })
  it('records a repayment against a DISBURSED loan, claiming the balance it read', async () => {
    m.prisma.staffLoan.findUnique.mockResolvedValue(owing('DISBURSED'))
    m.prisma.staffLoan.updateMany.mockResolvedValue({ count: 1 })
    m.prisma.staffLoan.findUniqueOrThrow.mockResolvedValue({ id: 'ln1' })
    await hr.recordLoanRepayment('ln1', 40)
    const call = m.prisma.staffLoan.updateMany.mock.calls[0]![0] as {
      where: Record<string, unknown>; data: { balance: Decimal; totalRepaid: Decimal; status: string }
    }
    expect(call.where).toEqual({ id: 'ln1', status: 'DISBURSED', balance: new Decimal(100) })
    expect([String(call.data.balance), String(call.data.totalRepaid), call.data.status]).toEqual(['60', '40', 'REPAYING'])
    expect(m.prisma.salaryStructure.updateMany).not.toHaveBeenCalled()
  })
})

describe('expenses', () => {
  it('denies the person who recorded an expense approving or rejecting it', async () => {
    m.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'PENDING', recordedByUid: SELF })
    await expect(expenses.approveExpense('e1', SELF, 'admin')).rejects.toMatchObject(selfError)
    await expect(expenses.rejectExpense('e1', SELF, 'admin')).rejects.toMatchObject(selfError)
    expect(m.prisma.expense.updateMany).not.toHaveBeenCalled()
  })
  it('lets a different approver claim it', async () => {
    m.prisma.expense.findUnique.mockResolvedValue({ id: 'e1', status: 'PENDING', recordedByUid: SELF })
    m.prisma.expense.updateMany.mockResolvedValue({ count: 0 })
    // the self-review guard passes, so execution reaches the conditional claim
    await expect(expenses.rejectExpense('e1', OTHER, 'high_rank')).rejects.toMatchObject({ status: 409 })
    expect(m.prisma.expense.updateMany).toHaveBeenCalledWith({ where: { id: 'e1', status: 'PENDING' }, data: { status: 'REJECTED' } })
  })
})

describe('payroll', () => {
  const submitted = { id: 'r1', status: 'PENDING_APPROVAL', submittedByUid: SELF }
  it('denies the submitter approving or returning their own run', async () => {
    m.prisma.payrollRun.findUnique.mockResolvedValue(submitted)
    await expect(payroll.approve('r1', SELF, 'high_rank')).rejects.toMatchObject(selfError)
    await expect(payroll.returnToFinance('r1', 'x', SELF, 'high_rank')).rejects.toMatchObject(selfError)
    expect(m.prisma.payrollRun.updateMany).not.toHaveBeenCalled()
  })
  it('lets a different approver approve, claiming the submission that was reviewed', async () => {
    m.prisma.payrollRun.findUnique.mockResolvedValue(submitted)
    m.prisma.payrollRun.updateMany.mockResolvedValue({ count: 1 })
    await payroll.approve('r1', OTHER, 'high_rank')
    expect(m.prisma.payrollRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'r1', status: 'PENDING_APPROVAL', submittedByUid: SELF },
    }))
  })
})

describe('library fine waivers', () => {
  const waiver = { id: 'w1', status: 'PENDING', requestedByUid: SELF, fineId: 'f1' }
  it('denies the requester approving or rejecting their own waiver', async () => {
    m.prisma.fineWaiverRequest.findUnique.mockResolvedValue(waiver)
    m.prisma.libraryFine.findUnique.mockResolvedValue({ id: 'f1', status: 'PENDING' })
    await expect(waivers.approveFineWaiver('w1', SELF)).rejects.toMatchObject(selfError)
    await expect(waivers.rejectFineWaiver('w1', 'no', SELF)).rejects.toMatchObject(selfError)
    expect(m.prisma.fineWaiverRequest.updateMany).not.toHaveBeenCalled()
    expect(m.prisma.libraryFine.updateMany).not.toHaveBeenCalled()
  })
  it('lets another staff member reject', async () => {
    m.prisma.fineWaiverRequest.findUnique.mockResolvedValue(waiver)
    m.prisma.fineWaiverRequest.updateMany.mockResolvedValue({ count: 1 })
    await waivers.rejectFineWaiver('w1', 'no', OTHER)
    expect(m.prisma.fineWaiverRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'w1', status: 'PENDING' } }),
    )
  })
})

describe('asset requests', () => {
  it('denies the requester approving or rejecting their own request', async () => {
    m.prisma.assetRequest.findUnique.mockResolvedValue({ id: 'a1', status: 'PENDING', requestedByUid: SELF })
    await expect(assets.approveAssetRequest('a1', {} as never, SELF, 'high_rank')).rejects.toMatchObject(selfError)
    await expect(assets.rejectAssetRequest('a1', {} as never, SELF, 'high_rank')).rejects.toMatchObject(selfError)
    expect(m.prisma.assetRequest.update).not.toHaveBeenCalled()
  })
  it('lets another reviewer decide', async () => {
    m.prisma.assetRequest.findUnique.mockResolvedValue({ id: 'a1', status: 'PENDING', requestedByUid: SELF })
    m.prisma.assetRequest.update.mockResolvedValue({ id: 'a1', status: 'REJECTED' })
    await assets.rejectAssetRequest('a1', {} as never, OTHER, 'high_rank')
    expect(m.prisma.assetRequest.update).toHaveBeenCalled()
  })
})
