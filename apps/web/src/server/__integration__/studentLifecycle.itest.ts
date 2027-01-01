/**
 * studentLifecycle.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-2: the placement ledger and the status lifecycle.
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
  updateUser: vi.fn(async (_uid: string, _change: { disabled: boolean }) => {}),
  revokeRefreshTokens: vi.fn(async (_uid: string) => {}),
  getUser: vi.fn(async (_uid: string) => ({ customClaims: { role: 'student', registrationPending: true } as Record<string, unknown> })),
  setCustomUserClaims: vi.fn(async (_uid: string, _claims: Record<string, unknown>) => {}),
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

import * as studentService from '../services/studentService'
import * as enrollmentService from '../services/enrollmentService'
import * as lifecycleService from '../services/lifecycleService'
import * as promotionService from '../services/promotionService'
import * as attendanceService from '../services/attendanceService'
import { getStudentAssignments } from '../services/analytics/studentAnalytics'
import { runIntegrityReport } from '../services/studentIntegrityService'
import { studentsRouter } from '@/server/routes/students'
import type { UserRole } from '@shared/types/roles'

const YEAR = '2026/2027'
const NEXT = '2027/2028'
const ADMIN = { uid: 'uid-admin', role: 'admin' as const }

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

const outcomes = (results: PromiseSettledResult<unknown>[]) => results.map((r) => r.status).sort()

describe.skipIf(!integrationEnabled())('Student 360 SIS-2: placement and lifecycle', () => {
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
      'TRUNCATE TABLE students, applications, classes, promotion_runs, exams, pending_actions, audit_logs, annual_results, student_year_outcomes CASCADE',
    )
    holder.settings = {
      current_academic_year: YEAR,
      current_term: 3,
      student_registration_no_format: 'SMS-{YYYY}-0000',
      promotion_min_average: 40,
      promotion_required_passes: 6,
    }
  })

  // ── Reconcile (AT-12, parity 6A-23) ─────────────────────
  it('reconcile opens the missing rows once, and only an admin can run it', async () => {
    const cls = await newClass('Form 1A', 1)
    const active = await db.prisma.student.create({ data: studentData({ classId: cls.id }) as never })
    await db.prisma.student.create({ data: studentData({ classId: cls.id, status: 'ARCHIVED' }) as never })
    await db.prisma.student.create({ data: studentData() as never })
    const missing = async () => (await runIntegrityReport()).checks.find((c) => c.code === 'IC-03')!.count
    expect(await missing()).toBe(1)

    expect((await call('high_rank', '/students/integrity-report/reconcile', { method: 'POST' })).status).toBe(403)
    const first = await call('admin', '/students/integrity-report/reconcile', { method: 'POST' })
    expect(first).toEqual({ status: 200, body: { opened: 1 } })
    const second = await call('admin', '/students/integrity-report/reconcile', { method: 'POST' })
    expect(second.body).toEqual({ opened: 0 })

    expect(await missing()).toBe(0)
    expect(await db.prisma.studentEnrollment.count()).toBe(1)
    expect((await ledger(active.id))[0]).toMatchObject({ classId: cls.id, startReason: 'ADMISSION', endDate: null })
  })

  // ── Class change through the edit route (parity 6A-1, AT-15) ──
  it('a class change closes one row and opens the next; a new form needs a reviewer and a reason', async () => {
    const a = await newClass('Form 1A', 1)
    const b = await newClass('Form 1B', 1)
    const upper = await newClass('Form 2A', 2)
    const s = await placedStudent(a.id)

    const same = await call('admin', `/students/${s.id}`, { method: 'PATCH', body: { classId: b.id } })
    expect(same.status).toBe(200)
    expect(same.body.feeStructureDiffers).toBe(false)
    expect((await ledger(s.id)).map((e) => [e.classId, e.endReason])).toEqual([[a.id, 'CLASS_CHANGE'], [b.id, null]])

    const noReason = await call('admin', `/students/${s.id}`, { method: 'PATCH', body: { classId: upper.id } })
    expect(noReason.status).toBe(400)
    expect((await row(s.id)).classId).toBe(b.id)

    await db.prisma.feeStructure.create({
      data: { name: 'Tuition', code: 'TUI-2', category: 'TUITION', amount: 90000, classId: upper.id, academicYear: YEAR },
    })
    const moved = await call('admin', `/students/${s.id}`, {
      method: 'PATCH', body: { classId: upper.id, classChangeReason: 'Placed in the wrong form' },
    })
    expect(moved.status).toBe(200)
    expect(moved.body.feeStructureDiffers).toBe(true)
    expect(await db.prisma.auditLog.count({ where: { action: 'student.class_changed', entityId: s.id } })).toBe(2)
  })

  it('the edit route refuses a status change', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)
    const res = await call('admin', `/students/${s.id}`, { method: 'PATCH', body: { status: 'GRADUATED' } })
    expect(res.status).toBe(400)
    expect((await row(s.id)).status).toBe('ACTIVE')
  })

  it('a student without a placement row cannot be moved until reconcile has run', async () => {
    const a = await newClass('Form 1A', 1)
    const b = await newClass('Form 1B', 1)
    const s = await db.prisma.student.create({ data: studentData({ classId: a.id }) as never })
    const res = await call('admin', `/students/${s.id}`, { method: 'PATCH', body: { classId: b.id } })
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('Fix missing placements')
    expect((await row(s.id)).classId).toBe(a.id)
  })

  it('a new student gets an open placement, and cannot start as anything but active', async () => {
    const cls = await newClass('Form 1A', 1)
    const input = {
      firstName: 'New', lastName: 'Starter', dateOfBirth: '2012-01-01', sex: 'MALE' as const, nationality: 'Malawian',
      district: 'Zomba', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent', classId: cls.id,
    }
    await expect(studentService.create({ ...input, status: 'GRADUATED' } as never, 'uid-admin', 'admin'))
      .rejects.toMatchObject({ status: 400 })
    const created = await studentService.create(input as never, 'uid-admin', 'admin')
    expect((await ledger(created.id)).map((e) => [e.classId, e.startReason, e.endDate])).toEqual([[cls.id, 'ADMISSION', null]])
  })

  // ── Status changes (parity 6A-2) ────────────────────────
  it('graduate, correct and reactivate move status and ledger together', async () => {
    const form4 = await newClass('Form 4A', 4)
    const s = await placedStudent(form4.id)

    const graduated = await call('admin', `/students/${s.id}/status`, { method: 'PATCH', body: { status: 'GRADUATED' } })
    expect(graduated.status).toBe(200)
    expect((await ledger(s.id))[0]).toMatchObject({ endReason: 'GRADUATED' })

    const noReason = await call('admin', `/students/${s.id}/status`, { method: 'PATCH', body: { status: 'ACTIVE' } })
    expect(noReason.status).toBe(400)
    const corrected = await call('admin', `/students/${s.id}/status`, {
      method: 'PATCH', body: { status: 'ACTIVE', reason: 'Entered by mistake' },
    })
    expect(corrected.status).toBe(200)
    expect(await db.prisma.studentYearOutcome.count({ where: { studentId: s.id } })).toBe(0)
    expect((await ledger(s.id)).map((e) => [e.startReason, e.endReason])).toEqual([
      ['ADMISSION', 'GRADUATED'], ['CORRECTION', null],
    ])

    await studentService.softDelete(s.id, 'uid-admin', 'admin', { exitReason: 'WITHDRAWN', exitDate: '2026-12-01' })
    const back = await call('admin', `/students/${s.id}/status`, {
      method: 'PATCH', body: { status: 'ACTIVE', reason: 'Returned' },
    })
    expect(back.status).toBe(200)
    expect(await row(s.id)).toMatchObject({ status: 'ACTIVE', exitReason: null, exitDate: null })
    expect((await ledger(s.id)).at(-1)).toMatchObject({ startReason: 'REACTIVATION', endDate: null })
  })

  it('refuses a change the matrix does not allow and says what is allowed', async () => {
    const form4 = await newClass('Form 4A', 4)
    const s = await placedStudent(form4.id)
    await lifecycleService.changeStatus({ studentId: s.id, to: 'GRADUATED', actor: ADMIN })
    const res = await call('admin', `/students/${s.id}/status`, {
      method: 'PATCH', body: { status: 'ARCHIVED', exitReason: 'OTHER', exitDate: '2026-12-01' },
    })
    expect(res.status).toBe(409)
    expect(res.body.allowed).toEqual(['ACTIVE'])
  })

  it('AT-02: a failure part-way through graduation leaves status, outcome and ledger untouched', async () => {
    const form4 = await newClass('Form 4A', 4)
    const s = await placedStudent(form4.id)
    // Reading the academic year for the outcome row happens after the status and ledger writes.
    Object.defineProperty(holder.settings, 'current_academic_year', {
      configurable: true, get: () => { throw new Error('injected failure') },
    })
    await expect(lifecycleService.changeStatus({ studentId: s.id, to: 'GRADUATED', actor: ADMIN }))
      .rejects.toThrow('injected failure')
    expect((await row(s.id)).status).toBe('ACTIVE')
    expect(await db.prisma.studentYearOutcome.count()).toBe(0)
    expect((await ledger(s.id)).map((e) => e.endDate)).toEqual([null])
    expect(await db.prisma.auditLog.count({ where: { entityId: s.id } })).toBe(0)
  })

  it('two status changes at once: one wins, one is told the record changed', async () => {
    const form4 = await newClass('Form 4A', 4)
    const s = await placedStudent(form4.id)
    const results = await Promise.allSettled([
      lifecycleService.changeStatus({ studentId: s.id, to: 'GRADUATED', actor: ADMIN }),
      lifecycleService.changeStatus({
        studentId: s.id, to: 'ARCHIVED', actor: ADMIN, exit: { exitReason: 'WITHDRAWN', exitDate: '2026-12-01' },
      }),
    ])
    expect(outcomes(results)).toEqual(['fulfilled', 'rejected'])
    const entries = await ledger(s.id)
    expect(entries).toHaveLength(1)
    const status = (await row(s.id)).status
    expect(entries[0]!.endReason).toBe(status === 'ARCHIVED' ? 'EXITED' : 'GRADUATED')
    expect(await db.prisma.studentYearOutcome.count()).toBe(status === 'GRADUATED' ? 1 : 0)
  })

  it('two class changes at once leave one open row, matching the student record', async () => {
    const a = await newClass('Form 1A', 1)
    const b = await newClass('Form 1B', 1)
    const c = await newClass('Form 1C', 1)
    const s = await placedStudent(a.id)
    await Promise.allSettled([
      studentService.update(s.id, { classId: b.id }, 'uid-admin', 'admin'),
      studentService.update(s.id, { classId: c.id }, 'uid-admin', 'admin'),
    ])
    const open = (await ledger(s.id)).filter((e) => e.endDate === null)
    expect(open.map((e) => e.classId)).toEqual([(await row(s.id)).classId])
    const report = await runIntegrityReport()
    expect(report.checks.filter((x) => ['IC-03', 'IC-04', 'IC-05'].includes(x.code)).map((x) => x.count)).toEqual([0, 0, 0])
  })

  // ── Exit and reading the ledger (parity 6A-3, 7, 8) ─────
  it('archiving closes the placement as an exit, and the history hides the exit note', async () => {
    const cls = await newClass('Form 1A', 1)
    const s = await placedStudent(cls.id)

    const before = await call('academic', `/students/${s.id}`)
    expect(before.body.placement).toMatchObject({ classId: cls.id, className: 'Form 1A', startDate: '2026-09-07' })

    const res = await call('admin', `/students/${s.id}`, {
      method: 'DELETE', body: { exitReason: 'TRANSFERRED_OUT', exitDate: '2026-12-01', exitNote: 'private words' },
    })
    expect(res.status).toBe(200)
    expect((await ledger(s.id))[0]).toMatchObject({ endReason: 'EXITED', exitReason: 'TRANSFERRED_OUT' })

    const history = await call('academic', `/students/${s.id}/placements`)
    expect(history.status).toBe(200)
    expect(history.body.placements).toHaveLength(1)
    expect(JSON.stringify(history.body)).not.toContain('private words')
    expect((await call('academic', `/students/${s.id}`)).body.placement ?? null).toBeNull()
    expect((await call('student', `/students/${s.id}/placements`)).status).toBe(403)
  })

  // ── Attendance by date (AT-08, parity 6A-12) ────────────
  it('judges a register by who was in the class on that date', async () => {
    const a = await newClass('Form 1A', 1)
    const b = await newClass('Form 1B', 1)
    const s = await placedStudent(a.id)
    await studentService.update(s.id, { classId: b.id }, 'uid-admin', 'admin')
    const mark = (classId: string, date: string) =>
      attendanceService.markAttendance(classId, date, [{ studentId: s.id, status: 'PRESENT' }], 'uid-admin', 'academic')

    await mark(a.id, '2026-10-05')
    await expect(mark(b.id, '2026-10-05')).rejects.toMatchObject({ offenders: [s.id] })
    await expect(mark(a.id, '2027-01-12')).rejects.toMatchObject({ offenders: [s.id] })
    await mark(b.id, '2027-01-12')
    expect(await db.prisma.attendance.count()).toBe(2)
  })

  // ── Past-year assignments (parity 6A-18) ────────────────
  it('lists the assignments of the class the student was in for that term', async () => {
    const last = await newClass('Form 1A', 1, '2025/2026')
    const now = await newClass('Form 2A', 2)
    const s = await db.prisma.student.create({ data: studentData({ classId: now.id }) as never })
    await db.prisma.studentEnrollment.createMany({
      data: [
        { studentId: s.id, classId: last.id, academicYear: '2025/2026', form: 1, startDate: day('2025-09-08'), endDate: day('2026-07-20'), startReason: 'ADMISSION', endReason: 'PROMOTED', createdByUid: 'x', endedByUid: 'x' },
        { studentId: s.id, classId: now.id, academicYear: YEAR, form: 2, startDate: day('2026-07-20'), startReason: 'PROMOTION', createdByUid: 'x' },
      ],
    })
    await expect(enrollmentService.classForPeriod(s.id, '2025/2026', 1)).resolves.toMatchObject({ classId: last.id, form: 1 })
    await db.prisma.classSubjectAssignment.create({
      data: { classId: last.id, academicYear: '2025/2026', subject: 'English', teacherUid: 'uid-teacher', createdByUid: 'uid-admin' } as never,
    })
    await db.prisma.assignment.create({
      data: { classId: last.id, subject: 'English', title: 'Essay', dueDate: day('2025-10-10'), createdByUid: 'uid-teacher' } as never,
    })
    const report = await getStudentAssignments(s.id, '2025/2026', 1)
    expect(report.rows.map((r) => r.title)).toEqual(['Essay'])
  })

  // ── One primary guardian (parity 6A-26) ─────────────────
  it('tells the second of two writers that the primary guardian changed', async () => {
    const s = await db.prisma.student.create({ data: studentData() as never })
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const first = db.prisma.$transaction(async (tx) => {
      await tx.studentGuardian.create({
        data: { studentId: s.id, fullName: 'First', relation: 'Parent', phone: '0991111111', isPrimary: true },
      })
      await gate
    }, { timeout: 30_000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const second = studentService.addGuardian(
      s.id, { fullName: 'Second', relation: 'Parent', phone: '0992222222', isPrimary: true, isEmergencyContact: true } as never,
      'uid-admin', 'admin',
    )
    const refused = expect(second).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Reload') })
    await new Promise((resolve) => setTimeout(resolve, 500))
    release()
    await first
    await refused
    expect(await db.prisma.studentGuardian.count({ where: { studentId: s.id, isPrimary: true } })).toBe(1)
  })

  // ── Promotion (AT-07, parity 6A-14) ─────────────────────
  async function preview(count: number) {
    const from = await newClass('Form 1A', 1)
    const to = await newClass('Form 2A', 2, NEXT)
    await db.prisma.exam.create({
      data: {
        classId: from.id, academicYear: YEAR, term: 3, type: 'END_TERM', status: 'RESULTS_RELEASED', title: 'End of term',
        subject: 'English', date: day('2027-07-01'), timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', createdByUid: 'x',
      },
    })
    await db.prisma.student.createMany({
      data: Array.from({ length: count }, () => studentData({ classId: from.id }) as never),
    })
    const students = await db.prisma.student.findMany({ select: { id: true } })
    await db.prisma.studentEnrollment.createMany({
      data: students.map((s) => ({
        studentId: s.id, classId: from.id, academicYear: YEAR, form: 1,
        startDate: day('2026-09-07'), startReason: 'ADMISSION' as const, createdByUid: 'x',
      })),
    })
    await db.prisma.promotionRun.create({
      data: {
        academicYear: YEAR, triggeredBy: 'uid-admin',
        log: students.map((s) => ({
          studentId: s.id, currentClassId: from.id, currentForm: 1, outcome: 'PROMOTED',
          nextClassId: to.id, annualAverage: 60, passStatus: true,
        })),
      },
    })
    return { from, to, students }
  }

  it('commits a promotion of 1,000 students with a consistent ledger', async () => {
    const { from, to } = await preview(1000)
    const began = Date.now()
    await expect(promotionService.commitPromotion(YEAR, 'uid-admin')).resolves.toEqual({ committed: 1000 })
    console.info(`[timing] promotion commit of 1,000 students: ${Date.now() - began} ms`)
    expect(await db.prisma.studentEnrollment.count({ where: { classId: from.id, endReason: 'PROMOTED' } })).toBe(1000)
    expect(await db.prisma.studentEnrollment.count({ where: { classId: to.id, endDate: null, startReason: 'PROMOTION' } })).toBe(1000)
    const report = await runIntegrityReport()
    expect(report.checks.filter((x) => ['IC-03', 'IC-04', 'IC-05'].includes(x.code)).map((x) => x.count)).toEqual([0, 0, 0])
  })

  it('applies nothing when a student is archived between the drift check and the write', async () => {
    const { from, students } = await preview(2)
    // Archive one student at the last moment: after every check, just before the commit's transaction.
    holder.current = new Proxy(db.prisma as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop !== '$transaction') return target[prop as string]
        return async (writes: unknown) => {
          await db.prisma.student.update({ where: { id: students[1]!.id }, data: { status: 'ARCHIVED' } })
          return db.prisma.$transaction(writes as never)
        }
      },
    })
    try {
      await expect(promotionService.commitPromotion(YEAR, 'uid-admin')).rejects.toMatchObject({ status: 409 })
    } finally {
      holder.current = db.prisma as unknown as Record<string, unknown>
    }
    expect(await db.prisma.student.count({ where: { classId: from.id } })).toBe(2)
    expect(await db.prisma.annualResult.count()).toBe(0)
    expect(await db.prisma.studentEnrollment.count({ where: { endDate: { not: null } } })).toBe(0)
  })

  it('refuses to commit, writing nothing, while a student has no placement row', async () => {
    const { from, students } = await preview(2)
    await db.prisma.studentEnrollment.deleteMany({ where: { studentId: students[0]!.id } })
    await expect(promotionService.commitPromotion(YEAR, 'uid-admin')).rejects.toMatchObject({ status: 409 })
    expect(await db.prisma.student.count({ where: { classId: from.id } })).toBe(2)
    expect(await db.prisma.annualResult.count()).toBe(0)
  })
})
