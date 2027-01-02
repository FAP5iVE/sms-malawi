/*
 * apps/web/src/server/routes/procurement.ts
 *
 * [CHANGE TYPE]: NEW FILE (R22)
 * [PURPOSE]: Routes for the procurement domain — this router did not
 *   exist anywhere in the partner's delivered code; the UI
 *   (useProcurement.ts) was calling these paths against nothing.
 *   Mounted at /procurement in api-app.ts.
 *     procurement.createRequisition   — POST /requisitions, /requisitions/:id/submit
 *     procurement.viewRequisitions    — GET /requisitions
 *     procurement.reviewRequisition   — POST /requisitions/:id/approve|reject|return
 *     (any requester)                 — POST /requisitions/:id/cancel (own only)
 *     procurement.manageRFQ           — RFQ + quotation routes
 *     procurement.manageSuppliers     — supplier routes
 *     procurement.managePurchaseOrders — PO routes
 *     procurement.receiveGoods        — goods receipt routes
 *   Static/collection routes are registered before any /:id routes.
 * [DEPENDS ON]: packages/shared/schemas/assetsInventoryProcurement.ts,
 *   apps/web/src/server/services/procurementService.ts (all R22)
 */
import { Router } from 'express'
import { verifyAuth } from '@/lib/verifyAuth'
import { requireAnyPermission, requirePermission } from '@/server/middleware/verifyPermission'
import {
  CreatePurchaseRequisitionSchema, ReviewRequisitionSchema, RejectRequisitionSchema,
  CreateSupplierSchema, CreateRFQSchema, RecordQuotationSchema,
  CreatePurchaseOrderSchema, CreateGoodsReceiptSchema,
} from '@shared/schemas/assetsInventoryProcurement'
import * as procurementService from '@/server/services/procurementService'
import * as supplierInvoiceService from '@/server/services/supplierInvoiceService'
import multer from 'multer'
import { sendError } from '@/server/lib/sendError'
import {
  ApproveSupplierInvoiceSchema, RecordSupplierInvoiceSchema, SupplierInvoiceReasonSchema, SupplierPaymentDetailSchema,
} from '@shared/schemas/finance'

export const procurementRouter = Router()

const param = (value: string | string[] | undefined): string | undefined => Array.isArray(value) ? value[0] : value

// ── REQUISITIONS ──

procurementRouter.get('/requisitions', verifyAuth, requirePermission('procurement.viewRequisitions'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const { departmentId, status } = req.query as { departmentId?: string; status?: string }
    // Requester-only roles (academic/hr) see just their own; broader roles see by department/status filter.
    const canSeeAll = ['finance', 'admin', 'high_rank'].includes(req.user.role)
    return res.json(await procurementService.listRequisitions({ departmentId, status, requestedByUid: canSeeAll ? undefined : req.user.uid }))
  })

procurementRouter.post('/requisitions', verifyAuth, requirePermission('procurement.createRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreatePurchaseRequisitionSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.createPurchaseRequisition(parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/requisitions/:id/submit', verifyAuth, requirePermission('procurement.createRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Requisition id is required.' })
    return res.json(await procurementService.submitRequisition(id, req.user.uid, req.user.role))
  })

procurementRouter.post('/requisitions/:id/approve', verifyAuth, requirePermission('procurement.reviewRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Requisition id is required.' })
    const parsed = ReviewRequisitionSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await procurementService.approveRequisition(id, parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/requisitions/:id/reject', verifyAuth, requirePermission('procurement.reviewRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Requisition id is required.' })
    const parsed = RejectRequisitionSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await procurementService.rejectRequisition(id, parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/requisitions/:id/return', verifyAuth, requirePermission('procurement.reviewRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Requisition id is required.' })
    const parsed = RejectRequisitionSchema.safeParse(req.body) // same shape: a required reviewNote explaining what to change
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.json(await procurementService.returnRequisition(id, parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/requisitions/:id/cancel', verifyAuth, requirePermission('procurement.createRequisition'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Requisition id is required.' })
    return res.json(await procurementService.cancelRequisition(id, req.user.uid, req.user.role))
  })

// ── SUPPLIERS ──

procurementRouter.get('/suppliers', verifyAuth, requirePermission('procurement.manageSuppliers'),
  async (_req, res) => { return res.json(await procurementService.listSuppliers()) })

