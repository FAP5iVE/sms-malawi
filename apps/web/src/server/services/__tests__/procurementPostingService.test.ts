// @vitest-environment node
/**
 * procurementPostingService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 / P8-06.
 *
 * How an approved supplier invoice's debit side is split between fixed assets, goods received not invoiced and the expense
 * account. The invariant behind every case: the debits always add up to the invoice amount.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  tx: {} as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  createRecord: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return { createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }) }
})
vi.mock('@/server/services/fixedAssetService', async () => {
  const { money } = await import('@/lib/money')
  return {
    getActivePolicy: async () => ({ revision: 1, capitalisationThreshold: money('100000'), rules: {} }),
    createProcurementRecord: (...args: unknown[]) => h.createRecord(...args),
  }
})

import { money } from '@/lib/money'
import { planInvoiceSplit } from '../procurementPostingService'

const NOW = new Date('2026-12-01T00:00:00.000Z')
const expense = (over: Row = {}) => ({ id: 'exp-1', amount: money('300000.00'), description: 'Invoice INV-1', supplierInvoiceId: 'si-1', ...over }) as never
const sum = (lines: Row[]) => lines.reduce((s, l) => s + (l.debit ?? 0), 0)
const codes = (lines: Row[]) => lines.map((l) => l.accountCode)

let invoiceLines: Row[]
let assets: Row[]
let receiptLines: Row[]
let grni: Row[]

const poLine = (classification: string, over: Row = {}) => ({ id: 'pol-1', classification, assetCategory: null, purchaseOrderId: 'po-1', ...over })
const invLine = (classification: string, lineTotal: string, quantity = 1, over: Row = {}) => ({ id: 'il', lineTotal, quantity, purchaseOrderLine: poLine(classification, over) })

function install() {
  invoiceLines = []; assets = []; receiptLines = [{ id: 'grl-1' }]; grni = []
  h.createRecord.mockReset().mockResolvedValue(undefined)
  for (const k of Object.keys(h.tx)) delete h.tx[k]
  Object.assign(h.tx, {
    supplierInvoiceLine: { findMany: vi.fn(async () => invoiceLines) },
    asset: { findMany: vi.fn(async ({ take }: Row) => assets.slice(0, take)), update: vi.fn(async () => ({})) },
    goodsReceiptLine: { findMany: vi.fn(async () => receiptLines) },
    inventoryGrniLine: { findMany: vi.fn(async () => grni), updateMany: vi.fn(async () => ({ count: 1 })) },
  })
}
beforeEach(install)

describe('an invoice with nothing to split', () => {
  it('returns null without an invoice, with only services, and when nothing was received as an asset or valued stock', async () => {
    expect(await planInvoiceSplit(h.tx as never, expense({ supplierInvoiceId: null }), '5200', NOW)).toBeNull()
    invoiceLines = [invLine('SERVICE', '300000.00')]
    expect(await planInvoiceSplit(h.tx as never, expense(), '5200', NOW)).toBeNull()
    invoiceLines = [invLine('FIXED_ASSET', '300000.00')] // no asset units were created by a receipt
    expect(await planInvoiceSplit(h.tx as never, expense(), '5200', NOW)).toBeNull()
    invoiceLines = [invLine('INVENTORY', '300000.00')] // no open accrual
    expect(await planInvoiceSplit(h.tx as never, expense(), '5200', NOW)).toBeNull()
  })
})

describe('fixed assets', () => {
  it('capitalises a unit at or over the threshold and leaves the rest in the expense account', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '250000.00')]
    assets = [{ id: 'a1', category: 'IT_EQUIPMENT' }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('300000.00') }), '5200', NOW))!
    expect(codes(split.debits)).toEqual(['1400', '5200'])
    expect(split.debits[0]).toMatchObject({ debit: 250000 })
    expect(split.debits[1]).toMatchObject({ debit: 50000 })
    expect(sum(split.debits)).toBe(300000)
    expect(split.capitalisedCount).toBe(1)
  })

  it('shares the line over its units and keeps units below the threshold as expense', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '150000.00', 3)] // 50,000 each: under the 100,000 threshold
    assets = [{ id: 'a1', category: 'FURNITURE' }, { id: 'a2', category: 'FURNITURE' }, { id: 'a3', category: 'FURNITURE' }]
    expect(await planInvoiceSplit(h.tx as never, expense({ amount: money('150000.00') }), '5200', NOW)).toBeNull()
  })

  it('capitalises each unit at its share, rounding so the shares add up to the line', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '400000.01', 3)]
    assets = [{ id: 'a1', category: 'FURNITURE' }, { id: 'a2', category: 'FURNITURE' }, { id: 'a3', category: 'FURNITURE' }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('400000.01') }), '5200', NOW))!
    expect(split.debits).toHaveLength(1)
    expect(split.debits[0]).toMatchObject({ accountCode: '1400' })
    expect(sum(split.debits)).toBeCloseTo(400000.01, 2)
    expect(split.capitalisedCount).toBe(3)
  })

  it('refuses an invoice whose lines exceed its total', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '250000.00')]
    assets = [{ id: 'a1', category: 'IT_EQUIPMENT' }]
    await expect(planInvoiceSplit(h.tx as never, expense({ amount: money('200000.00') }), '5200', NOW)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('records each asset only once the register row exists, at its cost, and updates the custody cost', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '250000.00')]
    assets = [{ id: 'a1', category: 'IT_EQUIPMENT' }]
    const split = (await planInvoiceSplit(h.tx as never, expense(), '5200', NOW))!
    expect(h.createRecord).not.toHaveBeenCalled()
    await split.commit('ft-9', 'boss')
    expect(h.createRecord).toHaveBeenCalledWith(h.tx, expect.objectContaining({
      assetId: 'a1', category: 'IT_EQUIPMENT', supplierInvoiceId: 'si-1', transactionId: 'ft-9', actorUid: 'boss', capitalisedAt: NOW,
    }))
    expect(Number(h.createRecord.mock.calls[0]![1].cost)).toBe(250000)
    expect(h.tx.asset.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { acquisitionCost: expect.anything() } })
  })

  it('looks only for units no register record covers and that are still held', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '250000.00')]
    await planInvoiceSplit(h.tx as never, expense(), '5200', NOW)
    expect(h.tx.asset.findMany.mock.calls[0]![0].where).toMatchObject({ fixedAssetRecord: null, status: { notIn: ['DISPOSED', 'LOST'] } })
  })
})

describe('goods received not invoiced', () => {
  it('clears the accrual up to the invoice line and leaves any price difference in expense', async () => {
    invoiceLines = [invLine('INVENTORY', '110000.00')]
    grni = [{ id: 'g1', accruedAmount: '100000.00', clearedAmount: '0.00', createdAt: new Date() }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('110000.00') }), '5200', NOW))!
    expect(codes(split.debits)).toEqual(['2400', '5200'])
    expect(split.debits[0]).toMatchObject({ debit: 100000 })
    expect(split.debits[1]).toMatchObject({ debit: 10000 })
    expect(sum(split.debits)).toBe(110000)
  })

  it('clears only what the invoice covers when the accrual is bigger', async () => {
    invoiceLines = [invLine('INVENTORY', '60000.00')]
    grni = [{ id: 'g1', accruedAmount: '100000.00', clearedAmount: '0.00', createdAt: new Date() }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('60000.00') }), '5200', NOW))!
    expect(codes(split.debits)).toEqual(['2400'])
    await split.commit('ft-9', 'boss')
    const call = h.tx.inventoryGrniLine.updateMany.mock.calls[0]![0]
    expect(call.where.id).toBe('g1')
    expect(Number(call.where.clearedAmount)).toBe(0) // compare-and-set on what was read
    expect(Number(call.data.clearedAmount)).toBe(60000)
    expect(call.data.clearedAt).toBeUndefined() // still open
    expect(call.data.supplierInvoiceId).toBe('si-1')
  })

  it('closes an accrual that is fully cleared', async () => {
    invoiceLines = [invLine('INVENTORY', '40000.00')]
    grni = [{ id: 'g1', accruedAmount: '100000.00', clearedAmount: '60000.00', createdAt: new Date() }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('40000.00') }), '5200', NOW))!
    await split.commit('ft-9', 'boss')
    expect(h.tx.inventoryGrniLine.updateMany.mock.calls[0]![0].data.clearedAt).toBe(NOW)
  })

  it('turns an accrual that changed underneath it into a conflict', async () => {
    invoiceLines = [invLine('INVENTORY', '40000.00')]
    grni = [{ id: 'g1', accruedAmount: '100000.00', clearedAmount: '0.00', createdAt: new Date() }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('40000.00') }), '5200', NOW))!
    h.tx.inventoryGrniLine.updateMany.mockResolvedValue({ count: 0 })
    await expect(split.commit('ft-9', 'boss')).rejects.toMatchObject({ code: 'STATE_CONFLICT' })
  })

  it('splits one invoice between an asset, accrued stock and expense', async () => {
    invoiceLines = [invLine('FIXED_ASSET', '200000.00', 1, { id: 'pol-a' }), invLine('INVENTORY', '50000.00', 1, { id: 'pol-b' })]
    assets = [{ id: 'a1', category: 'LAB_EQUIPMENT' }]
    grni = [{ id: 'g1', accruedAmount: '50000.00', clearedAmount: '0.00', createdAt: new Date() }]
    const split = (await planInvoiceSplit(h.tx as never, expense({ amount: money('265000.00') }), '5200', NOW))!
    expect(codes(split.debits)).toEqual(['1400', '2400', '5200'])
    expect(sum(split.debits)).toBe(265000)
  })
})
