// @vitest-environment node
/**
 * financeRepairRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-01/P9-02 (Part 5 §1.3: Finance runs a repair, High Rank approves it).
 *
 * The real /finance-repair router behind a stand-in sign-in. The service is mocked: these prove who may call each route,
 * what the service is passed, and how its failures are answered.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), run: vi.fn() }))
const b = vi.hoisted(() => ({
  listRepairBatches: vi.fn(), getRepairBatch: vi.fn(), prepareRepairBatch: vi.fn(), approveRepairBatch: vi.fn(),
  rejectRepairBatch: vi.fn(), cancelRepairBatch: vi.fn(), applyRepairBatch: vi.fn(), reverseRepairBatch: vi.fn(),
  listReviewItems: vi.fn(), syncReviewFromRules: vi.fn(), assignReviewItem: vi.fn(), resolveReviewItem: vi.fn(),
}))

const c = vi.hoisted(() => ({ getCutoverStatus: vi.fn(), prepareCutover: vi.fn() }))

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
vi.mock('@/server/services/repairService', () => ({
  listRepairScans: h.list, getRepairScan: h.get, runRepairScan: h.run,
}))
vi.mock('@/server/services/repairBatchService', () => b)
vi.mock('@/server/services/accrualCutoverService', () => c)

import express from 'express'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { financeRepairRouter } from '../financeRepair'

let server: Server
let base = ''

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/finance-repair', financeRepairRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
beforeEach(() => vi.resetAllMocks())

async function call(method: 'GET' | 'POST', path: string, role: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'x-test-role': role, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('GET /finance-repair/scans', () => {
  it.each(['finance', 'high_rank'])('is open to %s', async (role) => {
    h.list.mockResolvedValue({ scans: [] })
    await expect(call('GET', '/finance-repair/scans', role)).resolves.toMatchObject({ status: 200, body: { scans: [] } })
  })

  it.each(['admin', 'teacher', 'academic', 'hr', 'library'])('refuses %s', async (role) => {
    await expect(call('GET', '/finance-repair/scans', role)).resolves.toMatchObject({ status: 403 })
    expect(h.list).not.toHaveBeenCalled()
  })
})

describe('GET /finance-repair/scans/:id', () => {
  it.each(['finance', 'high_rank'])('gives %s the report and whether it still matches its hash', async (role) => {
    h.get.mockResolvedValue({ id: 's1', hashVerified: true })
    await expect(call('GET', '/finance-repair/scans/s1', role)).resolves.toMatchObject({ status: 200, body: { id: 's1', hashVerified: true } })
    expect(h.get).toHaveBeenCalledWith('s1')
  })

  it('refuses a role without the gate before the service is asked', async () => {
    await expect(call('GET', '/finance-repair/scans/s1', 'admin')).resolves.toMatchObject({ status: 403 })
    expect(h.get).not.toHaveBeenCalled()
  })

  it('answers 404 for a scan that does not exist', async () => {
    h.get.mockRejectedValue(new FinancialError('NOT_FOUND', 404, 'That repair scan does not exist.'))
    await expect(call('GET', '/finance-repair/scans/nope', 'finance')).resolves.toMatchObject({ status: 404 })
  })
})

describe('POST /finance-repair/scans', () => {
  it('lets Finance run a scan, as themselves, and answers 201', async () => {
    h.run.mockResolvedValue({ id: 's9', scanNumber: 9 })
    await expect(call('POST', '/finance-repair/scans', 'finance')).resolves.toMatchObject({ status: 201, body: { id: 's9', scanNumber: 9 } })
    expect(h.run).toHaveBeenCalledWith({ uid: 'uid-finance', role: 'finance' })
  })

  it.each(['high_rank', 'admin', 'teacher', 'hr', 'library'])('refuses %s, so the person who approves a repair is never the one who scanned', async (role) => {
    await expect(call('POST', '/finance-repair/scans', role)).resolves.toMatchObject({ status: 403 })
    expect(h.run).not.toHaveBeenCalled()
  })

  it('reports a failure in the service as an error answer', async () => {
    h.run.mockRejectedValue(new Error('database down'))
    expect((await call('POST', '/finance-repair/scans', 'finance')).status).toBeGreaterThanOrEqual(500)
  })
})

const PREPARE = { scanId: 's1', repairClass: 'A', ruleIds: ['RA-4'] }

/** Each batch and review step: who may call it, with a body it accepts, and the service call it makes. */
const STEPS: Array<[path: string, body: object, allowed: string, refused: string, fn: keyof typeof b]> = [
  ['/batches', PREPARE, 'finance', 'high_rank', 'prepareRepairBatch'],
  ['/batches/b1/approve', {}, 'high_rank', 'finance', 'approveRepairBatch'],
  ['/batches/b1/reject', { reason: 'wrong records' }, 'high_rank', 'finance', 'rejectRepairBatch'],
  ['/batches/b1/cancel', {}, 'finance', 'high_rank', 'cancelRepairBatch'],
  ['/batches/b1/apply', { backupReference: 'pre-P9-02-branch' }, 'finance', 'high_rank', 'applyRepairBatch'],
  ['/batches/b1/reverse', { reason: 'wrong records' }, 'high_rank', 'finance', 'reverseRepairBatch'],
  ['/review-items/sync', { scanId: 's1' }, 'finance', 'high_rank', 'syncReviewFromRules'],
  ['/review-items/r1/assign', { assigneeUid: null }, 'finance', 'high_rank', 'assignReviewItem'],
  ['/review-items/r1/resolve', { note: 'Checked with the bank' }, 'finance', 'high_rank', 'resolveReviewItem'],
]

