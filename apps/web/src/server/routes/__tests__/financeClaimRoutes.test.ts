// @vitest-environment node
/**
 * financeClaimRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-07, P1-08, P1-09.
 *
 * The real finance and library routers behind a stand-in sign-in. Services are mocked: these prove who may call
 * each route, what the route passes on, what the client is told when a rule refuses, and that the two closed fine
 * routes change nothing.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({
  approveExpense: vi.fn(), markExpensePaid: vi.fn(), payLibraryFine: vi.fn(), approveFineWaiver: vi.fn(),
  listExceptions: vi.fn(), acknowledgeException: vi.fn(), resolveException: vi.fn(), retryPosting: vi.fn(),
  clearFine: vi.fn(), fineWrite: vi.fn(),
}))

vi.mock('@/lib/verifyAuth', () => ({
  // The test's "token" is the role itself.
  verifyAuth: (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
    const role = req.headers['x-test-role']
    req.user = { uid: `uid-${role}`, role, superUser: role === 'alpha_admin' }
    next()
  },
  requireRole: (allowed: string[]) => (
    req: { user: { role: string; superUser: boolean } },
    res: { status(code: number): { json(body: unknown): void } },
    next: () => void,
  ) => (req.user.superUser || allowed.includes(req.user.role)
    ? next()
    : res.status(403).json({ error: 'Access denied for your role' })),
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimit: () => (_q: unknown, _s: unknown, next: () => void) => next() }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock('@prisma/client', () => ({ Prisma: {}, InvoiceStatus: {}, FineStatus: {} }))
vi.mock('@/lib/prisma', () => ({ prisma: { libraryFine: { update: h.fineWrite, updateMany: h.fineWrite } } }))
vi.mock('@/lib/storage', () => ({
  getSignedViewUrl: vi.fn(), uploadFile: vi.fn(), assertUploadAllowed: vi.fn(), createDirectUploadTicket: vi.fn(),
  FILE_PREFIX: {},
}))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: vi.fn(async () => false) }))
vi.mock('@/server/services/expenseApprovalService', () => ({
  approveExpense: h.approveExpense, markExpensePaid: h.markExpensePaid, rejectExpense: vi.fn(),
}))
vi.mock('@/server/services/libraryWorkflowService', () => ({
  payLibraryFine: h.payLibraryFine, approveFineWaiver: h.approveFineWaiver,
}))
vi.mock('@/server/services/postingRecoveryService', () => ({
  listExceptions: h.listExceptions, acknowledgeException: h.acknowledgeException,
  resolveException: h.resolveException, retryPosting: h.retryPosting,
}))
vi.mock('@/server/services/libraryService', () => ({ clearFine: h.clearFine }))
vi.mock('@/server/services/feeService', () => ({}))
vi.mock('@/server/services/budgetService', () => ({}))
vi.mock('@/server/services/expenseService', () => ({}))
vi.mock('@/server/services/expensePaymentService', () => ({}))
vi.mock('@/server/services/installmentService', () => ({}))
vi.mock('@/server/services/studentService', () => ({}))
vi.mock('@/server/services/accountingService', () => ({}))
vi.mock('@/server/services/forecastService', () => ({}))
vi.mock('@/server/services/reportExportService', () => ({ generateFinancialReport: vi.fn() }))
vi.mock('@/server/services/bulkInvoiceService', () => ({ bulkGenerateInvoices: vi.fn() }))
vi.mock('@/server/services/budgetWindowService', () => ({}))

import express from 'express'
import { financesRouter } from '../finances'
import { libraryRouter } from '../library'
import { FinancialError, type IdempotencyContext } from '../../lib/financialUnitOfWork'

let server: Server
let base = ''

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/finances', financesRouter)
  app.use('/library', libraryRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
beforeEach(() => vi.resetAllMocks())

async function call(method: string, path: string, role: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-test-role': role, 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> }
}

describe('P1-09: the two fine bypasses are closed', () => {
  it.each([
    ['/library/fines/f1/clear', 'library', 'PATCH /finances/library-fines/:id/pay', /Finance/],
    ['/finances/library-fines/f1/waive', 'library', 'POST /library/fine-waivers', /waiver/],
  ])('PATCH %s answers 410 with guidance and changes nothing', async (path, role, replacement, guidance) => {
    const res = await call('PATCH', path, role, {})
    expect(res.status).toBe(410)
    expect(res.body).toMatchObject({ code: 'GONE', details: { replacement }, error: expect.stringMatching(guidance) })
    expect(h.clearFine).not.toHaveBeenCalled()
    expect(h.fineWrite).not.toHaveBeenCalled()
    expect(h.payLibraryFine).not.toHaveBeenCalled()
  })

  it.each(['/library/fines/f1/clear', '/finances/library-fines/f1/waive'])(
    'PATCH %s still refuses a role that could not use it before', async (path) => {
      await expect(call('PATCH', path, 'academic', {})).resolves.toMatchObject({ status: 403 })
    })
})

describe('P1-08: money routes', () => {
  it.each([
    ['/finances/expenses/e1/approve', 'high_rank', 'finance', 'expense.approve', h.approveExpense],
    ['/finances/expenses/e1/mark-paid', 'finance', 'high_rank', 'expense.mark_paid', h.markExpensePaid],
    ['/finances/library-fines/f1/pay', 'finance', 'high_rank', 'library.fine_pay', h.payLibraryFine],
    // [P6-03] High Rank decides waivers; the Library role is refused.
    ['/library/fine-waivers/w1/approve', 'high_rank', 'library', 'library.waiver_approve', h.approveFineWaiver],
  ])('PATCH %s: %s may, %s may not, and the key goes to the service under "%s"', async (path, may, mayNot, scope, service) => {
    await expect(call('PATCH', path, mayNot, {})).resolves.toMatchObject({ status: 403 })
    expect(service).not.toHaveBeenCalled()

    service.mockResolvedValue({ id: 'x' })
    const res = await call('PATCH', path, may, {}, { 'idempotency-key': 'route-key-0001' })
    expect(res.status).toBe(200)
    const options = (service.mock.calls[0] as unknown[]).at(-1) as { idempotency: IdempotencyContext }
    expect(options.idempotency).toMatchObject({ scope, key: 'route-key-0001' })
  })

  it.each([
    ['/finances/expenses/e1/approve', 'high_rank', h.approveExpense],
    ['/finances/expenses/e1/mark-paid', 'finance', h.markExpensePaid],
    ['/finances/library-fines/f1/pay', 'finance', h.payLibraryFine],
    ['/library/fine-waivers/w1/approve', 'high_rank', h.approveFineWaiver],
  ])('PATCH %s passes a refusal on with its status, message and code', async (path, role, service) => {
    service.mockRejectedValue(new FinancialError('STATE_CONFLICT', 409, 'Already done.', { status: 'PAID' }))
    const res = await call('PATCH', path, role, {})
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'Already done.', code: 'STATE_CONFLICT', details: { status: 'PAID' } })
  })

  it('a replayed request answers 200 and says it is a replay', async () => {
    h.payLibraryFine.mockImplementation(async (_id, _uid, _role, options: { idempotency: IdempotencyContext }) => {
      options.idempotency.replayed = true
      return { id: 'f1', status: 'PAID' }
    })
    const res = await call('PATCH', '/finances/library-fines/f1/pay', 'finance', {}, { 'idempotency-key': 'route-key-0001' })
    expect(res.status).toBe(200)
    expect(res.headers.get('idempotent-replay')).toBe('true')
  })

  it('approve passes the override reason and the super-user flag, and defaults to paid', async () => {
    h.approveExpense.mockResolvedValue({ id: 'e1' })
    await call('PATCH', '/finances/expenses/e1/approve', 'alpha_admin', { budgetOverrideReason: '  Roof  ' })
    expect(h.approveExpense.mock.calls[0]!.slice(0, 4)).toEqual(['e1', 'uid-alpha_admin', 'alpha_admin', true])
    expect(h.approveExpense.mock.calls[0]![4]).toMatchObject({ budgetOverrideReason: 'Roof', superUser: true })
  })

  it.each([
    ['an empty reason', { budgetOverrideReason: '   ' }],
    ['a reason over 500 characters', { budgetOverrideReason: 'x'.repeat(501) }],
    ['paidImmediately as text', { paidImmediately: 'false' }],
  ])('approve refuses %s with 400 before the service', async (_name, body) => {
    await expect(call('PATCH', '/finances/expenses/e1/approve', 'high_rank', body)).resolves.toMatchObject({ status: 400 })
    expect(h.approveExpense).not.toHaveBeenCalled()
  })
})

describe('P1-07: the posting-exception queue', () => {
  it.each(['admin', 'high_rank', 'finance'])('%s may read it', async (role) => {
    h.listExceptions.mockResolvedValue({ items: [], total: 0 })
    await expect(call('GET', '/finances/exceptions', role)).resolves.toMatchObject({ status: 200 })
  })

  it('nobody else may', async () => {
    await expect(call('GET', '/finances/exceptions', 'library')).resolves.toMatchObject({ status: 403 })
    expect(h.listExceptions).not.toHaveBeenCalled()
  })

  it.each([
    '/finances/exceptions/x1/acknowledge',
    '/finances/exceptions/x1/resolve',
    '/finances/transactions/t1/retry-posting',
  ])('Admin may look but not act: POST %s', async (path) => {
    await expect(call('POST', path, 'admin', { note: 'n' })).resolves.toMatchObject({ status: 403 })
    expect(h.acknowledgeException).not.toHaveBeenCalled()
    expect(h.resolveException).not.toHaveBeenCalled()
    expect(h.retryPosting).not.toHaveBeenCalled()
  })

  it('a bad filter is 400', async () => {
    await expect(call('GET', '/finances/exceptions?status=NOPE', 'finance')).resolves.toMatchObject({ status: 400 })
  })

  it('resolving needs a note', async () => {
    await expect(call('POST', '/finances/exceptions/x1/resolve', 'finance', {})).resolves.toMatchObject({ status: 400 })
    expect(h.resolveException).not.toHaveBeenCalled()
  })

  it('a retry that fails again is a 200 with posted: false', async () => {
    h.retryPosting.mockResolvedValue({ posted: false, attempts: 2, error: 'nope' })
    const res = await call('POST', '/finances/transactions/t1/retry-posting', 'finance', {})
    expect(res).toMatchObject({ status: 200, body: { posted: false, attempts: 2 } })
    expect(h.retryPosting.mock.calls[0]).toEqual(['t1', { actorUid: 'uid-finance', actorRole: 'finance', idempotency: undefined }])
  })
})
