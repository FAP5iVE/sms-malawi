/**
 * studentRoutes.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-1.1 and SIS-1.2.
 *
 * The real student router over HTTP against a REAL Postgres, with only sign-in
 * stubbed: the role comes from a test header.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import express, { type NextFunction, type Request, type Response } from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, prop) {
      if (!holder.current) throw new Error('A service used the global Prisma client outside a test database.')
      const value = holder.current[prop as string]
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(holder.current) : value
    },
  }),
  withRetry: (fn: () => unknown) => fn(),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/redis', () => ({ getRedis: () => null }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(), getSchoolDisplayName: vi.fn(async () => 'School') }))
vi.mock('@/lib/verifyAuth', () => ({
  getAdminApp: () => ({}),
  verifyAuth: (req: Request, _res: Response, next: NextFunction) => {
    const role = String(req.headers['x-role'])
    req.user = { uid: `uid-${role}`, role } as unknown as Request['user']
    next()
  },
  requireRole: (roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
    if (roles.includes(req.user!.role)) next()
    else res.status(403).json({ error: 'Forbidden' })
  },
}))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/algoliaService', () => ({
  indexStudent: vi.fn(), updateStudent: vi.fn(), deleteStudent: vi.fn(), updateUserAccount: vi.fn(),
}))
vi.mock('@/server/services/guardian/guardianDirectorySync', () => ({ syncAfterWrite: vi.fn(async () => {}) }))
vi.mock('@/server/services/manebRegistrationService', () => ({ registrationSummaryForStudent: vi.fn(async () => null) }))
vi.mock('@/server/services/riskService', () => ({
  NO_RISK_VIEWER: { canViewRisk: false },
  riskViewerFor: () => ({ canViewRisk: false, visibility: { fees: false, library: false, attendance: false } }),
  resolveRiskPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
  assessStudents: vi.fn(async () => new Map()),
  redactAssessment: vi.fn(),
}))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async () => '2026/2027'),
}))

import { studentsRouter } from '@/server/routes/students'
import * as pendingActionExecutor from '../services/pendingActionExecutor'
import * as pendingActionService from '../services/pendingActionService'

let db: TestDb
let server: Server
let base = ''
let seq = 0

function newStudent(overrides: Record<string, unknown> = {}) {
  seq += 1
  return db.prisma.student.create({
    data: {
      registrationNo: `RT-${seq}`,
      firstName: `First${seq}`,
      lastName: `Last${seq}`,
      dateOfBirth: new Date('2010-01-01T00:00:00Z'),
      sex: 'FEMALE',
      district: 'Blantyre',
      guardianName: 'Guardian',
      guardianPhone: '0990000000',
      guardianRelation: 'Parent',
      ...overrides,
    },
  })
}

async function call(role: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'x-role': role, 'content-type': 'application/json' },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
  return { status: res.status, body: (await res.json()) as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

describe.skipIf(!integrationEnabled)('Student routes over a real database', () => {
  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    const app = express()
    app.use(express.json())
    app.use('/students', studentsRouter)
    app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message })
    })
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 240_000)

  afterAll(async () => {
    server?.close()
    await db?.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe('TRUNCATE students, pending_actions, audit_logs CASCADE')
  })

  it('a lower-rank status change waits for approval, then applies (SIS-1.1)', async () => {
    const s = await newStudent()
    const exit = { status: 'ARCHIVED', exitReason: 'WITHDRAWN', exitDate: '2026-12-01' }
    const res = await call('lower_rank', `/students/${s.id}/status`, { method: 'PATCH', body: exit })
    expect(res.status).toBe(202)
    expect((await db.prisma.student.findUniqueOrThrow({ where: { id: s.id } })).status).toBe('ACTIVE')

    const action = await db.prisma.pendingAction.findUniqueOrThrow({ where: { id: res.body.pendingActionId } })
    expect(action).toMatchObject({ action: 'student.statusChange', entityId: s.id, status: 'PENDING' })
    expect(action.description).toBe(`Change the status of ${s.registrationNo} ${s.firstName} ${s.lastName} to Archived`)

    // Approval applies the change itself.
    await pendingActionService.approve({ id: action.id, reviewedByUid: 'uid-admin', reviewedByRole: 'admin' })
    // Applying the same request again is refused: the student has moved on (AT-01).
    await expect(pendingActionExecutor.applyApproved(
      await db.prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } }) as never,
      { uid: 'uid-admin', role: 'admin' } as never,
    )).rejects.toThrow('already archived')
    const after = await db.prisma.student.findUniqueOrThrow({ where: { id: s.id } })
    expect(after.status).toBe('ARCHIVED')
    expect(after.exitReason).toBe('WITHDRAWN')
  })

  it('a lower-rank status change for a student who does not exist is refused', async () => {
    const res = await call('lower_rank', '/students/nobody/status', { method: 'PATCH', body: { status: 'GRADUATED' } })
    expect(res.status).toBe(404)
    expect(await db.prisma.pendingAction.count()).toBe(0)
  })

  it.each([
    ['admin',     true,  true],
    ['finance',   true,  false],
    ['library',   false, true],
    ['academic',  false, false],
    ['hr',        false, false],
  ])('%s sees the fee balance: %s, books on loan: %s (SIS-1.2)', async (role, fees, loans) => {
    const s = await newStudent()
    const list = await call(role, '/students')
    const detail = await call(role, `/students/${s.id}`)
    expect(list.body.error).toBeUndefined()
    expect(detail.body.error).toBeUndefined()
    for (const row of [list.body.students[0], detail.body]) {
      expect(row.id).toBe(s.id)
      expect('feeBalance' in row).toBe(fees)
      expect('currentBorrowings' in row).toBe(loans)
    }
  })
})
