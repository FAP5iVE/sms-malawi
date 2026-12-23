// @vitest-environment node
/**
 * inventoryValuationService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-06.
 *
 * Mocked database. Under test: when valuation runs at all, the lines each stock movement posts, that an item never valued is
 * never given a made-up cost, the policy rules, and the opening valuation. The costing arithmetic is in inventoryCosting.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  tx: {} as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  recordAndPost: vi.fn(),
  audit: vi.fn(),
  v2: { on: true },
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: async () => h.v2.on }))
vi.mock('@/server/lib/selfReview', () => ({
  resolvePerson: async (_tx: unknown, uid: string) => ({ uid }),
  assertSegregation: (_rule: string, a: { uid: string }, b: { uid: string }, message: string) => {
    if (a.uid === b.uid) throw Object.assign(new Error(message), { code: 'SEGREGATION_OF_DUTIES', status: 403 })
  },
}))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('@/server/lib/financialUnitOfWork')>('@/server/lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return { createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }) }
})

import { decidePolicy, postOpeningValuation, proposePolicy, valueIssue, valueReceipt, valueWriteOff } from '../inventoryValuationService'

const err = async (p: Promise<unknown>) => {
  try { await p } catch (e) { return e as { code?: string; message: string } }
  return undefined
}
const lines = (call = 0) => h.recordAndPost.mock.calls[call]![2].lines as Row[]
const line = (code: string, call = 0) => lines(call).find((l) => l.accountCode === code)

const POLICY = { id: 'ip-1', revision: 1, status: 'ACTIVE', method: 'WEIGHTED_AVERAGE', scope: 'ALL', categories: [] as string[] }
let policy: Row | null
let item: Row | null
let entries: Row[]
let created: Row[]

function install() {
  h.v2.on = true; policy = POLICY; item = { category: 'STATIONERY' }; entries = []; created = []
  h.recordAndPost.mockReset().mockResolvedValue({ transactionId: 'ft-1' })
  h.audit.mockReset()
  for (const k of Object.keys(h.tx)) delete h.tx[k]
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    inventoryPolicy: {
      findFirst: vi.fn(async () => policy),
      findUnique: vi.fn(async () => null),
      findUniqueOrThrow: vi.fn(async () => ({ id: 'ip-2', revision: 2, label: 'x', status: 'ACTIVE', method: 'FIFO', scope: 'ALL', categories: [], reason: null, proposedByUid: 'p', proposedAt: new Date(), decidedByUid: null, decidedAt: null, decisionNote: null })),
      create: vi.fn(async ({ data }: Row) => ({ id: 'ip-new', revision: 2, proposedAt: new Date(), decidedByUid: null, decidedAt: null, decisionNote: null, ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    inventoryItem: {
      findUnique: vi.fn(async () => item),
      findMany: vi.fn(async () => [{ id: 'it-1', itemCode: 'PEN', name: 'Pens', category: 'STATIONERY', unitOfMeasure: 'box' }]),
    },
    inventoryTransaction: { findMany: vi.fn(async () => [{ transactionType: 'RECEIPT', quantity: '10.00', sourceRoomId: null, destinationRoomId: null }]) },
    inventoryValuationEntry: {
      findMany: vi.fn(async () => entries),
      create: vi.fn(async ({ data }: Row) => { const row = { id: `ve-${created.length + 1}`, ...data }; created.push(row); return row }),
    },
    inventoryGrniLine: { create: vi.fn(async () => ({})) },
  })
}
beforeEach(install)

const receipt = () => valueReceipt(h.tx as never, { itemId: 'it-1', quantity: 10, unitPrice: '100.00', inventoryTransactionId: 'invtx-12345678', goodsReceiptLineId: 'grl-1', actorUid: 'store', actorRole: 'storekeeper' })

describe('when valuation does nothing', () => {
  it('is off while the new expenses process is off', async () => {
    h.v2.on = false
    expect(await receipt()).toBeNull()
    expect(await valueIssue(h.tx as never, { itemId: 'it-1', quantity: 1, inventoryTransactionId: 't', actorUid: 'u' })).toBeNull()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('does nothing without an active policy or for an item outside the policy', async () => {
    policy = null
    expect(await receipt()).toBeNull()
    policy = { ...POLICY, scope: 'CATEGORIES', categories: ['CLEANING'] }
    expect(await receipt()).toBeNull()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})

describe('a receipt', () => {
  it('debits stores inventory and credits goods received not invoiced at the order price, and opens an accrual', async () => {
    await receipt()
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'INVENTORY_ADJUSTMENT', sourceType: 'STOCK_MOVEMENT', eventKey: 'RECEIPT', direction: 'NONE' })
    expect(line('1210')).toMatchObject({ debit: 1000 })
    expect(line('2400')).toMatchObject({ credit: 1000 })
    expect(created[0]).toMatchObject({ kind: 'RECEIPT', itemId: 'it-1', goodsReceiptLineId: 'grl-1', financialTransactionId: 'ft-1' })
    expect(Number(created[0]!.valueChange)).toBe(1000)
    expect(h.tx.inventoryGrniLine.create).toHaveBeenCalledWith({ data: expect.objectContaining({ goodsReceiptLineId: 'grl-1', valuationEntryId: 've-1' }) })
  })

  it('posts nothing for a receipt worth nothing', async () => {
    expect(await valueReceipt(h.tx as never, { itemId: 'it-1', quantity: 10, unitPrice: 0, inventoryTransactionId: 't', goodsReceiptLineId: 'g', actorUid: 'u' })).toBeNull()
  })
})

describe('an issue and a write-off', () => {
  beforeEach(() => { entries = [{ kind: 'RECEIPT', quantity: '10.00', valueChange: '1000.00' }] })

  it('costs an issue at the weighted average: Dr inventory consumed, Cr stores inventory', async () => {
    const r = await valueIssue(h.tx as never, { itemId: 'it-1', quantity: 4, inventoryTransactionId: 'invtx-aaaaaaaa', actorUid: 'store' })
    expect(r?.transactionId).toBe('ft-1')
    expect(line('5310')).toMatchObject({ debit: 400 })
    expect(line('1210')).toMatchObject({ credit: 400 })
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ eventKey: 'ISSUE' })
    expect(created[0]).toMatchObject({ kind: 'ISSUE' })
    expect(Number(created[0]!.quantity)).toBe(-4)
    expect(Number(created[0]!.valueChange)).toBe(-400)
  })

  it('books a write-off to inventory losses', async () => {
    await valueWriteOff(h.tx as never, { itemId: 'it-1', quantity: 2, inventoryTransactionId: 'invtx-bbbbbbbb', actorUid: 'store', reason: 'Water damage' })
    expect(line('5930')).toMatchObject({ debit: 200 })
    expect(line('1210')).toMatchObject({ credit: 200 })
    expect(created[0]).toMatchObject({ kind: 'WRITE_OFF', note: 'Water damage' })
  })

  it('costs only the valued part when more is issued than was ever valued', async () => {
    const r = await valueIssue(h.tx as never, { itemId: 'it-1', quantity: 25, inventoryTransactionId: 'invtx-cccccccc', actorUid: 'store' })
    expect(line('5310')).toMatchObject({ debit: 1000 })
    expect(Number(r!.uncosted)).toBe(15)
  })

  it('never invents a cost for an item that was never valued', async () => {
    entries = []
    expect(await valueIssue(h.tx as never, { itemId: 'it-1', quantity: 4, inventoryTransactionId: 'invtx-dddddddd', actorUid: 'store' })).toBeNull()
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})

describe('the policy', () => {
  const propose = (over: Row = {}) => proposePolicy({ label: 'Mine', method: 'FIFO', scope: 'ALL', ...over } as never, 'fin', 'finance')

  it('proposes a revision that waits for approval', async () => {
    const view = await propose()
    expect(view.status).toBe('PROPOSED')
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.inventory_policy_proposed' }))
  })

  it('refuses an unknown method, categories without the categories scope, and the categories scope with none', async () => {
    expect((await err(propose({ method: 'LIFO' })))?.code).toBe('VALIDATION_ERROR')
    expect((await err(propose({ categories: ['FOOD'] })))?.code).toBe('VALIDATION_ERROR')
    expect((await err(propose({ scope: 'CATEGORIES', categories: [] })))?.code).toBe('VALIDATION_ERROR')
    expect(h.tx.inventoryPolicy.create).not.toHaveBeenCalled()
  })

  it('turns a second waiting proposal into a plain conflict', async () => {
    h.tx.inventoryPolicy.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    expect((await err(propose()))?.code).toBe('STATE_CONFLICT')
  })

  it('cannot be approved by its proposer, a rejection needs a reason, and approval supersedes the active one', async () => {
    h.tx.inventoryPolicy.findUnique.mockResolvedValue({ id: 'ip-2', status: 'PROPOSED', proposedByUid: 'fin', revision: 2 })
    expect((await err(decidePolicy('ip-2', 'APPROVE', undefined, 'fin', 'finance')))?.code).toBe('SEGREGATION_OF_DUTIES')
    expect((await err(decidePolicy('ip-2', 'REJECT', ' ', 'boss', 'high_rank')))?.code).toBe('REASON_REQUIRED')
    await decidePolicy('ip-2', 'APPROVE', 'ok', 'boss', 'high_rank')
    expect(h.tx.inventoryPolicy.updateMany).toHaveBeenNthCalledWith(1, { where: { status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } })
  })
})

describe('the opening valuation', () => {
  it('values the unvalued quantity at the unit cost given: Dr stores inventory, Cr opening balance equity', async () => {
    const r = await postOpeningValuation([{ itemId: 'it-1', unitCost: '50.00' }], 'boss', 'high_rank')
    expect(r).toMatchObject({ transactionId: 'ft-1', items: 1, total: '500.00' }) // 10 on hand, none valued
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ eventKey: 'OPENING', approvedByUid: 'boss' })
    expect(line('1210')).toMatchObject({ debit: 500 })
    expect(line('3100')).toMatchObject({ credit: 500 })
    expect(created[0]).toMatchObject({ kind: 'OPENING', itemId: 'it-1' })
    expect(Number(created[0]!.quantity)).toBe(10)
  })

  it('refuses an empty list, a repeated item, a missing cost, an item with nothing unvalued, and valuation being off', async () => {
    expect((await err(postOpeningValuation([], 'boss', 'high_rank')))?.code).toBe('VALIDATION_ERROR')
    expect((await err(postOpeningValuation([{ itemId: 'it-1', unitCost: 1 }, { itemId: 'it-1', unitCost: 1 }], 'boss', 'high_rank')))?.code).toBe('DUPLICATE_LINE')
    expect((await err(postOpeningValuation([{ itemId: 'it-1', unitCost: 0 }], 'boss', 'high_rank')))?.code).toBe('VALIDATION_ERROR')
    expect((await err(postOpeningValuation([{ itemId: 'other', unitCost: 5 }], 'boss', 'high_rank')))?.code).toBe('VALIDATION_ERROR')
    entries = [{ kind: 'RECEIPT', quantity: '10.00', valueChange: '1000.00' }] // everything valued already
    expect((await err(postOpeningValuation([{ itemId: 'it-1', unitCost: 5 }], 'boss', 'high_rank')))?.code).toBe('VALIDATION_ERROR')
    h.v2.on = false
    expect((await err(postOpeningValuation([{ itemId: 'it-1', unitCost: 5 }], 'boss', 'high_rank')))?.code).toBe('NOT_CONFIGURED')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})