describe('batch and review steps', () => {
  it.each(STEPS)('POST %s is for one side of the approval only', async (path, body, allowed, refused, fn) => {
    b[fn].mockResolvedValue({ ok: true })
    for (const role of [refused, 'admin', 'teacher', 'hr']) {
      expect((await call('POST', `/finance-repair${path}`, role, body)).status, role).toBe(403)
    }
    expect(b[fn]).not.toHaveBeenCalled()
    expect((await call('POST', `/finance-repair${path}`, allowed, body)).status).toBeLessThan(300)
    expect(b[fn]).toHaveBeenCalledTimes(1)
  })

  it('passes the step the batch, the words and who is asking', async () => {
    b.applyRepairBatch.mockResolvedValue({})
    await call('POST', '/finance-repair/batches/b1/apply', 'finance', { backupReference: '  pre-P9-02-branch ' })
    expect(b.applyRepairBatch).toHaveBeenCalledWith('b1', 'pre-P9-02-branch', { uid: 'uid-finance', role: 'finance' })
  })

  it.each([
    ['/batches', { ...PREPARE, ruleIds: [] }],
    ['/batches', { ...PREPARE, ruleIds: ['RB-9'] }],
    ['/batches/b1/apply', {}],
    ['/review-items/sync', {}],
  ])('POST %s refuses an incomplete body before the service is asked', async (path, body) => {
    expect((await call('POST', `/finance-repair${path}`, 'finance', body)).status).toBe(400)
    expect(b.prepareRepairBatch).not.toHaveBeenCalled()
    expect(b.applyRepairBatch).not.toHaveBeenCalled()
    expect(b.syncReviewFromRules).not.toHaveBeenCalled()
  })

  it('answers a refused step with its own status', async () => {
    b.approveRepairBatch.mockRejectedValue(new FinancialError('STATE_CONFLICT', 409, 'Batch 1 is applied.'))
    expect((await call('POST', '/finance-repair/batches/b1/approve', 'high_rank', {})).status).toBe(409)
  })
})

describe('reading batches and the review list', () => {
  it.each(['/batches', '/batches/b1', '/review-items'])('GET %s is open to Finance and High Rank only', async (path) => {
    for (const fn of [b.listRepairBatches, b.getRepairBatch, b.listReviewItems]) fn.mockResolvedValue({})
    for (const role of ['finance', 'high_rank']) expect((await call('GET', `/finance-repair${path}`, role)).status).toBe(200)
    expect((await call('GET', `/finance-repair${path}`, 'admin')).status).toBe(403)
  })
})

describe('the accrual cutover (P9-04)', () => {
  it('its readiness is read by Finance and High Rank, as at the date asked for', async () => {
    c.getCutoverStatus.mockResolvedValue({ ready: false })
    for (const role of ['finance', 'high_rank']) expect((await call('GET', '/finance-repair/cutover?date=2027-01-04', role)).status).toBe(200)
    expect(c.getCutoverStatus).toHaveBeenCalledWith('2027-01-04')
    expect((await call('GET', '/finance-repair/cutover', 'admin')).status).toBe(403)
    expect((await call('GET', '/finance-repair/cutover?date=04-01-2027', 'finance')).status).toBe(400)
    expect(c.getCutoverStatus).toHaveBeenCalledTimes(2)
  })

  it('only Finance prepares it, so High Rank stays free to approve', async () => {
    const body = { scanId: 's1', cutoverDate: '2027-01-04' }
    for (const role of ['high_rank', 'admin', 'hr']) expect((await call('POST', '/finance-repair/cutover', role, body)).status).toBe(403)
    expect(c.prepareCutover).not.toHaveBeenCalled()
    c.prepareCutover.mockResolvedValue({ id: 'b9' })
    expect((await call('POST', '/finance-repair/cutover', 'finance', body)).status).toBe(201)
    expect(c.prepareCutover).toHaveBeenCalledWith(body, { uid: 'uid-finance', role: 'finance' })
    expect((await call('POST', '/finance-repair/cutover', 'finance', { scanId: 's1' })).status).toBe(400)
    expect(c.prepareCutover).toHaveBeenCalledTimes(1)
  })

  it('answers a blocked cutover with its own status', async () => {
    c.prepareCutover.mockRejectedValue(new FinancialError('STATE_CONFLICT', 409, 'The cutover is blocked.'))
    expect((await call('POST', '/finance-repair/cutover', 'finance', { scanId: 's1', cutoverDate: '2027-01-04' })).status).toBe(409)
  })
})

describe('what the router offers', () => {
  it('offers exactly these routes: nothing can be edited or deleted', async () => {
    const methods = (financeRepairRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
      .flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route!.path}`) : []))
      .sort()
    expect(methods).toEqual([
      'GET /batches', 'GET /batches/:id', 'GET /cutover', 'GET /review-items', 'GET /review-items/assignees', 'GET /scans', 'GET /scans/:id',
      'POST /batches', 'POST /batches/:id/apply', 'POST /batches/:id/approve', 'POST /batches/:id/cancel',
      'POST /batches/:id/reject', 'POST /batches/:id/reverse', 'POST /cutover', 'POST /review-items/:id/assign', 'POST /review-items/:id/resolve',
      'POST /review-items/sync', 'POST /scans',
    ])
  })
})
