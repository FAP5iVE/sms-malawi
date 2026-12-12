// @vitest-environment node
/**
 * libraryFineSelfServiceRoutes.test.ts
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P6-04 (D-07; spec Part 4 §9.4 and §9.6).
 *
 * The real finance router behind a stand-in sign-in; the services are mocked. These prove who may read a staff member's
 * library clearance and the fine reports, in both permission modes, and that the routes only read.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'

const h = vi.hoisted(() => ({
  clearance: vi.fn(), reports: vi.fn(), payLibraryFine: vi.fn(), receive: vi.fn(), request: vi.fn(), approve: vi.fn(), reject: vi.fn(), list: vi.fn(), receipt: vi.fn(),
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
  getStaffClearance: h.clearance, getFineReports: h.reports,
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
import { FinancialError } from '../../lib/financialUnitOfWork'

let server: Server
let base = ''
let permissionsV2 = false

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
  h.isFinanceV2.mockImplementation(async (module: string) => module === 'permissions' && permissionsV2)
})

async function get(path: string, role: string) {
  const res = await fetch(`${base}${path}`, { headers: { 'x-test-role': role } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const CLEARANCE = '/finances/library-fines/staff-clearance/staff-1'
const REPORTS = '/finances/library-fines/reports'

describe.each([[false], [true]])('with finance.v2.permissions %s', (v2) => {
  beforeEach(() => { permissionsV2 = v2 })

  describe('GET /library-fines/staff-clearance/:staffId', () => {
    it.each(['hr', 'finance', 'high_rank'])('lets %s read it and passes the staff id on', async (role) => {
      h.clearance.mockResolvedValue({ staffId: 'staff-1', cleared: true, openFines: [], totalOutstanding: 0 })
      const res = await get(CLEARANCE, role)
      expect(res.status).toBe(200)
      expect(h.clearance).toHaveBeenCalledWith('staff-1')
    })

    it.each(['academic', 'lower_rank', 'student', 'parent'])('refuses %s', async (role) => {
      await expect(get(CLEARANCE, role)).resolves.toMatchObject({ status: 403 })
      expect(h.clearance).not.toHaveBeenCalled()
    })

    it('answers 404 for a staff member who does not exist', async () => {
      h.clearance.mockRejectedValue(new FinancialError('NOT_FOUND', 404, 'Staff member not found.'))
      await expect(get(CLEARANCE, 'hr')).resolves.toMatchObject({ status: 404 })
    })

    it('is not blocked by finance.v2.fines: it only informs', async () => {
      h.clearance.mockResolvedValue({ staffId: 'staff-1', cleared: true, openFines: [], totalOutstanding: 0 })
      await expect(get(CLEARANCE, 'hr')).resolves.toMatchObject({ status: 200 })
    })
  })

  describe('GET /library-fines/reports', () => {
    it.each(['finance', 'high_rank'])('lets %s read the reports', async (role) => {
      h.reports.mockResolvedValue({ ageing: {}, collected: {} })
      await expect(get(REPORTS, role)).resolves.toMatchObject({ status: 200 })
    })

    it.each(['library', 'hr', 'academic', 'lower_rank', 'student'])('refuses %s: the collector and approver listing is for oversight', async (role) => {
      await expect(get(REPORTS, role)).resolves.toMatchObject({ status: 403 })
      expect(h.reports).not.toHaveBeenCalled()
    })

    it('reads all time when no dates are given', async () => {
      h.reports.mockResolvedValue({})
      await get(REPORTS, 'finance')
      expect(h.reports).toHaveBeenCalledWith({})
    })

    it('passes the period on, to the end of the last day', async () => {
      h.reports.mockResolvedValue({})
      await get(`${REPORTS}?from=2027-06-01&to=2027-06-30`, 'finance')
      const [range] = h.reports.mock.calls[0] as [{ from: Date; to: Date }]
      expect(range.from.toISOString().slice(0, 10)).toBe('2027-06-01')
      expect(range.to.toISOString()).toBe('2027-06-30T23:59:59.999Z')
    })

    it('refuses one date without the other with 400', async () => {
      await expect(get(`${REPORTS}?from=2027-06-01`, 'finance')).resolves.toMatchObject({ status: 400 })
      expect(h.reports).not.toHaveBeenCalled()
    })
  })
})
