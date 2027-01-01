/**
 * studentExit.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-4: clearance, the saved snapshot and the exit record.
 *
 * The real services and student router against a REAL Postgres, with only sign-in and outside services stubbed.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import express, { type NextFunction, type Request, type Response } from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  settings: {} as Record<string, unknown>,
}))
const auth = vi.hoisted(() => ({
  getUser: vi.fn(async (_uid: string) => ({ customClaims: { role: 'student' } as Record<string, unknown> })),
  setCustomUserClaims: vi.fn(async () => {}),
  updateUser: vi.fn(async (_uid: string, _change: { disabled: boolean }) => {}),
  revokeRefreshTokens: vi.fn(async (_uid: string) => {}),
  getUsers: vi.fn(async (ids: Array<{ uid: string }>) => ({ users: ids.map(({ uid }) => ({ uid, disabled: uid.startsWith('off-') })) })),
}))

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
vi.mock('@/lib/push', () => ({ clearTokensForUser: vi.fn(async () => {}) }))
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
vi.mock('firebase-admin', () => ({ auth: () => auth }))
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
  get: vi.fn(async (key: string) => holder.settings[key]),
}))

import * as studentClearanceService from '../services/studentClearanceService'
import * as studentService from '../services/studentService'
import { runIntegrityReport } from '../services/studentIntegrityService'
import { applyApproved } from '../services/pendingActionExecutor'
import { studentsRouter } from '@/server/routes/students'
import * as userManagementService from '../services/userManagementService'
import type { UserRole } from '@shared/types/roles'

const YEAR = '2026/2027'
const EXIT = { exitReason: 'WITHDRAWN', exitDate: '2026-12-01' } as const

let db: TestDb
let server: Server
let base = ''
let seq = 0

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const newClass = (name: string, form: number, academicYear = YEAR) =>
  db.prisma.class.create({ data: { name, form, academicYear } })

const studentData = (overrides: Record<string, unknown> = {}) => {
  seq += 1
  return {
    registrationNo: `PL-${seq}`,
    firstName: `First${seq}`,
    lastName: `Last${seq}`,
    dateOfBirth: day('2010-01-01'),
    sex: 'FEMALE' as const,
    district: 'Blantyre',
    guardianName: 'Guardian',
    guardianPhone: '0990000000',
    guardianRelation: 'Parent',
    ...overrides,
  }
}

/** A student with the placement row that reconcile or admission would have written. */
async function placedStudent(classId: string, overrides: Record<string, unknown> = {}, since = '2026-09-07') {
  const student = await db.prisma.student.create({ data: studentData({ classId, ...overrides }) as never })
  const cls = await db.prisma.class.findUniqueOrThrow({ where: { id: classId } })
  await db.prisma.studentEnrollment.create({
    data: {
      studentId: student.id, classId, academicYear: cls.academicYear, form: cls.form,
      startDate: day(since), startReason: 'ADMISSION', createdByUid: 'uid-admin',
    },
  })
  return student
}

const bookData = () => ({ title: `Atlas ${(seq += 1)}`, author: 'A', isbn: `978-${seq}`, category: 'TEXTBOOK', totalCopies: 1, availableCopies: 0, barcode: `B-${seq}` })
const ledger = (studentId: string) =>
  db.prisma.studentEnrollment.findMany({ where: { studentId }, orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }] })
const row = (id: string) => db.prisma.student.findUniqueOrThrow({ where: { id } })