procurementRouter.post('/suppliers', verifyAuth, requirePermission('procurement.manageSuppliers'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreateSupplierSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.createSupplier(parsed.data, req.user.uid, req.user.role))
  })

// ── RFQ ──

procurementRouter.get('/rfqs', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    const { purchaseRequisitionId } = req.query as { purchaseRequisitionId?: string }
    return res.json(await procurementService.listRFQs({ purchaseRequisitionId }))
  })

procurementRouter.post('/rfqs', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreateRFQSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.createRFQ(parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/rfqs/:id/close', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'RFQ id is required.' })
    return res.json(await procurementService.closeRFQ(id, req.user.uid, req.user.role))
  })

// ── QUOTATIONS ──

procurementRouter.get('/quotations', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    const { rfqId } = req.query as { rfqId?: string }
    return res.json(await procurementService.listQuotations({ rfqId }))
  })

procurementRouter.post('/quotations', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = RecordQuotationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.recordQuotation(parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/quotations/:id/select', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Quotation id is required.' })
    return res.json(await procurementService.selectQuotation(id, req.user.uid, req.user.role))
  })

procurementRouter.post('/quotations/:id/reject', verifyAuth, requirePermission('procurement.manageRFQ'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Quotation id is required.' })
    return res.json(await procurementService.rejectQuotation(id, req.user.uid, req.user.role))
  })

// ── PURCHASE ORDERS ──

procurementRouter.get('/purchase-orders', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    const { supplierId, status } = req.query as { supplierId?: string; status?: string }
    return res.json(await procurementService.listPurchaseOrders({ supplierId, status }))
  })

procurementRouter.post('/purchase-orders', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreatePurchaseOrderSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.createPurchaseOrder(parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/purchase-orders/:id/approve', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Purchase order id is required.' })
    return res.json(await procurementService.approvePurchaseOrder(id, req.user.uid, req.user.role))
  })

procurementRouter.post('/purchase-orders/:id/send', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Purchase order id is required.' })
    return res.json(await procurementService.sendPurchaseOrder(id, req.user.uid, req.user.role))
  })

procurementRouter.post('/purchase-orders/:id/cancel', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Purchase order id is required.' })
    return res.json(await procurementService.cancelPurchaseOrder(id, req.user.uid, req.user.role))
  })

// ── SUPPLIER INVOICES AND THE THREE-WAY MATCH [P4-06]
// Finance records invoices and payment details; High Rank approves them, so both must be able to read them.
const invoiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })

procurementRouter.get('/supplier-invoices', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined
  if (status && !['RECEIVED', 'MATCHED', 'DISPUTED', 'APPROVED', 'PAID', 'VOID'].includes(status)) {
    return res.status(400).json({ error: 'Unknown status.' })
  }
  return res.json(await supplierInvoiceService.listSupplierInvoices({
    ...(status ? { status: status as 'RECEIVED' } : {}),
    ...(typeof req.query.supplierId === 'string' ? { supplierId: req.query.supplierId } : {}),
  }))
})

procurementRouter.get('/supplier-invoices/awaiting', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (_req, res) => {
  res.json(await supplierInvoiceService.listOrdersAwaitingInvoice())
})

procurementRouter.get('/supplier-invoices/ageing', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (_req, res) => {
  res.json(await supplierInvoiceService.supplierAgeing())
})

procurementRouter.get('/supplier-invoices/:id', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (req, res) => {
  try {
    return res.json(await supplierInvoiceService.getSupplierInvoice(param(req.params.id) ?? ''))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-get' } })
  }
})

procurementRouter.post('/supplier-invoices', verifyAuth, requirePermission('finance.manageSupplierInvoices'),
  invoiceUpload.single('evidence'), async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = RecordSupplierInvoiceSchema.safeParse(req.body ?? {})
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    try {
      const invoice = await supplierInvoiceService.recordSupplierInvoice(
        parsed.data,
        req.file ? { buffer: req.file.buffer, originalname: req.file.originalname, mimetype: req.file.mimetype } : undefined,
        req.user.uid, req.user.role,
      )
      return res.status(201).json(invoice)
    } catch (err: unknown) {
      return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-record' } })
    }
  })

