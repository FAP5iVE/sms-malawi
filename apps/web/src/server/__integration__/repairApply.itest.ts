/**
 * repairApply.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-02 (Part 6 §5.1, §5.3 class A, §5.5; SoD-12).
 *
 * On a REAL Postgres: records written the way the old code wrote them are found by a scan, planned into a batch, approved
 * by someone who neither scanned nor prepared it, applied, checked and reversed. Also: the guards let those changes
 * through only inside a batch, a record that moved on since the dry run is skipped and not forced, and what a rule cannot
 * decide lands on the manual-review list.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration repairApply
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (flag: string) => flag === 'accountsRegistry'),
  get: vi.fn(async () => 1),
}))

import { createJournalEntry, postEntry } from '../services/accountingService'
import {
  applyRepairBatch, approveRepairBatch, assignReviewItem, getRepairBatch, listRepairBatches, listReviewItems,
  prepareRepairBatch, resolveReviewItem, reverseRepairBatch, syncReviewFromRules,
} from '../services/repairBatchService'
import { runRepairScan } from '../services/repairService'
import { CLASS_A_RULES } from '@shared/types/finance-repair'

const FINANCE = { uid: 'itest-repair-finance', role: 'finance' }
const HIGH = { uid: 'itest-repair-high', role: 'high_rank' }
const PAID_AT = new Date('2026-09-02T08:00:00Z')

describe.skipIf(!integrationEnabled())('historical repair, class A end to end (P9-02)', () => {
  let db: TestDb
  let scanId = ''
  let batchId = ''
  const ids: Record<string, string> = {}

  const sql = (text: string, ...v: unknown[]) => db.prisma.$executeRawUnsafe(text, ...v)
  const counts = async (scan: Awaited<ReturnType<typeof runRepairScan>>) =>
    Object.fromEntries(scan.report.rules.filter((r) => r.class === 'A').map((r) => [r.id, r.count]))

  async function legacyEntry(reference: string, date: Date, amount: number, debit: string, credit: string) {
    const id = await createJournalEntry({
      reference, description: `Legacy ${reference}`, entryDate: date, actorUid: 'old-app',
      lines: [{ accountCode: debit, debit: amount, description: 'd' }, { accountCode: credit, credit: amount, description: 'c' }],
    })
    await postEntry(id, 'old-app')
    return id
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>

    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-RA-1', firstName: 'Test', lastName: 'Repair', dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE',
        district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    ids.student = student.id
    // RA-1, RA-2, RA-3, RA-4: a payment of 1,600 on fees of 1,500 by the old code. The extra 100 became credit.
    const invoice = await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-ITEST-RA-1', studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 1500, totalAmount: 1500, paidAmount: 1500, balance: 0, status: 'PAID', dueDate: new Date('2027-01-31'),
        lineItems: {
          create: [
            { id: 'ra-line-1', feeName: 'Tuition', amount: 1000, paidAmount: 1000, balance: 0 },
            { id: 'ra-line-2', feeName: 'Boarding', amount: 500, paidAmount: 500, balance: 0 },
          ],
        },
      },
    })
    ids.invoice = invoice.id
    const payment = await db.prisma.payment.create({
      data: {
        invoiceId: invoice.id, amount: 1600, method: 'CASH', paidAt: PAID_AT, recordedByUid: 'old-app',
        allocations: { create: [{ lineItemId: 'ra-line-1', amount: 1000 }, { lineItemId: 'ra-line-2', amount: 600 }] },
      },
    })
    ids.payment = payment.id
    const credit = await db.prisma.studentCredit.create({
      data: { studentId: student.id, amount: 100, originalAmount: 100, sourcePaymentId: payment.id },
    })
    ids.credit = credit.id

    // RA-5 and RA-7: an approved expense with its old entry (no link) and no budget, though one budget fits.
    const budget = await db.prisma.budget.create({
      data: { academicYear: '2026/2027', department: 'Admin', category: 'UTILITIES', allocated: 5000, createdByUid: 'old-app' },
    })
    ids.budget = budget.id
    const expense = await db.prisma.expense.create({
      data: {
        category: 'UTILITIES', description: 'Water', amount: 250, academicYear: '2026/2027', term: 1, status: 'APPROVED',
        approvedByUid: 'old-app', approvedAt: PAID_AT, recordedByUid: 'old-app', incurredAt: PAID_AT,
      },
    })
    ids.expense = expense.id
    ids.entry = await legacyEntry(`EXP-${expense.id.slice(-8).toUpperCase()}`, PAID_AT, 250, '5100', '2000')

    // RA-6: two locked payslips deducted 100 each; the P5 migration carried 200 over as one row.
    const staff = await db.prisma.staffProfile.create({
      data: {
        uid: 'itest-ra-staff', employeeNo: 'ITEST-RA-S1', firstName: 'Loan', lastName: 'Holder', email: 'ra6@example.test',
        role: 'lower_rank', department: 'Teaching', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
      },
    })
    const loan = await db.prisma.staffLoan.create({
      data: { staffId: staff.id, amount: 1000, monthlyDeduction: 100, totalRepaid: 200, balance: 800, reason: 'x', status: 'REPAYING' },
    })
    ids.loan = loan.id
    for (const month of [9, 10]) {
      const run = await db.prisma.payrollRun.create({
        data: { month, year: 2026, status: 'LOCKED', totalGross: 1000, totalNet: 900, runByUid: 'old-app', lockedAt: new Date(Date.UTC(2026, month - 1, 28)) },
      })
      const slip = await db.prisma.payslip.create({
        data: {
          payrollRunId: run.id, staffUid: staff.uid, staffName: 'Loan Holder', grossSalary: 1000, paye: 0, pension: 0,
          loanDeduction: 100, netSalary: 900,
        },
      })
      ids[`slip${month}`] = slip.id
    }
    const carried = await db.prisma.staffLoanRepayment.create({
      data: {
        loanId: loan.id, amount: 200, principalPortion: 200, interestPortion: 0, source: 'SETTLEMENT',
        recordedByUid: 'system:migration', repaidAt: new Date('2026-10-28T00:00:00Z'), balanceAfter: 800,
      },
    })
    ids.carried = carried.id
  })
  afterAll(async () => { await db?.teardown() })

  it('a scan finds what was seeded', async () => {
    const scan = await runRepairScan(FINANCE)
    scanId = scan.id
    expect(scan.totals.failed).toBe(0)
    expect(await counts(scan)).toEqual({ 'RA-1': 1, 'RA-2': 1, 'RA-3': 1, 'RA-4': 1, 'RA-5': 1, 'RA-6': 2, 'RA-7': 1 })
  })

  it('prepares one batch holding every change, and writes nothing to the records yet', async () => {
    const result = await prepareRepairBatch({ scanId, repairClass: 'A', ruleIds: [...CLASS_A_RULES] }, FINANCE)
    expect(result.itemCount).toBe(7)
    batchId = result.batchId!
    const batch = await getRepairBatch(batchId)
    expect(batch.status).toBe('PENDING_APPROVAL')
    expect(batch.items.map((i) => i.ruleId)).toEqual(['RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7'])
    expect((await db.prisma.payment.findUniqueOrThrow({ where: { id: ids.payment } })).paymentNumber).toBeNull()
    // The same records are not planned twice.
    expect((await prepareRepairBatch({ scanId, repairClass: 'A', ruleIds: [...CLASS_A_RULES] }, FINANCE)).batchId).toBeNull()
  })

  it('cannot be approved by the preparer, and cannot be applied before approval', async () => {
    await expect(approveRepairBatch(batchId, undefined, FINANCE)).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    await expect(applyRepairBatch(batchId, 'pre-P9-A-itest', FINANCE)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(sql(`UPDATE "repair_batches" SET "status" = 'APPLIED' WHERE "id" = $1`, batchId)).rejects.toThrow(/REPAIR_BATCH/)
  })

  it('applies every item after High Rank approves, and checks the books', async () => {
    await approveRepairBatch(batchId, 'checked', HIGH)
    const batch = await applyRepairBatch(batchId, 'pre-P9-A-itest', FINANCE)
    expect(batch.items.map((i) => [i.ruleId, i.status, i.message])).toEqual(
      ['RA-1', 'RA-2', 'RA-3', 'RA-4', 'RA-5', 'RA-6', 'RA-7'].map((r) => [r, 'APPLIED', null]),
    )

    const payment = await db.prisma.payment.findUniqueOrThrow({ where: { id: ids.payment }, include: { allocations: { orderBy: { amount: 'desc' } } } })
    expect(payment.creditAmount.toFixed(2)).toBe('100.00')
    expect(payment.paymentNumber).toMatch(/^PMT-2026-\d{6}$/)
    expect(payment.allocations.map((a) => [a.appliedAmount!.toFixed(2), a.excessAmount!.toFixed(2)])).toEqual([['1000.00', '0.00'], ['500.00', '100.00']])
    expect((await db.prisma.studentCredit.findUniqueOrThrow({ where: { id: ids.credit } })).paymentId).toBe(ids.payment)
    const lines = await db.prisma.invoiceLineItem.findMany({ where: { invoiceId: ids.invoice } })
    expect(lines.every((l) => l.feeCategory !== null && l.revenueMappingKey !== null)).toBe(true)
    expect(await db.prisma.journalEntry.findUniqueOrThrow({ where: { id: ids.entry } })).toMatchObject({ sourceType: 'EXPENSE', sourceId: ids.expense })
    const rows = await db.prisma.staffLoanRepayment.findMany({ where: { loanId: ids.loan, reversedAt: null }, orderBy: { repaidAt: 'asc' } })
    expect(rows.map((r) => [r.source, r.amount.toFixed(2), r.balanceAfter.toFixed(2)])).toEqual([['PAYROLL', '100.00', '900.00'], ['PAYROLL', '100.00', '800.00']])
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: ids.budget } })).spent.toFixed(2)).toBe('250.00')

    expect(batch.verification).toMatchObject({ applied: 7, skipped: 0, trialBalance: { balanced: true }, auditChain: { ok: true } })
    expect(batch.verification!.remaining.filter((r) => r.count > 0 || r.failed)).toEqual([])
    const after = await runRepairScan(FINANCE)
    expect(Object.values(await counts(after)).reduce((a, b) => a + b, 0)).toBe(0)
  })

  it('refuses the same changes outside a batch', async () => {
    await expect(sql(`UPDATE "payments" SET "creditAmount" = 5 WHERE "id" = $1`, ids.payment)).rejects.toThrow()
    await expect(sql(`UPDATE "journal_entries" SET "sourceId" = 'other' WHERE "id" = $1`, ids.entry)).rejects.toThrow(/LEDGER_IMMUTABLE/)
    await expect(sql(`DELETE FROM "expense_budget_allocations" WHERE "expenseId" = $1`, ids.expense)).rejects.toThrow()
    await expect(sql(`DELETE FROM "repair_items" WHERE "batchId" = $1`, batchId)).rejects.toThrow(/REPAIR_ITEM_KEPT/)
    for (const table of ['repair_items', 'repair_review_items']) {
      await expect(sql(`TRUNCATE "${table}"`), table).rejects.toThrow(/REPAIR_\w+_KEPT/)
    }
  })

  it('cannot apply twice, and reverses the whole batch back to what was there', async () => {
    await expect(applyRepairBatch(batchId, 'again-backup', FINANCE)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    const batch = await reverseRepairBatch(batchId, 'rehearsal', HIGH)
    expect(batch.status).toBe('REVERSED')
    expect(batch.items.every((i) => i.status === 'REVERSED')).toBe(true)

    const payment = await db.prisma.payment.findUniqueOrThrow({ where: { id: ids.payment }, include: { allocations: true } })
    expect(payment.creditAmount.toFixed(2)).toBe('0.00')
    expect(payment.paymentNumber).not.toBeNull() // a number once issued is not reused
    expect(payment.allocations.every((a) => a.appliedAmount === null)).toBe(true)
    expect((await db.prisma.studentCredit.findUniqueOrThrow({ where: { id: ids.credit } })).paymentId).toBeNull()
    expect((await db.prisma.journalEntry.findUniqueOrThrow({ where: { id: ids.entry } })).sourceId).toBeNull()
    expect((await db.prisma.budget.findUniqueOrThrow({ where: { id: ids.budget } })).spent.toFixed(2)).toBe('0.00')
    const live = await db.prisma.staffLoanRepayment.findMany({ where: { loanId: ids.loan, reversedAt: null } })
    expect(live.map((r) => [r.source, r.amount.toFixed(2)])).toEqual([['SETTLEMENT', '200.00']])

    // Everything except the payment number is found again.
    const again = await runRepairScan(FINANCE)
    expect(await counts(again)).toEqual({ 'RA-1': 1, 'RA-2': 1, 'RA-3': 1, 'RA-4': 0, 'RA-5': 1, 'RA-6': 2, 'RA-7': 1 })
  })

  it('skips a record that moved on since the dry run and applies the rest', async () => {
    const result = await prepareRepairBatch({ scanId, repairClass: 'A', ruleIds: ['RA-2', 'RA-3'] }, FINANCE)
    await approveRepairBatch(result.batchId!, undefined, HIGH)
    await sql(`UPDATE "student_credits" SET "paymentId" = $1 WHERE "id" = $2`, ids.payment, ids.credit)
    const batch = await applyRepairBatch(result.batchId!, 'pre-P9-A2-itest', FINANCE)
    expect(batch.items.map((i) => [i.ruleId, i.status])).toEqual([['RA-2', 'SKIPPED'], ['RA-3', 'APPLIED']])
    expect(batch.items[0]!.message).toMatch(/changed since the dry run/)
    expect((await listRepairBatches()).batches.map((b) => b.status)).toEqual(['APPLIED', 'REVERSED'])
  })

  it('keeps what a rule cannot decide for a person, who is assigned and resolves it once', async () => {
    // RA-3 put two lines it could not place on the list when the first batch was prepared.
    const list = await listReviewItems()
    const finding = list.items.find((i) => i.ruleId === 'RA-3')!
    expect(finding.evidence).toMatch(/no fee structure/)
    await assignReviewItem(finding.id, 'itest-ra-staff', FINANCE)
    await resolveReviewItem(finding.id, 'Boarding is right', FINANCE)
    await expect(resolveReviewItem(finding.id, 'twice', FINANCE)).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    await expect(sql(`DELETE FROM "repair_review_items" WHERE "id" = $1`, finding.id)).rejects.toThrow(/REPAIR_\w+/)
    expect((await syncReviewFromRules(scanId, FINANCE)).added).toBeGreaterThanOrEqual(0)
  })
})
