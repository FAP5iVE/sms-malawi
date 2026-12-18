/**
 * financeClaims.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-07, P1-08, P1-09 (T-06; X-04, X-05, X-38, X-44).
 *
 * On a REAL Postgres: each money decision sent twice at the same moment happens once; a posting that fails undoes
 * the decision with it; the late-penalty job and the loan rules hold across connections; and the posting-exception
 * queue lists each problem once, retries what can be posted and lists what has no journal entry.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. Each run builds and drops its own database (see harness.ts).
 *
 * The app's global Prisma client is replaced by a stand-in bound to the throwaway database; it THROWS when no test
 * database is attached. Services outside the money rules (e-mail, search index, sign-in, settings) are mocked.
 * The closed fine routes (P1-09) need no database: see `routes/__tests__/financeClaimRoutes.test.ts`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) {
        throw new Error('A service used the global Prisma client outside a test database.')
      }
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(), getSchoolDisplayName: vi.fn(async () => 'School') }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async () => false), get: vi.fn(async () => 0), getMany: vi.fn(async () => ({})),
}))
vi.mock('@/server/services/receiptService', () => ({ generateReceipt: vi.fn() }))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn(), indexStaff: vi.fn(), updateStaff: vi.fn() }))
vi.mock('@/server/services/studentService', () => ({ resolveStudentFromUid: vi.fn() }))
vi.mock('@/server/services/notificationService', () => ({ getSchoolBranding: vi.fn(), sendLeaveUpdate: vi.fn() }))
vi.mock('@/server/services/leaveConflictService', () => ({ checkLeaveConflicts: vi.fn() }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextInvoiceNumber: vi.fn() }))

import { approveExpense, markExpensePaid } from '../services/expenseApprovalService'
import { payLibraryFine, approveFineWaiver, createFineWaiverRequest } from '../services/libraryWorkflowService'
import { applyLatePenalties } from '../services/feeService'
import { dailyLatePenaltiesJob } from '../jobs/latePenaltiesJob'
import { requestLoan, approveLoan, disburseLoan, recordLoanRepayment } from '../services/hrService'
import { reconcileAdvance, writeOffAdvance } from '../services/assetService'
import { lock, rollback, submitForApproval } from '../services/payrollApprovalService'
import { createJournalEntry, postEntry } from '../services/accountingService'
import { record } from '../services/financialRegisterService'
import {
  raiseException, acknowledgeException, resolveException, retryPosting, retryDuePostings, scanForMissingJournals,
} from '../services/postingRecoveryService'
import { runFinancialTransaction, type IdempotencyContext } from '../lib/financialUnitOfWork'

const ACTOR = 'itest-finance'
const BOSS = 'itest-boss'

describe.skipIf(!integrationEnabled())('claims and recovery (P1-07 to P1-09)', () => {
  let db: TestDb
  let seq = 0
  const next = () => ++seq

  // ── Fixtures ──────────────────────────────────────────────────────────────
  async function newInvoice(over: Record<string, unknown> = {}) {
    const n = next()
    const student = await db.prisma.student.create({
      data: {
        registrationNo: `ITEST-${n}`, firstName: 'Test', lastName: `Student${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    return db.prisma.invoice.create({
      data: {
        invoiceNumber: `INV-ITEST-${n}`, studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 1000, totalAmount: 1000, balance: 1000, dueDate: new Date('2027-01-31'),
        lineItems: { create: [{ feeName: 'Tuition', amount: 1000, balance: 1000 }] }, ...over,
      },
    })
  }

  /** A pending expense in its own academic year, with `budgets` budget lines covering it. */
  async function newExpense(budgets: Array<number | null> = [1]) {
    const academicYear = `ITEST-${next()}`
    const lines = []
    for (const term of budgets) {
      lines.push(await db.prisma.budget.create({
        data: { academicYear, term, department: `D${next()}`, category: 'UTILITIES', allocated: 10_000, createdByUid: ACTOR },
      }))
    }
    const expense = await db.prisma.expense.create({
      data: {
        category: 'UTILITIES', description: 'Water', amount: 250.5, academicYear, term: 1,
        recordedByUid: ACTOR, incurredAt: new Date('2026-11-20'),
      },
    })
    return { expense, budgetId: lines[0]?.id }
  }

  // [P6-01] A fine names a real student or staff member (library_fines_studentId_fkey).
  async function newFine(over: Record<string, unknown> = {}) {
    const n = next()
    const borrowerGiven = 'studentId' in over || 'staffId' in over
    const student = borrowerGiven ? null : await db.prisma.student.create({
      data: {
        registrationNo: `ITEST-F${n}`, firstName: 'Test', lastName: `Fine${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    return db.prisma.libraryFine.create({
      data: { studentId: student?.id, bookTitle: 'Atlas', amount: 1500, reason: 'LATE', markedByUid: ACTOR, ...over },
    })
  }

  const newStaff = () => {
    const n = next()
    return db.prisma.staffProfile.create({
      data: {
        uid: `itest-staff-${n}`, employeeNo: `EMP-IT-${n}`, firstName: 'Staff', lastName: `${n}`,
        email: `staff${n}@itest.invalid`, role: 'academic', department: 'Maths', jobTitle: 'Teacher',
        dateJoined: new Date('2020-01-01'),
      },
    })
  }

  const newLoan = (staffId: string, over: Record<string, unknown> = {}) =>
    db.prisma.staffLoan.create({
      data: { staffId, amount: 1000, monthlyDeduction: 100, balance: 1000, reason: 'itest', ...over },
    })

  const newRun = (status: 'COMPLETED' | 'APPROVED' | 'LOCKED') => {
    const n = next()
    return db.prisma.payrollRun.create({
      data: { month: (n % 12) + 1, year: 3000 + n, status, totalGross: 900, totalNet: 700, runByUid: ACTOR },
    })
  }

  /** An entry as the application wrote it before the register existed. */
  async function legacyEntry(reference: string, debit: string, credit: string, amount: number) {
    const id = await createJournalEntry({
      reference, description: 'legacy', entryDate: new Date('2026-07-01'), actorUid: ACTOR,
      lines: [{ accountCode: debit, debit: amount }, { accountCode: credit, credit: amount }],
    })
    await postEntry(id, ACTOR)
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const balanceOf = async (code: string) =>
    (await db.prisma.chartOfAccount.findUniqueOrThrow({ where: { code } })).balance.toFixed(2)
  const registerRows = (sourceId: string) =>
    db.prisma.financialTransaction.findMany({ where: { sourceId }, orderBy: { transactionNumber: 'asc' } })
  const key = (name: string): IdempotencyContext => ({ scope: 'itest', key: `itest-key-${name}`, requestHash: name })
  const unresolved = (sourceId: string) =>
    db.prisma.postingException.findMany({ where: { sourceId, status: { in: ['OPEN', 'ACKNOWLEDGED'] } } })

  /** The next transaction commits, and then the connection drops before the answer arrives (X-12). */
  function loseNextAnswer() {
    const real = holder.current!
    holder.current = new Proxy(real, {
      get(target, prop) {
        const value = (target as Record<string | symbol, unknown>)[prop as string]
        if (prop !== '$transaction') return value
        return async (...args: unknown[]) => {
          holder.current = real
          await (value as (...a: unknown[]) => Promise<unknown>)(...args)
          throw Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' })
        }
      },
    })
  }

  /** Send the same decision twice at once: exactly one happens, the other is told it is already done. */
  async function onlyOnce(attempts: Array<() => Promise<unknown>>) {
    const outcomes = await Promise.allSettled(attempts.map((a) => a()))
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1)
    for (const o of outcomes) {
      if (o.status === 'rejected') expect(o.reason).toMatchObject({ status: 409 })
    }
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
  })

  afterAll(async () => {
    holder.current = null
    await db.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "journal_lines", "journal_entries", "financial_transactions", "idempotency_records", '
        + '"posting_exceptions", "job_runs", "opening_balances", "financial_account_revisions", "financial_accounts", "library_fine_payments" CASCADE',
    )
    await db.prisma.chartOfAccount.updateMany({ data: { balance: 0 } })
  })

  // ── P1-08: expenses ───────────────────────────────────────────────────────
  it('T-06: approving an expense twice at once charges the budget and books it once', async () => {
    const { expense, budgetId } = await newExpense()
    const approve = () => approveExpense(expense.id, BOSS, 'high_rank', true)
    await onlyOnce([approve, approve])
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: budgetId! } })).spent.toFixed(2)).toBe('250.50')
    expect(await registerRows(expense.id)).toHaveLength(1)
    expect(await db.prisma.journalEntry.count()).toBe(1)
    expect(await balanceOf('5100')).toBe('250.50')
    expect(await balanceOf('1000')).toBe('-250.50')
  })

  it('the same key sent again replays the approval and books nothing more', async () => {
    const { expense } = await newExpense()
    await approveExpense(expense.id, BOSS, 'high_rank', true, { idempotency: key('approve') })
    const second = key('approve')
    await expect(approveExpense(expense.id, BOSS, 'high_rank', true, { idempotency: second }))
      .resolves.toMatchObject({ id: expense.id, status: 'APPROVED' })
    expect(second.replayed).toBe(true)
    expect(await db.prisma.journalEntry.count()).toBe(1)
  })

  // [P1-12]
  it('X-12: an approval saved but not acknowledged is replayed by the same key, and books nothing more', async () => {
    const { expense, budgetId } = await newExpense()
    loseNextAnswer()
    await expect(approveExpense(expense.id, BOSS, 'high_rank', true, { idempotency: key('lost') }))
      .rejects.toMatchObject({ code: 'RETRYABLE', status: 503 })
    // It did go through.
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).status).toBe('APPROVED')

    const again = key('lost')
    await expect(approveExpense(expense.id, BOSS, 'high_rank', true, { idempotency: again }))
      .resolves.toMatchObject({ id: expense.id, status: 'APPROVED' })
    expect(again.replayed).toBe(true)
    expect(await registerRows(expense.id)).toHaveLength(1)
    expect(await db.prisma.journalEntry.count()).toBe(1)
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: budgetId! } })).spent.toFixed(2)).toBe('250.50')
    expect(await db.prisma.financialAuditLog.count({ where: { entityType: 'Expense', entityId: expense.id } })).toBe(1)
  })

  it('a posting failure leaves the expense pending and the budget untouched', async () => {
    const { expense, budgetId } = await newExpense()
    await db.prisma.chartOfAccount.update({ where: { code: '5100' }, data: { code: '5100-off' } })
    try {
      await expect(approveExpense(expense.id, BOSS, 'high_rank')).rejects.toThrow(/Unknown account codes/)
    } finally {
      await db.prisma.chartOfAccount.update({ where: { code: '5100-off' }, data: { code: '5100' } })
    }
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).status).toBe('PENDING')
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: budgetId! } })).spent.toFixed(2)).toBe('0.00')
    expect(await db.prisma.financialTransaction.count()).toBe(0)
  })

  it('two covering budget lines refuse the approval and leave everything as it was', async () => {
    const { expense } = await newExpense([1, null])
    await expect(approveExpense(expense.id, BOSS, 'high_rank'))
      .rejects.toMatchObject({ code: 'AMBIGUOUS_BUDGET', status: 422 })
    expect((await db.prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).status).toBe('PENDING')
    expect(await db.prisma.journalEntry.count()).toBe(0)
  })

  it('no budget: refused, unless High Rank records why (audited with the approval)', async () => {
    const { expense } = await newExpense([])
    await expect(approveExpense(expense.id, BOSS, 'high_rank')).rejects.toMatchObject({ code: 'NO_BUDGET' })
    await approveExpense(expense.id, BOSS, 'high_rank', true, { budgetOverrideReason: 'Burst pipe' })
    expect(await db.prisma.auditLog.count({
      where: { action: 'finance.expense_budget_overridden', entityId: expense.id },
    })).toBe(1)
    expect(await registerRows(expense.id)).toHaveLength(1)
  })

  it('T-06: marking an owed expense paid twice at once settles the payable once', async () => {
    const { expense } = await newExpense()
    await approveExpense(expense.id, BOSS, 'high_rank', false)
    expect(await balanceOf('2000')).toBe('250.50')
    const pay = () => markExpensePaid(expense.id, ACTOR, 'finance')
    await onlyOnce([pay, pay])
    expect(await balanceOf('2000')).toBe('0.00')
    expect(await balanceOf('1000')).toBe('-250.50')
    expect((await registerRows(expense.id)).map((r) => r.type)).toEqual(['EXPENSE_RECOGNITION', 'EXPENSE_PAYMENT'])
  })

  // ── P1-08: library fines ──────────────────────────────────────────────────
  it('T-06: paying a fine twice at once books it once', async () => {
    const fine = await newFine()
    const pay = () => payLibraryFine(fine.id, ACTOR, 'finance')
    await onlyOnce([pay, pay])
    expect(await registerRows(fine.id)).toHaveLength(1)
    expect(await balanceOf('1000')).toBe('1500.00')
    expect(await balanceOf('4300')).toBe('1500.00')
  })

  it('X-04 / X-05: payment racing a waiver ends PAID or WAIVED, never both', async () => {
    const fine = await newFine()
    const waiverId = await createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'asker', reason: 'r' })
    await onlyOnce([() => payLibraryFine(fine.id, ACTOR, 'finance'), () => approveFineWaiver(waiverId, BOSS)])
    const after = await db.prisma.libraryFine.findUniqueOrThrow({ where: { id: fine.id } })
    const waiver = await db.prisma.fineWaiverRequest.findUniqueOrThrow({ where: { id: waiverId } })
    const rows = await registerRows(fine.id)
    if (after.status === 'PAID') {
      expect([waiver.status, rows.length]).toEqual(['PENDING', 1])
    } else {
      expect([after.status, waiver.status, rows.length]).toEqual(['WAIVED', 'APPROVED', 0])
    }
  })

  it('two waiver requests sent at once make one', async () => {
    const fine = await newFine()
    const ask = () => createFineWaiverRequest({ fineId: fine.id, requestedByUid: 'asker', reason: 'r' })
    await onlyOnce([ask, ask])
    expect(await db.prisma.fineWaiverRequest.count({ where: { fineId: fine.id } })).toBe(1)
  })

  // ── P1-08: late penalties ─────────────────────────────────────────────────
  const overdue = () => newInvoice({ dueDate: new Date('2026-01-31') })
  const penaltyOf = async (id: string) => {
    const invoice = await db.prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lineItems: true } })
    return [invoice.latePenalty.toFixed(2), invoice.balance.toFixed(2), invoice.lineItems.length]
  }

  it('T-06: two penalty runs at once penalise an invoice once', async () => {
    const invoice = await overdue()
    const counts = await Promise.all([applyLatePenalties(0.05), applyLatePenalties(0.05)])
    expect(counts[0] + counts[1]).toBe(1)
    expect(await penaltyOf(invoice.id)).toEqual(['50.00', '1050.00', 2])
  })

  it('X-44: the daily job runs once a day, whichever route starts it', async () => {
    await db.prisma.invoice.updateMany({ data: { status: 'PAID' } })
    const invoice = await overdue()
    const results = await Promise.all([dailyLatePenaltiesJob(), dailyLatePenaltiesJob()])
    expect(results.filter((r) => r.skipped)).toHaveLength(1)
    await expect(dailyLatePenaltiesJob()).resolves.toEqual({ count: 0, skipped: true })
    expect((await penaltyOf(invoice.id))[2]).toBe(2)
    expect(await db.prisma.jobRun.count({ where: { jobName: 'late-penalties' } })).toBe(1)
  })

  // ── P1-08: staff loans ────────────────────────────────────────────────────
  it('X-38: two loan requests sent at once make one', async () => {
    const staff = await newStaff()
    const ask = () => requestLoan(staff.id, { amount: 500, monthlyDeduction: 50, reason: 'fees' })
    await onlyOnce([ask, ask])
    expect(await db.prisma.staffLoan.count({ where: { staffId: staff.id } })).toBe(1)
  })

  it('UQ-16: two pending loans of one person cannot both be approved', async () => {
    const staff = await newStaff()
    const a = await newLoan(staff.id)
    const b = await newLoan(staff.id)
    await onlyOnce([() => approveLoan(a.id, BOSS), () => approveLoan(b.id, BOSS)])
    expect(await db.prisma.staffLoan.count({ where: { staffId: staff.id, status: 'APPROVED' } })).toBe(1)
  })

  it('UQ-16: the database refuses a second active loan', async () => {
    const staff = await newStaff()
    await newLoan(staff.id, { status: 'REPAYING' })
    await expect(newLoan(staff.id, { status: 'APPROVED' })).rejects.toMatchObject({ code: 'P2002' })
    await expect(newLoan(staff.id, { status: 'SETTLED' })).resolves.toBeDefined()
  })

  it('T-06: a loan is disbursed once, records who, and sets the payroll deduction', async () => {
    const staff = await newStaff()
    await db.prisma.salaryStructure.create({ data: { staffUid: staff.uid, baseSalary: 5000 } })
    const loan = await newLoan(staff.id, { status: 'APPROVED' })
    const pay = () => disburseLoan(loan.id, ACTOR)
    await onlyOnce([pay, pay])
    expect(await db.prisma.staffLoan.findUniqueOrThrow({ where: { id: loan.id } }))
      .toMatchObject({ status: 'DISBURSED', disbursedByUid: ACTOR })
    const salary = await db.prisma.salaryStructure.findUniqueOrThrow({ where: { staffUid: staff.uid } })
    expect(salary.monthlyLoanDeduction.toFixed(2)).toBe('100.00')
  })

  it('two repayments arriving together are both counted', async () => {
    const staff = await newStaff()
    const loan = await newLoan(staff.id, { status: 'DISBURSED' })
    await Promise.all([recordLoanRepayment(loan.id, 300), recordLoanRepayment(loan.id, 200)])
    const after = await db.prisma.staffLoan.findUniqueOrThrow({ where: { id: loan.id } })
    expect([after.balance.toFixed(2), after.totalRepaid.toFixed(2), after.status]).toEqual(['500.00', '500.00', 'REPAYING'])
  })

  // ── P1-08: asset advances ─────────────────────────────────────────────────
  it('an advance reconciled and written off at once ends as one of the two', async () => {
    const request = await db.prisma.assetRequest.create({
      data: { requestedByUid: ACTOR, title: 'Microscopes', category: 'LAB_EQUIPMENT' },
    })
    const advance = await db.prisma.assetAdvance.create({
      data: { assetRequestId: request.id, supplier: 'S', amount: 100, advancedByUid: ACTOR },
    })
    await onlyOnce([
      () => reconcileAdvance(advance.id, {}, ACTOR, 'finance'),
      () => writeOffAdvance(advance.id, { notes: 'lost' }, BOSS, 'finance'),
    ])
  })

  // ── P1-08: payroll ────────────────────────────────────────────────────────
  it('T-06: a run is submitted once and locked once; rollback reverses it; it can be locked again', async () => {
    const run = await newRun('COMPLETED')
    const submit = () => submitForApproval(run.id, ACTOR, 'finance')
    await onlyOnce([submit, submit])
    await db.prisma.payrollRun.update({ where: { id: run.id }, data: { status: 'APPROVED' } })

    const lockIt = () => lock(run.id, ACTOR, 'finance')
    await onlyOnce([lockIt, lockIt])
    expect(await db.prisma.journalEntry.count()).toBe(1)
    expect(await balanceOf('5000')).toBe('900.00')

    const back = () => rollback(run.id, 'wrong month', ACTOR, 'finance')
    await onlyOnce([back, back])
    expect(await balanceOf('5000')).toBe('0.00')

    await db.prisma.payrollRun.update({ where: { id: run.id }, data: { status: 'APPROVED' } })
    await lock(run.id, ACTOR, 'finance')
    const rows = await registerRows(run.id)
    expect(rows.map((r) => [r.eventKey, r.status])).toEqual([
      ['RECOGNITION:v1', 'REVERSED'], ['REVERSAL:v1', 'POSTED'], ['RECOGNITION:v2', 'POSTED'],
    ])
    expect(rows[1]!.reversalOfId).toBe(rows[0]!.id)
    expect(await balanceOf('5000')).toBe('900.00')
  })

  it('a run locked before the register existed is rolled back through its old entry, once', async () => {
    const run = await newRun('LOCKED')
    const reference = `PAY-${run.year}-${String(run.month).padStart(2, '0')}`
    await legacyEntry(reference, '5000', '2100', 900)
    await rollback(run.id, 'wrong month', ACTOR, 'finance')
    expect(await balanceOf('5000')).toBe('0.00')
    const rows = await registerRows(run.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.eventKey).toMatch(/^REVERSAL:/)
  })

  // ── P1-07: the queue ──────────────────────────────────────────────────────
  const problem = {
    kind: 'POSTING_FAILED' as const, severity: 'ERROR' as const, sourceType: 'PAYMENT', sourceId: 'q1',
    fingerprint: 'POSTING:q1', detail: {}, autoRetry: true,
  }

  it('a problem found twice at once is listed once; an accepted one is not listed again', async () => {
    await Promise.all([raiseException(problem), raiseException(problem)])
    const [item] = await unresolved('q1')
    expect(await unresolved('q1')).toHaveLength(1)
    const see = () => acknowledgeException(item!.id, ACTOR, 'finance')
    await onlyOnce([see, see])
    await resolveException(item!.id, BOSS, 'high_rank', { note: 'leave it', accept: true })
    await expect(raiseException(problem)).resolves.toBe('accepted')
    expect(await unresolved('q1')).toHaveLength(0)
  })

  it('the database refuses a closed item with nobody’s name, and an acceptance with no reason', async () => {
    const make = (data: Record<string, unknown>) =>
      db.prisma.postingException.create({ data: { ...problem, ...data } })
    await expect(make({ status: 'RESOLVED' })).rejects.toThrow(/posting_exceptions_closed_by_check/)
    await expect(make({ status: 'ACCEPTED', resolvedByUid: 'u', resolvedAt: new Date() }))
      .rejects.toThrow(/posting_exceptions_accepted_note_check/)
  })

  /** A register row left waiting, with a stored plan that posts to `account`. */
  const waiting = (sourceId: string, account: string) =>
    runFinancialTransaction({ actorUid: ACTOR }, (tx) =>
      record(tx, {
        type: 'STUDENT_PAYMENT', sourceType: 'PAYMENT', sourceId, eventKey: 'RECEIPT', direction: 'IN',
        amount: 50, occurredAt: new Date('2026-11-27T09:00:00Z'), actorUid: ACTOR,
      }, {
        postingPlan: {
          reference: 'ITEST-RETRY', description: 'itest',
          lines: [{ accountCode: '1000', debit: 50 }, { accountCode: account, credit: 50 }],
        },
      }))

  it('“Retry now” pressed twice at once posts one entry', async () => {
    const row = await waiting('retry-once', '4000')
    const retry = () => retryPosting(row.id, { actorUid: BOSS, actorRole: 'high_rank' })
    await onlyOnce([retry, retry])
    expect(await db.prisma.journalEntry.count()).toBe(1)
    expect(await balanceOf('1000')).toBe('50.00')
  })

  it('a failing row is counted and listed once, then posted by the job when the cause is fixed', async () => {
    const row = await waiting('retry-fails', 'ITEST-9')
    await expect(retryPosting(row.id, { actorUid: ACTOR })).resolves.toMatchObject({ posted: false, attempts: 1 })
    await expect(retryPosting(row.id, { actorUid: ACTOR })).resolves.toMatchObject({ posted: false, attempts: 2 })
    expect(await db.prisma.financialTransaction.findUniqueOrThrow({ where: { id: row.id } }))
      .toMatchObject({ status: 'POSTING_FAILED', postingAttempts: 2 })
    expect(await unresolved('retry-fails')).toHaveLength(1)

    await db.prisma.chartOfAccount.create({ data: { code: 'ITEST-9', name: 'itest', type: 'REVENUE', category: 'itest' } })
    try {
      // Not due yet, then due.
      await expect(retryDuePostings(new Date())).resolves.toMatchObject({ posted: 0 })
      await expect(retryDuePostings(new Date(Date.now() + 2 * 3_600_000))).resolves.toMatchObject({ posted: 1 })
      expect(await unresolved('retry-fails')).toHaveLength(0)
    } finally {
      await db.prisma.$executeRawUnsafe('TRUNCATE TABLE "journal_lines", "journal_entries", "financial_transactions", "opening_balances", "financial_account_revisions", "financial_accounts", "library_fine_payments" CASCADE')
      await db.prisma.chartOfAccount.delete({ where: { code: 'ITEST-9' } })
    }
  })

  it('lists exactly the records that have no journal entry, once, and closes them when one appears', async () => {
    const short = (id: string) => id.slice(-8).toUpperCase()
    // Two equal payments on one invoice, one old-style entry: one of the two is missing.
    const invoice = await newInvoice()
    const paid = () => db.prisma.payment.create({
      data: { invoiceId: invoice.id, amount: 400, method: 'CASH', recordedByUid: ACTOR },
    })
    const first = await paid()
    const second = await paid()
    await legacyEntry(`PAY-${short(invoice.id)}`, '1000', '4000', 400)

    const fine = await newFine({ status: 'PAID', paidAt: new Date() })
    const { expense: bare } = await newExpense()
    await db.prisma.expense.update({ where: { id: bare.id }, data: { status: 'APPROVED', approvedAt: new Date() } })
    // Owed, then marked paid by the old code with no settlement entry.
    const { expense: settled } = await newExpense()
    await db.prisma.expense.update({
      where: { id: settled.id }, data: { status: 'APPROVED', approvedAt: new Date(), paidAt: new Date() },
    })
    await legacyEntry(`EXP-${short(settled.id)}`, '5100', '2000', 250.5)

    const missingRun = await newRun('LOCKED')
    const coveredRun = await newRun('LOCKED')
    await legacyEntry(`PAY-${coveredRun.year}-${String(coveredRun.month).padStart(2, '0')}`, '5000', '2100', 900)

    await scanForMissingJournals()
    await scanForMissingJournals()

    const listed = async (sourceId: string) => (await unresolved(sourceId)).map((e) => e.sourceType)
    expect([...await listed(first.id), ...await listed(second.id)]).toEqual(['PAYMENT'])
    expect(await listed(fine.id)).toEqual(['LIBRARY_FINE'])
    expect(await listed(bare.id)).toEqual(['EXPENSE'])
    expect(await listed(settled.id)).toEqual(['EXPENSE_PAYMENT'])
    expect(await listed(missingRun.id)).toEqual(['PAYROLL_RUN'])
    expect(await listed(coveredRun.id)).toEqual([])
    expect((await unresolved(fine.id))[0]).toMatchObject({ kind: 'MISSING_JOURNAL', autoRetry: false })

    await legacyEntry(`LIB-${short(fine.id)}`, '1000', '4300', 1500)
    await scanForMissingJournals()
    expect(await listed(fine.id)).toEqual([])
    expect(await db.prisma.postingException.findFirstOrThrow({ where: { sourceId: fine.id } }))
      .toMatchObject({ status: 'RESOLVED', resolvedByUid: 'system:posting-recovery' })
  })
})
