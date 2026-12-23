// @vitest-environment node
/**
 * fixedAssetService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05.
 *
 * Mocked database: what is under test is the rules (who may decide, what is refused) and the lines each approval posts. The
 * database rules (CHECKs, unique indexes, the delete guard) are proven by the migration run and __integration__/fixedAssets.itest.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  tx: {} as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  recordAndPost: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost }))
vi.mock('@/server/lib/selfReview', () => ({
  // Plain functions: the project config resets vi.fn() implementations between tests. The error is a local stand-in with the same
  // `code`: importing the real FinancialError here would be circular (financialUnitOfWork imports selfReview), which is what hung this file.
  resolvePerson: async (_tx: unknown, uid: string) => ({ uid }),
  assertSegregation: (_rule: string, a: { uid: string }, b: { uid: string }, message: string) => {
    if (a.uid === b.uid) throw Object.assign(new Error(message), { code: 'SEGREGATION_OF_DUTIES', status: 403 })
  },
}))
vi.mock('@/server/lib/financialUnitOfWork', async () => {
  const actual = await vi.importActual<typeof import('../../lib/financialUnitOfWork')>('../../lib/financialUnitOfWork')
  return { ...actual, runFinancialTransaction: (_o: unknown, fn: (tx: unknown) => unknown) => fn(h.tx) }
})
vi.mock('@/server/services/accountMappingService', async () => {
  const { defaultCodeFor } = await import('@shared/constants/chartOfAccounts')
  return { createMappingResolver: () => ({ code: async (k: string) => defaultCodeFor(k as never) }) }
})

import {
  decideCapitalisation, decideDisposal, decidePolicy, proposePolicy, requestCapitalisation, requestDisposal,
} from '../fixedAssetService'
import { FIXED_ASSET_CATEGORIES } from '@shared/types/finance-assets'

const err = async (p: Promise<unknown>) => {
  try { await p } catch (e) { return e as { code?: string; status?: number; message: string } }
  return undefined
}

const goodRules = () => Object.fromEntries(FIXED_ASSET_CATEGORIES.map((c) => [c, { method: 'STRAIGHT_LINE', usefulLifeMonths: 60, residualPercent: 0 }]))
const ACTIVE_POLICY = { id: 'pol-1', revision: 1, status: 'ACTIVE', capitalisationThreshold: '100000.00', rules: goodRules() }

let records: Map<string, Row>
let disposals: Map<string, Row>

function install() {
  records = new Map(); disposals = new Map()
  h.recordAndPost.mockReset().mockResolvedValue({ transactionId: 'ft-1' })
  h.audit.mockReset()
  for (const k of Object.keys(h.tx)) delete h.tx[k]
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    fixedAssetPolicy: {
      findFirst: vi.fn(async () => ACTIVE_POLICY),
      findUnique: vi.fn(async () => null),
      findUniqueOrThrow: vi.fn(async () => ({ id: 'pol-2', revision: 2, label: 'x', status: 'ACTIVE', capitalisationThreshold: '1.00', rules: {}, proposedByUid: 'p', proposedAt: new Date(), decidedByUid: null, decidedAt: null, decisionNote: null, reason: null })),
      create: vi.fn(async ({ data }: Row) => ({ id: 'pol-new', revision: 2, proposedAt: new Date(), decidedByUid: null, decidedAt: null, decisionNote: null, ...data })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    depreciationRun: { findFirst: vi.fn(async () => null) },
    asset: {
      findUnique: vi.fn(async () => ({ id: 'a1', status: 'AVAILABLE', category: 'FURNITURE', fixedAssetRecord: null })),
      update: vi.fn(async () => ({})),
    },
    financialAccount: {
      findUnique: vi.fn(async ({ where }: Row) => where.id === 'cash' ? { status: 'ACTIVE', ledgerAccount: { code: '1000' } } : null),
    },
    fixedAssetRecord: {
      create: vi.fn(async ({ data }: Row) => {
        const row = { id: `rec-${records.size + 1}`, disposals: [], asset: { name: 'Desk', assetTag: 'T1' }, createdAt: new Date(), ...data }
        records.set(row.id, row)
        return row
      }),
      findUnique: vi.fn(async ({ where }: Row) => records.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => ({ ...records.get(where.id)!, disposals: [...disposals.values()].filter((d) => d.recordId === where.id), asset: { id: 'a1', name: 'Desk', assetTag: 'T1' } })),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = records.get(where.id)
        const allowed = typeof where.status === 'string' ? [where.status] : where.status.in
        if (!row || !allowed.includes(row.status)) return { count: 0 }
        Object.assign(row, data)
        return { count: 1 }
      }),
    },
    fixedAssetDisposal: {
      create: vi.fn(async ({ data }: Row) => { const row = { id: `dis-${disposals.size + 1}`, requestedAt: new Date(), ...data }; disposals.set(row.id, row); return row }),
      findUnique: vi.fn(async ({ where }: Row) => disposals.get(where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => disposals.get(where.id)),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const row = disposals.get(where.id)
        if (!row || row.status !== where.status) return { count: 0 }
        Object.assign(row, data)
        return { count: 1 }
      }),
    },
  })
}

beforeEach(install)

const lineOf = (call: number, code: string) => (h.recordAndPost.mock.calls[call]![2].lines as Row[]).find((l) => l.accountCode === code)

describe('the policy', () => {
  it('refuses rules with a category missing or a life of zero, naming what is wrong', async () => {
    const rules = goodRules() as Row
    delete rules.VEHICLE
    rules.FURNITURE.usefulLifeMonths = 0
    const e = await err(proposePolicy({ label: 'Mine', capitalisationThreshold: '50000', rules }, 'fin', 'finance'))
    expect(e?.code).toBe('VALIDATION_ERROR')
    expect(e?.message).toContain('VEHICLE')
    expect(e?.message).toContain('FURNITURE')
    expect(h.tx.fixedAssetPolicy.create).not.toHaveBeenCalled()
  })

  it('proposes a revision that waits for approval and audits it', async () => {
    const view = await proposePolicy({ label: 'Mine', capitalisationThreshold: '50000', rules: goodRules() }, 'fin', 'finance')
    expect(view.status).toBe('PROPOSED')
    expect(view.capitalisationThreshold).toBe('50000.00')
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.fixed_asset_policy_proposed' }))
  })

  it('turns a second waiting proposal into a plain conflict', async () => {
    h.tx.fixedAssetPolicy.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    expect((await err(proposePolicy({ label: 'Mine', capitalisationThreshold: '1', rules: goodRules() }, 'fin', 'finance')))?.code).toBe('STATE_CONFLICT')
  })

  it('cannot be approved by the person who proposed it, and a rejection needs a reason', async () => {
    h.tx.fixedAssetPolicy.findUnique.mockResolvedValue({ id: 'pol-2', status: 'PROPOSED', proposedByUid: 'fin', revision: 2 })
    expect((await err(decidePolicy('pol-2', 'APPROVE', undefined, 'fin', 'finance')))?.code).toBe('SEGREGATION_OF_DUTIES')
    expect((await err(decidePolicy('pol-2', 'REJECT', '  ', 'boss', 'high_rank')))?.code).toBe('REASON_REQUIRED')
  })

  it('supersedes the active revision when another approver approves', async () => {
    h.tx.fixedAssetPolicy.findUnique.mockResolvedValue({ id: 'pol-2', status: 'PROPOSED', proposedByUid: 'fin', revision: 2 })
    await decidePolicy('pol-2', 'APPROVE', 'ok', 'boss', 'high_rank')
    expect(h.tx.fixedAssetPolicy.updateMany).toHaveBeenNthCalledWith(1, { where: { status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } })
    expect(h.tx.fixedAssetPolicy.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { id: 'pol-2', status: 'PROPOSED' } }))
  })
})

describe('capitalising by hand', () => {
  const ask = (over: Row = {}) => requestCapitalisation({ assetId: 'a1', kind: 'OPENING', cost: '120000.00', openingAccumulated: '30000.00', remainingLifeMonths: 9, ...over } as never, 'fin', 'finance')

  it('writes a PENDING record with the policy terms and posts nothing', async () => {
    const view = await ask()
    expect(view.status).toBe('PENDING')
    expect(view.accumulatedDepreciation).toBe('30000.00')
    expect(view.usefulLifeMonths).toBe(9)
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses a bought asset, a zero cost, a future date, too much depreciation and an asset already registered', async () => {
    expect((await err(ask({ kind: 'PROCUREMENT' })))?.code).toBe('VALIDATION_ERROR')
    expect((await err(ask({ cost: '0' })))?.code).toBe('VALIDATION_ERROR')
    expect((await err(ask({ capitalisedAt: '2999-01-01' })))?.message).toContain('future')
    expect((await err(ask({ openingAccumulated: '130000.00' })))?.message).toContain('more than cost')
    h.tx.asset.findUnique.mockResolvedValue({ id: 'a1', status: 'AVAILABLE', category: 'FURNITURE', fixedAssetRecord: { id: 'x' } })
    expect((await err(ask()))?.code).toBe('STATE_CONFLICT')
  })

  it('posts Dr cost, Cr accumulated depreciation, Cr opening equity when another person approves', async () => {
    await ask()
    const view = await decideCapitalisation('rec-1', 'APPROVE', undefined, 'boss', 'high_rank')
    expect(view.status).toBe('ACTIVE')
    const call = h.recordAndPost.mock.calls[0]!
    expect(call[1]).toMatchObject({ type: 'ASSET_CAPITALISATION', sourceType: 'FIXED_ASSET', eventKey: 'CAPITALISATION', direction: 'NONE' })
    expect(lineOf(0, '1400')).toMatchObject({ debit: 120000 })
    expect(lineOf(0, '1410')).toMatchObject({ credit: 30000 })
    expect(lineOf(0, '3100')).toMatchObject({ credit: 90000 })
  })

  it('credits donated assets, not equity, for a donation', async () => {
    await ask({ kind: 'DONATION', openingAccumulated: undefined, remainingLifeMonths: undefined })
    await decideCapitalisation('rec-1', 'APPROVE', undefined, 'boss', 'high_rank')
    expect(lineOf(0, '4960')).toMatchObject({ credit: 120000 })
    expect(lineOf(0, '1410')).toBeUndefined()
  })

  it('cannot be approved by the requester, and an already decided request is a conflict', async () => {
    await ask()
    expect((await err(decideCapitalisation('rec-1', 'APPROVE', undefined, 'fin', 'finance')))?.code).toBe('SEGREGATION_OF_DUTIES')
    await decideCapitalisation('rec-1', 'REJECT', 'wrong asset', 'boss', 'high_rank')
    expect((await err(decideCapitalisation('rec-1', 'APPROVE', undefined, 'boss', 'high_rank')))?.code).toBe('STATE_CONFLICT')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })
})

describe('disposal', () => {
  async function registered(accumulated = '40000.00') {
    await requestCapitalisation({ assetId: 'a1', kind: 'OPENING', cost: '100000.00', openingAccumulated: accumulated, remainingLifeMonths: 12, capitalisedAt: '2026-01-01' } as never, 'fin', 'finance')
    await decideCapitalisation('rec-1', 'APPROVE', undefined, 'boss', 'high_rank')
    h.recordAndPost.mockClear()
  }
  const ask = (over: Row = {}) => requestDisposal({ recordId: 'rec-1', kind: 'SALE', disposalDate: '2026-12-01', proceeds: '25000.00', financialAccountId: 'cash', reason: 'Sold at auction', ...over } as never, 'fin', 'finance')

  it('asks for a reason, an account for the money, and no proceeds unless it is a sale', async () => {
    await registered()
    expect((await err(ask({ reason: ' ' })))?.code).toBe('REASON_REQUIRED')
    expect((await err(ask({ financialAccountId: undefined })))?.message).toContain('payment account')
    expect((await err(ask({ kind: 'WRITE_OFF' })))?.message).toContain('Only a sale')
  })

  it('posts a sale at a loss: Dr accumulated, Dr cash, Dr loss, Cr cost', async () => {
    await registered()
    await ask()
    const view = await decideDisposal('dis-1', 'APPROVE', undefined, 'boss', 'high_rank')
    expect(view.status).toBe('DISPOSED')
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ type: 'ASSET_DISPOSAL', direction: 'IN', amount: expect.anything(), financialAccountId: 'cash' })
    expect(lineOf(0, '1410')).toMatchObject({ debit: 40000 })
    expect(lineOf(0, '1000')).toMatchObject({ debit: 25000, financialAccountId: 'cash' })
    expect(lineOf(0, '5510')).toMatchObject({ debit: 35000 })
    expect(lineOf(0, '1400')).toMatchObject({ credit: 100000 })
    expect(h.tx.asset.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { status: 'DISPOSED' } })
    const lines = h.recordAndPost.mock.calls[0]![2].lines as Row[]
    expect(lines.reduce((s, l) => s + (l.debit ?? 0), 0)).toBe(lines.reduce((s, l) => s + (l.credit ?? 0), 0))
  })

  it('posts a gain on a sale above the carrying amount', async () => {
    await registered()
    await ask({ proceeds: '70000.00' })
    await decideDisposal('dis-1', 'APPROVE', undefined, 'boss', 'high_rank')
    expect(lineOf(0, '4950')).toMatchObject({ credit: 10000 })
  })

  it('marks a lost asset LOST and moves no money', async () => {
    await registered()
    await ask({ kind: 'LOST', proceeds: undefined, financialAccountId: undefined, reason: 'Stolen' })
    await decideDisposal('dis-1', 'APPROVE', undefined, 'boss', 'high_rank')
    expect(h.recordAndPost.mock.calls[0]![1]).toMatchObject({ direction: 'NONE' })
    expect(h.tx.asset.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { status: 'LOST' } })
    expect(lineOf(0, '5510')).toMatchObject({ debit: 60000 })
  })

  it('cannot be approved by the requester', async () => {
    await registered()
    await ask()
    expect((await err(decideDisposal('dis-1', 'APPROVE', undefined, 'fin', 'finance')))?.code).toBe('SEGREGATION_OF_DUTIES')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('keeps the record when a disposal is rejected', async () => {
    await registered()
    await ask()
    const view = await decideDisposal('dis-1', 'REJECT', 'Still in use', 'boss', 'high_rank')
    expect(view.status).toBe('ACTIVE')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses a second waiting disposal', async () => {
    await registered()
    h.tx.fixedAssetDisposal.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    expect((await err(ask()))?.code).toBe('STATE_CONFLICT')
  })
})
