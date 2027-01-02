/*
 * apps/web/src/server/services/supplierInvoiceService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-06 and P4-07 (A1-F7, A2-MC-08; X-46; C-03; UQ-23; INV-22; SM-07; OQ-07, OQ-14, OQ-15).
 * [PURPOSE]: A supplier's invoice, checked against what was ordered and what was received, and turned into an expense.
 *
 *   recordSupplierInvoice   the number (a second live invoice with the same number from the same supplier is refused, UQ-23), the
 *                           order, the goods receipt, the billed lines and tax. Totals are stored as billed: VAT and withholding tax
 *                           are not modelled (OQ-07).
 *   matchSupplierInvoice    the three-way match: for each billed line, the quantity against what was received and accepted and
 *                           not yet invoiced, and the unit price against the order, each within a tolerance (settings
 *                           `procurement.match.qtyTolerancePercent` and `.priceTolerancePercent`). All inside: MATCHED. Anything
 *                           outside, or a line with no order line: DISPUTED.
 *   disputeSupplierInvoice  Finance flags an invoice, with a reason.
 *   approveSupplierInvoice  High Rank, never the person who recorded it (SoD-01). A MATCHED invoice may be approved as it is; a
 *                           DISPUTED one only with an explicit reason that accepts the variance (INV-22). Approval creates the
 *                           expense (the traceability columns that had no writer, C-03), PENDING, which then follows the usual
 *                           expense approval (budget line, evidence, payment voucher). Orders for fixed assets or inventory are
 *                           refused: their costing policy is not decided yet (OQ-14, OQ-15) and nothing is posted for them.
 *   voidSupplierInvoice     before approval only; frees the number.
 *   supplier payment details  where a supplier is paid (X-46): the number is encrypted, a new detail waits for another person to
 *                           approve it, and a screen only ever sees the last four digits.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { Prisma, SupplierInvoice, SupplierPaymentDetail } from '@prisma/client'
import { lookupNames } from '@/server/services/approvals/helpers'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, uploadFile } from '@/lib/storage'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import {
  accountNumberProblem, encryptField, fingerprintAccountNumber, last4 as lastFour, maskAccountNumber,
  normaliseAccountNumber, type AccountNumberKind,
} from '@/server/lib/fieldCrypto'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as auditService from '@/server/services/auditService'
import { get as getSetting } from '@/server/services/settingsService'
import { add, gt, mul, round2, sub, toNumber, ZERO } from '@/lib/money'
import { SETTING_KEYS } from '@shared/types/settings'
import { getAcademicYearForDate, getCurrentTerm } from '@shared/constants/malawi/academic'

type Tx = Prisma.TransactionClient

export const INVOICE_EVIDENCE_OWNER = 'SUPPLIER_INVOICE'
export const SUPPLIER_ACCOUNT_CONTEXT = 'supplier_payment_detail.number'

/** An invoice number compared without case, spaces or punctuation, so "INV-001" and "inv 001" are one invoice (UQ-23). */
export function normalizeInvoiceNumber(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

// ─────────────────────────────────────────────────────────────────────────────
// THE MATCH (pure)
// ─────────────────────────────────────────────────────────────────────────────

export interface MatchInvoiceLine { id: string; purchaseOrderLineId: string | null; description: string; quantity: number; unitPrice: number }
export interface MatchOrderLine { id: string; unitPrice: number }
export interface MatchTolerances { qtyPercent: number; pricePercent: number }

export type MatchLineStatus = 'OK' | 'QUANTITY' | 'PRICE' | 'QUANTITY_AND_PRICE' | 'NO_ORDER_LINE'

export interface MatchLineResult {
  lineId: string
  purchaseOrderLineId: string | null
  description: string
  invoicedQuantity: number
  acceptedQuantity: number
  alreadyInvoicedQuantity: number
  availableQuantity: number
  quantityVariancePercent: number
  agreedPrice: number | null
  invoicedPrice: number
  priceVariancePercent: number
  status: MatchLineStatus
}

export interface MatchResult {
  matched: boolean
  tolerances: MatchTolerances
  lines: MatchLineResult[]
}

const pct = (variance: number, base: number): number => (base === 0 ? (variance === 0 ? 0 : 100) : Math.round((variance / base) * 10_000) / 100)

/**
 * The three-way match. `accepted` is the quantity received and accepted per order line over all goods receipts of the order;
 * `alreadyInvoiced` the quantity per order line on other live invoices. A line is within tolerance when the invoiced quantity is
 * at most (accepted - already invoiced) plus the quantity tolerance, and the unit price is within the price tolerance of the order's.
 * Only an excess is a variance: invoicing less than was received is fine (the rest is invoiced later).
 */
export function computeMatch(
  invoiceLines: readonly MatchInvoiceLine[],
  orderLines: readonly MatchOrderLine[],
  accepted: ReadonlyMap<string, number>,
  alreadyInvoiced: ReadonlyMap<string, number>,
  tolerances: MatchTolerances,
): MatchResult {
  const order = new Map(orderLines.map((l) => [l.id, l]))
  const lines = invoiceLines.map((l): MatchLineResult => {
    const orderLine = l.purchaseOrderLineId ? order.get(l.purchaseOrderLineId) : undefined
    if (!l.purchaseOrderLineId || !orderLine) {
      return {
        lineId: l.id, purchaseOrderLineId: l.purchaseOrderLineId, description: l.description, invoicedQuantity: l.quantity,
        acceptedQuantity: 0, alreadyInvoicedQuantity: 0, availableQuantity: 0, quantityVariancePercent: 100,
        agreedPrice: null, invoicedPrice: l.unitPrice, priceVariancePercent: 100, status: 'NO_ORDER_LINE',
      }
    }
    const acceptedQty = accepted.get(orderLine.id) ?? 0
    const before = alreadyInvoiced.get(orderLine.id) ?? 0
    const available = Math.max(0, Math.round((acceptedQty - before) * 100) / 100)
    const excess = Math.max(0, Math.round((l.quantity - available) * 100) / 100)
    const qtyVariance = pct(excess, available)
    const priceVariance = pct(Math.abs(l.unitPrice - orderLine.unitPrice), orderLine.unitPrice)
    const badQty = qtyVariance > tolerances.qtyPercent
    const badPrice = priceVariance > tolerances.pricePercent
    return {
      lineId: l.id, purchaseOrderLineId: orderLine.id, description: l.description, invoicedQuantity: l.quantity,
      acceptedQuantity: acceptedQty, alreadyInvoicedQuantity: before, availableQuantity: available,
      quantityVariancePercent: qtyVariance, agreedPrice: orderLine.unitPrice, invoicedPrice: l.unitPrice,
      priceVariancePercent: priceVariance,
      status: badQty && badPrice ? 'QUANTITY_AND_PRICE' : badQty ? 'QUANTITY' : badPrice ? 'PRICE' : 'OK',
    }
  })
  return { matched: lines.length > 0 && lines.every((l) => l.status === 'OK'), tolerances, lines }
}

// ─────────────────────────────────────────────────────────────────────────────
// RECORD
// ─────────────────────────────────────────────────────────────────────────────

export interface RecordSupplierInvoiceInput {
  supplierId: string
  invoiceNumber: string
  invoiceDate: string
  dueDate?: string | undefined
  purchaseOrderId: string
  goodsReceiptId?: string | undefined
  /** The tax the supplier billed, as one amount (VAT is not modelled further: OQ-07). */
  tax?: number | undefined
  lines: ReadonlyArray<{ purchaseOrderLineId?: string | undefined; description: string; quantity: number; unitPrice: number }>
}

export interface InvoiceUpload { buffer: Buffer; originalname: string; mimetype: string }

function isNumberViolation(err: unknown): boolean {
  return String((err as { message?: unknown } | null)?.message ?? '').includes('supplier_invoices_number_key')
}

const duplicateInvoice = (number: string) =>
  new FinancialError('DUPLICATE', 409, `This supplier already has an invoice numbered ${number}.`, { invoiceNumber: number })

export async function recordSupplierInvoice(
  input: RecordSupplierInvoiceInput, file: InvoiceUpload | undefined, actorUid: string, actorRole: string,
): Promise<SupplierInvoice> {
  const invoiceDate = new Date(input.invoiceDate)
  if (Number.isNaN(invoiceDate.getTime())) throw new FinancialError('VALIDATION_ERROR', 400, 'Enter the invoice date.')
  const dueDate = input.dueDate ? new Date(input.dueDate) : null
  if (dueDate && Number.isNaN(dueDate.getTime())) throw new FinancialError('VALIDATION_ERROR', 400, 'Enter a valid due date.')
  const normalized = normalizeInvoiceNumber(input.invoiceNumber)
  if (!normalized) throw new FinancialError('VALIDATION_ERROR', 400, 'Enter the invoice number.')
  if (input.lines.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'An invoice needs at least one line.')

  let subtotal = ZERO
  const lineTotals: number[] = []
  for (const l of input.lines) {
    if (!(l.quantity > 0) || !(l.unitPrice >= 0)) {
      throw new FinancialError('VALIDATION_ERROR', 400, `Line "${l.description}": the quantity must be more than zero and the price cannot be negative.`)
    }
    const total = round2(mul(l.quantity, l.unitPrice))
    subtotal = add(subtotal, total)
    lineTotals.push(toNumber(total))
  }
  const tax = round2(input.tax ?? 0)
  if (tax.isNegative()) throw new FinancialError('VALIDATION_ERROR', 400, 'The tax cannot be negative.')

  let stored: { fileId: string } | null = null
  let sha256 = ''
  if (file) {
    assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
    stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
    sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')
  }
  const invoiceId = crypto.randomUUID()

  try {
    return await prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, isActive: true } })
      if (!supplier) throw new FinancialError('VALIDATION_ERROR', 400, 'That supplier does not exist.')
      if (!supplier.isActive) throw new FinancialError('STATE_CONFLICT', 409, 'That supplier is inactive.')
      const order = await tx.purchaseOrder.findUnique({
        where: { id: input.purchaseOrderId }, include: { lines: { select: { id: true } } },
      })
      if (!order) throw new FinancialError('VALIDATION_ERROR', 400, 'That purchase order does not exist.')
      if (order.supplierId !== input.supplierId) throw new FinancialError('VALIDATION_ERROR', 400, 'That purchase order belongs to a different supplier.')
      if (['DRAFT', 'PENDING_APPROVAL', 'CANCELLED'].includes(order.status)) {
        throw new FinancialError('STATE_CONFLICT', 409, 'A supplier cannot be invoiced against an order that is not approved or was cancelled.')
      }
      const orderLineIds = new Set(order.lines.map((l) => l.id))
      for (const l of input.lines) {
        if (l.purchaseOrderLineId && !orderLineIds.has(l.purchaseOrderLineId)) {
          throw new FinancialError('VALIDATION_ERROR', 400, `Line "${l.description}" does not belong to that purchase order.`)
        }
      }
      if (input.goodsReceiptId) {
        const receipt = await tx.goodsReceipt.findUnique({ where: { id: input.goodsReceiptId }, select: { purchaseOrderId: true } })
        if (!receipt || receipt.purchaseOrderId !== input.purchaseOrderId) {
          throw new FinancialError('VALIDATION_ERROR', 400, 'That goods receipt does not belong to that purchase order.')
        }
      }
      const clash = await tx.supplierInvoice.findFirst({
        where: { supplierId: input.supplierId, invoiceNumberNormalized: normalized, status: { not: 'VOID' } }, select: { id: true },
      })
      if (clash) throw duplicateInvoice(input.invoiceNumber)

      let evidenceId: string | null = null
      if (file && stored) {
        const evidence = await tx.financialEvidence.create({
          data: {
            ownerType: INVOICE_EVIDENCE_OWNER, ownerId: invoiceId, kind: 'SUPPLIER_INVOICE', fileKey: stored.fileId,
            fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length, sha256, uploadedByUid: actorUid,
          },
        })
        evidenceId = evidence.id
      }
      const created = await tx.supplierInvoice.create({
        data: {
          id: invoiceId, supplierId: input.supplierId, invoiceNumber: input.invoiceNumber.trim(), invoiceNumberNormalized: normalized,
          invoiceDate, dueDate, purchaseOrderId: input.purchaseOrderId, goodsReceiptId: input.goodsReceiptId ?? null,
          subtotal, tax, total: add(subtotal, tax), recordedByUid: actorUid, evidenceId,
          lines: {
            create: input.lines.map((l, i) => ({
              purchaseOrderLineId: l.purchaseOrderLineId ?? null, description: l.description, quantity: l.quantity,
              unitPrice: l.unitPrice, lineTotal: lineTotals[i] ?? 0,
            })),
          },
        },
      })
      await auditService.recordFinancial(tx, {
        action: 'finance.supplier_invoice_recorded', entityType: 'SupplierInvoice', entityId: created.id, actorUid, actorRole,
        after: { invoiceNumber: created.invoiceNumber, supplierId: created.supplierId, total: toNumber(created.total), purchaseOrderId: created.purchaseOrderId },
      })
      return created
    })
  } catch (err) {
    if (isNumberViolation(err)) throw duplicateInvoice(input.invoiceNumber)
    throw err
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCH / DISPUTE / VOID
// ─────────────────────────────────────────────────────────────────────────────

async function lockInvoice(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "supplier_invoices" WHERE "id" = ${id} FOR UPDATE`
  const invoice = await tx.supplierInvoice.findUnique({ where: { id }, include: { lines: true } })
  if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'Supplier invoice not found.')
  return invoice
}

const stateConflict = (status: string, action: string) =>
  new FinancialError('STATE_CONFLICT', 409, `A supplier invoice that is ${status.toLowerCase()} cannot be ${action}.`, { status })

export async function matchSupplierInvoice(id: string, actorUid: string, actorRole: string): Promise<SupplierInvoice> {
  const [qtyPercent, pricePercent] = await Promise.all([
    getSetting(SETTING_KEYS.PROCUREMENT_MATCH_QTY_TOLERANCE_PERCENT),
    getSetting(SETTING_KEYS.PROCUREMENT_MATCH_PRICE_TOLERANCE_PERCENT),
  ])
  return prisma.$transaction(async (tx) => {
    const invoice = await lockInvoice(tx, id)
    if (!['RECEIVED', 'MATCHED', 'DISPUTED'].includes(invoice.status)) throw stateConflict(invoice.status, 'matched')
    if (!invoice.purchaseOrderId) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'An invoice must be recorded against a purchase order to be matched.')
    }
    const orderLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: invoice.purchaseOrderId }, select: { id: true, unitPrice: true } })
    const received = await tx.goodsReceiptLine.groupBy({
      by: ['purchaseOrderLineId'],
      where: {
        purchaseOrderLine: { purchaseOrderId: invoice.purchaseOrderId },
        goodsReceipt: { status: { in: ['RECEIVED', 'PARTIAL', 'COMPLETED'] } },
        ...(invoice.goodsReceiptId ? { goodsReceiptId: invoice.goodsReceiptId } : {}),
      },
      _sum: { quantityAccepted: true },
    })
    const others = await tx.supplierInvoiceLine.groupBy({
      by: ['purchaseOrderLineId'],
      where: {
        purchaseOrderLine: { purchaseOrderId: invoice.purchaseOrderId },
        invoice: { id: { not: id }, status: { in: ['MATCHED', 'APPROVED', 'PAID'] } },
      },
      _sum: { quantity: true },
    })
    const accepted = new Map<string, number>()
    for (const r of received) accepted.set(r.purchaseOrderLineId, toNumber(r._sum.quantityAccepted ?? ZERO))
    const already = new Map<string, number>()
    for (const r of others) if (r.purchaseOrderLineId) already.set(r.purchaseOrderLineId, toNumber(r._sum.quantity ?? ZERO))

    const result = computeMatch(
      invoice.lines.map((l) => ({
        id: l.id, purchaseOrderLineId: l.purchaseOrderLineId, description: l.description,
        quantity: toNumber(l.quantity), unitPrice: toNumber(l.unitPrice),
      })),
      orderLines.map((l) => ({ id: l.id, unitPrice: toNumber(l.unitPrice) })),
      accepted, already, { qtyPercent, pricePercent },
    )
    const status = result.matched ? 'MATCHED' : 'DISPUTED'
    const claim = await tx.supplierInvoice.updateMany({
      where: { id, status: invoice.status, version: invoice.version },
      data: {
        status, matchResult: result as unknown as Prisma.InputJsonValue, matchedAt: new Date(), version: { increment: 1 },
        ...(result.matched ? { disputeReason: null } : { disputeReason: 'The invoice is outside the match tolerance.' }),
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This invoice was changed by someone else. Refresh and try again.')
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_invoice_matched', entityType: 'SupplierInvoice', entityId: id, actorUid, actorRole,
      before: { status: invoice.status }, after: { status, matched: result.matched, tolerances: result.tolerances },
    })
    return tx.supplierInvoice.findUniqueOrThrow({ where: { id } })
  })
}

export async function disputeSupplierInvoice(id: string, reason: string, actorUid: string, actorRole: string): Promise<SupplierInvoice> {
  const why = reason.trim()
  if (!why) throw new FinancialError('VALIDATION_ERROR', 400, 'Give the reason for disputing this invoice.')
  return prisma.$transaction(async (tx) => {
    const invoice = await lockInvoice(tx, id)
    if (!['RECEIVED', 'MATCHED'].includes(invoice.status)) throw stateConflict(invoice.status, 'disputed')
    const claim = await tx.supplierInvoice.updateMany({
      where: { id, status: invoice.status, version: invoice.version },
      data: { status: 'DISPUTED', disputeReason: why, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This invoice was changed by someone else. Refresh and try again.')
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_invoice_disputed', entityType: 'SupplierInvoice', entityId: id, actorUid, actorRole, reason: why,
      before: { status: invoice.status }, after: { status: 'DISPUTED' },
    })
    return tx.supplierInvoice.findUniqueOrThrow({ where: { id } })
  })
}

export async function voidSupplierInvoice(id: string, reason: string, actorUid: string, actorRole: string): Promise<SupplierInvoice> {
  const why = reason.trim()
  if (!why) throw new FinancialError('VALIDATION_ERROR', 400, 'Give the reason for voiding this invoice.')
  return prisma.$transaction(async (tx) => {
    const invoice = await lockInvoice(tx, id)
    if (!['RECEIVED', 'MATCHED', 'DISPUTED'].includes(invoice.status)) throw stateConflict(invoice.status, 'voided')
    const claim = await tx.supplierInvoice.updateMany({
      where: { id, status: invoice.status, version: invoice.version },
      data: { status: 'VOID', disputeReason: why, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This invoice was changed by someone else. Refresh and try again.')
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_invoice_voided', entityType: 'SupplierInvoice', entityId: id, actorUid, actorRole, reason: why,
      before: { status: invoice.status }, after: { status: 'VOID' },
    })
    return tx.supplierInvoice.findUniqueOrThrow({ where: { id } })
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVE (creates the expense)
// ─────────────────────────────────────────────────────────────────────────────

export async function approveSupplierInvoice(
  id: string, acceptVarianceReason: string | undefined, actorUid: string, actorRole: string,
): Promise<{ invoice: SupplierInvoice; expenseId: string }> {
  return prisma.$transaction(async (tx) => {
    const invoice = await lockInvoice(tx, id)
    if (invoice.status !== 'MATCHED' && invoice.status !== 'DISPUTED') throw stateConflict(invoice.status, 'approved')
    const accepted = acceptVarianceReason?.trim()
    if (invoice.status === 'DISPUTED' && !accepted) {
      throw new FinancialError(
        'VALIDATION_ERROR', 400,
        'This invoice is outside the match tolerance. Give the reason for accepting it as it is.',
        { status: 'DISPUTED' },
      )
    }
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, invoice.recordedByUid),
      'You recorded this invoice, so another approver must approve it.',
    )
    if (!invoice.purchaseOrderId) throw new FinancialError('VALIDATION_ERROR', 400, 'This invoice is not against a purchase order.')

    const order = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id: invoice.purchaseOrderId },
      include: { purchaseRequisition: { select: { budgetId: true, purpose: true } } },
    })
    // [P8-05/06] Assets and valued stock on this invoice are capitalised, or cleared from goods received not invoiced, when its
    // expense is approved (procurementPostingService). The earlier refusal (I-239) is gone.
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: invoice.supplierId }, select: { name: true } })
    const evidence = invoice.evidenceId
      ? await tx.financialEvidence.findUnique({ where: { id: invoice.evidenceId }, select: { fileKey: true } })
      : null
    const academicYear = getAcademicYearForDate(invoice.invoiceDate)
    const term = getCurrentTerm(invoice.invoiceDate, academicYear)

    const claim = await tx.supplierInvoice.updateMany({
      where: { id, status: invoice.status, version: invoice.version },
      data: {
        status: 'APPROVED', approvedByUid: actorUid, approvedAt: new Date(), version: { increment: 1 },
        ...(accepted ? { acceptedVarianceReason: accepted } : {}),
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This invoice was changed by someone else. Refresh and try again.')

    // PENDING: it still goes through the usual expense approval (budget line, evidence, payment voucher).
    const expense = await tx.expense.create({
      data: {
        category: 'PROCUREMENT',
        description: `Supplier invoice ${invoice.invoiceNumber}, ${supplier.name}`,
        amount: invoice.total, academicYear, term, incurredAt: invoice.invoiceDate,
        recordedByUid: invoice.recordedByUid,
        supplierId: invoice.supplierId, purchaseOrderId: invoice.purchaseOrderId, goodsReceiptId: invoice.goodsReceiptId,
        supplierInvoiceNumber: invoice.invoiceNumber, supplierInvoiceId: invoice.id,
        budgetId: order.purchaseRequisition.budgetId ?? null,
        ...(evidence ? { receiptKey: evidence.fileKey } : {}),
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_invoice_approved', entityType: 'SupplierInvoice', entityId: id, actorUid, actorRole,
      ...(accepted ? { reason: accepted } : {}),
      before: { status: invoice.status }, after: { status: 'APPROVED', expenseId: expense.id, total: toNumber(invoice.total) },
    })
    return { invoice: await tx.supplierInvoice.findUniqueOrThrow({ where: { id } }), expenseId: expense.id }
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

export async function listSupplierInvoices(filters: { status?: SupplierInvoice['status']; supplierId?: string } = {}) {
  return prisma.supplierInvoice.findMany({
    where: { ...(filters.status ? { status: filters.status } : {}), ...(filters.supplierId ? { supplierId: filters.supplierId } : {}) },
    orderBy: { createdAt: 'desc' }, take: 200,
    include: { supplier: { select: { name: true } }, purchaseOrder: { select: { poNumber: true } }, expense: { select: { id: true, status: true, paymentStatus: true } } },
  })
}

export async function getSupplierInvoice(id: string) {
  const invoice = await prisma.supplierInvoice.findUnique({
    where: { id },
    include: { lines: true, supplier: { select: { name: true } }, purchaseOrder: { select: { poNumber: true } }, expense: { select: { id: true, status: true, paymentStatus: true } } },
  })
  if (!invoice) throw new FinancialError('NOT_FOUND', 404, 'Supplier invoice not found.')
  return invoice
}

/** Orders whose goods have arrived (in full or in part) and that no live invoice covers yet: "awaiting invoice" (P4-07). */
export async function listOrdersAwaitingInvoice() {
  return prisma.purchaseOrder.findMany({
    where: {
      status: { in: ['PARTIALLY_RECEIVED', 'FULLY_RECEIVED'] },
      supplierInvoices: { none: { status: { not: 'VOID' } } },
    },
    orderBy: { updatedAt: 'desc' }, take: 200,
    select: { id: true, poNumber: true, status: true, total: true, supplier: { select: { name: true } } },
  })
}

/** Money owed to suppliers on invoices approved and not yet paid, by supplier (the sub-ledger that reconciles to Accounts Payable). */
export async function supplierAgeing(asOf: Date = new Date()) {
  const rows = await prisma.expense.findMany({
    where: { supplierId: { not: null }, status: 'APPROVED', paymentStatus: { not: 'PAID' } },
    select: { id: true, supplierId: true, amount: true, paidTotal: true, incurredAt: true, supplier: { select: { name: true } } },
  })
  const buckets = new Map<string, { supplierId: string; supplier: string; current: number; d30: number; d60: number; d90: number; total: number }>()
  for (const r of rows) {
    if (!r.supplierId) continue
    const owed = toNumber(sub(r.amount, r.paidTotal))
    if (!gt(owed, 0)) continue
    const days = Math.floor((asOf.getTime() - r.incurredAt.getTime()) / 86_400_000)
    const row = buckets.get(r.supplierId) ?? { supplierId: r.supplierId, supplier: r.supplier?.name ?? '', current: 0, d30: 0, d60: 0, d90: 0, total: 0 }
    if (days <= 30) row.current += owed
    else if (days <= 60) row.d30 += owed
    else if (days <= 90) row.d60 += owed
    else row.d90 += owed
    row.total += owed
    buckets.set(r.supplierId, row)
  }
  return [...buckets.values()].sort((a, b) => b.total - a.total)
}

// ─────────────────────────────────────────────────────────────────────────────
// SUPPLIER PAYMENT DETAILS (X-46)
// ─────────────────────────────────────────────────────────────────────────────

const KIND_BY_METHOD: Record<string, AccountNumberKind> = { BANK_TRANSFER: 'BANK', AIRTEL_MONEY: 'MOBILE_MONEY', TNM_MPAMBA: 'MOBILE_MONEY' }

export interface PaymentDetailInput { method: string; providerName: string; accountName: string; accountNumber: string }

/** What a screen may see: never the number, only its last four digits. */
const viewOf = (d: SupplierPaymentDetail) => ({
  id: d.id, supplierId: d.supplierId, method: d.method, providerName: d.providerName, accountName: d.accountName,
  accountNumberMasked: maskAccountNumber(d.last4), status: d.status, createdByUid: d.createdByUid,
  approvedByUid: d.approvedByUid, approvedAt: d.approvedAt, createdAt: d.createdAt,
})

export async function addPaymentDetail(supplierId: string, input: PaymentDetailInput, actorUid: string, actorRole: string) {
  const kind = KIND_BY_METHOD[input.method]
  if (!kind) throw new FinancialError('VALIDATION_ERROR', 400, 'A supplier can be paid by bank transfer, Airtel Money or TNM Mpamba.')
  const problem = accountNumberProblem(kind, input.accountNumber)
  if (problem) throw new FinancialError('VALIDATION_ERROR', 400, problem)
  const fingerprint = fingerprintAccountNumber(kind, input.providerName, input.accountNumber)
  return prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true } })
    if (!supplier) throw new FinancialError('NOT_FOUND', 404, 'Supplier not found.')
    const clash = await tx.supplierPaymentDetail.findFirst({ where: { supplierId, fingerprint, status: { not: 'RETIRED' } }, select: { id: true } })
    if (clash) throw new FinancialError('DUPLICATE', 409, 'This supplier already has that account number registered.')
    const created = await tx.supplierPaymentDetail.create({
      data: {
        supplierId, method: input.method as never, providerName: input.providerName.trim(), accountName: input.accountName.trim(),
        accountNumberEnc: encryptField(normaliseAccountNumber(kind, input.accountNumber), SUPPLIER_ACCOUNT_CONTEXT),
        last4: lastFour(kind, input.accountNumber), fingerprint, createdByUid: actorUid,
      },
    })
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_payment_detail_added', entityType: 'SupplierPaymentDetail', entityId: created.id, actorUid, actorRole,
      after: { supplierId, method: input.method, providerName: created.providerName, last4: created.last4 },
    })
    return viewOf(created)
  })
}

export async function approvePaymentDetail(id: string, actorUid: string, actorRole: string) {
  return prisma.$transaction(async (tx) => {
    const detail = await tx.supplierPaymentDetail.findUnique({ where: { id } })
    if (!detail) throw new FinancialError('NOT_FOUND', 404, 'Payment detail not found.')
    if (detail.status !== 'PENDING_APPROVAL') throw new FinancialError('STATE_CONFLICT', 409, 'This payment detail has already been decided.')
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, detail.createdByUid),
      'You added these payment details, so another approver must approve them.',
    )
    const claim = await tx.supplierPaymentDetail.updateMany({
      where: { id, status: 'PENDING_APPROVAL' }, data: { status: 'ACTIVE', approvedByUid: actorUid, approvedAt: new Date() },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This payment detail has already been decided.')
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_payment_detail_approved', entityType: 'SupplierPaymentDetail', entityId: id, actorUid, actorRole,
      before: { status: 'PENDING_APPROVAL' }, after: { status: 'ACTIVE', last4: detail.last4 },
    })
    return viewOf(await tx.supplierPaymentDetail.findUniqueOrThrow({ where: { id } }))
  })
}

export async function retirePaymentDetail(id: string, actorUid: string, actorRole: string) {
  return prisma.$transaction(async (tx) => {
    const detail = await tx.supplierPaymentDetail.findUnique({ where: { id } })
    if (!detail) throw new FinancialError('NOT_FOUND', 404, 'Payment detail not found.')
    const claim = await tx.supplierPaymentDetail.updateMany({
      where: { id, status: { in: ['PENDING_APPROVAL', 'ACTIVE'] } }, data: { status: 'RETIRED', retiredByUid: actorUid, retiredAt: new Date() },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This payment detail is already retired.')
    await auditService.recordFinancial(tx, {
      action: 'finance.supplier_payment_detail_retired', entityType: 'SupplierPaymentDetail', entityId: id, actorUid, actorRole,
      before: { status: detail.status }, after: { status: 'RETIRED', last4: detail.last4 },
    })
    return viewOf(await tx.supplierPaymentDetail.findUniqueOrThrow({ where: { id } }))
  })
}

export async function listPaymentDetails(supplierId: string) {
  const rows = await prisma.supplierPaymentDetail.findMany({ where: { supplierId }, orderBy: { createdAt: 'desc' } })
  return rows.map(viewOf)
}

/** Payment details still in use or waiting, across suppliers. The ones waiting for approval come first. */
export async function listAllPaymentDetails() {
  const rows = await prisma.supplierPaymentDetail.findMany({
    where: { status: { not: 'RETIRED' } },
    include: { supplier: { select: { name: true } } },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
  })
  const names = await lookupNames(rows.map((r) => r.createdByUid))
  return rows.map((row) => ({ ...viewOf(row), supplierName: row.supplier.name, createdByName: names.get(row.createdByUid) ?? null }))
}
