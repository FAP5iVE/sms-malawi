// @vitest-environment node
/**
 * financeRepairRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P9-01 (Part 5 §1.3: Finance runs a repair, High Rank approves it).
 *
 * The real /finance-repair router behind a stand-in sign-in. The service is mocked: these prove who may call each route,
 * what the service is passed, and how its failures are answered.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), run: vi.fn() }))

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

async function call(method: 'GET' | 'POST', path: string, role: string) {
  const res = await fetch(`${base}${path}`, { method, headers: { 'x-test-role': role } })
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

describe('what the router offers', () => {
  it('has no route that changes money: only the scan can be created, and nothing can be edited or deleted', async () => {
    const methods = (financeRepairRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
      .flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route!.path}`) : []))
      .sort()
    expect(methods).toEqual(['GET /scans', 'GET /scans/:id', 'POST /scans'])
  })
})
