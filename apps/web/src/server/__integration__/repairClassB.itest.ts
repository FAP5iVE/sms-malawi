/**
 * repairClassB.itest.ts
 * [CHANGE TYPE]: NEW FILE (class A has its own file; class B needs different records and runs as three batches).
 * [PLAN]: Finance Hardening Plan P9-03 (Part 6 §5.3 class B, RB-1..RB-8).
 *
 * On a REAL Postgres: money records the old code left without entries, entries it posted or reversed twice, revenue it put
 * on tuition, payroll it booked as payable to suppliers, and payments nobody recorded. Each is planned, approved and
 * applied as adjusting entries; the scan then finds nothing left, the books balance, and a reversed batch puts it back.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration repairClassB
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
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance-evidence' },
  assertUploadAllowed: vi.fn(),
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
}))
vi.mock('@/server/services/settingsService', () => ({
  isFinanceV2: vi.fn(async (flag: string) => flag === 'accountsRegistry'),
  get: vi.fn(async () => 1),
}))

import { createJournalEntry, postEntry } from '../services/accountingService'
import { applyRepairBatch, approveRepairBatch, prepareRepairBatch, reverseRepairBatch } from '../services/repairBatchService'
import { runRepairScan } from '../services/repairService'
import type { PrepareRepairBatchInput } from '@shared/schemas/finance-repair'

const FINANCE = { uid: 'itest-repair-finance', role: 'finance' }
const HIGH = { uid: 'itest-repair-high', role: 'high_rank' }
const PAID_AT = new Date('2026-09-02T08:00:00Z')
const STATEMENT = { buffer: Buffer.from('%PDF-1.4 statement'), originalname: 'statement.pdf', mimetype: 'application/pdf' }

describe.skipIf(!integrationEnabled())('historical repair, class B end to end (P9-03)', () => {
  let db: TestDb
  let scanId = ''
  let reclassBatch = ''
  const ids = {} as Record<'run' | 'loan' | 'advance' | 'paid' | 'student' | 'invoice' | 'payment' | 'owed' | 'later' | 'onApproval' | 'dupKeep' | 'dupExtra' | 'staff', string>

  const counts = async () => {
    const scan = await runRepairScan(FINANCE)
    scanId = scan.id
    expect(scan.totals.failed).toBe(0)
    return Object.fromEntries(scan.report.rules.filter((r) => r.class === 'B' && r.id !== 'RB-10').map((r) => [r.id, r.count]))
  }

  /** Debits less credits of one account, over every posted entry. */
  const net = async (code: string) => {
    const [row] = await db.prisma.$queryRawUnsafe<Array<{ net: string }>>(
      `SELECT COALESCE(SUM(jl."debit") - SUM(jl."credit"), 0)::numeric(14,2)::text AS net FROM "journal_lines" jl
       JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted"
       JOIN "chart_of_accounts" a ON a."id" = jl."accountId" WHERE a."code" = $1`, code)
    return row!.net
  }

  async function legacyEntry(reference: string, amount: number, debit: string, credit: string) {
    const id = await createJournalEntry({
      reference, description: `Legacy ${reference}`, entryDate: PAID_AT, actorUid: 'old-app',
      lines: [{ accountCode: debit, debit: amount, description: 'd' }, { accountCode: credit, credit: amount, description: 'c' }],
    })
    await postEntry(id, 'old-app')
  }

  async function staffMember(n: number) {
    return db.prisma.staffProfile.create({
      data: {
        uid: `itest-rb-staff-${n}`, employeeNo: `ITEST-RB-S${n}`, firstName: 'Staff', lastName: `Number${n}`, email: `rb${n}@example.test`,
        role: 'lower_rank', department: 'Teaching', jobTitle: 'Teacher', dateJoined: new Date('2020-01-01'),
      },
    })
  }

  async function run(input: Omit<PrepareRepairBatchInput, 'scanId'>, evidence?: typeof STATEMENT) {
    const prepared = await prepareRepairBatch({ ...input, scanId }, FINANCE, evidence)
    await approveRepairBatch(prepared.batchId!, 'checked', HIGH)
    const batch = await applyRepairBatch(prepared.batchId!, `pre-P9-B-${prepared.batchId}`, FINANCE)
    expect(batch.items.filter((i) => i.status !== 'APPLIED').map((i) => [i.ruleId, i.message])).toEqual([])
    expect(batch.verification).toMatchObject({ trialBalance: { balanced: true }, auditChain: { ok: true } })
    return batch
  }

  beforeAll(async () => {
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>

    // RB-1 then RB-4: a fee payment with no entry at all, part tuition and part boarding.
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'ITEST-RB-1', firstName: 'Test', lastName: 'Repair', dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE',
        district: 'Blantyre', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    const invoice = await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-ITEST-RB-1', studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 1500, totalAmount: 1500, paidAmount: 1500, balance: 0, status: 'PAID', dueDate: new Date('2027-01-31'),
        lineItems: {
          create: [
            { id: 'rb-line-1', feeName: 'Tuition', amount: 1000, paidAmount: 1000, balance: 0, revenueMappingKey: 'REVENUE.FEE.TUITION' },
            { id: 'rb-line-2', feeName: 'Boarding', amount: 500, paidAmount: 500, balance: 0, revenueMappingKey: 'REVENUE.FEE.BOARDING' },
          ],
        },
      },
    })
    ids.payment = (await db.prisma.payment.create({
      data: {
        invoiceId: invoice.id, amount: 1500, method: 'CASH', paidAt: PAID_AT, recordedByUid: 'old-app',
        allocations: { create: [{ lineItemId: 'rb-line-1', amount: 1000, appliedAmount: 1000, excessAmount: 0 }, { lineItemId: 'rb-line-2', amount: 500, appliedAmount: 500, excessAmount: 0 }] },
      },
    })).id

    // RB-1: three expenses with no entry. Owed; paid later; paid as it was approved.
    const expense = (description: string, amount: number, paidAt: Date | null) => db.prisma.expense.create({
      data: {
        category: 'UTILITIES', description, amount, academicYear: '2026/2027', term: 1, status: 'APPROVED',
        approvedByUid: 'old-app', approvedAt: PAID_AT, recordedByUid: 'old-app', incurredAt: PAID_AT,
        ...(paidAt ? { paidAt, paymentStatus: 'PAID', paidTotal: amount } : {}),
      },
    })
    await expense('Owed water', 300, null)
    await expense('Power paid later', 200, new Date('2026-09-10T08:00:00Z'))
    await expense('Paid on approval', 50, PAID_AT)

    // RB-2: one record's entry posted twice. RB-3: one entry reversed twice.
    await legacyEntry('EXP-DUPL0001', 80, '5100', '2000')
    await legacyEntry('EXP-DUPL0001', 80, '5100', '2000')
    await legacyEntry('LIB-MULT0001', 20, '1000', '1110')
    await legacyEntry('VOID-LIB-MULT0001', 20, '1110', '1000')
    await legacyEntry('VOID-LIB-MULT0001', 20, '1110', '1000')

    // RB-1, RB-5, RB-6: a locked run from the old code. Gross 1,000, take-home 700; PAYE 150, pension 50, loan 100.
    const borrower = await staffMember(1)
    const loan = await db.prisma.staffLoan.create({
      data: { staffId: borrower.id, amount: 600, monthlyDeduction: 100, totalRepaid: 100, balance: 500, reason: 'x', status: 'REPAYING', disbursedAt: PAID_AT },
    })
    ids.loan = loan.id
    const payroll = await db.prisma.payrollRun.create({
      data: { month: 9, year: 2026, status: 'LOCKED', totalGross: 1000, totalNet: 700, runByUid: 'old-app', lockedAt: new Date('2026-09-28T08:00:00Z') },
    })
    ids.run = payroll.id
    const slip = await db.prisma.payslip.create({
      data: {
        payrollRunId: payroll.id, staffUid: borrower.uid, staffId: borrower.id, staffName: 'Staff Number1', grossSalary: 1000,
        paye: 150, pension: 50, loanDeduction: 100, netSalary: 700,
      },
    })
    await db.prisma.staffLoanRepayment.create({
      data: {
        loanId: loan.id, amount: 100, principalPortion: 100, interestPortion: 0, source: 'PAYROLL', payslipId: slip.id,
        payrollRunId: payroll.id, recordedByUid: 'old-app', repaidAt: new Date('2026-09-28T08:00:00Z'), balanceAfter: 500,
      },
    })

    // RB-8: an advance the old code recorded without money leaving any account.
    const request = await db.prisma.assetRequest.create({ data: { requestedByUid: 'old-app', title: 'Lab kit', category: 'LAB_EQUIPMENT' } })
    ids.advance = (await db.prisma.assetAdvance.create({
      data: { assetRequestId: request.id, supplier: 'Lab Supplies', amount: 400, advancedAt: PAID_AT, advancedByUid: 'old-app' },
    })).id
  })
  afterAll(async () => { await db?.teardown() })

  it('a scan finds what was seeded', async () => {
    expect(await counts()).toEqual({ 'RB-1': 5, 'RB-2': 1, 'RB-3': 1, 'RB-4': 0, 'RB-5': 0, 'RB-6': 1, 'RB-7': 1, 'RB-8': 1 })
  })

  it('posts the missing entries and reverses the extra ones', async () => {
    const batch = await run({ repairClass: 'B', ruleIds: ['RB-1', 'RB-2', 'RB-3'] })
    expect(batch.items.map((i) => `${i.ruleId} ${i.sourceType}`)).toEqual([
      'RB-1 PAYMENT', 'RB-1 EXPENSE', 'RB-1 EXPENSE', 'RB-1 EXPENSE', 'RB-1 EXPENSE_PAYMENT', 'RB-1 PAYROLL_RUN',
      'RB-2 JOURNAL_REFERENCE', 'RB-3 JOURNAL_REFERENCE',
    ])
    expect(batch.items.map((i) => i.amount).sort()).toEqual(['1000.00', '1500.00', '20.00', '200.00', '200.00', '300.00', '50.00', '80.00'])

    const receipt = await db.prisma.financialTransaction.findFirstOrThrow({ where: { sourceType: 'PAYMENT', sourceId: ids.payment } })
    expect(receipt).toMatchObject({ type: 'STUDENT_PAYMENT', eventKey: 'RECEIPT', status: 'POSTED' })
    const entry = await db.prisma.journalEntry.findUniqueOrThrow({ where: { id: receipt.journalEntryId! } })
    expect(entry).toMatchObject({ entryKind: 'BACKFILL', entryDate: PAID_AT })

    const after = await counts()
    // The backfilled receipt is now tuition revenue to sort, and the run's deductions sit in accounts payable.
    expect(after).toEqual({ 'RB-1': 0, 'RB-2': 0, 'RB-3': 0, 'RB-4': 1, 'RB-5': 1, 'RB-6': 1, 'RB-7': 1, 'RB-8': 1 })
    // Payables: owed water 300, the once-only duplicate 80, and the deductions 300.
    expect(await net('2000')).toBe('-680.00')
  })

  it('moves revenue and payroll deductions to their accounts, and a reversed batch puts them back', async () => {
    const first = await run({ repairClass: 'B', ruleIds: ['RB-4', 'RB-5'] })
    reclassBatch = first.id
    expect(first.items.map((i) => [i.ruleId, i.sourceType, i.amount])).toEqual([['RB-4', 'MONTH', '500.00'], ['RB-5', 'PAYROLL_RUN', '300.00']])
    expect([await net('2000'), await net('2110'), await net('2120'), await net('1150')]).toEqual(['-380.00', '-150.00', '-50.00', '-100.00'])
    expect(await net('4000')).toBe('-1000.00')
    expect(await counts()).toMatchObject({ 'RB-4': 0, 'RB-5': 0 })

    await reverseRepairBatch(reclassBatch, 'rehearsal', HIGH)
    expect(await net('2000')).toBe('-680.00')
    expect(await net('4000')).toBe('-1500.00')
    expect(await counts()).toMatchObject({ 'RB-4': 1, 'RB-5': 1 })
    await run({ repairClass: 'B', ruleIds: ['RB-4', 'RB-5'] })
    expect(await counts()).toMatchObject({ 'RB-4': 0, 'RB-5': 0 })
  })

  it('posts attested payments only with evidence, and each once', async () => {
    const attestations = [
      { ruleId: 'RB-6' as const, payrollRunId: ids.run, component: 'PAYROLL_NET' as const, paidOn: '2026-09-30', reference: 'BANK-1' },
      { ruleId: 'RB-6' as const, payrollRunId: ids.run, component: 'PAYE' as const, paidOn: '2026-10-10', reference: 'MRA-1' },
      { ruleId: 'RB-7' as const, loanId: ids.loan, paidOn: '2026-09-02', reference: 'CHQ-1' },
      { ruleId: 'RB-8' as const, advanceId: ids.advance, paidOn: '2026-09-02', reference: 'CHQ-2' },
    ]
    const input = { repairClass: 'B' as const, ruleIds: ['RB-6' as const, 'RB-7' as const, 'RB-8' as const], attestations }
    await expect(prepareRepairBatch({ ...input, scanId }, FINANCE)).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' })
    await expect(prepareRepairBatch({ ...input, scanId, attestations: [...attestations, attestations[0]!] }, FINANCE, STATEMENT))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    const batch = await run(input, STATEMENT)
    expect(batch.items.map((i) => [i.sourceType, i.amount])).toEqual([
      ['PAYROLL_NET', '700.00'], ['PAYROLL_PAYE', '150.00'], ['STAFF_LOAN', '600.00'], ['ASSET_ADVANCE', '400.00'],
    ])
    expect((await db.prisma.assetAdvance.findUniqueOrThrow({ where: { id: ids.advance } })).financialTransactionId).not.toBeNull()
    expect(await db.prisma.financialEvidence.count({ where: { ownerType: 'RepairBatch', ownerId: batch.id } })).toBe(1)
    expect([await net('2100'), await net('2110'), await net('1160')]).toEqual(['0.00', '0.00', '400.00'])
    expect(await net('1150')).toBe('500.00') // lent 600, 100 taken back from pay

    // The pension was not attested, so the run stays on the list. The loan and the advance are settled.
    expect(await counts()).toEqual({ 'RB-1': 0, 'RB-2': 0, 'RB-3': 0, 'RB-4': 0, 'RB-5': 0, 'RB-6': 1, 'RB-7': 0, 'RB-8': 0 })
    const again = await prepareRepairBatch({ ...input, scanId, ruleIds: ['RB-6'], attestations: [attestations[0]!] }, FINANCE, STATEMENT)
    expect(again.batchId).toBeNull()

    await reverseRepairBatch(batch.id, 'rehearsal', HIGH)
    expect((await db.prisma.assetAdvance.findUniqueOrThrow({ where: { id: ids.advance } })).financialTransactionId).toBeNull()
    expect(await net('2100')).toBe('-700.00')
    expect(await counts()).toMatchObject({ 'RB-6': 1, 'RB-7': 1, 'RB-8': 1 })
  })
})
