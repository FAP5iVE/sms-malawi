/**
 * supplierInvoices.itest.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-06 (UQ-23; X-46).
 *
 * On a REAL Postgres: one live invoice per supplier and number (a void invoice frees its number), the approver who is not the recorder,
 * an invoice that is never deleted or changed once approved, lines that cannot change after matching, one expense per invoice, and
 * supplier payment details (one live row per account number, the approver who is not the creator).
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 *        Skips when TEST_DATABASE_URL is unset. WRITTEN, NOT RUN in the session that wrote it (no database there).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

describe.skipIf(!integrationEnabled())('supplier invoices (P4-06)', () => {
  let db: TestDb
  let n = 0
  const next = () => (n += 1)
  let supplierId = ''

  beforeAll(async () => {
    db = await createTestDb()
    const supplier = await db.prisma.supplier.create({ data: { supplierCode: `SUP-ITEST-${Date.now()}`, name: 'ITEST Stationers' } })
    supplierId = supplier.id
  }, 240_000)

  afterAll(async () => {
    await db?.teardown()
  })

  const invoice = (over: Record<string, unknown> = {}) =>
    db.prisma.supplierInvoice.create({
      data: {
        supplierId, invoiceNumber: 'INV-1', invoiceNumberNormalized: `INV${next()}`, invoiceDate: new Date('2026-11-20'),
        subtotal: 1000, tax: 50, total: 1050, recordedByUid: 'clerk', ...over,
      } as never,
    })

  it('UQ-23: one live invoice per supplier and number; a void invoice frees the number', async () => {
    const number = `SAME${next()}`
    const first = await invoice({ invoiceNumberNormalized: number })
    await expect(invoice({ invoiceNumberNormalized: number })).rejects.toThrow(/supplier_invoices_number_key|Unique constraint/)
    await db.prisma.supplierInvoice.update({ where: { id: first.id }, data: { status: 'VOID' } })
    await expect(invoice({ invoiceNumberNormalized: number })).resolves.toBeDefined()
  })

  it('the total must be the subtotal plus the tax; the approver cannot be the recorder', async () => {
    await expect(invoice({ total: 1000 })).rejects.toThrow(/supplier_invoices_amounts/)
    const i = await invoice()
    await expect(db.prisma.supplierInvoice.update({ where: { id: i.id }, data: { approvedByUid: 'clerk' } })).rejects.toThrow(/approver_not_recorder/)
    await expect(db.prisma.supplierInvoice.update({ where: { id: i.id }, data: { status: 'APPROVED' } })).rejects.toThrow(/approved_has_approver/)
  })

  it('an approved invoice cannot be changed or deleted; a received one cannot be deleted either', async () => {
    const i = await invoice()
    await expect(db.prisma.supplierInvoice.delete({ where: { id: i.id } })).rejects.toThrow(/never deleted/)
    await db.prisma.supplierInvoice.update({ where: { id: i.id }, data: { status: 'APPROVED', approvedByUid: 'boss' } })
    await expect(db.prisma.supplierInvoice.update({ where: { id: i.id }, data: { total: 2000, subtotal: 1950 } })).rejects.toThrow(/cannot be changed/)
  })

  it('lines can change only while the invoice is RECEIVED', async () => {
    const i = await invoice()
    const line = await db.prisma.supplierInvoiceLine.create({ data: { supplierInvoiceId: i.id, description: 'Chalk', quantity: 1, unitPrice: 100, lineTotal: 100 } })
    await expect(db.prisma.supplierInvoiceLine.update({ where: { id: line.id }, data: { quantity: 2 } })).resolves.toBeDefined()
    await db.prisma.supplierInvoice.update({ where: { id: i.id }, data: { status: 'MATCHED' } })
    await expect(db.prisma.supplierInvoiceLine.update({ where: { id: line.id }, data: { quantity: 3 } })).rejects.toThrow(/cannot change once/)
    await expect(db.prisma.supplierInvoiceLine.delete({ where: { id: line.id } })).rejects.toThrow(/cannot change once/)
  })

  it('one expense per invoice', async () => {
    const i = await invoice()
    const expense = () => db.prisma.expense.create({
      data: { category: 'PROCUREMENT', description: 'Chalk', amount: 1050, academicYear: `ITEST-${next()}`, term: 1, recordedByUid: 'clerk', incurredAt: new Date('2026-11-20'), supplierInvoiceId: i.id },
    })
    await expense()
    await expect(expense()).rejects.toThrow()
  })

  it('X-46: one live payment detail per supplier and account number; the approver is not the creator', async () => {
    const detail = (over: Record<string, unknown> = {}) => db.prisma.supplierPaymentDetail.create({
      data: { supplierId, method: 'BANK_TRANSFER', providerName: 'NBM', accountName: 'ITEST', accountNumberEnc: 'enc', last4: '1234', fingerprint: 'fp-same', createdByUid: 'clerk', ...over } as never,
    })
    const first = await detail()
    await expect(detail()).rejects.toThrow()
    await expect(db.prisma.supplierPaymentDetail.update({ where: { id: first.id }, data: { status: 'ACTIVE', approvedByUid: 'clerk' } })).rejects.toThrow(/approver_not_creator/)
    await expect(db.prisma.supplierPaymentDetail.update({ where: { id: first.id }, data: { status: 'ACTIVE' } })).rejects.toThrow(/active_has_approver/)
    await db.prisma.supplierPaymentDetail.update({ where: { id: first.id }, data: { status: 'RETIRED', retiredByUid: 'boss', retiredAt: new Date() } })
    await expect(detail()).resolves.toBeDefined()
  })
})
