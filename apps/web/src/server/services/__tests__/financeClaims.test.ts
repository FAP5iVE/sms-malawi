// @vitest-environment node
/**
 * financeClaims.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-08 (T-06; X-04, X-05, X-38, X-44).
 *
 * Every money decision is a claim inside one transaction. Prisma and the register are mocked: these prove what is
 * claimed, what is written when a claim is lost, and what the register is asked to book. That two connections cannot
 * both win, and that a failed posting undoes the claim, is proven in `__integration__/financeClaims.itest.ts`.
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
    expense: model(), budget: model(), expenseBudgetAllocation: model(), budgetCommitment: { aggregate: vi.fn(), findFirst: vi.fn() }, financialEvidence: { count: vi.fn() }, libraryFine: model(), fineWaiverRequest: model(), assetAdvance: model(),
    staffLoan: model(), salaryStructure: model(), staffProfile: model(), student: model(),
    idempotencyRecord: model(), jobRun: { createMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  }
  prisma.$transaction = vi.fn()
  return { prisma, recordAndPost: vi.fn(), audit: vi.fn(), applyLatePenalties: vi.fn() }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({
  log: h.audit, logAfterCommit: h.audit, logAsync: vi.fn(), recordFinancial: vi.fn(),
}))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false), get: vi.fn(async () => 0), getMany: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/tempPassword', () => ({ generateTempPassword: vi.fn() }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/algoliaService', () => ({ bulkIndexAssets: vi.fn(), indexAsset: vi.fn(), indexStaff: vi.fn(), updateAsset: vi.fn(), updateStaff: vi.fn() }))
vi.mock('@/server/services/leaveConflictService', () => ({ checkLeaveConflicts: vi.fn() }))
vi.mock('@/server/services/notificationService', () => ({ sendLeaveUpdate: vi.fn() }))
vi.mock('@/server/services/feeService', () => ({ applyLatePenalties: h.applyLatePenalties }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import { approveExpense, markExpensePaid } from '../expenseApprovalService'
import * as settings from '../settingsService'
import { payLibraryFine, approveFineWaiver, createFineWaiverRequest } from '../libraryWorkflowService'
import { reconcileAdvance, writeOffAdvance } from '../assetService'
import { approveLoan, requestLoan, recordLoanRepayment, disburseLoan } from '../hrService'
import { dailyLatePenaltiesJob } from '../../jobs/latePenaltiesJob'
import type { IdempotencyContext } from '../../lib/financialUnitOfWork'

const dec = (v: string | number) => new Decimal(v)
const claimed = { count: 1 }
const lost = { count: 0 }
const registeredEvent = () => h.recordAndPost.mock.calls[0]![1]
const postedLines = () =>
  (h.recordAndPost.mock.calls[0]![2].lines as Array<{ accountCode: string; debit?: number; credit?: number }>)
    .map((l) => [l.accountCode, l.debit ?? 0, l.credit ?? 0])
const key = (over: Partial<IdempotencyContext> = {}): IdempotencyContext =>
  ({ scope: 's', key: 'key-12345678', requestHash: 'h', ...over })
/** The key was completed earlier: the work must not run again. */
const completedBefore = (actorUid: string, responseBody: unknown) => {
  h.prisma.$queryRaw.mockResolvedValue([{ locked: true }])
  h.prisma.idempotencyRecord.findUnique.mockResolvedValue({ actorUid, requestHash: 'h', status: 'COMPLETED', responseBody })
}

beforeEach(() => {
  vi.resetAllMocks()
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
})

// ─────────────────────────────────────────────────────────────────────────────
/** A full budget row, as the exact-allocation code reads it. */
const budgetLine = (id: string, over: Record<string, unknown> = {}) => ({
  id, academicYear: '2026/2027', term: null, department: 'Admin', category: 'UTILITIES', approvalStatus: 'APPROVED',
  allocated: dec('10000'), spent: dec('0'), ...over,
})

