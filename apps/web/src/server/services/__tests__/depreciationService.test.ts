// @vitest-environment node
/**
 * depreciationService.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05.
 *
 * Mocked database. Under test: which months may be posted, the single entry a run posts (Dr 5500 / Cr 1410), what happens to each
 * asset's accumulated figure and status, and the rules for reversing. The arithmetic itself is proven in depreciationMath.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const h = vi.hoisted(() => ({
  tx: {} as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  recordAndPost: vi.fn(),
  reverseAndPost: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/prisma', () => ({ prisma: h.tx }))
vi.mock('@/server/services/auditService', () => ({ recordFinancial: h.audit }))
vi.mock('@/server/services/financialRegisterService', () => ({ recordAndPost: h.recordAndPost, reverseAndPost: h.reverseAndPost }))
// Plain functions (the project config resets vi.fn() implementations between tests) and a local error: the real FinancialError import
// would be circular here.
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

import { postRun, reverseRun } from '../depreciationService'

const err = async (p: Promise<unknown>) => {
  try { await p } catch (e) { return e as { code?: string; message: string } }
  return undefined
}

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)
const OCT = { id: 'p-oct', startDate: d('2026-10-01'), endDate: d('2026-10-31'), status: 'OPEN', depreciationRuns: [] as Row[] }
const SEP = { id: 'p-sep', startDate: d('2026-09-01'), endDate: d('2026-09-30'), status: 'OPEN', depreciationRuns: [] as Row[] }

const record = (over: Row = {}): Row => ({
  id: 'rec-1', status: 'ACTIVE', method: 'STRAIGHT_LINE', usefulLifeMonths: 12, annualRatePercent: null,
  cost: '120000.00', residualValue: '0.00', openingAccumulated: '0.00', accumulatedDepreciation: '0.00',
  depreciateFrom: d('2026-10-01'), createdAt: new Date(), asset: { name: 'Desk', assetTag: 'T1' }, ...over,
})

let period: Row
let earlier: Row[]
let due: Row[]
let postedRun: Row | null
let runs: Row[]

function install() {
  period = OCT; earlier = []; due = [record()]; postedRun = null; runs = []
  h.recordAndPost.mockReset().mockResolvedValue({ transactionId: 'ft-1' })
  h.reverseAndPost.mockReset().mockResolvedValue({ transactionId: 'ft-rev' })
  h.audit.mockReset()
  for (const k of Object.keys(h.tx)) delete h.tx[k]
  Object.assign(h.tx, {
    $queryRaw: vi.fn(async () => []),
    financialPeriod: {
      findUnique: vi.fn(async () => period),
      findMany: vi.fn(async () => earlier),
    },
    fixedAssetPolicy: { findFirst: vi.fn(async () => ({ revision: 3 })) },
    depreciationRun: {
      findFirst: vi.fn(async ({ where }: Row) => (where.periodEnd ? runs.find((r) => r.status === 'POSTED' && r.periodEnd > where.periodEnd.gt) ?? null : postedRun)),
      create: vi.fn(async ({ data }: Row) => ({ id: 'run-new', runNumber: 7, postedAt: new Date(), reversedAt: null, reversalReason: null, ...data })),
      update: vi.fn(async ({ data }: Row) => ({ id: 'run-new', runNumber: 7, periodId: 'p-oct', periodEnd: OCT.endDate, status: 'POSTED', assetCount: 1, totalAmount: '10000.00', policyRevision: 3, postedByUid: 'fin', postedAt: new Date(), reversedAt: null, reversalReason: null, ...data })),
      findUnique: vi.fn(async ({ where }: Row) => runs.find((r) => r.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: Row) => ({ ...runs.find((r) => r.id === where.id)!, status: 'REVERSED' })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    depreciationLine: { createMany: vi.fn(async () => ({ count: 1 })) },
    fixedAssetRecord: {
      count: vi.fn(async () => due.length),
      findMany: vi.fn(async ({ where }: Row) => (where.id ? due.filter((r) => where.id.in.includes(r.id)) : due)),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    financialTransaction: { findUniqueOrThrow: vi.fn(async () => ({ journalEntryId: 'je-1' })) },
  })
}

beforeEach(install)

describe('posting a run', () => {
  it('refuses a month that has not ended, one that is not open, and a missing one', async () => {
    period = { ...OCT, endDate: new Date(Date.now() + 86_400_000) }
    expect((await err(postRun('p-oct', 'fin', 'finance')))?.code).toBe('PERIOD_NOT_ENDED')
    period = { ...OCT, status: 'SOFT_CLOSED' }
    expect((await err(postRun('p-oct', 'fin', 'finance')))?.code).toBe('PERIOD_CLOSED')
    // The period's end date is a calendar date: on its last day the month is not over, whatever the time of day.
    period = { ...OCT, endDate: new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000) }
    expect((await err(postRun('p-oct', 'fin', 'finance')))?.code).toBe('PERIOD_NOT_ENDED')
    h.tx.financialPeriod.findUnique.mockResolvedValue(null)
    expect((await err(postRun('nope', 'fin', 'finance')))?.code).toBe('NOT_FOUND')
    expect(h.recordAndPost).not.toHaveBeenCalled()
  })

  it('refuses a month that already has a run', async () => {
    postedRun = { runNumber: 4 }
    const e = await err(postRun('p-oct', 'fin', 'finance'))
    expect(e?.code).toBe('ALREADY_POSTED')
    expect(e?.message).toContain('run 4')
  })

  it('makes an earlier month with something to depreciate go first', async () => {
    earlier = [SEP]
    const e = await err(postRun('p-oct', 'fin', 'finance'))
    expect(e?.code).toBe('STATE_CONFLICT')
    expect(e?.message).toContain('September 2026')
  })

  it('does not insist on an earlier month that had nothing to depreciate', async () => {
    earlier = [SEP]
    h.tx.fixedAssetRecord.count.mockResolvedValue(0)
    await expect(postRun('p-oct', 'fin', 'finance')).resolves.toMatchObject({ status: 'POSTED' })
  })

  it('refuses when there is nothing to depreciate', async () => {
    due = []
    expect((await err(postRun('p-oct', 'fin', 'finance')))?.code).toBe('VALIDATION_ERROR')
  })

  it('posts one entry, Dr depreciation expense / Cr accumulated depreciation, dated the last day of the month', async () => {
    due = [record(), record({ id: 'rec-2', cost: '60000.00', usefulLifeMonths: 12 })]
    await postRun('p-oct', 'fin', 'finance')
    expect(h.recordAndPost).toHaveBeenCalledTimes(1)
    const [, event, plan] = h.recordAndPost.mock.calls[0]!
    expect(event).toMatchObject({ type: 'ASSET_DEPRECIATION', sourceType: 'DEPRECIATION_RUN', eventKey: 'RUN', direction: 'NONE', occurredAt: OCT.endDate })
    expect(plan.reference).toBe('DEP-2026-10')
    expect(plan.lines).toEqual([
      expect.objectContaining({ accountCode: '5500', debit: 15000 }),
      expect.objectContaining({ accountCode: '1410', credit: 15000 }),
    ])
    const lines = h.tx.depreciationLine.createMany.mock.calls[0]![0].data as Row[]
    expect(lines).toHaveLength(2)
    expect(lines.map((l) => Number(l.amount))).toEqual([10000, 5000])
  })

  it('moves each asset forward by its own amount, only from the figure it read', async () => {
    // Depreciating since July at 10,000 a month: 30,000 after September, 40,000 after October.
    due = [record({ depreciateFrom: d('2026-07-01'), accumulatedDepreciation: '30000.00' })]
    await postRun('p-oct', 'fin', 'finance')
    const call = h.tx.fixedAssetRecord.updateMany.mock.calls[0]![0]
    expect(call.where).toMatchObject({ id: 'rec-1', status: 'ACTIVE', accumulatedDepreciation: '30000.00' })
    expect(Number(call.data.accumulatedDepreciation)).toBe(40000)
    expect(call.data.status).toBeUndefined()
  })

  it('marks an asset FULLY_DEPRECIATED when the run takes it to its residual value', async () => {
    // A ten-month life from January: October is the tenth and last month.
    due = [record({ depreciateFrom: d('2026-01-01'), usefulLifeMonths: 10, accumulatedDepreciation: '108000.00' })]
    await postRun('p-oct', 'fin', 'finance')
    const call = h.tx.fixedAssetRecord.updateMany.mock.calls[0]![0]
    expect(Number(call.data.accumulatedDepreciation)).toBe(120000)
    expect(call.data.status).toBe('FULLY_DEPRECIATED')
  })

  it('turns an asset that changed underneath it into a conflict', async () => {
    h.tx.fixedAssetRecord.updateMany.mockResolvedValue({ count: 0 })
    expect((await err(postRun('p-oct', 'fin', 'finance')))?.code).toBe('STATE_CONFLICT')
  })

  it('audits the run', async () => {
    await postRun('p-oct', 'fin', 'finance')
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.depreciation_posted', entityType: 'DepreciationRun' }))
  })
})

describe('reversing a run', () => {
  const RUN = { id: 'run-1', runNumber: 5, periodId: 'p-oct', assetCount: 1, policyRevision: 3, postedAt: new Date(), reversedAt: null, reversalReason: null, status: 'POSTED', periodEnd: OCT.endDate, totalAmount: '10000.00', postedByUid: 'fin', financialTransactionId: 'ft-1', lines: [{ recordId: 'rec-1', amount: '10000.00' }] }
  beforeEach(() => { runs = [{ ...RUN }]; due = [record({ accumulatedDepreciation: '50000.00' })] })

  it('needs a reason', async () => {
    expect((await err(reverseRun('run-1', '  ', 'boss', 'high_rank')))?.code).toBe('REASON_REQUIRED')
  })

  it('cannot be done by the person who posted it', async () => {
    expect((await err(reverseRun('run-1', 'Wrong lives', 'fin', 'finance')))?.code).toBe('SEGREGATION_OF_DUTIES')
    expect(h.reverseAndPost).not.toHaveBeenCalled()
  })

  it('cannot reverse a run that is already reversed', async () => {
    runs = [{ ...RUN, status: 'REVERSED' }]
    expect((await err(reverseRun('run-1', 'Again', 'boss', 'high_rank')))?.code).toBe('ALREADY_REVERSED')
  })

  it('only reverses the latest run', async () => {
    runs = [{ ...RUN }, { ...RUN, id: 'run-2', runNumber: 6, periodEnd: d('2026-11-30') }]
    const e = await err(reverseRun('run-1', 'Wrong lives', 'boss', 'high_rank'))
    expect(e?.code).toBe('STATE_CONFLICT')
    expect(e?.message).toContain('run 6')
  })

  it('refuses once one of its assets has been disposed of', async () => {
    due = [record({ status: 'DISPOSED', accumulatedDepreciation: '50000.00' })]
    const e = await err(reverseRun('run-1', 'Wrong lives', 'boss', 'high_rank'))
    expect(e?.code).toBe('STATE_CONFLICT')
    expect(e?.message).toContain('disposed')
    expect(h.reverseAndPost).not.toHaveBeenCalled()
  })

  it('reverses the entry, takes each asset back by its line and reactivates it', async () => {
    due = [record({ status: 'FULLY_DEPRECIATED', accumulatedDepreciation: '120000.00' })]
    await reverseRun('run-1', 'Wrong lives', 'boss', 'high_rank')
    expect(h.reverseAndPost).toHaveBeenCalledWith(h.tx, expect.objectContaining({ originalTransactionId: 'ft-1', journalEntryId: 'je-1', reason: 'Wrong lives' }))
    const call = h.tx.fixedAssetRecord.updateMany.mock.calls[0]![0]
    expect(Number(call.data.accumulatedDepreciation)).toBe(110000)
    expect(call.data.status).toBe('ACTIVE')
    expect(h.tx.depreciationRun.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'run-1', status: 'POSTED' }, data: expect.objectContaining({ status: 'REVERSED', reversalTransactionId: 'ft-rev' }),
    }))
    expect(h.audit).toHaveBeenCalledWith(h.tx, expect.objectContaining({ action: 'finance.depreciation_reversed' }))
  })
})
