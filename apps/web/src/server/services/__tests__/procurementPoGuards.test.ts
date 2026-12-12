// @vitest-environment node
/**
 * procurementPoGuards.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-04 and P4-05 (A1-F7, A1-§10B, OP-11, OP-12; X-29, X-34; UQ-13; D-15, OQ-10).
 *
 * Prisma and the budget commitment steps are mocked. These prove what the procurement paths ask of the commitment lifecycle and how
 * the one-purchase-order-per-requisition rule and the order totals behave. The unique index UQ-13 itself is exercised on a real
 * Postgres in `commitmentLifecycle.itest.ts` neighbours; here the service's own checks and the mapping of the index's refusal are.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => {
  const model = () => ({
    findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(),
    create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    $queryRaw: vi.fn(),
    purchaseRequisition: model(), purchaseOrder: model(), budgetCommitment: model(), quotation: model(),
  }
  prisma.$transaction = vi.fn()
  return {
    prisma, strict: false, audit: vi.fn(),
    reserve: vi.fn(), resize: vi.fn(), commit: vi.fn(), release: vi.fn(),
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: h.prisma }))
vi.mock('@/server/services/auditService', () => ({ log: h.audit, logAfterCommit: vi.fn(), recordFinancial: vi.fn() }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => h.strict) }))
vi.mock('@/server/services/budgetWindowService', () => ({
  reserveCommitment: h.reserve, resizeCommitment: h.resize, commitCommitment: h.commit, releaseCommitmentTx: h.release,
}))
vi.mock('@/server/lib/sequenceNumbers', () => ({
  nextSequenceNumber: vi.fn(async () => 'PO-2026-0001'),
  isUniqueConstraintError: (e: { code?: string } | null) => e?.code === 'P2002',
  SEQUENCE_MAX_ATTEMPTS: 3,
}))

import {
  approvePurchaseOrder, cancelPurchaseOrder, cancelRequisition, closePurchaseOrder, computePurchaseOrderTotals, createPurchaseOrder,
} from '../procurementService'

const requisition = (over: Record<string, unknown> = {}) => ({ id: 'r1', status: 'APPROVED', isEmergency: true, lines: [], ...over })
const line = (over: Record<string, unknown> = {}) => ({
  description: 'Chalk', classification: 'DIRECT_EXPENSE', quantityOrdered: 3, unitOfMeasure: 'box', unitPrice: 10.1, tax: 0.5, ...over,
})
const input = (over: Record<string, unknown> = {}) => ({ purchaseRequisitionId: 'r1', supplierId: 's1', lines: [line()], ...over }) as never

beforeEach(() => {
  vi.resetAllMocks()
  h.strict = false
  h.prisma.$transaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(h.prisma))
  h.prisma.$queryRaw.mockResolvedValue([])
})

// ─────────────────────────────────────────────────────────────────────────────
describe('order totals (OP-12)', () => {
  it('rounds each line to the ngwee and adds exactly: no floating point crumbs', () => {
    // 3 × 10.10 = 30.30 (floating point says 30.299999999999997), 0.1 × 3 = 0.30000000000000004
    expect(computePurchaseOrderTotals([
      { description: 'A', quantityOrdered: 3, unitPrice: 10.1, tax: 0.5 },
      { description: 'B', quantityOrdered: 3, unitPrice: 0.1 },
    ])).toEqual({ subtotal: 30.6, tax: 0.5, total: 31.1, lineTotals: [30.8, 0.3] })
  })

  it('a fractional quantity is rounded half-up per line', () => {
    expect(computePurchaseOrderTotals([{ description: 'Cloth', quantityOrdered: 2.5, unitPrice: 1.01 }]).subtotal).toBe(2.53)
  })

  it.each([
    ['no lines', [] as never[]],
    ['a zero quantity', [{ description: 'A', quantityOrdered: 0, unitPrice: 1 }]],
    ['a negative price', [{ description: 'A', quantityOrdered: 1, unitPrice: -1 }]],
    ['a negative tax', [{ description: 'A', quantityOrdered: 1, unitPrice: 1, tax: -1 }]],
  ])('refuses %s', (_name, lines) => {
    expect(() => computePurchaseOrderTotals(lines)).toThrow()
    try { computePurchaseOrderTotals(lines) } catch (err) { expect((err as { status: number }).status).toBe(400) }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('creating a purchase order (one per requisition: UQ-13, D-15)', () => {
  beforeEach(() => {
    h.prisma.purchaseRequisition.findUnique.mockResolvedValue(requisition())
    h.prisma.budgetCommitment.findFirst.mockResolvedValue({ id: 'c1' })
    h.prisma.purchaseOrder.findFirst.mockResolvedValue(null)
    h.prisma.purchaseOrder.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'po1', ...data }))
    h.prisma.budgetCommitment.update.mockResolvedValue({})
  })

  it('creates the order from the computed totals and resizes the reservation to the order total', async () => {
    await createPurchaseOrder(input(), 'buyer', 'finance')
    const data = h.prisma.purchaseOrder.create.mock.calls[0]![0].data
    expect(data).toMatchObject({ subtotal: 30.3, tax: 0.5, total: 30.8 })
    expect(data.lines.create[0]).toMatchObject({ lineTotal: 30.8 })
    expect(h.resize).toHaveBeenCalledWith(h.prisma, 'c1', 30.8, { allowExtra: false })
  })

  it('only High Rank may exceed the reservation', async () => {
    await createPurchaseOrder(input(), 'boss', 'high_rank')
    expect(h.resize.mock.calls[0]![3]).toEqual({ allowExtra: true })
  })

  it('a refusal to resize (over the reservation) stops the order from being kept', async () => {
    h.resize.mockRejectedValue(Object.assign(new Error('INSUFFICIENT_BUDGET'), { code: 'INSUFFICIENT_BUDGET', status: 422 }))
    await expect(createPurchaseOrder(input(), 'buyer', 'finance')).rejects.toMatchObject({ code: 'INSUFFICIENT_BUDGET' })
  })

  it('locks the requisition row, and a second live order for it is refused (the first order is left alone)', async () => {
    h.prisma.purchaseOrder.findFirst.mockResolvedValue({ poNumber: 'PO-2026-0007' })
    await expect(createPurchaseOrder(input(), 'buyer', 'finance'))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('PO-2026-0007') })
    expect(h.prisma.purchaseOrder.findFirst.mock.calls[0]![0].where).toEqual({ purchaseRequisitionId: 'r1', status: { not: 'CANCELLED' } })
    expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(1)
    expect(h.prisma.purchaseOrder.create).not.toHaveBeenCalled()
    expect(h.prisma.budgetCommitment.update).not.toHaveBeenCalled()
    expect(h.resize).not.toHaveBeenCalled()
  })

  it('the database\'s own refusal (UQ-13) becomes a 409, not a retry of the order number', async () => {
    h.prisma.purchaseOrder.create.mockRejectedValue(Object.assign(new Error('Unique constraint failed on "purchase_orders_requisition_active_key"'), { code: 'P2002' }))
    await expect(createPurchaseOrder(input(), 'buyer', 'finance')).rejects.toMatchObject({ status: 409 })
    expect(h.prisma.purchaseOrder.create).toHaveBeenCalledTimes(1)
  })

  it('a clash on the order number is retried', async () => {
    h.prisma.purchaseOrder.create
      .mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed on "poNumber"'), { code: 'P2002' }))
      .mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'po1', ...data }))
    await expect(createPurchaseOrder(input(), 'buyer', 'finance')).resolves.toMatchObject({ id: 'po1' })
    expect(h.prisma.purchaseOrder.create).toHaveBeenCalledTimes(2)
  })

  it('needs an approved requisition with a reservation', async () => {
    h.prisma.purchaseRequisition.findUnique.mockResolvedValue(requisition({ status: 'DRAFT' }))
    await expect(createPurchaseOrder(input(), 'buyer', 'finance')).rejects.toMatchObject({ status: 409 })
    h.prisma.purchaseRequisition.findUnique.mockResolvedValue(requisition())
    h.prisma.budgetCommitment.findFirst.mockResolvedValue(null)
    await expect(createPurchaseOrder(input(), 'buyer', 'finance')).rejects.toMatchObject({ status: 409 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('approving a purchase order (X-29)', () => {
  beforeEach(() => {
    h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'DRAFT', createdByUid: 'buyer' })
    h.prisma.purchaseOrder.updateMany.mockResolvedValue({ count: 1 })
    h.prisma.purchaseOrder.findUniqueOrThrow.mockResolvedValue({ id: 'po1', status: 'APPROVED' })
    h.prisma.budgetCommitment.findFirst.mockResolvedValue({ id: 'c1' })
  })

  it('commits the reservation and claims the order\'s status', async () => {
    await approvePurchaseOrder('po1', 'boss', 'high_rank')
    expect(h.prisma.purchaseOrder.updateMany.mock.calls[0]![0].where).toEqual({ id: 'po1', status: { in: ['DRAFT', 'PENDING_APPROVAL'] } })
    expect(h.commit).toHaveBeenCalledWith(h.prisma, 'c1')
  })

  it('the person who created the order cannot approve it', async () => {
    await expect(approvePurchaseOrder('po1', 'buyer', 'high_rank')).rejects.toMatchObject({ status: 403 })
    expect(h.prisma.purchaseOrder.updateMany).not.toHaveBeenCalled()
  })

  it('with finance.v2.expenses on, an order with no reservation is refused, not silently approved', async () => {
    h.strict = true
    h.prisma.budgetCommitment.findFirst.mockResolvedValue(null)
    await expect(approvePurchaseOrder('po1', 'boss', 'high_rank')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('no budget reservation') })
    expect(h.prisma.purchaseOrder.updateMany).not.toHaveBeenCalled()
  })

  it('with the flag off, the old behaviour stays: an order without a reservation is still approved', async () => {
    h.prisma.budgetCommitment.findFirst.mockResolvedValue(null)
    await expect(approvePurchaseOrder('po1', 'boss', 'high_rank')).resolves.toBeDefined()
    expect(h.commit).not.toHaveBeenCalled()
  })

  it('two approvals at once: the loser finds the order already decided', async () => {
    h.prisma.purchaseOrder.updateMany.mockResolvedValue({ count: 0 })
    await expect(approvePurchaseOrder('po1', 'boss', 'high_rank')).rejects.toMatchObject({ status: 409 })
    expect(h.commit).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('giving the budget back (OP-11, X-29)', () => {
  it('cancelling a requisition releases its reservation with a reason', async () => {
    h.prisma.purchaseRequisition.findUnique.mockResolvedValue({ id: 'r1', status: 'APPROVED', requestedByUid: 'maker' })
    h.prisma.budgetCommitment.findFirst.mockResolvedValue({ id: 'c1' })
    h.prisma.purchaseRequisition.update.mockResolvedValue({ id: 'r1', status: 'CANCELLED' })
    await cancelRequisition('r1', 'maker', 'staff' as never)
    expect(h.release).toHaveBeenCalledWith(h.prisma, 'c1', 'Requisition cancelled', { uid: 'maker', role: 'staff' })
  })

  it('cancelling an order releases its commitment with a reason', async () => {
    h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'APPROVED' })
    h.prisma.budgetCommitment.findFirst.mockResolvedValue({ id: 'c1' })
    h.prisma.purchaseOrder.update.mockResolvedValue({ id: 'po1', status: 'CANCELLED' })
    await cancelPurchaseOrder('po1', 'boss', 'high_rank')
    expect(h.release).toHaveBeenCalledWith(h.prisma, 'c1', 'Purchase order cancelled', { uid: 'boss', role: 'high_rank' })
  })

  describe('closing a received order', () => {
    beforeEach(() => {
      h.prisma.budgetCommitment.findFirst.mockResolvedValue({ id: 'c1' })
      h.prisma.purchaseOrder.updateMany.mockResolvedValue({ count: 1 })
      h.prisma.purchaseOrder.findUniqueOrThrow.mockResolvedValue({ id: 'po1', status: 'CLOSED' })
    })

    it('nothing left over: CLOSED', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'FULLY_RECEIVED' })
      h.release.mockResolvedValue({ released: 0 })
      await closePurchaseOrder('po1', 'boss', 'high_rank')
      expect(h.prisma.purchaseOrder.updateMany).toHaveBeenCalledWith({ where: { id: 'po1', status: 'FULLY_RECEIVED' }, data: { status: 'CLOSED' } })
    })

    it('money given back: CLOSED_WITH_VARIANCE', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'FULLY_RECEIVED' })
      h.release.mockResolvedValue({ released: 250 })
      await closePurchaseOrder('po1', 'boss', 'high_rank')
      expect(h.prisma.purchaseOrder.updateMany.mock.calls[0]![0].data).toEqual({ status: 'CLOSED_WITH_VARIANCE' })
    })

    it('a part-received order needs a reason and closes with variance', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'PARTIALLY_RECEIVED' })
      h.release.mockResolvedValue({ released: 0 })
      await expect(closePurchaseOrder('po1', 'boss', 'high_rank')).rejects.toMatchObject({ status: 400 })
      await closePurchaseOrder('po1', 'boss', 'high_rank', 'Supplier cannot deliver the rest')
      expect(h.release.mock.calls[0]![2]).toBe('Supplier cannot deliver the rest')
      expect(h.prisma.purchaseOrder.updateMany.mock.calls[0]![0].data).toEqual({ status: 'CLOSED_WITH_VARIANCE' })
    })

    it('an order that has not been received cannot be closed', async () => {
      h.prisma.purchaseOrder.findUnique.mockResolvedValue({ id: 'po1', status: 'SENT' })
      await expect(closePurchaseOrder('po1', 'boss', 'high_rank')).rejects.toMatchObject({ status: 409 })
      expect(h.release).not.toHaveBeenCalled()
    })
  })
})