describe('expense approval', () => {
  const expense = (over: Record<string, unknown> = {}) => ({
    id: 'exp-00000001', status: 'PENDING', recordedByUid: 'recorder', amount: dec('250.50'), category: 'UTILITIES',
    academicYear: '2026/2027', term: 1, description: 'Water', supplierId: null, paidAt: null, ...over,
  })
  beforeEach(() => {
    h.prisma.expense.findUnique.mockResolvedValue(expense())
    h.prisma.expense.findUniqueOrThrow.mockResolvedValue(expense({ status: 'APPROVED' }))
    h.prisma.expense.updateMany.mockResolvedValue(claimed)
    h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1')])
  })
  const approve = (...args: [boolean?, Parameters<typeof approveExpense>[4]?]) =>
    approveExpense('exp-00000001', 'boss', 'high_rank', ...args)

  it('claims PENDING, charges the one budget line and books DR expense / CR cash', async () => {
    await approve(true)
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].where).toEqual({ id: 'exp-00000001', status: 'PENDING' })
    expect(h.prisma.budget.update).toHaveBeenCalledWith({ where: { id: 'b1' }, data: { spent: { increment: dec('250.50') } } })
    expect(h.prisma.expenseBudgetAllocation.create).toHaveBeenCalledWith({
      data: { expenseId: 'exp-00000001', budgetId: 'b1', amount: dec('250.50'), createdByUid: 'boss' },
    })
    expect(registeredEvent()).toMatchObject({
      type: 'EXPENSE_RECOGNITION', sourceType: 'EXPENSE', sourceId: 'exp-00000001', eventKey: 'RECOGNITION',
      direction: 'OUT', actorUid: 'boss', approvedByUid: 'boss',
    })
    expect(postedLines()).toEqual([['5100', 250.5, 0], ['1000', 0, 250.5]])
  })

  it('an expense still owed moves no cash and credits accounts payable', async () => {
    await approve(false)
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data).not.toHaveProperty('paidAt')
    expect(registeredEvent().direction).toBe('NONE')
    expect(postedLines()).toEqual([['5100', 250.5, 0], ['2000', 0, 250.5]])
  })

  it('T-06: the second approval is refused and charges and books nothing', async () => {
    h.prisma.expense.findUnique.mockResolvedValue(expense({ status: 'APPROVED' }))
    h.prisma.expense.updateMany.mockResolvedValue(lost)
    await expect(approve()).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.audit).not.toHaveBeenCalled()
  })

  // [P4-02] finance.v2.expenses ON: owed at approval, never cash (X-27); evidence and goods-receipt rules (A1-F8, EV-A).
  describe('with finance.v2.expenses on', () => {
    beforeEach(() => {
      vi.mocked(settings.isFinanceV2).mockImplementation(async (module) => module === 'expenses')
      vi.mocked(settings.get).mockResolvedValue(50_000 as never)
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: null } })
      h.prisma.financialEvidence.count.mockResolvedValue(0)
      // The evidence-threshold cases below approve 50,000 to 60,000; a line of 10,000 would refuse them (INSUFFICIENT_BUDGET,
      // which is correct and tested elsewhere), so these cases get a line that can take them.
      h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1', { allocated: dec('100000') })])
    })

    it('books the expense as owed and credits no cash, even when the caller sends paidImmediately', async () => {
      await approve(true)
      const claim = h.prisma.expense.updateMany.mock.calls[0]![0].data
      expect(claim).not.toHaveProperty('paidAt')
      expect(claim).toMatchObject({ status: 'APPROVED', version: { increment: 1 } })
      expect(registeredEvent().direction).toBe('NONE')
      expect(postedLines()).toEqual([['5100', 250.5, 0], ['2000', 0, 250.5]])
    })

    it('an expense above the threshold without evidence is refused before anything is claimed', async () => {
      h.prisma.expense.findUnique.mockResolvedValue(expense({ amount: dec('60000'), receiptKey: null }))
      await expect(approve(false)).rejects.toMatchObject({ code: 'EVIDENCE_MISSING', status: 422 })
      expect(h.prisma.expense.updateMany).not.toHaveBeenCalled()
      expect(h.prisma.budget.update).not.toHaveBeenCalled()
      expect(h.recordAndPost).not.toHaveBeenCalled()
    })

    it('a current evidence file, or an older uploaded receipt, satisfies the rule; an amount at the threshold needs none', async () => {
      h.prisma.expense.findUnique.mockResolvedValue(expense({ amount: dec('60000'), receiptKey: null }))
      h.prisma.financialEvidence.count.mockResolvedValue(1)
      await expect(approve(false)).resolves.toBeDefined()
      expect(h.prisma.financialEvidence.count.mock.calls[0]![0].where).toEqual({ ownerType: 'EXPENSE', ownerId: 'exp-00000001', supersededById: null })

      vi.clearAllMocks()
      h.prisma.expense.findUnique.mockResolvedValue(expense({ amount: dec('60000'), receiptKey: 'old/receipt.pdf' }))
      h.prisma.expense.findUniqueOrThrow.mockResolvedValue(expense({ amount: dec('60000'), status: 'APPROVED' }))
      h.prisma.expense.updateMany.mockResolvedValue(claimed)
      h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1', { allocated: dec('100000') })])
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: null } })
      h.prisma.financialEvidence.count.mockResolvedValue(0)
      h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
      await expect(approve(false)).resolves.toBeDefined()

      vi.clearAllMocks()
      h.prisma.expense.findUnique.mockResolvedValue(expense({ amount: dec('50000'), receiptKey: null }))
      h.prisma.expense.findUniqueOrThrow.mockResolvedValue(expense({ amount: dec('50000'), status: 'APPROVED' }))
      h.prisma.expense.updateMany.mockResolvedValue(claimed)
      h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1', { allocated: dec('100000') })])
      h.prisma.budgetCommitment.aggregate.mockResolvedValue({ _sum: { amount: null } })
      h.prisma.financialEvidence.count.mockResolvedValue(0)
      h.recordAndPost.mockResolvedValue({ transactionId: 'ft1', transactionNumber: 'TXN-1', journalEntryId: 'je1' })
      await expect(approve(false)).resolves.toBeDefined()
    })

    it('an expense on a purchase order needs its goods receipt unless it is an emergency purchase', async () => {
      h.prisma.expense.findUnique.mockResolvedValue(expense({ purchaseOrderId: 'po1', goodsReceiptId: null, emergency: false }))
      await expect(approve(false)).rejects.toMatchObject({ code: 'EVIDENCE_MISSING', status: 422 })
      expect(h.prisma.expense.updateMany).not.toHaveBeenCalled()

      h.prisma.expense.findUnique.mockResolvedValue(expense({ purchaseOrderId: 'po1', goodsReceiptId: null, emergency: true }))
      await expect(approve(false)).resolves.toBeDefined()
    })

    it('an expense that fits the budget line is approved; one over it is refused unless High Rank gives a reason', async () => {
      h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1', { allocated: dec('100'), spent: dec('0') })])
      await expect(approve(false)).rejects.toMatchObject({ code: 'INSUFFICIENT_BUDGET' })
      await expect(approve(false, { budgetOverrideReason: 'Urgent' })).resolves.toBeDefined()
    })
  })

  it('a posting failure is thrown, not swallowed', async () => {
    h.recordAndPost.mockRejectedValue(new Error('ledger down'))
    await expect(approve()).rejects.toThrow('ledger down')
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('two budget lines for the same spend: refused as AMBIGUOUS_BUDGET, even with a reason', async () => {
    h.prisma.budget.findMany.mockResolvedValue([budgetLine('b1'), budgetLine('b2')])
    await expect(approve(true, { budgetOverrideReason: 'urgent' }))
      .rejects.toMatchObject({ code: 'AMBIGUOUS_BUDGET', status: 422 })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('the budget match covers the expense term and the full-year line', async () => {
    await approve()
    expect(h.prisma.budget.findMany.mock.calls[0]![0].where).toEqual({
      academicYear: '2026/2027', category: 'UTILITIES', approvalStatus: 'APPROVED', OR: [{ term: 1 }, { term: null }],
    })
  })

  it('no budget and no reason: refused as NO_BUDGET', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    await expect(approve()).rejects.toMatchObject({ code: 'NO_BUDGET', status: 422 })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('High Rank may approve without a budget; the reason is audited inside the transaction', async () => {
    h.prisma.budget.findMany.mockResolvedValue([])
    await approve(true, { budgetOverrideReason: '  Burst pipe  ' })
    expect(h.prisma.budget.update).not.toHaveBeenCalled()
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    const [entry, db] = h.audit.mock.calls[0]!
    expect(entry).toMatchObject({
      action: 'finance.expense_budget_overridden', metadata: { context: { reason: 'Burst pipe' } },
    })
    expect(db).toBe(h.prisma)
  })

  it.each([['admin', false, false], ['alpha_admin', true, true]])(
    'a budget override by %s (super user: %s) allowed: %s', async (role, superUser, allowed) => {
      h.prisma.budget.findMany.mockResolvedValue([])
      const attempt = approveExpense('exp-00000001', 'boss', role, true, { budgetOverrideReason: 'x', superUser })
      if (allowed) await expect(attempt).resolves.toBeDefined()
      else {
        await expect(attempt).rejects.toMatchObject({ status: 403 })
        expect(h.prisma.$transaction).not.toHaveBeenCalled()
      }
    })

  it('a repeat of the same request returns the stored expense and books and audits nothing', async () => {
    completedBefore('boss', { id: 'exp-00000001', status: 'APPROVED' })
    await expect(approve(true, { idempotency: key() })).resolves.toEqual({ id: 'exp-00000001', status: 'APPROVED' })
    expect(h.prisma.expense.updateMany).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.audit).not.toHaveBeenCalled()
  })
})

describe('marking an expense paid', () => {
  const owed = (over: Record<string, unknown> = {}) => ({
    id: 'exp-00000001', status: 'APPROVED', amount: dec('80'), description: 'Chalk', supplierId: 'sup1', paidAt: null, ...over,
  })
  beforeEach(() => {
    h.prisma.expense.findUnique.mockResolvedValue(owed())
    h.prisma.expense.findUniqueOrThrow.mockResolvedValue(owed())
    h.prisma.expense.updateMany.mockResolvedValue(claimed)
  })
  const pay = () => markExpensePaid('exp-00000001', 'cashier', 'finance')

  it('claims the unpaid approved expense and books DR payable / CR cash', async () => {
    await pay()
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].where)
      .toEqual({ id: 'exp-00000001', status: 'APPROVED', paidAt: null })
    expect(registeredEvent()).toMatchObject({
      type: 'EXPENSE_PAYMENT', sourceType: 'EXPENSE_PAYMENT', eventKey: 'PAYMENT', direction: 'OUT',
      partyType: 'SUPPLIER', partyId: 'sup1',
    })
    expect(postedLines()).toEqual([['2000', 80, 0], ['1000', 0, 80]])
  })

  it('T-06: marking it paid twice books once', async () => {
    h.prisma.expense.updateMany.mockResolvedValue(lost)
    await expect(pay()).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('keeps the payment columns true when it books the payment (P4-03)', async () => {
    await pay()
    expect(h.prisma.expense.updateMany.mock.calls[0]![0].data)
      .toMatchObject({ paymentStatus: 'PAID', paidTotal: dec('80'), paidByUid: 'cashier' })
  })

  it('is gone while finance.v2.expenses is on: payment vouchers replace it (P4-03)', async () => {
    vi.mocked(settings.isFinanceV2).mockImplementation(async (module) => module === 'expenses')
    await expect(pay()).rejects.toMatchObject({ code: 'GONE', status: 410 })
    expect(h.prisma.expense.updateMany).not.toHaveBeenCalled()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it.each(['PENDING', 'REJECTED'])('a %s expense cannot be marked paid', async (status) => {
    h.prisma.expense.findUnique.mockResolvedValue(owed({ status }))
    await expect(pay()).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.expense.updateMany).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('library fines', () => {
  const fine = (over: Record<string, unknown> = {}) => ({
    id: 'fine-0000001', status: 'PENDING', amount: dec('1500'), bookTitle: 'Atlas', reason: 'LATE',
    studentId: 'stu1', staffId: null, ...over,
  })
  beforeEach(() => {
    h.prisma.libraryFine.findUnique.mockResolvedValue(fine())
    h.prisma.libraryFine.findUniqueOrThrow.mockResolvedValue(fine({ status: 'PAID' }))
    h.prisma.libraryFine.updateMany.mockResolvedValue(claimed)
  })

  it('payment claims PENDING and books DR cash / CR fine revenue for the student', async () => {
    await payLibraryFine('fine-0000001', 'cashier', 'finance')
    expect(h.prisma.libraryFine.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'fine-0000001', status: 'PENDING' }, data: { status: 'PAID', clearedByUid: 'cashier' },
    })
    expect(registeredEvent()).toMatchObject({
      type: 'LIBRARY_FINE_PAYMENT', sourceType: 'LIBRARY_FINE', eventKey: 'PAYMENT', direction: 'IN',
      partyType: 'STUDENT', partyId: 'stu1',
    })
    expect(postedLines()).toEqual([['1000', 1500, 0], ['4300', 0, 1500]])
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'library.fine_cleared' }))
  })

  it.each(['PAID', 'WAIVED'])('T-06 / X-05: a %s fine cannot be paid', async (status) => {
    h.prisma.libraryFine.findUnique.mockResolvedValue(fine({ status }))
    h.prisma.libraryFine.updateMany.mockResolvedValue(lost)
    await expect(payLibraryFine('fine-0000001', 'cashier', 'finance'))
      .rejects.toMatchObject({ status: 409, details: { status } })
    expect(h.recordAndPost).not.toHaveBeenCalled()
    expect(h.audit).not.toHaveBeenCalled()
  })

  const waiver = { id: 'w1', status: 'PENDING', requestedByUid: 'asker', fineId: 'fine-0000001' }

  it('an approved waiver claims the request and then the open fine (pending or part paid; P6-03)', async () => {
    h.prisma.fineWaiverRequest.findUnique.mockResolvedValue(waiver)
    h.prisma.fineWaiverRequest.updateMany.mockResolvedValue(claimed)
    await approveFineWaiver('w1', 'librarian')
    expect(h.prisma.libraryFine.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'fine-0000001', status: { in: ['PENDING', 'PARTIALLY_PAID'] } }, data: { status: 'WAIVED', waivedByUid: 'librarian' },
    })
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('X-04: a fine paid in the meantime stays paid, and the approval fails as a whole', async () => {
    h.prisma.fineWaiverRequest.findUnique.mockResolvedValue(waiver)
    h.prisma.libraryFine.findUnique.mockResolvedValue(fine({ status: 'PAID' }))
    h.prisma.fineWaiverRequest.updateMany.mockResolvedValue(claimed)
    h.prisma.libraryFine.updateMany.mockResolvedValue(lost)
    await expect(approveFineWaiver('w1', 'librarian')).rejects.toMatchObject({ status: 409 })
    // One transaction: the throw is what undoes the request claim.
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('a decided waiver cannot be decided again', async () => {
    h.prisma.fineWaiverRequest.findUnique.mockResolvedValue({ ...waiver, status: 'APPROVED' })
    await expect(approveFineWaiver('w1', 'librarian')).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.libraryFine.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    ['a settled fine', fine({ status: 'PAID' }), null],
    ['a fine with a request already waiting', fine(), { id: 'w0' }],
  ])('no waiver request for %s', async (_name, found, existing) => {
    h.prisma.libraryFine.findUnique.mockResolvedValue(found)
    h.prisma.fineWaiverRequest.findFirst.mockResolvedValue(existing)
    await expect(createFineWaiverRequest({ fineId: 'fine-0000001', requestedByUid: 'asker', reason: 'r' }))
      .rejects.toMatchObject({ status: 409 })
    expect(h.prisma.fineWaiverRequest.create).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('asset advances', () => {
  const advance = { id: 'a1', status: 'RECONCILED', amount: dec('10'), advancedAt: new Date(), reconciledAt: new Date() }

  it.each([
    ['reconcile', reconcileAdvance, 'RECONCILED'],
    ['write off', writeOffAdvance, 'WRITTEN_OFF'],
  ] as const)('%s claims a PENDING advance and audits once', async (_name, act, status) => {
    h.prisma.assetAdvance.updateMany.mockResolvedValue(claimed)
    h.prisma.assetAdvance.findUniqueOrThrow.mockResolvedValue(advance)
    await act('a1', { notes: 'n' } as never, 'u1', 'finance' as never)
    expect(h.prisma.assetAdvance.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'a1', status: 'PENDING', financialAccountId: null }, data: { status, reconciledByUid: 'u1' },
    })
    expect(h.audit).toHaveBeenCalledTimes(1)
  })

  it('an advance paid from a payment account is not closed by the older routes: it needs the itemised reconciliation (P4-08)', async () => {
    h.prisma.assetAdvance.updateMany.mockResolvedValue(lost)
    h.prisma.assetAdvance.findUnique.mockResolvedValue({ status: 'PENDING' })
    await expect(reconcileAdvance('a1', {} as never, 'u1', 'finance' as never))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('itemised reconciliation') })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it.each([
    ['already resolved', { status: 'RECONCILED' }, 409],
    ['unknown', null, 404],
  ])('an advance that is %s is refused and not audited', async (_name, found, status) => {
    h.prisma.assetAdvance.updateMany.mockResolvedValue(lost)
    h.prisma.assetAdvance.findUnique.mockResolvedValue(found)
    await expect(writeOffAdvance('a1', {} as never, 'u1', 'finance' as never)).rejects.toMatchObject({ status })
    expect(h.audit).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('staff loans', () => {
  const pending = { status: 'PENDING', staffId: 's1', staff: { uid: 'borrower' } }

  it('a request locks the staff row before looking for an open loan', async () => {
    const order: string[] = []
    h.prisma.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => { order.push(sql.join('?')); return [] })
    h.prisma.staffLoan.findFirst.mockImplementation(async () => { order.push('look') })
    h.prisma.staffLoan.create.mockImplementation(async () => { order.push('create'); return { id: 'ln1' } })
    await requestLoan('s1', { amount: 1000, monthlyDeduction: 100, reason: 'fees' } as never)
    expect(order[0]).toContain('"staff_profiles"')
    expect(order[0]).toContain('FOR NO KEY UPDATE')
    expect(order.slice(1)).toEqual(['look', 'create'])
  })

  it('a second open loan is refused', async () => {
    h.prisma.staffLoan.findFirst.mockResolvedValue({ id: 'old' })
    await expect(requestLoan('s1', { amount: 1, monthlyDeduction: 1 } as never)).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.staffLoan.create).not.toHaveBeenCalled()
  })

  it('approval is refused when the person already has an active loan', async () => {
    h.prisma.staffLoan.findUnique.mockResolvedValue(pending)
    h.prisma.staffLoan.findFirst.mockResolvedValue({ id: 'other' })
    await expect(approveLoan('ln1', 'boss')).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.staffLoan.updateMany).not.toHaveBeenCalled()
  })

  it('UQ-16 firing at the same moment is the same 409', async () => {
    h.prisma.staffLoan.findUnique.mockResolvedValue(pending)
    h.prisma.staffLoan.findFirst.mockResolvedValue(null)
    h.prisma.staffLoan.updateMany.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    await expect(approveLoan('ln1', 'boss')).rejects.toMatchObject({ code: 'STATE_CONFLICT', status: 409 })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('T-06: a second approval or disbursement is refused', async () => {
    h.prisma.staffLoan.findUnique.mockResolvedValue({ ...pending, status: 'APPROVED' })
    await expect(approveLoan('ln1', 'boss')).rejects.toMatchObject({ status: 409 })
    h.prisma.staffLoan.updateMany.mockResolvedValue(lost)
    await expect(disburseLoan('ln1', 'cashier')).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.salaryStructure.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    ['clears the rest', '100.10', 100.1, '0', 'SETTLED', 1],
    ['pays more than is owed', '100', 500, '0', 'SETTLED', 1],
    ['leaves a cent', '100.01', 100, '0.01', 'REPAYING', 0],
  ])('a repayment that %s', async (_name, balance, amount, left, status, settles) => {
    h.prisma.staffLoan.findUnique.mockResolvedValue({
      id: 'ln1', status: 'REPAYING', balance: dec(balance), totalRepaid: dec('0.20'), staff: { uid: 'borrower' },
    })
    h.prisma.staffLoan.updateMany.mockResolvedValue(claimed)
    await recordLoanRepayment('ln1', amount)
    const data = h.prisma.staffLoan.updateMany.mock.calls[0]![0].data
    expect([String(data.balance), data.status]).toEqual([left, status])
    expect(String(data.totalRepaid)).toBe(String(dec('0.20').plus(amount)))
    expect(h.prisma.salaryStructure.updateMany).toHaveBeenCalledTimes(settles)
    expect(h.audit).toHaveBeenCalledTimes(settles)
  })

  it('a repayment whose balance changed underneath it is refused', async () => {
    h.prisma.staffLoan.findUnique.mockResolvedValue({
      id: 'ln1', status: 'REPAYING', balance: dec('100'), totalRepaid: dec('0'), staff: { uid: 'borrower' },
    })
    h.prisma.staffLoan.updateMany.mockResolvedValue(lost)
    await expect(recordLoanRepayment('ln1', 10)).rejects.toMatchObject({ status: 409 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('the late-penalty job (X-44)', () => {
  it('runs once for the school day and keeps the result', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue(claimed)
    h.applyLatePenalties.mockResolvedValue(3)
    await expect(dailyLatePenaltiesJob()).resolves.toEqual({ count: 3 })
    const claim = h.prisma.jobRun.createMany.mock.calls[0]![0]
    expect(claim.skipDuplicates).toBe(true)
    expect(claim.data[0]).toMatchObject({ jobName: 'late-penalties', windowKey: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    expect(h.prisma.jobRun.updateMany.mock.calls[0]![0].data).toMatchObject({ summary: { count: 3 } })
  })

  it('T-06: a second call the same day applies nothing', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue(lost)
    h.prisma.jobRun.updateMany.mockResolvedValue(lost)
    await expect(dailyLatePenaltiesJob()).resolves.toEqual({ count: 0, skipped: true })
    expect(h.applyLatePenalties).not.toHaveBeenCalled()
  })

  it('a failed run gives the day back', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue(claimed)
    h.prisma.jobRun.deleteMany.mockResolvedValue(claimed)
    h.applyLatePenalties.mockRejectedValue(new Error('boom'))
    await expect(dailyLatePenaltiesJob()).rejects.toThrow('boom')
    expect(h.prisma.jobRun.deleteMany.mock.calls[0]![0].where).toMatchObject({ jobName: 'late-penalties', finishedAt: null })
  })

  it('takes over a claim left by a run that died', async () => {
    h.prisma.jobRun.createMany.mockResolvedValue(lost)
    h.prisma.jobRun.updateMany.mockResolvedValue(claimed)
    h.applyLatePenalties.mockResolvedValue(0)
    await expect(dailyLatePenaltiesJob()).resolves.toEqual({ count: 0 })
    expect(h.prisma.jobRun.updateMany.mock.calls[0]![0].where).toMatchObject({ finishedAt: null, startedAt: { lt: expect.any(Date) } })
  })
})
