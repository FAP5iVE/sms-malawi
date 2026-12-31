// @vitest-environment node
/**
 * financeControlRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-04 (API catalogue §14.1, §14.8).
 *
 * The real /finance-control router behind a stand-in sign-in. The service is mocked: these prove who may call each
 * route, that a bad filter is refused before the service is asked, and what the service is passed.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({
  summary: vi.fn(), chain: vi.fn(), trail: vi.fn(), golive: vi.fn(), sign: vi.fn(), withdraw: vi.fn(),
  corrections: {
    listCorrections: vi.fn(), journalAccounts: vi.fn(), requestExpenseReversal: vi.fn(), requestVoucherReversal: vi.fn(),
    requestManualJournal: vi.fn(), requestJournalReversal: vi.fn(), approveCorrection: vi.fn(), rejectCorrection: vi.fn(),
    cancelCorrection: vi.fn(),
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
vi.mock('@/server/services/controlCentreService', () => ({
  controlCentreSummary: h.summary, auditChainVerdict: h.chain, auditTrail: h.trail,
}))

vi.mock('@/server/services/goLiveService', () => ({
  getGoLiveStatus: h.golive, signGoLive: h.sign, withdrawGoLive: h.withdraw,
}))

// [P9-07] The router reads each function when it is registered, so the mock hands over wrappers that call the spies.
vi.mock('@/server/services/financeCorrectionService', () => Object.fromEntries(
  Object.keys(h.corrections).map((name) => [name, (...args: unknown[]) => h.corrections[name as keyof typeof h.corrections](...args)]),
))

import express from 'express'
import { financeControlRouter } from '../financeControl'

let server: Server
let base = ''

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/finance-control', financeControlRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
beforeEach(() => vi.resetAllMocks())

async function get(path: string, role: string) {
  const res = await fetch(`${base}${path}`, { headers: { 'x-test-role': role } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('GET /finance-control/summary', () => {
  it.each(['finance', 'high_rank', 'admin'])('is open to %s', async (role) => {
    h.summary.mockResolvedValue({ exceptions: { total: 0 } })
    await expect(get('/finance-control/summary', role)).resolves.toMatchObject({ status: 200, body: { exceptions: { total: 0 } } })
  })

  it.each(['teacher', 'academic', 'hr', 'library'])('refuses %s', async (role) => {
    await expect(get('/finance-control/summary', role)).resolves.toMatchObject({ status: 403 })
    expect(h.summary).not.toHaveBeenCalled()
  })
})

describe('GET /finance-control/audit-chain', () => {
  it('is for High Rank and Admin only, so Finance cannot read the trail of its own work', async () => {
    await expect(get('/finance-control/audit-chain', 'finance')).resolves.toMatchObject({ status: 403 })
    expect(h.chain).not.toHaveBeenCalled()
    h.chain.mockResolvedValue({ ok: true, checked: 3 })
    await expect(get('/finance-control/audit-chain', 'high_rank')).resolves.toMatchObject({ status: 200, body: { ok: true } })
    await expect(get('/finance-control/audit-chain', 'admin')).resolves.toMatchObject({ status: 200 })
  })
})

describe('GET /finance-control/audit-trail', () => {
  it('refuses a role without the gate', async () => {
    await expect(get('/finance-control/audit-trail', 'finance')).resolves.toMatchObject({ status: 403 })
    expect(h.trail).not.toHaveBeenCalled()
  })

  it('passes the filters on, with dates and the cursor as the right types', async () => {
    h.trail.mockResolvedValue({ rows: [], nextBeforeSeq: null })
    const res = await get('/finance-control/audit-trail?action=finance.period&from=2026-12-01&beforeSeq=40', 'high_rank')
    expect(res.status).toBe(200)
    const query = h.trail.mock.calls[0]![0]
    expect(query).toMatchObject({ action: 'finance.period', beforeSeq: 40 })
    expect(query.from).toBeInstanceOf(Date)
  })

  it('refuses a filter it does not know before asking the service', async () => {
    const res = await get('/finance-control/audit-trail?secret=1', 'high_rank')
    expect(res.status).toBe(400)
    expect(h.trail).not.toHaveBeenCalled()
  })

  it('reports a failure in the service as an error answer', async () => {
    h.trail.mockRejectedValue(new Error('database down'))
    expect((await get('/finance-control/audit-trail', 'admin')).status).toBeGreaterThanOrEqual(500)
  })
})

async function post(path: string, role: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'x-test-role': role, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: res.status }
}

describe('go-live  [P9-06]', () => {
  const body = { scripts: ['counter'], backupReference: 'branch pre-golive' }

  it('is read by Finance, High Rank and Admin, and by nobody else', async () => {
    h.golive.mockResolvedValue({ ready: false })
    for (const role of ['finance', 'high_rank', 'admin']) await expect(get('/finance-control/go-live', role)).resolves.toMatchObject({ status: 200 })
    await expect(get('/finance-control/go-live', 'hr')).resolves.toMatchObject({ status: 403 })
  })

  it('passes a sign-off on with who is signing', async () => {
    h.sign.mockResolvedValue({ ready: true })
    await expect(post('/finance-control/go-live/sign-offs', 'finance', body)).resolves.toEqual({ status: 201 })
    expect(h.sign).toHaveBeenCalledWith(body, 'uid-finance', 'finance')
  })

  it('refuses a sign-off without a backup, and a withdrawal without a reason', async () => {
    await expect(post('/finance-control/go-live/sign-offs', 'finance', { scripts: ['counter'] })).resolves.toEqual({ status: 400 })
    await expect(post('/finance-control/go-live/sign-offs/x/withdraw', 'high_rank', {})).resolves.toEqual({ status: 400 })
    expect(h.sign).not.toHaveBeenCalled()
    expect(h.withdraw).not.toHaveBeenCalled()
  })

  it('refuses a role with no part in it', async () => {
    await expect(post('/finance-control/go-live/sign-offs', 'library', body)).resolves.toEqual({ status: 403 })
    expect(h.sign).not.toHaveBeenCalled()
  })
})

// ─── Corrections  [P9-07] ────────────────────────────────────────────────────

async function postJson(path: string, role: string, body: unknown = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'x-test-role': role, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const journal = {
  entryDate: '2026-12-01', description: 'Donation received', reason: 'Gift from the parents association',
  lines: [{ accountCode: '1010', debit: 100, credit: 0 }, { accountCode: '4900', debit: 0, credit: 100 }],
}

describe('corrections', () => {
  it.each(['finance', 'high_rank'])('lets %s ask for a reversal, with a reason', async (role) => {
    h.corrections.requestExpenseReversal.mockResolvedValue({ id: 'c1' })
    await expect(postJson('/finance-control/corrections/expenses/e1', role, { reason: 'Entered twice' })).resolves.toMatchObject({ status: 201 })
    expect(h.corrections.requestExpenseReversal).toHaveBeenCalledWith('e1', 'Entered twice', expect.objectContaining({ uid: `uid-${role}`, role }))
  })

  it('refuses a reversal without a reason, and a role without the gate', async () => {
    await expect(postJson('/finance-control/corrections/vouchers/v1', 'finance', {})).resolves.toMatchObject({ status: 400 })
    await expect(postJson('/finance-control/corrections/vouchers/v1', 'teacher', { reason: 'Entered twice' })).resolves.toMatchObject({ status: 403 })
    expect(h.corrections.requestVoucherReversal).not.toHaveBeenCalled()
  })

  it('lets only Finance write a manual journal, and refuses one that does not balance', async () => {
    await expect(postJson('/finance-control/corrections/journals', 'high_rank', journal)).resolves.toMatchObject({ status: 403 })
    await expect(postJson('/finance-control/corrections/journals', 'finance', {
      ...journal, lines: [journal.lines[0], { accountCode: '4900', debit: 0, credit: 90 }],
    })).resolves.toMatchObject({ status: 400 })
    expect(h.corrections.requestManualJournal).not.toHaveBeenCalled()
    h.corrections.requestManualJournal.mockResolvedValue({ id: 'c2' })
    await expect(postJson('/finance-control/corrections/journals', 'finance', journal)).resolves.toMatchObject({ status: 201 })
  })

  it('lets only High Rank approve or reject', async () => {
    await expect(postJson('/finance-control/corrections/c1/approve', 'finance')).resolves.toMatchObject({ status: 403 })
    await expect(postJson('/finance-control/corrections/c1/reject', 'admin', { notes: 'No' })).resolves.toMatchObject({ status: 403 })
    expect(h.corrections.approveCorrection).not.toHaveBeenCalled()
    await expect(postJson('/finance-control/corrections/c1/approve', 'high_rank')).resolves.toMatchObject({ status: 200 })
    expect(h.corrections.approveCorrection).toHaveBeenCalledWith('c1', expect.objectContaining({ uid: 'uid-high_rank' }), {})
  })

  it('shows the list to the finance roles only', async () => {
    h.corrections.listCorrections.mockResolvedValue([])
    await expect(get('/finance-control/corrections', 'admin')).resolves.toMatchObject({ status: 200 })
    await expect(get('/finance-control/corrections', 'hr')).resolves.toMatchObject({ status: 403 })
  })
})
