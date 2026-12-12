// @vitest-environment node
/**
 * libraryFinePaymentRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-02 (D-07, SoD-07).
 *
 * The real finance router behind a stand-in sign-in; the payment service is mocked. These prove who may call the new
 * fine payment routes, what the route passes on, that nothing runs until finance.v2.fines is on, and that the old
 * "mark paid" route is closed once it is.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({
  payLibraryFine: vi.fn(), receive: vi.fn(), request: vi.fn(), approve: vi.fn(), reject: vi.fn(), list: vi.fn(), receipt: vi.fn(),
  isFinanceV2: vi.fn(), getSetting: vi.fn(), findFines: vi.fn(),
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
vi.mock('@/lib/prisma', () => ({ prisma: { libraryFine: { findMany: h.findFines }, student: { findMany: vi.fn(async () => []) }, staffProfile: { findMany: vi.fn(async () => []) } } }))
vi.mock('@/lib/storage', () => ({
  getSignedViewUrl: vi.fn(), uploadFile: vi.fn(), assertUploadAllowed: vi.fn(), createDirectUploadTicket: vi.fn(),
  FILE_PREFIX: {},
}))
vi.mock('@/server/services/settingsService', () => ({ isFinanceV2: h.isFinanceV2, get: h.getSetting }))
vi.mock('@/server/services/expenseApprovalService', () => ({ approveExpense: vi.fn(), markExpensePaid: vi.fn(), rejectExpense: vi.fn() }))
vi.mock('@/server/services/libraryWorkflowService', () => ({ payLibraryFine: h.payLibraryFine }))
vi.mock('@/server/services/libraryFinePaymentService', () => ({
  receiveFinePayment: h.receive, requestPaymentReversal: h.request, approvePaymentReversal: h.approve,
  rejectPaymentReversal: h.reject, listFinePayments: h.list, getPaymentReceipt: h.receipt,
}))
vi.mock('@/server/services/postingRecoveryService', () => ({}))
vi.mock('@/server/services/libraryService', () => ({}))
vi.mock('@/server/services/feeService', () => ({}))
vi.mock('@/server/services/budgetService', () => ({}))
vi.mock('@/server/services/installmentService', () => ({}))
vi.mock('@/server/services/studentService', () => ({}))
vi.mock('@/server/services/accountingService', () => ({}))
vi.mock('@/server/services/forecastService', () => ({}))
vi.mock('@/server/services/reportExportService', () => ({ generateFinancialReport: vi.fn() }))
vi.mock('@/server/services/bulkInvoiceService', () => ({ bulkGenerateInvoices: vi.fn() }))
vi.mock('@/server/services/budgetWindowService', () => ({}))

import express from 'express'
import { financesRouter } from '../finances'
import { FinancialError, type IdempotencyContext } from '../../lib/financialUnitOfWork'

let server: Server
let base = ''
let finesOn = true

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/finances', financesRouter)
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
beforeEach(() => {
  vi.resetAllMocks()
  finesOn = true
  h.isFinanceV2.mockImplementation(async (module: string) => module === 'fines' && finesOn)
})

async function call(method: string, path: string, role: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-test-role': role, 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> }
}

const PAY = '/finances/library-fines/f1/payments'
const cash = { method: 'CASH', financialAccountId: 'fa-1' }

describe('POST /library-fines/:id/payments', () => {
  it.each(['library', 'academic', 'lower_rank', 'hr'])('refuses %s: the Library and others never receive a fine payment', async (role) => {
    await expect(call('POST', PAY, role, cash)).resolves.toMatchObject({ status: 403 })
    expect(h.receive).not.toHaveBeenCalled()
  })

  it('lets Finance record one, passes the details and the idempotency key on, and answers 201', async () => {
    h.receive.mockResolvedValue({ payment: { id: 'p1', paymentNumber: 'LFP-2027-0001' }, fine: { id: 'f1' } })
    const res = await call('POST', PAY, 'finance', { ...cash, amount: 500, reference: 'AB-1', paidAt: '2027-03-09' }, { 'idempotency-key': 'route-key-0001' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ payment: { paymentNumber: 'LFP-2027-0001' } })
    const [input, uid, role, options] = h.receive.mock.calls[0] as [Record<string, unknown>, string, string, { idempotency: IdempotencyContext }]
    expect(input).toEqual({ fineId: 'f1', method: 'CASH', financialAccountId: 'fa-1', amount: 500, reference: 'AB-1', paidAt: '2027-03-09' })
    expect([uid, role]).toEqual(['uid-finance', 'finance'])
    expect(options.idempotency).toMatchObject({ scope: 'library.fine_receive', key: 'route-key-0001' })
  })

  it('does nothing while finance.v2.fines is off', async () => {
    finesOn = false
    const res = await call('POST', PAY, 'finance', cash)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(h.receive).not.toHaveBeenCalled()
  })

  it.each([
    ['no method', { financialAccountId: 'fa-1' }],
    ['no account', { method: 'CASH' }],
    ['an unknown method', { method: 'BARTER', financialAccountId: 'fa-1' }],
    ['a negative amount', { ...cash, amount: -5 }],
    ['a date in the wrong format', { ...cash, paidAt: '09/03/2027' }],
  ])('refuses %s with 400 before the service', async (_name, body) => {
    await expect(call('POST', PAY, 'finance', body)).resolves.toMatchObject({ status: 400 })
    expect(h.receive).not.toHaveBeenCalled()
  })

  it.each([
    ['ACCOUNT_INACTIVE', 422], ['ACCOUNT_INCOMPATIBLE', 422], ['DUPLICATE_REFERENCE', 409], ['EVIDENCE_REQUIRED', 422], ['SEGREGATION_VIOLATION', 403],
  ] as const)('passes a %s refusal on with its status and code', async (code, status) => {
    h.receive.mockRejectedValue(new FinancialError(code as never, status, 'Refused.'))
    const res = await call('POST', PAY, 'finance', cash)
    expect(res.status).toBe(status)
    expect(res.body).toMatchObject({ code, error: 'Refused.' })
  })

  it('a replayed request answers 201 and says it is a replay', async () => {
    h.receive.mockImplementation(async (_i, _u, _r, options: { idempotency: IdempotencyContext }) => {
      options.idempotency.replayed = true
      return { payment: { id: 'p1' }, fine: { id: 'f1' } }
    })
    const res = await call('POST', PAY, 'finance', cash, { 'idempotency-key': 'route-key-0001' })
    expect(res.headers.get('idempotent-replay')).toBe('true')
  })
})

describe('PATCH /library-fines/:id/pay (the old route)', () => {
  it('answers 410 with the replacement once finance.v2.fines is on, and changes nothing', async () => {
    const res = await call('PATCH', '/finances/library-fines/f1/pay', 'finance', {})
    expect(res.status).toBe(410)
    expect(res.body).toMatchObject({ code: 'GONE', details: { replacement: 'POST /finances/library-fines/:id/payments' } })
    expect(h.payLibraryFine).not.toHaveBeenCalled()
  })

  it('still works the old way while the flag is off', async () => {
    finesOn = false
    h.payLibraryFine.mockResolvedValue({ id: 'f1', status: 'PAID' })
    await expect(call('PATCH', '/finances/library-fines/f1/pay', 'finance', {}, { 'idempotency-key': 'route-key-0001' })).resolves.toMatchObject({ status: 200 })
    expect(h.payLibraryFine).toHaveBeenCalled()
  })

  it('no longer lets the Library role in, flag on or off (D-07)', async () => {
    for (const on of [true, false]) {
      finesOn = on
      await expect(call('PATCH', '/finances/library-fines/f1/pay', 'library', {})).resolves.toMatchObject({ status: 403 })
    }
    expect(h.payLibraryFine).not.toHaveBeenCalled()
  })
})

describe('payment reversal routes', () => {
  const REQ = '/finances/library-fines/payments/p1/reversal-requests'

  it('Finance may ask, with a reason; the Library may not', async () => {
    h.request.mockResolvedValue(undefined)
    await expect(call('POST', REQ, 'library', { reason: 'Paid twice' })).resolves.toMatchObject({ status: 403 })
    const res = await call('POST', REQ, 'finance', { reason: 'Paid twice' }, { 'idempotency-key': 'route-key-0002' })
    expect(res.status).toBe(201)
    expect(h.request.mock.calls[0]!.slice(0, 3)).toEqual(['p1', 'Paid twice', 'uid-finance'])
  })

  it('asking needs a reason', async () => {
    await expect(call('POST', REQ, 'finance', { reason: ' ' })).resolves.toMatchObject({ status: 400 })
    expect(h.request).not.toHaveBeenCalled()
  })

  it('only High Rank decides: Finance and the Library are refused', async () => {
    h.approve.mockResolvedValue(undefined)
    h.reject.mockResolvedValue(undefined)
    for (const role of ['finance', 'library', 'hr']) {
      await expect(call('POST', `${REQ}/approve`, role, {})).resolves.toMatchObject({ status: 403 })
      await expect(call('POST', `${REQ}/reject`, role, { reason: 'No' + ' good' })).resolves.toMatchObject({ status: 403 })
    }
    expect(h.approve).not.toHaveBeenCalled()
    expect(h.reject).not.toHaveBeenCalled()
    await expect(call('POST', `${REQ}/approve`, 'high_rank', {})).resolves.toMatchObject({ status: 200 })
    expect(h.approve.mock.calls[0]!.slice(0, 2)).toEqual(['p1', 'uid-high_rank'])
    await expect(call('POST', `${REQ}/reject`, 'high_rank', { reason: 'The slip is valid' })).resolves.toMatchObject({ status: 200 })
    expect(h.reject.mock.calls[0]!.slice(0, 3)).toEqual(['p1', 'The slip is valid', 'uid-high_rank'])
  })

  it('nothing runs while finance.v2.fines is off', async () => {
    finesOn = false
    await expect(call('POST', REQ, 'finance', { reason: 'Paid twice' })).resolves.toMatchObject({ status: 409 })
    await expect(call('POST', `${REQ}/approve`, 'high_rank', {})).resolves.toMatchObject({ status: 409 })
    expect(h.request).not.toHaveBeenCalled()
    expect(h.approve).not.toHaveBeenCalled()
  })
})