async function call(role: UserRole, path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'x-role': role, 'content-type': 'application/json' },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  })
  return { status: res.status, body: (await res.json()) as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function withDebts(studentId: string) {
  await db.prisma.invoice.create({
    data: {
      invoiceNumber: `INV-${studentId}`, studentId, academicYear: YEAR, term: 1,
      subtotal: 50000, totalAmount: 50000, paidAmount: 37500, balance: 12500, status: 'PARTIAL', dueDate: day('2026-10-01'),
    },
  })
  await db.prisma.studentCredit.create({ data: { studentId, amount: 300, originalAmount: 300 } })
  const book = await db.prisma.book.create({ data: bookData() as never })
  await db.prisma.borrowing.create({
    data: { bookId: book.id, studentId, borrowerType: 'STUDENT', issuedByUid: 'lib', dueDate: day('2026-09-30') },
  })
  await db.prisma.libraryFine.create({
    data: { studentId, bookTitle: 'Atlas', amount: 2000, amountPaid: 500, status: 'PARTIALLY_PAID', reason: 'late', markedByUid: 'lib' },
  })
}

describe.skipIf(!integrationEnabled())('Student 360 SIS-4: exit and clearance', () => {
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
    holder.current = null
    await db?.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe(
      'TRUNCATE TABLE students, classes, books, pending_actions, audit_logs CASCADE',
    )
    holder.settings = { current_academic_year: YEAR, current_term: 1 }
    vi.clearAllMocks()
  })

  const archive = (role: UserRole, id: string, body: Record<string, unknown> = EXIT) =>
    call(role, `/students/${id}`, { method: 'DELETE', body })

  it('a student with nothing outstanding leaves without a confirmation, and the snapshot is kept', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)
    expect((await archive('admin', s.id)).status).toBe(200)
    expect((await ledger(s.id))[0]!.exitSnapshot).toMatchObject({ clear: true, holds: [], academicYear: YEAR, term: 1 })
    const entry = await db.prisma.auditLog.findFirstOrThrow({ where: { entityId: s.id, action: 'student.archive' } })
    expect(entry.metadata).toMatchObject({ context: { clearance: { clear: true }, clearanceAcknowledged: false } })
  })

  it('AT-06: outstanding items are refused with the snapshot until confirmed, then stored', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)
    await withDebts(s.id)

    const refused = await archive('admin', s.id)
    expect(refused.status).toBe(409)
    expect(refused.body.code).toBe('CLEARANCE_ACK_REQUIRED')
    expect(refused.body.clearance).toMatchObject({
      fees:    { outstanding: '12500.00', openInvoices: 1, unappliedCredit: '300.00' },
      library: { activeLoans: [{ overdue: true }], unpaidFines: 1, unpaidFineAmount: '1500.00' },
      clear:   false,
    })
    expect(refused.body.clearance.holds).toHaveLength(4)
    expect((await row(s.id)).status).toBe('ACTIVE')

    const status = await call('high_rank', `/students/${s.id}/status`, { method: 'PATCH', body: { status: 'ARCHIVED', ...EXIT } })
    expect(status.status).toBe(409)
    expect(status.body.code).toBe('CLEARANCE_ACK_REQUIRED')

    expect((await archive('admin', s.id, { ...EXIT, clearanceAck: true })).status).toBe(200)
    expect((await ledger(s.id))[0]!.exitSnapshot).toMatchObject({ fees: { outstanding: '12500.00' }, clear: false })
    const entry = await db.prisma.auditLog.findFirstOrThrow({ where: { entityId: s.id, action: 'student.archive' } })
    expect(entry.metadata).toMatchObject({ context: { clearanceAcknowledged: true } })
    // Nothing was raised, paid or written off by the exit.
    expect(await db.prisma.libraryFine.count()).toBe(1)
    expect((await db.prisma.invoice.findFirstOrThrow()).balance.toFixed(2)).toBe('12500.00')
  })

  it('a death is never held up by outstanding items', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)
    await withDebts(s.id)
    expect((await archive('admin', s.id, { exitReason: 'DECEASED', exitDate: '2026-12-01' })).status).toBe(200)
    expect((await ledger(s.id))[0]!.exitSnapshot).toMatchObject({ clear: false })
  })

  it('only those who can record an exit can read the live clearance', async () => {
    const s = await db.prisma.student.create({ data: studentData() as never })
    expect((await call('lower_rank', `/students/${s.id}/exit-clearance`)).status).toBe(200)
    for (const role of ['finance', 'library', 'hr', 'academic', 'exam_officer'] as const) {
      expect((await call(role, `/students/${s.id}/exit-clearance`)).status).toBe(403)
    }
    expect((await call('admin', '/students/nope/exit-clearance')).status).toBe(404)
  })

  it('the exit record shows each viewer only the parts they may see, also for a student with no class', async () => {
    const s = await db.prisma.student.create({ data: studentData() as never })
    await withDebts(s.id)
    await studentService.softDelete(s.id, 'uid-admin', 'admin', { ...EXIT, exitNote: 'Moved away', clearanceAck: true })
    const record = async (role: UserRole) => (await call(role, `/students/${s.id}`)).body.exitRecord

    const admin = await record('admin')
    expect(admin).toMatchObject({ reason: 'WITHDRAWN', note: 'Moved away' })
    expect(Object.keys(admin.clearance).sort()).toEqual(['asOf', 'fees', 'library', 'schol'])
    expect(Object.keys((await record('finance')).clearance).sort()).toEqual(['asOf', 'fees', 'schol'])
    expect(Object.keys((await record('library')).clearance).sort()).toEqual(['asOf', 'library'])
    expect(await record('finance')).not.toHaveProperty('note')
    const hr = await record('hr')
    expect(hr).toMatchObject({ note: 'Moved away', clearance: null })
    const academic = await record('academic')
    expect(academic.clearance).toBeNull()
    expect(academic).not.toHaveProperty('note')
  })

  it('a second exit shows its own clearance, not the earlier one', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)
    await withDebts(s.id)
    await studentService.softDelete(s.id, 'uid-admin', 'admin', { ...EXIT, clearanceAck: true })
    await studentService.changeStatus(s.id, 'ACTIVE', 'uid-admin', 'admin', undefined, { reason: 'Returned' })
    expect((await call('admin', `/students/${s.id}`)).body.exitRecord).toBeUndefined()
    await db.prisma.invoice.updateMany({ data: { balance: 0, status: 'PAID' } })
    await studentService.softDelete(s.id, 'uid-admin', 'admin', { ...EXIT, clearanceAck: true })
    const record = (await call('admin', `/students/${s.id}`)).body.exitRecord
    expect(record.clearance.fees.outstanding).toBe('0.00')
  })

  it('a clerk confirms when asking; the approval fails if something became outstanding since', async () => {
    const cls = await newClass('Form 1A', 1)
    const owing = await placedStudent(cls.id)
    await withDebts(owing.id)
    expect((await archive('lower_rank', owing.id)).status).toBe(409)
    expect((await archive('lower_rank', owing.id, { ...EXIT, clearanceAck: true })).status).toBe(202)
    const asked = await db.prisma.pendingAction.findFirstOrThrow({ where: { entityId: owing.id } })
    expect(asked.description).toContain('outstanding: ')
    await applyApproved(
      { id: asked.id, action: asked.action, entityId: owing.id, targetState: asked.targetState as Record<string, unknown> },
      { uid: 'uid-admin', role: 'admin' },
    )
    expect((await row(owing.id)).status).toBe('ARCHIVED')

    const clear = await placedStudent(cls.id)
    expect((await archive('lower_rank', clear.id)).status).toBe(202)
    const later = await db.prisma.pendingAction.findFirstOrThrow({ where: { entityId: clear.id } })
    await withDebts(clear.id)
    await expect(applyApproved(
      { id: later.id, action: later.action, entityId: clear.id, targetState: later.targetState as Record<string, unknown> },
      { uid: 'uid-admin', role: 'admin' },
    )).rejects.toThrow(/Ask the requester/)
    expect((await row(clear.id)).status).toBe('ACTIVE')
  })

  it('computes without writing anything', async () => {
    const s = await db.prisma.student.create({ data: studentData() as never })
    await withDebts(s.id)
    await studentClearanceService.compute(s.id)
    expect(await db.prisma.auditLog.count()).toBe(0)
  })

  // ── SIS-4.4: the login follows the record ───────────────
  const withLogin = (firebaseUid: string) => db.prisma.student.create({ data: studentData({ firebaseUid }) as never })
  const trail = async (entityId: string) =>
    (await db.prisma.auditLog.findMany({
      where: { entityId, action: { startsWith: 'student.auth_' } }, orderBy: { createdAt: 'asc' },
    })).map((e) => e.action)

  it('AT-06: an exit disables the login and signs the student out; a return re-enables it', async () => {
    const s = await withLogin('uid-s1')
    expect((await archive('admin', s.id)).body).toEqual({ ok: true, archived: s.id })
    expect(auth.updateUser).toHaveBeenLastCalledWith('uid-s1', { disabled: true })
    expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('uid-s1')

    auth.revokeRefreshTokens.mockClear()
    const back = await call('admin', `/students/${s.id}/status`, { method: 'PATCH', body: { status: 'ACTIVE', reason: 'Returned' } })
    expect(back.status).toBe(200)
    expect(auth.updateUser).toHaveBeenLastCalledWith('uid-s1', { disabled: false })
    expect(auth.revokeRefreshTokens).not.toHaveBeenCalled()
    expect(await trail(s.id)).toEqual(['student.auth_synced', 'student.auth_synced'])
  })

  it('graduation leaves the login alone', async () => {
    const cls = await newClass('Form 4A', 4)
    const s = await placedStudent(cls.id, { firebaseUid: 'uid-grad' })
    await studentService.changeStatus(s.id, 'GRADUATED', 'uid-admin', 'admin')
    expect(auth.updateUser).not.toHaveBeenCalled()
  })

  it('AT-06: a Firebase failure keeps the exit, shows a flag, and an admin re-sync clears it', async () => {
    const s = await withLogin('uid-s2')
    auth.updateUser.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'auth/internal-error' }))
    const res = await archive('admin', s.id)
    expect(res.status).toBe(200)
    expect(res.body.loginSyncFailed).toBe(true)
    expect((await row(s.id)).status).toBe('ARCHIVED')
    const failure = await db.prisma.auditLog.findFirstOrThrow({ where: { entityId: s.id, action: 'student.auth_sync_failed' } })
    expect(failure.metadata).toMatchObject({ context: { disabled: true, errorCode: 'auth/internal-error' } })

    const flag = async (role: UserRole) => (await call(role, `/students/${s.id}`)).body.loginSyncFailed
    expect(await flag('admin')).toBe(true)
    expect(await flag('high_rank')).toBe(true)
    expect(await flag('finance')).toBeUndefined()

    const resync = (role: UserRole) => call(role, `/students/${s.id}/auth-resync`, { method: 'POST' })
    expect((await resync('high_rank')).status).toBe(403)
    auth.updateUser.mockRejectedValueOnce(new Error('still offline'))
    expect((await resync('admin')).status).toBe(502)
    expect((await resync('admin')).body).toEqual({ hasLogin: true, disabled: true })
    expect(await flag('admin')).toBeUndefined()
  })

  it('an archived login that is on without any failed sync is flagged too, so it can be re-synced', async () => {
    const s = await withLogin('uid-s3')
    await db.prisma.student.update({ where: { id: s.id }, data: { status: 'ARCHIVED', exitReason: 'OTHER', exitDate: day('2026-12-01') } })
    const flag = async () => (await call('admin', `/students/${s.id}`)).body.loginSyncFailed

    auth.getUser.mockResolvedValueOnce({ customClaims: { role: 'student' }, disabled: false } as never)
    expect(await flag()).toBe(true)
    auth.getUser.mockResolvedValueOnce({ customClaims: { role: 'student' }, disabled: true } as never)
    expect(await flag()).toBeUndefined()
    auth.getUser.mockRejectedValueOnce(new Error('offline'))
    expect(await flag()).toBeUndefined()
  })

  it("user management cannot switch an archived student's login back on", async () => {
    const s = await withLogin('uid-s4')
    await archive('admin', s.id)
    auth.updateUser.mockClear()
    await expect(userManagementService.toggleUserDisabled('uid-s4', false, 'uid-admin'))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('Reactivate the student') })
    expect(auth.updateUser).not.toHaveBeenCalled()

    // Switching off is always allowed, and a reactivated student can be switched on and off as before.
    await userManagementService.toggleUserDisabled('uid-s4', true, 'uid-admin')
    await studentService.changeStatus(s.id, 'ACTIVE', 'uid-admin', 'admin', undefined, { reason: 'Returned' })
    await userManagementService.toggleUserDisabled('uid-s4', false, 'uid-admin')
    expect(auth.updateUser).toHaveBeenLastCalledWith('uid-s4', { disabled: false })
  })

  it('never switches off a staff account that was linked by mistake', async () => {
    const s = await withLogin('uid-staff')
    auth.getUser.mockResolvedValueOnce({ customClaims: { role: 'admin' } })
    expect((await archive('admin', s.id)).body.loginSyncFailed).toBe(true)
    expect(auth.updateUser).not.toHaveBeenCalled()
    expect(auth.revokeRefreshTokens).not.toHaveBeenCalled()
  })

  it('an account that no longer exists needs no disabling', async () => {
    const s = await withLogin('uid-gone')
    auth.getUser.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'auth/user-not-found' }))
    expect((await archive('admin', s.id)).body.loginSyncFailed).toBeUndefined()
  })

  it('IC-11 lists archived students whose login works, and says when it could not check', async () => {
    const open = await withLogin('on-1')
    const shut = await withLogin('off-1')
    await db.prisma.student.updateMany({
      where: { id: { in: [open.id, shut.id] } }, data: { status: 'ARCHIVED', exitReason: 'OTHER', exitDate: day('2026-12-01') },
    })
    const ic11 = async () => (await runIntegrityReport()).checks.find((c) => c.code === 'IC-11')!
    expect(await ic11()).toMatchObject({ count: 1, samples: [{ entity: 'student', id: open.id }] })
    auth.getUsers.mockRejectedValueOnce(new Error('offline'))
    expect(await ic11()).toMatchObject({ count: 0, unavailable: true })
  })
})
