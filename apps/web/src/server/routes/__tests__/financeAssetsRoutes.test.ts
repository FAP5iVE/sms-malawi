// @vitest-environment node
/**
 * financeAssetsRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 / P8-06.
 *
 * The real /finance-assets and /finance-stock-value routers behind a stand-in sign-in, services mocked. They prove who may call
 * each route (view / manage / approve), that a bad body is refused before the service is reached, and what the service is passed.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({
  assets: {
    getRegisterSummary: vi.fn(), listRecords: vi.fn(), listPendingCapitalisations: vi.fn(), listCapitalisable: vi.fn(), listOpenDisposals: vi.fn(),
    listPolicies: vi.fn(), requestCapitalisation: vi.fn(), decideCapitalisation: vi.fn(), requestDisposal: vi.fn(), decideDisposal: vi.fn(),
    proposePolicy: vi.fn(), decidePolicy: vi.fn(),
  },
  dep: { listRunnablePeriods: vi.fn(), previewRun: vi.fn(), listRuns: vi.fn(), getRun: vi.fn(), postRun: vi.fn(), reverseRun: vi.fn() },
  stock: {
    getStockValueReport: vi.fn(), getGrniSummary: vi.fn(), listPolicies: vi.fn(), listUnvalued: vi.fn(), proposePolicy: vi.fn(),
    decidePolicy: vi.fn(), postOpeningValuation: vi.fn(),
  },
}))

vi.mock('@/lib/verifyAuth', () => ({
  verifyAuth: (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
    const role = req.headers['x-test-role']
    req.user = { uid: `uid-${role}`, role, superUser: role === 'alpha_admin' }
    next()
  },
  requireRole: () => (_q: unknown, _s: unknown, next: () => void) => next(),
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimit: () => (_q: unknown, _s: unknown, next: () => void) => next() }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('@prisma/client', () => ({ Prisma: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/fixedAssetService', () => h.assets)
vi.mock('@/server/services/depreciationService', () => h.dep)
vi.mock('@/server/services/inventoryValuationService', () => h.stock)

import express from 'express'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { financeAssetsRouter } from '../financeAssets'
import { financeInventoryValueRouter } from '../financeInventoryValue'

let server: Server
let base = ''

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/finance-assets', financeAssetsRouter)
  app.use('/finance-stock-value', financeInventoryValueRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
beforeEach(() => vi.resetAllMocks())

async function call(method: 'GET' | 'POST', path: string, role: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'x-test-role': role, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const VIEW = ['finance', 'high_rank', 'admin']
const NOT_VIEW = ['teacher', 'academic', 'hr', 'library', 'student']

describe('viewing', () => {
  const gets: Array<[string, () => { mockResolvedValue: (v: unknown) => unknown }]> = [
    ['/finance-assets/summary', () => h.assets.getRegisterSummary],
    ['/finance-assets/records', () => h.assets.listRecords],
    ['/finance-assets/records/pending', () => h.assets.listPendingCapitalisations],
    ['/finance-assets/disposals/open', () => h.assets.listOpenDisposals],
    ['/finance-assets/policies', () => h.assets.listPolicies],
    ['/finance-assets/depreciation/periods', () => h.dep.listRunnablePeriods],
    ['/finance-assets/depreciation/runs', () => h.dep.listRuns],
    ['/finance-stock-value/report', () => h.stock.getStockValueReport],
    ['/finance-stock-value/grni', () => h.stock.getGrniSummary],
    ['/finance-stock-value/unvalued', () => h.stock.listUnvalued],
    ['/finance-stock-value/policies', () => h.stock.listPolicies],
  ]

  it.each(gets)('%s is open to Finance, High Rank and Admin and closed to everyone else', async (path, mock) => {
    mock().mockResolvedValue({ ok: true })
    for (const role of VIEW) await expect(call('GET', path, role)).resolves.toMatchObject({ status: 200, body: { ok: true } })
    for (const role of NOT_VIEW) await expect(call('GET', path, role)).resolves.toMatchObject({ status: 403 })
  })

  it('passes the status filter and the period to the services', async () => {
    h.assets.listRecords.mockResolvedValue([])
    await call('GET', '/finance-assets/records?status=ACTIVE', 'finance')
    expect(h.assets.listRecords).toHaveBeenCalledWith({ status: 'ACTIVE' })
    h.dep.previewRun.mockResolvedValue({ assetCount: 0 })
    await call('GET', '/finance-assets/depreciation/preview?periodId=p1', 'finance')
    expect(h.dep.previewRun).toHaveBeenCalledWith('p1')
  })

  it('keeps the list of assets that can be capitalised for the people who can capitalise them', async () => {
    h.assets.listCapitalisable.mockResolvedValue([])
    await expect(call('GET', '/finance-assets/records/capitalisable', 'finance')).resolves.toMatchObject({ status: 200 })
    for (const role of ['high_rank', 'admin']) await expect(call('GET', '/finance-assets/records/capitalisable', role)).resolves.toMatchObject({ status: 403 })
  })

  it('answers 404 for a run that does not exist', async () => {
    h.dep.getRun.mockRejectedValue(new FinancialError('NOT_FOUND', 404, 'Depreciation run not found.'))
    await expect(call('GET', '/finance-assets/depreciation/runs/nope', 'finance')).resolves.toMatchObject({ status: 404 })
  })
})

describe('asking: Finance only', () => {
  const capitalise = { assetId: 'a1', kind: 'OPENING', cost: '120000.00', openingAccumulated: '30000.00', remainingLifeMonths: 9 }
  const dispose = { recordId: 'r1', kind: 'SALE', disposalDate: '2026-12-01', proceeds: '25000.00', financialAccountId: 'cash', reason: 'Sold at auction' }
  const policy = { label: 'Mine', capitalisationThreshold: '50000', rules: {} }

  it('lets Finance request a capitalisation, a disposal and a depreciation run, as themselves', async () => {
    h.assets.requestCapitalisation.mockResolvedValue({ id: 'rec-1' })
    h.assets.requestDisposal.mockResolvedValue({ id: 'rec-1' })
    h.dep.postRun.mockResolvedValue({ id: 'run-1' })
    await expect(call('POST', '/finance-assets/records', 'finance', capitalise)).resolves.toMatchObject({ status: 201 })
    expect(h.assets.requestCapitalisation).toHaveBeenCalledWith(capitalise, 'uid-finance', 'finance')
    await expect(call('POST', '/finance-assets/disposals', 'finance', dispose)).resolves.toMatchObject({ status: 201 })
    expect(h.assets.requestDisposal).toHaveBeenCalledWith(dispose, 'uid-finance', 'finance')
    await expect(call('POST', '/finance-assets/depreciation/runs', 'finance', { periodId: 'p1' })).resolves.toMatchObject({ status: 201 })
    expect(h.dep.postRun).toHaveBeenCalledWith('p1', 'uid-finance', 'finance')
  })

  it.each([
    ['/finance-assets/records', capitalise], ['/finance-assets/disposals', dispose], ['/finance-assets/policies', policy],
    ['/finance-assets/depreciation/runs', { periodId: 'p1' }], ['/finance-stock-value/policies', { label: 'Mine', method: 'FIFO', scope: 'ALL' }],
  ])('refuses High Rank, Admin and others on POST %s, so the approver is never also the asker', async (path, body) => {
    for (const role of ['high_rank', 'admin', 'teacher', 'hr']) {
      await expect(call('POST', path, role, body)).resolves.toMatchObject({ status: 403 })
    }
    for (const fn of [h.assets.requestCapitalisation, h.assets.requestDisposal, h.assets.proposePolicy, h.dep.postRun, h.stock.proposePolicy]) {
      expect(fn).not.toHaveBeenCalled()
    }
  })

  it('refuses a bad body before the service is reached', async () => {
    await expect(call('POST', '/finance-assets/records', 'finance', { ...capitalise, kind: 'PROCUREMENT' })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/records', 'finance', { ...capitalise, cost: '12.345' })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/records', 'finance', { ...capitalise, surprise: true })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/disposals', 'finance', { ...dispose, disposalDate: '2026-02-30' })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/disposals', 'finance', { ...dispose, reason: 'x' })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/depreciation/runs', 'finance', {})).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-stock-value/policies', 'finance', { label: 'Mine', method: 'LIFO', scope: 'ALL' })).resolves.toMatchObject({ status: 400 })
    expect(h.assets.requestCapitalisation).not.toHaveBeenCalled()
    expect(h.assets.requestDisposal).not.toHaveBeenCalled()
    expect(h.dep.postRun).not.toHaveBeenCalled()
    expect(h.stock.proposePolicy).not.toHaveBeenCalled()
  })

  it('reports a refusal from the service with its own status', async () => {
    h.assets.requestCapitalisation.mockRejectedValue(new FinancialError('STATE_CONFLICT', 409, 'This asset is already on the fixed-asset register.'))
    await expect(call('POST', '/finance-assets/records', 'finance', capitalise)).resolves.toMatchObject({ status: 409 })
  })
})

describe('deciding: High Rank only', () => {
  it('lets High Rank approve and reject, passing the note and who decided', async () => {
    h.assets.decideCapitalisation.mockResolvedValue({ status: 'ACTIVE' })
    h.assets.decideDisposal.mockResolvedValue({ status: 'ACTIVE' })
    h.assets.decidePolicy.mockResolvedValue({ status: 'ACTIVE' })
    h.stock.decidePolicy.mockResolvedValue({ status: 'ACTIVE' })
    await call('POST', '/finance-assets/records/r1/approve', 'high_rank', { note: 'ok' })
    expect(h.assets.decideCapitalisation).toHaveBeenCalledWith('r1', 'APPROVE', 'ok', 'uid-high_rank', 'high_rank')
    await call('POST', '/finance-assets/records/r1/reject', 'high_rank', { note: 'wrong asset' })
    expect(h.assets.decideCapitalisation).toHaveBeenCalledWith('r1', 'REJECT', 'wrong asset', 'uid-high_rank', 'high_rank')
    await call('POST', '/finance-assets/disposals/d1/approve', 'high_rank', {})
    expect(h.assets.decideDisposal).toHaveBeenCalledWith('d1', 'APPROVE', undefined, 'uid-high_rank', 'high_rank')
    await call('POST', '/finance-assets/policies/p1/approve', 'high_rank', {})
    expect(h.assets.decidePolicy).toHaveBeenCalledWith('p1', 'APPROVE', undefined, 'uid-high_rank', 'high_rank')
    await call('POST', '/finance-stock-value/policies/p1/reject', 'high_rank', { note: 'not yet' })
    expect(h.stock.decidePolicy).toHaveBeenCalledWith('p1', 'REJECT', 'not yet', 'uid-high_rank', 'high_rank')
  })

  it.each([
    '/finance-assets/records/r1/approve', '/finance-assets/records/r1/reject', '/finance-assets/disposals/d1/approve', '/finance-assets/disposals/d1/reject',
    '/finance-assets/policies/p1/approve', '/finance-assets/policies/p1/reject', '/finance-stock-value/policies/p1/approve', '/finance-stock-value/policies/p1/reject',
  ])('refuses Finance and Admin on POST %s', async (path) => {
    for (const role of ['finance', 'admin', 'teacher']) await expect(call('POST', path, role, { note: 'a reason' })).resolves.toMatchObject({ status: 403 })
    for (const fn of [h.assets.decideCapitalisation, h.assets.decideDisposal, h.assets.decidePolicy, h.stock.decidePolicy]) expect(fn).not.toHaveBeenCalled()
  })

  it('requires a reason to reject', async () => {
    await expect(call('POST', '/finance-assets/records/r1/reject', 'high_rank', {})).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/disposals/d1/reject', 'high_rank', { note: 'x' })).resolves.toMatchObject({ status: 400 })
    expect(h.assets.decideCapitalisation).not.toHaveBeenCalled()
    expect(h.assets.decideDisposal).not.toHaveBeenCalled()
  })

  it('lets High Rank reverse a depreciation run with a reason, and no one else', async () => {
    h.dep.reverseRun.mockResolvedValue({ status: 'REVERSED' })
    await expect(call('POST', '/finance-assets/depreciation/runs/run-1/reverse', 'high_rank', { reason: 'Wrong lives' })).resolves.toMatchObject({ status: 200 })
    expect(h.dep.reverseRun).toHaveBeenCalledWith('run-1', 'Wrong lives', 'uid-high_rank', 'high_rank')
    await expect(call('POST', '/finance-assets/depreciation/runs/run-1/reverse', 'high_rank', {})).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-assets/depreciation/runs/run-1/reverse', 'finance', { reason: 'Wrong lives' })).resolves.toMatchObject({ status: 403 })
    expect(h.dep.reverseRun).toHaveBeenCalledTimes(1)
  })

  it('lets only High Rank post the opening valuation, with positive costs', async () => {
    h.stock.postOpeningValuation.mockResolvedValue({ items: 1 })
    const body = { lines: [{ itemId: 'it-1', unitCost: '50.00' }] }
    await expect(call('POST', '/finance-stock-value/opening', 'high_rank', body)).resolves.toMatchObject({ status: 201 })
    expect(h.stock.postOpeningValuation).toHaveBeenCalledWith(body.lines, 'uid-high_rank', 'high_rank')
    await expect(call('POST', '/finance-stock-value/opening', 'finance', body)).resolves.toMatchObject({ status: 403 })
    await expect(call('POST', '/finance-stock-value/opening', 'high_rank', { lines: [{ itemId: 'it-1', unitCost: '0' }] })).resolves.toMatchObject({ status: 400 })
    await expect(call('POST', '/finance-stock-value/opening', 'high_rank', { lines: [] })).resolves.toMatchObject({ status: 400 })
    expect(h.stock.postOpeningValuation).toHaveBeenCalledTimes(1)
  })
})

describe('what the routers offer', () => {
  const routes = (router: unknown) => (router as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
    .flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).map((m) => m.toUpperCase()) : []))

  it('has no route that edits or deletes: money moves only through approved requests', () => {
    for (const router of [financeAssetsRouter, financeInventoryValueRouter]) {
      const methods = routes(router)
      expect(methods.every((m) => m === 'GET' || m === 'POST')).toBe(true)
    }
  })
})
