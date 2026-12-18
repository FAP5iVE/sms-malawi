/**
 * paymentVerification.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05 (migration 20270110070000; A1-EV-D, A2-MC-04, A2-T-13).
 *
 * On a REAL Postgres: Finance can dispute a recorded payment (reason, time and person kept) and clear the dispute; clearing puts
 * the payment back to MATCHED only when statement lines cover all of it; a reversed payment cannot be disputed; two people
 * pressing Dispute at once make one dispute; the database refuses a DISPUTED payment with no reason; and the report adds up
 * to the recorded total with the disputed payment in its own group.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration paymentVerification
 *
 * STATUS: written against the schema and harness API by reading them; NOT yet run through Prisma (the build environment
 * that wrote it cannot download the Prisma engine). Migration 20270110070000 was applied twice and its CHECK rule exercised
 * on a local Postgres 16.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createTestDb, integrationEnabled, patient, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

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
  uploadFile: vi.fn(async (_prefix: string, _buffer: Buffer, name: string) => ({ fileId: `stored-${name}`, key: `stored-${name}` })),
  deleteFile: vi.fn(async () => undefined),
}))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => true), get: vi.fn(async () => 0) }))
vi.mock('@/server/services/receiptService', () => ({ generateReceipt: vi.fn(async () => 'receipt-key') }))
vi.mock('@/server/services/algoliaService', () => ({ updateInvoice: vi.fn() }))
vi.mock('@/server/services/studentService', () => ({ resolveStudentFromUid: vi.fn() }))
vi.mock('@/server/services/notificationService', () => ({ getSchoolBranding: vi.fn(async () => ({})) }))
vi.mock('@/server/services/invoiceNumberService', () => ({ nextInvoiceNumber: vi.fn() }))

import * as accounts from '../services/financialAccountService'
import * as verification from '../services/paymentVerificationService'
import { recordPayment } from '../services/feeService'
import { schoolDayOf } from '@shared/utils/assignment'

const MAKER = 'itest-maker'
const CHECKER = 'itest-checker'
const FINANCE = 'itest-finance'

describe.skipIf(!integrationEnabled())('payment verification (P7-05)', () => {
  let db: TestDb
  let bankId = ''
  let n = 0
  const today = schoolDayOf(new Date())
  const sql = (text: string) => db.prisma.$executeRawUnsafe(text)

  async function liveAccount(input: Record<string, unknown>): Promise<string> {
    const draft = await accounts.createAccount(input as never, MAKER)
    await accounts.submitAccount(draft.id, MAKER)
    await accounts.decideDraft(draft.id, 'APPROVE', null, CHECKER)
    return draft.id
  }

  /** A student payment of `amount` on the bank account: a payment row, its register row and its journal entry. */
  async function newPayment(amount: number) {
    n += 1
    const student = await db.prisma.student.create({
      data: {
        registrationNo: `ITEST-PV${n}`, firstName: 'Test', lastName: `Verify${n}`,
        dateOfBirth: new Date('2010-01-01'), sex: 'FEMALE', district: 'Blantyre',
        guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
      },
    })
    const invoice = await db.prisma.invoice.create({
      data: {
        invoiceNumber: `INV-ITEST-PV${n}`, studentId: student.id, academicYear: '2026/2027', term: 1,
        subtotal: 1000, totalAmount: 1000, balance: 1000, dueDate: new Date('2027-01-31'),
        lineItems: { create: [{ feeName: 'Tuition', amount: 1000, balance: 1000 }] },
      },
      include: { lineItems: true },
    })
    const { payment } = await recordPayment(
      {
        invoiceId: invoice.id, amount, method: 'BANK_TRANSFER' as never, reference: `PVREF${n}A${n}`,
        allocations: [{ lineItemId: invoice.lineItems[0]!.id, amount }], confirmOverpayment: false,
      } as never,
      FINANCE, 'finance',
    )
    await db.prisma.payment.update({ where: { id: payment.id }, data: { financialAccountId: bankId } })
    return payment.id
  }

  /** One statement line of `amount` matched, by a direct insert, to the payment's register row. */
  async function matchInFull(paymentId: string, amount: number) {
    const row = await db.prisma.financialTransaction.findFirstOrThrow({ where: { sourceType: 'PAYMENT', sourceId: paymentId } })
    const importId = `itest-pv-imp-${paymentId}`
    const lineId = `itest-pv-line-${paymentId}`
    await sql(
      `INSERT INTO statement_imports (id, "financialAccountId", "periodStart", "periodEnd", "openingBalance", "closingBalance",
         "sourceFileKey", "fileName", "fileHash", format, "importedByUid")
       VALUES ('${importId}', '${bankId}', '${today}', '${today}', 0, ${amount}, 'k', 'pv.csv', 'hash-${paymentId}', 'CSV', '${MAKER}')`,
    )
    await sql(
      `INSERT INTO statement_lines (id, "importId", "financialAccountId", "lineNumber", "lineDate", debit, credit, "lineHash")
       VALUES ('${lineId}', '${importId}', '${bankId}', 1, '${today}', 0, ${amount}, 'h-${paymentId}')`,
    )
    await db.prisma.reconciliationMatch.create({
      data: {
        statementLineId: lineId, financialTransactionId: row.id, financialAccountId: bankId, amount,
        method: 'MANUAL' as never, matchedByUid: MAKER,
      },
    })
  }

  const statusOf = async (id: string) => (await db.prisma.payment.findUniqueOrThrow({ where: { id } })).verificationStatus

  beforeAll(async () => {
    process.env.FINANCE_DATA_KEY = randomBytes(32).toString('hex')
    db = await createTestDb()
    await db.seed()
    holder.current = patient(db.prisma) as unknown as Record<string, unknown>
    bankId = await liveAccount({
      category: 'BANK', displayName: 'Verify Bank', providerName: 'FDH Bank', registeredName: 'Example School Trust',
      accountNumber: '1002345999', supportedMethods: ['BANK_TRANSFER'], allowedUses: ['RECEIVE_STUDENT_PAYMENTS'], ledger: { mode: 'create' },
    })
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    delete process.env.FINANCE_DATA_KEY
    await db?.teardown()
  })

  it('a dispute keeps the reason, the time and the person, and is audited', async () => {
    const id = await newPayment(400)
    expect(await statusOf(id)).toBe('UNVERIFIED')
    await verification.disputePayment(id, 'Bank says it never arrived', FINANCE, 'finance')

    const row = await db.prisma.payment.findUniqueOrThrow({ where: { id } })
    expect(row).toMatchObject({ verificationStatus: 'DISPUTED', status: 'RECORDED', disputeReason: 'Bank says it never arrived', disputedByUid: FINANCE })
    expect(row.disputedAt).not.toBeNull()
    expect(await db.prisma.auditLog.count({ where: { action: 'finance.payment_disputed', entityId: id } })).toBe(1)
    // The payment still stands: it keeps paying the invoice.
    expect((await db.prisma.invoice.findUniqueOrThrow({ where: { id: row.invoiceId } })).amountPaid.toFixed(2)).toBe('400.00')
  })

  it('a payment is disputed once, also when two people press at the same time', async () => {
    const id = await newPayment(300)
    const results = await Promise.allSettled([
      verification.disputePayment(id, 'First caller', FINANCE, 'finance'),
      verification.disputePayment(id, 'Second caller', 'itest-finance-2', 'finance'),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(await db.prisma.auditLog.count({ where: { action: 'finance.payment_disputed', entityId: id } })).toBe(1)
  })

  it('clearing goes back to UNVERIFIED with no statement line, and to MATCHED when lines cover the whole payment', async () => {
    const bare = await newPayment(200)
    await verification.disputePayment(bare, 'Wrong reference on the slip', FINANCE, 'finance')
    await verification.clearPaymentDispute(bare, 'Bank confirmed by phone', FINANCE, 'finance')
    expect(await db.prisma.payment.findUniqueOrThrow({ where: { id: bare } })).toMatchObject({
      verificationStatus: 'UNVERIFIED', disputeReason: null, disputedAt: null, disputedByUid: null,
    })

    const covered = await newPayment(250)
    await matchInFull(covered, 250)
    await verification.disputePayment(covered, 'Provider raised a query', FINANCE, 'finance')
    await verification.clearPaymentDispute(covered, 'Provider withdrew the query', FINANCE, 'finance')
    expect(await statusOf(covered)).toBe('MATCHED')
    expect(await db.prisma.auditLog.count({ where: { action: 'finance.payment_dispute_cleared', entityId: covered } })).toBe(1)

    await expect(verification.clearPaymentDispute(covered, 'Again', FINANCE, 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a reversed payment cannot be disputed', async () => {
    const id = await newPayment(150)
    await db.prisma.payment.update({ where: { id }, data: { status: 'REVERSED' } })
    await expect(verification.disputePayment(id, 'Too late', FINANCE, 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('a reason is needed, in the service and in the database', async () => {
    const id = await newPayment(120)
    await expect(verification.disputePayment(id, ' x ', FINANCE, 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(sql(`UPDATE payments SET "verificationStatus" = 'DISPUTED' WHERE id = '${id}'`)).rejects.toThrow(/payments_dispute_check/)
    await expect(sql(
      `UPDATE payments SET "verificationStatus" = 'DISPUTED', "disputeReason" = 'ab', "disputedAt" = now(), "disputedByUid" = 'x' WHERE id = '${id}'`,
    )).rejects.toThrow(/payments_dispute_check/)
  })

  it('the report adds up: verified + not yet verified + cash + disputed = recorded, and lists the open disputes', async () => {
    const report = await verification.verificationReport({ from: today, to: today })
    const f = report.totals
    const sum = [f.verified, f.notVerified, f.cash, f.disputed].reduce((a, b) => a + Number(b), 0)
    expect(sum.toFixed(2)).toBe(Number(f.recorded).toFixed(2))
    expect(f.disputedCount).toBeGreaterThanOrEqual(2)
    expect(report.disputed.every((d) => (d.disputeReason ?? '').length >= 3)).toBe(true)
    // The reversed payment above is not money any more and is left out.
    const reversedCount = await db.prisma.payment.count({ where: { status: 'REVERSED' } })
    const allRecorded = await db.prisma.payment.count({ where: { status: 'RECORDED' } })
    expect(f.recordedCount).toBe(allRecorded)
    expect(reversedCount).toBeGreaterThanOrEqual(1)
  })
})
