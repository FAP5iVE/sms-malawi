/**
 * studentSafetyNets.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-0.1, SIS-0.3 and SIS-0.4.
 *
 * On a REAL Postgres:
 *   - the integrity report finds each planted defect and nothing else;
 *   - characterisation of the student writes the later tasks change (archive,
 *     graduation, conversion, promotion commit, attendance), so every change in
 *     behaviour shows up as an edit to an expectation here;
 *   - the first-login registration form is safe to submit again after a failure.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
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
vi.mock('@/lib/verifyAuth', () => ({ getAdminApp: () => ({}) }))
vi.mock('firebase-admin', () => ({ auth: () => auth }))
vi.mock('@/server/services/algoliaService', () => ({
  indexStudent: vi.fn(), updateStudent: vi.fn(), deleteStudent: vi.fn(), updateUserAccount: vi.fn(),
}))
vi.mock('@/server/services/guardian/guardianDirectorySync', () => ({ syncAfterWrite: vi.fn(async () => {}) }))
vi.mock('@/server/services/manebRegistrationService', () => ({ registrationSummaryForStudent: vi.fn(async () => null) }))
vi.mock('@/server/services/riskService', () => ({
  NO_RISK_VIEWER: { canViewRisk: false },
  resolveRiskPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
  assessStudents: vi.fn(async () => new Map()),
  redactAssessment: vi.fn(),
}))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (key: string) => holder.settings[key]),
}))

import * as studentService from '../services/studentService'
import * as enrollmentService from '../services/enrollmentService'
import * as promotionService from '../services/promotionService'
import * as attendanceService from '../services/attendanceService'
import * as classService from '../services/classService'
import * as feeService from '../services/feeService'
import * as examService from '../services/examService'
import { getStudentProgress } from '../services/analytics/studentAnalytics'
import { getPublishedResultPeriods } from '../services/analyticsService'
import { runIntegrityReport } from '../services/studentIntegrityService'

const YEAR = '2026/2027'
const NEXT = '2027/2028'
const ACTOR = 'uid-admin'

let db: TestDb
let seq = 0

function studentData(overrides: Record<string, unknown> = {}) {
  seq += 1
  return {
    registrationNo: `IT-${seq}`,
    firstName: `First${seq}`,
    lastName: `Last${seq}`,
    dateOfBirth: new Date('2010-01-01T00:00:00Z'),
    sex: 'FEMALE' as const,
    district: 'Blantyre',
    guardianName: 'Guardian',
    guardianPhone: '0990000000',
    guardianRelation: 'Parent',
    ...overrides,
  }
}

const newClass = (name: string, form: number, academicYear = YEAR, extra: Record<string, unknown> = {}) =>
  db.prisma.class.create({ data: { name, form, academicYear, ...extra } })

const newStudent = (overrides: Record<string, unknown> = {}) =>
  db.prisma.student.create({ data: studentData(overrides) as never })

/** The open placement row admission writes. */
const place = (studentId: string, classId: string) =>
  db.prisma.$transaction((tx) => enrollmentService.openPlacement(tx, { studentId, classId, reason: 'ADMISSION', actorUid: ACTOR }))

function applicationData(overrides: Record<string, unknown> = {}) {
  seq += 1
  return {
    firstName: `Applicant${seq}`,
    lastName: `Family${seq}`,
    dateOfBirth: new Date('2012-02-02T00:00:00Z'),
    sex: 'MALE' as const,
    nationality: 'Malawian',
    district: 'Zomba',
    guardianName: 'Guardian',
    guardianPhone: '0880000000',
    guardianRelation: 'Parent',
    applyingForForm: 1,
    status: 'APPROVED' as const,
    ...overrides,
  }
}

async function emptyStudentTables() {
  await db.prisma.$executeRawUnsafe(
    'TRUNCATE TABLE students, applications, classes, promotion_runs, exams, system_settings, audit_logs CASCADE',
  )
}

