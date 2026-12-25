// @vitest-environment node
/**
 * supplierInvoiceService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-06 / P4-07 (A1-F7, A2-MC-08; X-46; C-03; UQ-23; INV-22; OQ-07, OQ-14, OQ-15).
 *
 * Prisma, storage and the encryption are mocked. These prove the three-way match, that a duplicate invoice is refused, that
 * approving an invoice creates the expense with its traceability columns, that a variance needs a reason, that fixed-asset and
 * inventory orders are refused, and that supplier payment details never leave the service unmasked. The unique index UQ-23 and the
 * guards on invoices are exercised on a real Postgres in `supplierInvoices.itest.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), groupBy: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    supplier: model(), supplierInvoice: model(), supplierInvoiceLine: model(), purchaseOrder: model(), purchaseOrderLine: model(),
    goodsReceipt: model(), goodsReceiptLine: model(), financialEvidence: model(), expense: model(), staffProfile: model(),
    supplierPaymentDetail: model(),
  }
  prisma.$transaction = vi.fn()
  return { prisma, audit: vi.fn(), tolerances: { qty: 0, price: 0 }, uploadFile: vi.fn(), assertUploadAllowed: vi.fn() }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/lib/storage', () => ({
  FILE_PREFIX: { FINANCE_EVIDENCE: 'finance_evidence' }, assertUploadAllowed: h.assertUploadAllowed, uploadFile: h.uploadFile,
}))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit, log: vi.fn(), logAfterCommit: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (key: string) => (key === 'procurement.match.qtyTolerancePercent' ? h.tolerances.qty : h.tolerances.price)),
}))
vi.mock('@/server/lib/fieldCrypto', () => ({
  accountNumberProblem: (_k: string, raw: string) => (raw.replace(/\D/g, '').length < 5 ? 'too short' : null),
  encryptField: (text: string) => `enc:${text}`,
  fingerprintAccountNumber: (_k: string, p: string, raw: string) => `fp:${p}:${raw}`,
  last4: (_k: string, raw: string) => raw.replace(/\W/g, '').slice(-4),
  maskAccountNumber: (l4: string) => `••••${l4}`,
  normaliseAccountNumber: (_k: string, raw: string) => raw.replace(/\s/g, ''),
}))

import {
  addPaymentDetail, approvePaymentDetail, approveSupplierInvoice, computeMatch, disputeSupplierInvoice, listPaymentDetails,
  matchSupplierInvoice, normalizeInvoiceNumber, recordSupplierInvoice, voidSupplierInvoice,
} from '../supplierInvoiceService'

const dec = (v: string | number) => new Decimal(v)
const claimed = { count: 1 }
const lost = { count: 0 }

beforeEach(() => {
  vi.resetAllMocks()
  h.tolerances = { qty: 0, price: 0 }
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
  h.prisma.staffProfile.findUnique.mockResolvedValue(null)
})

// ─────────────────────────────────────────────────────────────────────────────
describe('the three-way match (pure)', () => {
  const lines = (over: Partial<{ quantity: number; unitPrice: number; purchaseOrderLineId: string | null }> = {}) => [
    { id: 'il1', purchaseOrderLineId: 'pl1', description: 'Chalk', quantity: 10, unitPrice: 100, ...over },
  ]
  const order = [{ id: 'pl1', unitPrice: 100 }]
  const tol = { qtyPercent: 0, pricePercent: 0 }

  it('matches when the quantity was received and accepted and the price is the order\'s', () => {
    const r = computeMatch(lines(), order, new Map([['pl1', 10]]), new Map(), tol)
    expect(r.matched).toBe(true)
    expect(r.lines[0]).toMatchObject({ status: 'OK', availableQuantity: 10, quantityVariancePercent: 0, priceVariancePercent: 0 })
  })

  it('invoicing less than was received is fine; invoicing more is a quantity variance', () => {
    expect(computeMatch(lines({ quantity: 6 }), order, new Map([['pl1', 10]]), new Map(), tol).matched).toBe(true)
    const over = computeMatch(lines({ quantity: 12 }), order, new Map([['pl1', 10]]), new Map(), tol)
    expect(over.matched).toBe(false)
    expect(over.lines[0]).toMatchObject({ status: 'QUANTITY', quantityVariancePercent: 20 })
  })

  it('what other live invoices already billed is not available again', () => {
    const r = computeMatch(lines({ quantity: 5 }), order, new Map([['pl1', 10]]), new Map([['pl1', 8]]), tol)
    expect(r.lines[0]).toMatchObject({ availableQuantity: 2, status: 'QUANTITY', quantityVariancePercent: 150 })
  })

  it('a price above or below the order\'s is a price variance', () => {
    const high = computeMatch(lines({ unitPrice: 110 }), order, new Map([['pl1', 10]]), new Map(), tol)
    expect(high.lines[0]).toMatchObject({ status: 'PRICE', priceVariancePercent: 10 })
    expect(computeMatch(lines({ unitPrice: 90 }), order, new Map([['pl1', 10]]), new Map(), tol).lines[0]!.status).toBe('PRICE')
  })

  it('both at once', () => {
    expect(computeMatch(lines({ quantity: 20, unitPrice: 120 }), order, new Map([['pl1', 10]]), new Map(), tol).lines[0]!.status).toBe('QUANTITY_AND_PRICE')
  })

  it('tolerances let small differences through', () => {
    const r = computeMatch(lines({ quantity: 10.4, unitPrice: 102 }), order, new Map([['pl1', 10]]), new Map(), { qtyPercent: 5, pricePercent: 2 })
    expect(r.matched).toBe(true)
  })

  it('a line with no order line, nothing received, or no lines at all cannot match', () => {
    expect(computeMatch(lines({ purchaseOrderLineId: null }), order, new Map(), new Map(), tol).lines[0]!.status).toBe('NO_ORDER_LINE')
    expect(computeMatch(lines(), order, new Map(), new Map(), tol).lines[0]).toMatchObject({ status: 'QUANTITY', quantityVariancePercent: 100 })
    expect(computeMatch([], order, new Map(), new Map(), tol).matched).toBe(false)
  })
})

describe('invoice numbers', () => {
  it('are compared without case, spaces or punctuation (UQ-23)', () => {
    expect(normalizeInvoiceNumber(' inv-001/A ')).toBe('INV001A')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('recording an invoice', () => {
  const input = (over: Record<string, unknown> = {}) => ({
    supplierId: 's1', invoiceNumber: 'INV-001', invoiceDate: '2026-12-01', purchaseOrderId: 'po1', tax: 5,
    lines: [{ purchaseOrderLineId: 'pl1', description: 'Chalk', quantity: 3, unitPrice: 10.1 }], ...over,
  }) as never
  beforeEach(() => {
    h.prisma.supplier.findUnique.mockResolvedValue({ id: 's1', isActive: true })
    h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', supplierId: 's1', status: 'SENT', lines: [{ id: 'pl1' }] })
    h.prisma.supplierInvoice.findFirst.mockResolvedValue(null)
    h.prisma.supplierInvoice.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data }))
  })

  it('stores the totals as billed, worked out in decimal', async () => {
    const created = await recordSupplierInvoice(input(), undefined, 'clerk', 'finance')
    const data = h.prisma.supplierInvoice.create.mock.calls[0]![0].data
    expect(data).toMatchObject({
      invoiceNumber: 'INV-001', invoiceNumberNormalized: 'INV001', recordedByUid: 'clerk', purchaseOrderId: 'po1', evidenceId: null,
    })
    expect(data.subtotal.toFixed(2)).toBe('30.30')
    expect(data.total.toFixed(2)).toBe('35.30')
    expect(data.lines.create[0]).toMatchObject({ lineTotal: 30.3, purchaseOrderLineId: 'pl1' })
    expect(created).toBeDefined()
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.supplier_invoice_recorded' })
  })

  it('a second live invoice with the same number from the same supplier is refused (UQ-23)', async () => {
    h.prisma.supplierInvoice.findFirst.mockResolvedValue({ id: 'other' })
    await expect(recordSupplierInvoice(input({ invoiceNumber: 'inv 001' }), undefined, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE', status: 409 })
    expect(h.prisma.supplierInvoice.findFirst.mock.calls[0]![0].where).toEqual({
      supplierId: 's1', invoiceNumberNormalized: 'INV001', status: { not: 'VOID' },
    })
  })

  it('the database\'s own refusal is also DUPLICATE', async () => {
    h.prisma.supplierInvoice.create.mockRejectedValue(new Error('Unique constraint failed on "supplier_invoices_number_key"'))
    await expect(recordSupplierInvoice(input(), undefined, 'clerk', 'finance')).rejects.toMatchObject({ code: 'DUPLICATE' })
  })

  it.each([
    ['an order of another supplier', () => h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', supplierId: 'other', status: 'SENT', lines: [{ id: 'pl1' }] })],
    ['an order not yet approved', () => h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', supplierId: 's1', status: 'DRAFT', lines: [{ id: 'pl1' }] })],
    ['a cancelled order', () => h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', supplierId: 's1', status: 'CANCELLED', lines: [{ id: 'pl1' }] })],
    ['an inactive supplier', () => h.prisma.supplier.findUnique.mockResolvedValue({ id: 's1', isActive: false })],
  ])('refuses %s', async (_name, arrange) => {
    arrange()
    await expect(recordSupplierInvoice(input(), undefined, 'clerk', 'finance')).rejects.toBeDefined()
    expect(h.prisma.supplierInvoice.create).not.toHaveBeenCalled()
  })

  it('a line that is not on the order, a goods receipt of another order, no lines, or a zero quantity are refused', async () => {
    await expect(recordSupplierInvoice(input({ lines: [{ purchaseOrderLineId: 'zzz', description: 'X', quantity: 1, unitPrice: 1 }] }), undefined, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    h.prisma.goodsReceipt.findUnique.mockResolvedValue({ purchaseOrderId: 'other' })
    await expect(recordSupplierInvoice(input({ goodsReceiptId: 'g1' }), undefined, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(recordSupplierInvoice(input({ lines: [] }), undefined, 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(recordSupplierInvoice(input({ lines: [{ description: 'X', quantity: 0, unitPrice: 1 }] }), undefined, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('the invoice file is stored as evidence of the invoice', async () => {
    h.uploadFile.mockResolvedValue({ fileId: 'finance/evidence/inv.pdf' })
    h.prisma.financialEvidence.create.mockResolvedValue({ id: 'ev1' })
    await recordSupplierInvoice(input(), { buffer: Buffer.from('pdf'), originalname: 'inv.pdf', mimetype: 'application/pdf' }, 'clerk', 'finance')
    expect(h.prisma.financialEvidence.create.mock.calls[0]![0].data).toMatchObject({ ownerType: 'SUPPLIER_INVOICE', kind: 'SUPPLIER_INVOICE', fileKey: 'finance/evidence/inv.pdf' })
    expect(h.prisma.supplierInvoice.create.mock.calls[0]![0].data.evidenceId).toBe('ev1')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('matching an invoice', () => {
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: 'i1', status: 'RECEIVED', version: 0, purchaseOrderId: 'po1', goodsReceiptId: null,
    lines: [{ id: 'il1', purchaseOrderLineId: 'pl1', description: 'Chalk', quantity: dec('10'), unitPrice: dec('100') }], ...over,
  })
  beforeEach(() => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice())
    h.prisma.supplierInvoice.findUniqueOrThrow.mockResolvedValue({ id: 'i1', status: 'MATCHED' })
    h.prisma.supplierInvoice.updateMany.mockResolvedValue(claimed)
    h.prisma.purchaseOrderLine.findMany.mockResolvedValue([{ id: 'pl1', unitPrice: dec('100') }])
    h.prisma.goodsReceiptLine.groupBy.mockResolvedValue([{ purchaseOrderLineId: 'pl1', _sum: { quantityAccepted: dec('10') } }])
    h.prisma.supplierInvoiceLine.groupBy.mockResolvedValue([])
  })

  it('MATCHED when everything is within tolerance; the result is kept on the invoice', async () => {
    await matchSupplierInvoice('i1', 'clerk', 'finance')
    const claim = h.prisma.supplierInvoice.updateMany.mock.calls[0]![0]
    expect(claim.where).toEqual({ id: 'i1', status: 'RECEIVED', version: 0 })
    expect(claim.data).toMatchObject({ status: 'MATCHED', disputeReason: null })
    expect(claim.data.matchResult).toMatchObject({ matched: true })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.supplier_invoice_matched', after: { status: 'MATCHED' } })
  })

  it('DISPUTED when the invoice bills more than was received', async () => {
    h.prisma.goodsReceiptLine.groupBy.mockResolvedValue([{ purchaseOrderLineId: 'pl1', _sum: { quantityAccepted: dec('6') } }])
    await matchSupplierInvoice('i1', 'clerk', 'finance')
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0].data).toMatchObject({ status: 'DISPUTED' })
  })

  it('counts only goods receipts that were received, and other live invoices as already billed', async () => {
    await matchSupplierInvoice('i1', 'clerk', 'finance')
    expect(h.prisma.goodsReceiptLine.groupBy.mock.calls[0]![0].where.goodsReceipt).toEqual({ status: { in: ['RECEIVED', 'PARTIAL', 'COMPLETED'] } })
    expect(h.prisma.supplierInvoiceLine.groupBy.mock.calls[0]![0].where.invoice).toEqual({ id: { not: 'i1' }, status: { in: ['MATCHED', 'APPROVED', 'PAID'] } })
  })

  it('uses the configured tolerances', async () => {
    h.tolerances = { qty: 50, price: 0 }
    h.prisma.goodsReceiptLine.groupBy.mockResolvedValue([{ purchaseOrderLineId: 'pl1', _sum: { quantityAccepted: dec('8') } }])
    await matchSupplierInvoice('i1', 'clerk', 'finance')
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0].data).toMatchObject({ status: 'MATCHED' })
  })

  it('an approved, paid or void invoice cannot be matched; a lost claim is a conflict', async () => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice({ status: 'APPROVED' }))
    await expect(matchSupplierInvoice('i1', 'clerk', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice())
    h.prisma.supplierInvoice.updateMany.mockResolvedValue(lost)
    await expect(matchSupplierInvoice('i1', 'clerk', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('an invoice with no purchase order cannot be matched', async () => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice({ purchaseOrderId: null }))
    await expect(matchSupplierInvoice('i1', 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('disputing and voiding', () => {
  beforeEach(() => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue({ id: 'i1', status: 'MATCHED', version: 2, lines: [] })
    h.prisma.supplierInvoice.updateMany.mockResolvedValue(claimed)
    h.prisma.supplierInvoice.findUniqueOrThrow.mockResolvedValue({ id: 'i1' })
  })

  it('a dispute needs a reason and records it', async () => {
    await expect(disputeSupplierInvoice('i1', ' ', 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await disputeSupplierInvoice('i1', ' Wrong price ', 'clerk', 'finance')
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0].data).toMatchObject({ status: 'DISPUTED', disputeReason: 'Wrong price' })
  })

  it('voiding is for invoices not yet approved, with a reason', async () => {
    await expect(voidSupplierInvoice('i1', '', 'clerk', 'finance')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await voidSupplierInvoice('i1', 'Entered twice', 'clerk', 'finance')
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0].data).toMatchObject({ status: 'VOID' })
    h.prisma.supplierInvoice.findUnique.mockResolvedValue({ id: 'i1', status: 'APPROVED', version: 3, lines: [] })
    await expect(voidSupplierInvoice('i1', 'x', 'clerk', 'finance')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('approving an invoice creates the expense (C-03)', () => {
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: 'i1', status: 'MATCHED', version: 3, recordedByUid: 'clerk', supplierId: 's1', purchaseOrderId: 'po1', goodsReceiptId: 'g1',
    invoiceNumber: 'INV-001', invoiceDate: new Date('2026-11-20T00:00:00Z'), total: dec('1050'), evidenceId: 'ev1', lines: [], ...over,
  })
  beforeEach(() => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice())
    h.prisma.supplierInvoice.updateMany.mockResolvedValue(claimed)
    h.prisma.supplierInvoice.findUniqueOrThrow.mockResolvedValue({ id: 'i1', status: 'APPROVED' })
    h.prisma.purchaseOrder.findUniqueOrThrow.mockResolvedValue({
      id: 'po1', lines: [{ classification: 'CONSUMABLE' }], purchaseRequisition: { budgetId: 'b1', purpose: 'Chalk' },
    })
    h.prisma.supplier.findUniqueOrThrow.mockResolvedValue({ name: 'Zomba Stationers' })
    h.prisma.financialEvidence.findUnique.mockResolvedValue({ fileKey: 'finance/evidence/inv.pdf' })
    h.prisma.expense.create.mockResolvedValue({ id: 'e1' })
  })

  it('creates a PENDING expense carrying the invoice, order and goods receipt, with the invoice file as its receipt', async () => {
    const out = await approveSupplierInvoice('i1', undefined, 'boss', 'high_rank')
    expect(out.expenseId).toBe('e1')
    const data = h.prisma.expense.create.mock.calls[0]![0].data
    expect(data).toMatchObject({
      category: 'PROCUREMENT', amount: dec('1050'), supplierId: 's1', purchaseOrderId: 'po1', goodsReceiptId: 'g1',
      supplierInvoiceNumber: 'INV-001', supplierInvoiceId: 'i1', budgetId: 'b1', recordedByUid: 'clerk',
      receiptKey: 'finance/evidence/inv.pdf', incurredAt: new Date('2026-11-20T00:00:00Z'),
    })
    expect(data.description).toContain('Zomba Stationers')
    expect(data).not.toHaveProperty('status') // it starts PENDING and follows the usual expense approval
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'i1', status: 'MATCHED', version: 3 }, data: { status: 'APPROVED', approvedByUid: 'boss' },
    })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ action: 'finance.supplier_invoice_approved', after: { expenseId: 'e1', total: 1050 } })
  })

  it('the person who recorded the invoice cannot approve it (SoD-01)', async () => {
    await expect(approveSupplierInvoice('i1', undefined, 'clerk', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION', status: 403 })
    expect(h.prisma.expense.create).not.toHaveBeenCalled()
    expect(h.prisma.supplierInvoice.updateMany).not.toHaveBeenCalled()
  })

  it('a DISPUTED invoice needs the reason for accepting it (INV-22), and keeps that reason', async () => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice({ status: 'DISPUTED' }))
    await expect(approveSupplierInvoice('i1', undefined, 'boss', 'high_rank')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(approveSupplierInvoice('i1', '  ', 'boss', 'high_rank')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(h.prisma.expense.create).not.toHaveBeenCalled()
    await approveSupplierInvoice('i1', 'Supplier agreed a credit note', 'boss', 'high_rank')
    expect(h.prisma.supplierInvoice.updateMany.mock.calls[0]![0].data).toMatchObject({ acceptedVarianceReason: 'Supplier agreed a credit note' })
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ reason: 'Supplier agreed a credit note' })
  })

  it.each(['FIXED_ASSET', 'INVENTORY'])('an order with a %s line is approved like any other: the split happens when the expense is approved (P8-05/06)', async (classification) => {
    h.prisma.purchaseOrder.findUniqueOrThrow.mockResolvedValue({ id: 'po1', lines: [{ classification: 'CONSUMABLE' }, { classification }], purchaseRequisition: { budgetId: 'b1' } })
    await expect(approveSupplierInvoice('i1', undefined, 'boss', 'high_rank')).resolves.toMatchObject({ expenseId: 'e1' })
    expect(h.prisma.expense.create).toHaveBeenCalledTimes(1)
  })

  it('only a MATCHED or DISPUTED invoice, and a lost claim creates nothing', async () => {
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice({ status: 'RECEIVED' }))
    await expect(approveSupplierInvoice('i1', undefined, 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    h.prisma.supplierInvoice.findUnique.mockResolvedValue(invoice())
    h.prisma.supplierInvoice.updateMany.mockResolvedValue(lost)
    await expect(approveSupplierInvoice('i1', undefined, 'boss', 'high_rank')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
    expect(h.prisma.expense.create).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('supplier payment details (X-46)', () => {
  const detail = (over: Record<string, unknown> = {}) => ({
    id: 'd1', supplierId: 's1', method: 'BANK_TRANSFER', providerName: 'NBM', accountName: 'Zomba Stationers', accountNumberEnc: 'enc:1234567890',
    last4: '7890', fingerprint: 'fp', status: 'PENDING_APPROVAL', createdByUid: 'clerk', approvedByUid: null, approvedAt: null, createdAt: new Date(), ...over,
  })
  beforeEach(() => {
    h.prisma.supplier.findUnique.mockResolvedValue({ id: 's1' })
    h.prisma.supplierPaymentDetail.findFirst.mockResolvedValue(null)
    h.prisma.supplierPaymentDetail.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => detail(data))
  })

  it('stores the number encrypted with its last four digits, and returns it masked, never in full', async () => {
    const view = await addPaymentDetail('s1', { method: 'BANK_TRANSFER', providerName: 'NBM', accountName: 'Zomba Stationers', accountNumber: '1234567890' }, 'clerk', 'finance')
    const data = h.prisma.supplierPaymentDetail.create.mock.calls[0]![0].data
    expect(data).toMatchObject({ accountNumberEnc: 'enc:1234567890', last4: '7890', createdByUid: 'clerk' })
    expect(view.accountNumberMasked).toBe('••••7890')
    expect(JSON.stringify(view)).not.toContain('1234567890')
    expect(view).not.toHaveProperty('accountNumberEnc')
    expect(JSON.stringify(h.audit.mock.calls[0]![1])).not.toContain('1234567890')
  })

  it('refuses a number registered already for that supplier, a short number, and cash or cards', async () => {
    h.prisma.supplierPaymentDetail.findFirst.mockResolvedValue({ id: 'x' })
    await expect(addPaymentDetail('s1', { method: 'BANK_TRANSFER', providerName: 'NBM', accountName: 'A', accountNumber: '1234567890' }, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'DUPLICATE' })
    await expect(addPaymentDetail('s1', { method: 'BANK_TRANSFER', providerName: 'NBM', accountName: 'A', accountNumber: '12' }, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(addPaymentDetail('s1', { method: 'CASH', providerName: 'NBM', accountName: 'A', accountNumber: '1234567890' }, 'clerk', 'finance'))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('another person approves it; the person who added it cannot (SoD-01)', async () => {
    h.prisma.supplierPaymentDetail.findUnique.mockResolvedValue(detail())
    h.prisma.supplierPaymentDetail.findUniqueOrThrow.mockResolvedValue(detail({ status: 'ACTIVE', approvedByUid: 'boss' }))
    h.prisma.supplierPaymentDetail.updateMany.mockResolvedValue(claimed)
    await expect(approvePaymentDetail('d1', 'clerk', 'high_rank')).rejects.toMatchObject({ code: 'SEGREGATION_VIOLATION' })
    const view = await approvePaymentDetail('d1', 'boss', 'high_rank')
    expect(view.status).toBe('ACTIVE')
    expect(h.prisma.supplierPaymentDetail.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: 'd1', status: 'PENDING_APPROVAL' }, data: { status: 'ACTIVE', approvedByUid: 'boss' } })
  })

  it('listing shows masked numbers only', async () => {
    h.prisma.supplierPaymentDetail.findMany.mockResolvedValue([detail()])
    const rows = await listPaymentDetails('s1')
    expect(rows[0]).toMatchObject({ accountNumberMasked: '••••7890' })
    expect(JSON.stringify(rows)).not.toContain('enc:')
  })
})