procurementRouter.post('/supplier-invoices/:id/match', verifyAuth, requirePermission('finance.manageSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  try {
    return res.json(await supplierInvoiceService.matchSupplierInvoice(param(req.params.id) ?? '', req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-match' } })
  }
})

procurementRouter.post('/supplier-invoices/:id/dispute', verifyAuth, requirePermission('finance.manageSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  const parsed = SupplierInvoiceReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await supplierInvoiceService.disputeSupplierInvoice(param(req.params.id) ?? '', parsed.data.reason, req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-dispute' } })
  }
})

procurementRouter.post('/supplier-invoices/:id/void', verifyAuth, requirePermission('finance.manageSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  const parsed = SupplierInvoiceReasonSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await supplierInvoiceService.voidSupplierInvoice(param(req.params.id) ?? '', parsed.data.reason, req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-void' } })
  }
})

procurementRouter.post('/supplier-invoices/:id/approve', verifyAuth, requirePermission('finance.approveSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  const parsed = ApproveSupplierInvoiceSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.json(await supplierInvoiceService.approveSupplierInvoice(
      param(req.params.id) ?? '', parsed.data.acceptVarianceReason, req.user.uid, req.user.role,
    ))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-invoice-approve' } })
  }
})

// ── SUPPLIER PAYMENT DETAILS [P4-06] (X-46): the number is stored encrypted; screens see only its last four digits.
procurementRouter.get('/suppliers/:id/payment-details', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (req, res) => {
  res.json(await supplierInvoiceService.listPaymentDetails(param(req.params.id) ?? ''))
})

procurementRouter.post('/suppliers/:id/payment-details', verifyAuth, requirePermission('finance.manageSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  const parsed = SupplierPaymentDetailSchema.safeParse(req.body ?? {})
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
  try {
    return res.status(201).json(await supplierInvoiceService.addPaymentDetail(param(req.params.id) ?? '', parsed.data, req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-payment-detail-add' } })
  }
})

// Every supplier's payment details in one list: what an approver works through.
procurementRouter.get('/supplier-payment-details', verifyAuth, requireAnyPermission(['finance.manageSupplierInvoices', 'finance.approveSupplierInvoices']), async (_req, res) => {
  try {
    return res.json(await supplierInvoiceService.listAllPaymentDetails())
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-payment-details-list' } })
  }
})

procurementRouter.post('/supplier-payment-details/:id/approve', verifyAuth, requirePermission('finance.approveSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  try {
    return res.json(await supplierInvoiceService.approvePaymentDetail(param(req.params.id) ?? '', req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-payment-detail-approve' } })
  }
})

procurementRouter.post('/supplier-payment-details/:id/retire', verifyAuth, requirePermission('finance.manageSupplierInvoices'), async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
  try {
    return res.json(await supplierInvoiceService.retirePaymentDetail(param(req.params.id) ?? '', req.user.uid, req.user.role))
  } catch (err: unknown) {
    return sendError(res, err, { tags: { module: 'procurement', route: 'supplier-payment-detail-retire' } })
  }
})

// [P4-04] Close a received order and give back what its budget commitment still holds (OP-11).
procurementRouter.post('/purchase-orders/:id/close', verifyAuth, requirePermission('procurement.managePurchaseOrders'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Purchase order id is required.' })
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined
    return res.json(await procurementService.closePurchaseOrder(id, req.user.uid, req.user.role, reason))
  })

// ── GOODS RECEIPTS ──

procurementRouter.get('/goods-receipts', verifyAuth, requirePermission('procurement.receiveGoods'),
  async (req, res) => {
    const { purchaseOrderId } = req.query as { purchaseOrderId?: string }
    return res.json(await procurementService.listGoodsReceipts({ purchaseOrderId }))
  })

procurementRouter.post('/goods-receipts', verifyAuth, requirePermission('procurement.receiveGoods'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const parsed = CreateGoodsReceiptSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten() })
    return res.status(201).json(await procurementService.createGoodsReceipt(parsed.data, req.user.uid, req.user.role))
  })

procurementRouter.post('/goods-receipts/:id/complete', verifyAuth, requirePermission('procurement.receiveGoods'),
  async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' })
    const id = param(req.params.id)
    if (!id) return res.status(400).json({ error: 'Goods receipt id is required.' })
    return res.json(await procurementService.completeGoodsReceipt(id, req.user.uid, req.user.role))
  })