describe.skipIf(!integrationEnabled())('Student 360 safety nets (SIS-0)', () => {
  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  beforeEach(async () => {
    await emptyStudentTables()
    holder.settings = {
      current_academic_year: YEAR,
      current_term: 3,
      student_registration_no_format: 'SMS-{YYYY}-0000',
      promotion_min_average: 40,
      promotion_required_passes: 6,
    }
    auth.getUser.mockClear()
    auth.setCustomUserClaims.mockClear()
  })

  // ── SIS-0.1 ─────────────────────────────────────────────
  describe('integrity report', () => {
    const byCode = async () => {
      const report = await runIntegrityReport()
      return new Map(report.checks.map((c) => [c.code, c]))
    }

    it('is clear on an empty database and on well-formed records', async () => {
      const form1 = await newClass('Form 1A', 1)
      const placed = await newStudent({
        classId: form1.id,
        guardians: { create: { fullName: 'G', relation: 'Parent', phone: '0990000000', isPrimary: true } },
      })
      await place(placed.id, form1.id)
      const report = await runIntegrityReport()
      expect(report.academicYear).toBe(YEAR)
      expect(report.checks.map((c) => c.code)).toEqual(
        ['IC-01', 'IC-02', 'IC-03', 'IC-04', 'IC-05', 'IC-06', 'IC-07', 'IC-08', 'IC-09', 'IC-10', 'IC-11', 'IC-13', 'IC-14', 'IC-15', 'IC-16', 'IC-17', 'IC-18'],
      )
      expect(report.checks.filter((c) => c.count > 0)).toEqual([])
    })

    it('finds each planted defect', async () => {
      const archived = await newClass('Old 1A', 1, YEAR, { status: 'ARCHIVED' })
      const oldYear = await newClass('Form 1Z', 1, '2023/2024')
      const inArchived = await newStudent({ classId: archived.id })
      const inOldYear = await newStudent({ classId: oldYear.id })
      const noExit = await newStudent({ status: 'ARCHIVED' })
      const activeWithExit = await newStudent({ exitReason: 'OTHER', exitDate: new Date('2026-10-01') })
      const nrbHolder = await newStudent({ nrbNumber: 'NRB-1' })
      const pending = await db.prisma.application.create({
        data: applicationData({ nrbNumber: 'nrb-1 ', status: 'PENDING' }),
      })
      const lost = await db.prisma.application.create({ data: applicationData({ status: 'ADMITTED' }) })
      // SIS-3.1: the database now refuses a link to a student who does not exist, so that defect cannot be planted.
      await expect(db.prisma.application.create({
        data: applicationData({ status: 'ADMITTED', convertedStudentId: 'nobody' }),
      })).rejects.toMatchObject({ code: 'P2003' })
      const twinA = await newStudent({ firstName: 'Ada', lastName: 'Phiri' })
      const twinB = await newStudent({ firstName: 'ada ', lastName: 'PHIRI' })
      const noPrimary = await newStudent({
        guardians: { create: { fullName: 'G', relation: 'Parent', phone: '1' } },
      })
      // SIS-2.1b: the database now refuses a second primary guardian, so that defect cannot be planted.
      await expect(newStudent({
        guardians: {
          create: [
            { fullName: 'G', relation: 'Parent', phone: '1', isPrimary: true },
            { fullName: 'H', relation: 'Parent', phone: '2', isPrimary: true },
          ],
        },
      })).rejects.toMatchObject({ code: 'P2002' })
      const elsewhere = await newClass('Form 1B', 1)
      const here = await newClass('Form 1C', 1)
      const misplaced = await newStudent({ classId: here.id })
      await db.prisma.studentEnrollment.create({
        data: {
          studentId: misplaced.id, classId: elsewhere.id, academicYear: YEAR, form: 1,
          startDate: new Date('2026-09-10'), startReason: 'ADMISSION', createdByUid: ACTOR,
        },
      })
      const graduate = await newStudent({ status: 'GRADUATED' })

      const checks = await byCode()
      const ids = (code: string) => checks.get(code)!.samples.map((s) => s.id).sort()

      expect(ids('IC-01')).toEqual([inArchived.id])
      expect(ids('IC-02')).toEqual([inOldYear.id])
      expect(ids('IC-03')).toEqual([inArchived.id, inOldYear.id].sort())
      expect(ids('IC-04')).toEqual([])
      expect(ids('IC-05')).toEqual([misplaced.id])
      expect(ids('IC-06')).toEqual([noExit.id, activeWithExit.id].sort())
      expect(ids('IC-07')).toEqual([lost.id])
      expect(ids('IC-08')).toEqual([nrbHolder.id, pending.id].sort())
      expect(ids('IC-09')).toEqual([twinA.id, twinB.id].sort())
      expect(ids('IC-10')).toEqual([noPrimary.id])
      expect(ids('IC-14')).toEqual([graduate.id])
      expect(checks.get('IC-01')!.samples[0]!.label).toBe(
        `${inArchived.registrationNo} ${inArchived.firstName} ${inArchived.lastName}`,
      )
    })

    it('allows next-year classes once this year’s promotion is committed', async () => {
      const next = await newClass('Form 2A', 2, NEXT)
      await newStudent({ classId: next.id })
      expect((await byCode()).get('IC-02')!.count).toBe(1)

      await db.prisma.promotionRun.create({
        data: { academicYear: YEAR, status: 'COMMITTED', triggeredBy: ACTOR },
      })
      expect((await byCode()).get('IC-02')!.count).toBe(0)
    })

    it('caps samples at 20 while counting everything', async () => {
      for (let i = 0; i < 23; i += 1) await newStudent({ status: 'ARCHIVED' })
      const check = (await byCode()).get('IC-06')!
      expect(check.count).toBe(23)
      expect(check.samples).toHaveLength(20)
    })
  })

  // ── SIS-0.3 characterisation ────────────────────────────
  describe('current behaviour of student writes', () => {
    it('archive stores the exit details on the student row', async () => {
      const s = await newStudent()
      await studentService.softDelete(s.id, ACTOR, 'admin', { exitReason: 'TRANSFERRED_OUT', exitDate: '2026-12-01' })
      const row = await db.prisma.student.findUniqueOrThrow({ where: { id: s.id } })
      expect(row.status).toBe('ARCHIVED')
      expect(row.exitReason).toBe('TRANSFERRED_OUT')
      expect(row.exitDate?.toISOString().slice(0, 10)).toBe('2026-12-01')
    })

    it('graduation records a GRADUATED year outcome', async () => {
      const form4 = await newClass('Form 4A', 4)
      const s = await newStudent({ classId: form4.id })
      await place(s.id, form4.id)
      await studentService.changeStatus(s.id, 'GRADUATED', ACTOR, 'admin')
      const outcomes = await db.prisma.studentYearOutcome.findMany({ where: { studentId: s.id } })
      expect(outcomes.map((o) => [o.academicYear, o.outcome])).toEqual([[YEAR, 'GRADUATED']])
    })

    it('conversion creates the student and links the application', async () => {
      const form1 = await newClass('Form 1A', 1)
      const app = await db.prisma.application.create({ data: applicationData() })
      const result = await studentService.createFromApplication({
        applicationId: app.id, classId: form1.id, actorUid: ACTOR, actorRole: 'admin',
      })
      const after = await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })
      expect(after.status).toBe('ADMITTED')
      expect(after.convertedStudentId).toBe(result.student.id)
      expect(result.student.classId).toBe(form1.id)
    })

    it('conversion is blocked by an NRB number another student holds (SIS-1.8)', async () => {
      const form1 = await newClass('Form 1A', 1)
      await newStudent({ nrbNumber: 'NRB-9' })
      const app = await db.prisma.application.create({ data: applicationData({ nrbNumber: 'NRB-9' }) })
      await expect(studentService.createFromApplication({
        applicationId: app.id, classId: form1.id, actorUid: ACTOR, actorRole: 'admin',
      })).rejects.toMatchObject({ status: 409 })
      expect(await db.prisma.student.count()).toBe(1)
      expect((await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe('APPROVED')
    })

    it('conversion refuses a class from a year other than the one applied for (SIS-1.8)', async () => {
      const later = await newClass('Form 1A', 1, NEXT)
      const app = await db.prisma.application.create({ data: applicationData({ academicYear: YEAR }) })
      await expect(studentService.createFromApplication({
        applicationId: app.id, classId: later.id, actorUid: ACTOR, actorRole: 'admin',
      })).rejects.toMatchObject({ status: 400 })
      expect(await db.prisma.student.count()).toBe(0)
    })

    it('a class with students placed in it cannot be archived (SIS-1.3)', async () => {
      const cls = await newClass('Form 1A', 1)
      const s = await newStudent({ classId: cls.id })
      await expect(classService.archiveClass(cls.id, ACTOR, 'admin')).rejects.toMatchObject({
        status: 409, message: expect.stringContaining('1 student is still placed'),
      })
      // the edit route (and an approved class.edit) reaches the same guard
      await expect(classService.updateClass(cls.id, { status: 'ARCHIVED' }, ACTOR, 'admin'))
        .rejects.toMatchObject({ status: 409 })
      await expect(classService.updateClass(cls.id, { room: 'B2' }, ACTOR, 'admin')).resolves.toMatchObject({ room: 'B2' })
      await db.prisma.student.update({ where: { id: s.id }, data: { status: 'ARCHIVED' } })
      await classService.archiveClass(cls.id, ACTOR, 'admin')
      expect((await db.prisma.class.findUniqueOrThrow({ where: { id: cls.id } })).status).toBe('ARCHIVED')
    })

    it('a student who has left cannot be invoiced (SIS-1.4)', async () => {
      const s = await newStudent({ status: 'ARCHIVED' })
      await expect(feeService.generateInvoice(
        { studentId: s.id, academicYear: YEAR, term: 1, feeStructureIds: [] }, ACTOR, 'finance',
      )).rejects.toMatchObject({ status: 409 })
      expect(await db.prisma.invoice.count()).toBe(0)
    })

    it('promotion commit refuses a preview a student has moved away from (SIS-1.7)', async () => {
      const from = await newClass('Form 1A', 1)
      const to = await newClass('Form 2A', 2, NEXT)
      const s = await newStudent({ classId: from.id })
      await db.prisma.exam.create({
        data: {
          classId: from.id, academicYear: YEAR, term: 3, type: 'END_TERM', status: 'RESULTS_RELEASED',
          title: 'English end of term', subject: 'English', date: new Date('2027-07-01'), timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', createdByUid: ACTOR,
        },
      })
      await db.prisma.promotionRun.create({
        data: {
          academicYear: YEAR, triggeredBy: ACTOR,
          log: [{ studentId: s.id, currentClassId: from.id, currentForm: 1, outcome: 'PROMOTED',
                  nextClassId: to.id, annualAverage: 60, passStatus: true }],
        },
      })
      await db.prisma.student.update({ where: { id: s.id }, data: { status: 'ARCHIVED' } })

      const err = await promotionService.commitPromotion(YEAR, ACTOR).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(promotionService.PromotionDriftError)
      expect((err as promotionService.PromotionDriftError).drift).toMatchObject([
        { studentId: s.id, expected: { status: 'ACTIVE', classId: from.id }, actual: { status: 'ARCHIVED' } },
      ])

      const row = await db.prisma.student.findUniqueOrThrow({ where: { id: s.id } })
      expect(row.classId).toBe(from.id)
      expect(await db.prisma.annualResult.count()).toBe(0)
      expect((await db.prisma.promotionRun.findFirstOrThrow()).status).not.toBe('COMMITTED')
    })

    it('attendance refuses the whole register when a student is not in the class (SIS-1.5)', async () => {
      const here = await newClass('Form 1A', 1)
      const there = await newClass('Form 1B', 1)
      const stranger = await newStudent({ classId: there.id })
      const member = await newStudent({ classId: here.id })
      const gone = await newStudent({ classId: here.id, status: 'ARCHIVED' })
      const err = await attendanceService.markAttendance(here.id, '2026-10-05', [
        { studentId: member.id, status: 'PRESENT' },
        { studentId: stranger.id, status: 'PRESENT' },
        { studentId: gone.id, status: 'ABSENT' },
      ], ACTOR, 'academic').catch((e: unknown) => e)
      expect(err).toBeInstanceOf(attendanceService.RosterChangedError)
      expect((err as attendanceService.RosterChangedError).offenders).toEqual([stranger.id, gone.id])
      expect(await db.prisma.attendance.count()).toBe(0)
    })

    it('a learner reads computed results only once the term is published (SIS-1.9)', async () => {
      const cls = await newClass('Form 1A', 1)
      const s = await newStudent({ classId: cls.id })
      const exam = await db.prisma.exam.create({
        data: {
          classId: cls.id, academicYear: YEAR, term: 1, type: 'END_TERM', status: 'RESULTS_APPROVED',
          title: 'English end of term', subject: 'English', date: new Date('2026-12-01'),
          timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', createdByUid: ACTOR,
        },
      })
      await db.prisma.termResult.create({
        data: {
          studentId: s.id, classId: cls.id, academicYear: YEAR, term: 1, totalMark: 70, average: 70,
          grade: 'B', passStatus: true, subjectResults: { English: { average: 70, grade: 'B', pass: true } },
        },
      })

      // staff see it before release; the learner does not, on any of the readers
      await expect(examService.getStudentResults(s.id, YEAR, 1)).resolves.toMatchObject({ average: 70 })
      await expect(examService.getStudentResults(s.id, YEAR, 1, { publishedOnly: true }))
        .rejects.toMatchObject({ status: 403, code: 'RESULTS_NOT_PUBLISHED' })
      await expect(examService.getStudentClassStanding(s.id, YEAR, 1, { publishedOnly: true }))
        .rejects.toMatchObject({ code: 'RESULTS_NOT_PUBLISHED' })
      await expect(getStudentProgress(s.id, YEAR, 1)).resolves.toMatchObject({
        terms: [], current: null, currentUnpublished: true, withheldTerms: [],
      })
      expect(await getPublishedResultPeriods(s.id)).toEqual(new Set())

      await db.prisma.exam.update({ where: { id: exam.id }, data: { status: 'RESULTS_RELEASED' } })
      await expect(examService.getStudentResults(s.id, YEAR, 1, { publishedOnly: true })).resolves.toMatchObject({ average: 70 })
      await expect(examService.getStudentClassStanding(s.id, YEAR, 1, { publishedOnly: true }))
        .resolves.toMatchObject({ classId: cls.id })
      const progress = await getStudentProgress(s.id, YEAR, 1)
      expect(progress.currentUnpublished).toBe(false)
      expect(progress.current).toMatchObject({ average: 70 })
      expect(await getPublishedResultPeriods(s.id)).toEqual(new Set([`${YEAR}|1`]))
    })

    it('the attendance summary counts a date once when two classes recorded it (SIS-1.6)', async () => {
      const a = await newClass('Form 1A', 1)
      const b = await newClass('Form 1B', 1)
      const s = await newStudent({ classId: a.id })
      const date = new Date('2026-10-05T00:00:00Z')
      await db.prisma.attendance.createMany({
        data: [
          { studentId: s.id, classId: a.id, date, status: 'PRESENT', markedBy: ACTOR },
          { studentId: s.id, classId: b.id, date, status: 'ABSENT', markedBy: ACTOR },
        ],
      })
      const summary = await attendanceService.getAttendanceSummaryForTerm(s.id, YEAR, 1)
      expect(summary).toMatchObject({ daysPresent: 1, daysAbsent: 0, daysLate: 0, totalDays: 1 })
    })
  })

  // ── SIS-0.4 ─────────────────────────────────────────────
  describe('first-login registration form', () => {
    it('can be submitted again after the sign-in update failed', async () => {
      const s = await newStudent({ firebaseUid: 'uid-student' })
      auth.setCustomUserClaims.mockRejectedValueOnce(new Error('sign-in service unavailable'))
      const input = { village: 'Chilomoni', nrbNumber: 'NRB-77' }

      await expect(studentService.completeOwnRegistration('uid-student', input)).rejects.toThrow('unavailable')
      await studentService.completeOwnRegistration('uid-student', input)

      const row = await db.prisma.student.findUniqueOrThrow({ where: { id: s.id } })
      expect(row.village).toBe('Chilomoni')
      expect(row.nrbNumber).toBe('NRB-77')
      expect(row.registrationCompletedAt).not.toBeNull()
      expect(auth.setCustomUserClaims).toHaveBeenLastCalledWith('uid-student', { role: 'student', registrationPending: false })
    })
  })
})
