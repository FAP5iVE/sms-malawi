/**
 * studentStory.itest.ts
 * [CHANGE TYPE]: NEW FILE. Historical Continuity Part 7, INT-8 ("one student story", §9).
 *
 * One student from application to leaving, through the real services against a REAL Postgres: admit, mark attendance,
 * correct it, edit a phone number, record a special need, release results, reopen with a reason, release again, issue
 * the report card twice, move class, end the need, promote, leave. The Story tab must show each moment once, in order, under the right chapter; each role
 * only its own chapters; and what was published must read the same after the class, teacher and scale change.
 * Also INT-2 (an identity edit keeps one revision with one audit entry; a class move or a status change keeps none)
 * and the part of INT-1 that a story can show (all five history sources, without the welfare details).
 *
 * Only the clock, sign-in and outside services are stood in for.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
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
vi.mock('@/lib/verifyAuth', () => ({ getAdminApp: () => ({}) }))
vi.mock('firebase-admin', () => ({
  auth: () => ({ updateUser: vi.fn(), revokeRefreshTokens: vi.fn(), setCustomUserClaims: vi.fn() }),
}))
vi.mock('@/lib/storage', () => {
  let files = 0
  return {
    FILE_PREFIX: { REPORT_CARD: 'report-card', TRANSCRIPT: 'transcript' },
    uploadFile: vi.fn(async (prefix: string) => ({ fileId: `${prefix}/file-${++files}` })),
    getSignedViewUrl: vi.fn(async (key: string) => `https://files.test/${key}`),
  }
})
vi.mock('@/server/services/announcementService', () => ({ createAnnouncement: vi.fn(async () => ({ id: 'a1' })) }))
vi.mock('@/server/services/algoliaService', () => ({
  indexStudent: vi.fn(), updateStudent: vi.fn(), deleteStudent: vi.fn(), updateUserAccount: vi.fn(),
  indexApplication: vi.fn(), updateApplication: vi.fn(),
}))
vi.mock('@/server/services/guardian/guardianDirectorySync', () => ({ syncAfterWrite: vi.fn(async () => {}) }))

import * as applicationService from '../services/applicationService'
import * as studentService from '../services/studentService'
import * as attendanceService from '../services/attendanceService'
import * as examService from '../services/examService'
import * as reportCards from '../services/reportCardService'
import * as promotionService from '../services/promotionService'
import * as lifecycleService from '../services/lifecycleService'
import * as settingsService from '../services/settingsService'
import { endSupportNeed } from '../services/history/supportNeeds'
import { reportCardFromRevision } from '../services/history/reportCardFromRevision'
import { invalidateGradeCache } from '../services/gradeService'
import { timeline } from '../services/studentTimelineService'
import { SETTING_KEYS } from '@shared/types/settings'
import type { SealedTermResult } from '@shared/schemas/history'
import type { ApiTimelineEvent } from '@shared/types/api'

const YEAR = '2025/2026'
const NEXT = '2026/2027'
const ADMIN = { uid: 'uid-admin', role: 'admin' as const }
const OFFICER = { uid: 'uid-officer', role: 'exam_officer' as const }
const HEAD = { uid: 'uid-head', role: 'high_rank' as const }

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
/** Every step happens on its own day of the school year, so the story has one right order. */
const on = (value: string) => vi.setSystemTime(new Date(`${value}T09:00:00.000Z`))

const CHAPTERS: Record<'finance' | 'library' | 'academic' | 'hr', string[]> = {
  finance:  ['admission', 'journey', 'accounts', 'outcome'],
  library:  ['admission', 'journey', 'library', 'outcome'],
  academic: ['admission', 'journey', 'academics', 'attendance', 'care', 'outcome'],
  hr:       ['admission', 'journey', 'care', 'outcome'],
}

describe.skipIf(!integrationEnabled())('INT-8: one student story', () => {
  let db: TestDb
  let studentId = ''
  const classes: Record<'a' | 'b' | 'next', string> = { a: '', b: '', next: '' }
  const cards: Record<string, Awaited<ReturnType<typeof reportCards.getReportCardData>>> = {}
  const kept: Record<string, { revisions: number; edits: number }> = {}

  /** What has been kept about edits to the student record: identity revisions, and audit entries for an edit. */
  const keep = async (moment: string) => {
    kept[moment] = {
      revisions: await db.prisma.studentIdentityRevision.count({ where: { studentId } }),
      edits: await db.prisma.auditLog.count({ where: { action: 'student.edit', entityId: studentId } }),
    }
  }

  const staff = (uid: string, role: 'lower_rank' | 'high_rank' | 'admin' | 'exam_officer', firstName: string, lastName: string) =>
    db.prisma.staffProfile.create({
      data: {
        uid, role, firstName, lastName, employeeNo: uid, email: `${uid}@school.test`, department: 'School',
        jobTitle: role === 'high_rank' ? 'Head Teacher' : 'Teacher', dateJoined: day('2020-01-01'),
      },
    })

  const term = (number: number) =>
    settingsService.set(SETTING_KEYS.CURRENT_TERM, number as 1 | 2 | 3, ADMIN.uid)

  /** The end-of-term exam of one class, marked, checked and approved. Only the named student is ever marked above 60. */
  async function approvedExam(classId: string, termNo: number, mark: number, subject = 'English') {
    const exam = await db.prisma.exam.create({
      data: {
        type: 'END_TERM', subject, classId, title: `${subject} term ${termNo}`, date: new Date(),
        timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', academicYear: YEAR, term: termNo,
        status: 'MARKS_PENDING', createdByUid: OFFICER.uid,
      },
    })
    const sitting = await db.prisma.student.findMany({ where: { classId, status: 'ACTIVE' }, select: { id: true } })
    await examService.finalizeMarks(exam.id, OFFICER, sitting.map((s) => ({ examId: exam.id, studentId: s.id, mark, absent: false })))
    await examService.approveResults(exam.id, OFFICER)
    return exam.id
  }

  const card = async (termNo: 1 | 3) => {
    const { issueDate: _issued, ...data } = await reportCards.getReportCardData(studentId, termNo, YEAR)
    return data as Awaited<ReturnType<typeof reportCards.getReportCardData>>
  }

  const told = (events: ApiTimelineEvent[]) =>
    [...events].reverse().map((e) => `${e.at.slice(0, 10)} ${e.chapter}: ${e.title}`)

  const story = (role: 'admin' | 'finance' | 'library' | 'academic' | 'hr') =>
    timeline(studentId, { chapters: [], limit: 100 }, { uid: `uid-${role}`, role })

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    on('2025-08-01')
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    const p = db.prisma

    await staff('uid-teacher', 'lower_rank', 'Mary', 'Phiri')
    await staff(HEAD.uid, 'high_rank', 'John', 'Mwale')
    await staff(ADMIN.uid, 'admin', 'Ada', 'Admin')
    await staff(OFFICER.uid, 'exam_officer', 'Eve', 'Officer')
    for (const [key, name, form, academicYear] of [
      ['a', 'Form 1 A', 1, YEAR], ['b', 'Form 1 B', 1, YEAR], ['next', 'Form 2 A', 2, NEXT],
    ] as const) {
      classes[key] = (await p.class.create({ data: { name, form, academicYear, teacherId: 'uid-teacher' } })).id
    }
    for (const [number, startDate, endDate] of [
      [1, '2025-09-01', '2025-12-19'], [2, '2026-01-05', '2026-04-10'], [3, '2026-04-27', '2026-07-31'],
    ] as const) {
      await p.academicTerm.create({ data: { academicYear: YEAR, term: number, startDate: day(startDate), endDate: day(endDate) } })
    }
    for (let grade = 1; grade <= 4; grade++) {
      await p.gradingScale.create({
        data: {
          examType: 'INTERNAL_F1F2', grade: ['A', 'B', 'C', 'F'][grade - 1]!, minPercent: [75, 60, 40, 0][grade - 1]!,
          maxPercent: [100, 74, 59, 39][grade - 1]!, pass: grade < 4, label: `Band ${grade}`, displayOrder: grade,
        },
      })
    }
    await settingsService.set(SETTING_KEYS.CURRENT_ACADEMIC_YEAR, YEAR, ADMIN.uid)
    await term(1)

    // ── Application and admission ──
    const application = await p.application.create({
      data: {
        firstName: 'Chikondi', lastName: 'Banda', dateOfBirth: day('2011-03-01'), sex: 'FEMALE', nationality: 'Malawian',
        district: 'Blantyre', guardianName: 'Guardian', guardianPhone: '0990000000', guardianRelation: 'Parent',
        applyingForForm: 1, academicYear: YEAR,
      },
    })
    on('2025-08-20')
    await applicationService.updateApplicationStatus(application.id, 'APPROVED', ADMIN.uid, ADMIN.role)
    on('2025-09-01')
    const admitted = await studentService.createFromApplication({
      applicationId: application.id, classId: classes.a, actorUid: ADMIN.uid, actorRole: ADMIN.role,
    })
    studentId = admitted.student.id

    // ── Attendance, then a correction on a later day ──
    on('2025-09-10')
    await attendanceService.markAttendance(classes.a, '2025-09-10', [{ studentId, status: 'ABSENT' }], 'uid-teacher', 'lower_rank')
    on('2025-09-12')
    await attendanceService.markAttendance(
      classes.a, '2025-09-10', [{ studentId, status: 'PRESENT' }], ADMIN.uid, ADMIN.role,
      { reasonCode: 'MARKED_IN_ERROR' },
    )

    on('2025-09-20')
    await keep('beforePhoneEdit')
    await studentService.update(studentId, { guardianPhone: '0880000000' }, ADMIN.uid, ADMIN.role)
    await keep('afterPhoneEdit')

    on('2025-10-05')
    const need = await studentService.addSupportNeed(
      studentId, { type: 'LOW_VISION', accommodation: 'Front row seat', assistiveDevice: 'Large print' }, ADMIN.uid, ADMIN.role,
    )

    // ── Term 1: published, reopened with a reason, published again ──
    on('2025-12-10')
    const exam = await approvedExam(classes.a, 1, 70)
    on('2025-12-18')
    await examService.releaseTermEndResults(YEAR, 1, HEAD)
    cards.first = await card(1)

    on('2026-01-08')
    await term(2)
    await examService.unlockMarks(exam, OFFICER, { reason: 'Marking error in question three' })
    on('2026-01-09')
    await examService.finalizeMarks(exam, OFFICER, [{ examId: exam, studentId, mark: 82, absent: false }])
    await examService.approveResults(exam, OFFICER)
    await examService.releaseResults(exam, HEAD)

    on('2026-01-12')
    await reportCards.generateSingleReportCard(studentId, 1, YEAR, ADMIN.uid)
    on('2026-01-13')
    await reportCards.generateSingleReportCard(studentId, 1, YEAR, ADMIN.uid)
    cards.published = await card(1)

    // ── Moved class; the teacher and the grading scale change ──
    on('2026-02-02')
    await studentService.update(studentId, { classId: classes.b }, ADMIN.uid, ADMIN.role)
    await p.class.update({ where: { id: classes.a }, data: { name: 'Form 1 Blue', teacherId: HEAD.uid } })
    await p.gradingScale.updateMany({ data: { label: 'New band' } })
    invalidateGradeCache()

    on('2026-02-10')
    await endSupportNeed(studentId, need.id, { endedReason: 'Glasses now fitted' }, ADMIN)

    // ── Term 3, promotion, leaving ──
    on('2026-07-20')
    await term(3)
    // Promotion to Form 2 takes six passed subjects, English among them.
    for (const subject of ['English', 'Mathematics', 'Chichewa', 'Biology', 'History', 'Geography']) {
      await approvedExam(classes.b, 3, 70, subject)
    }
    on('2026-07-28')
    await examService.releaseTermEndResults(YEAR, 3, HEAD)
    on('2026-08-10')
    await promotionService.runPromotion(YEAR, ADMIN.uid, true)
    await promotionService.commitPromotion(YEAR, ADMIN.uid)
    on('2026-09-15')
    await settingsService.set(SETTING_KEYS.CURRENT_ACADEMIC_YEAR, NEXT, ADMIN.uid)
    await term(1)
    await keep('beforeExit')
    await lifecycleService.changeStatus({
      studentId, to: 'ARCHIVED', actor: ADMIN,
      exit: { exitReason: 'WITHDRAWN', exitDate: '2026-09-15', clearanceAck: true },
    })
    await keep('afterExit')
    on('2026-10-01')
  }, 240_000)

  afterAll(async () => {
    vi.useRealTimers()
    holder.current = null
    await db?.teardown().catch(() => undefined)
  })

  it('shows each moment once, in the order it happened, under its chapter', async () => {
    const { events } = await story('admin')
    // Issuing the same card a second time made no second document, so the story tells it once.
    expect(told(events)).toEqual([
      '2025-08-01 admission: Applied for Form 1',
      '2025-08-20 admission: Application approved',
      '2025-09-01 journey: Placed in Form 1 Blue',
      '2025-09-01 admission: Admitted',
      '2025-09-12 attendance: Attendance corrected: Absent → Present on 10 Sept',
      '2025-09-20 records: Record updated: guardian phone',
      '2025-10-05 care: Special need recorded: Low vision',
      '2025-12-18 academics: Term 1 results published (version 1)',
      '2025-12-19 attendance: Term 1 2025/2026 attendance',
      '2026-01-09 academics: Term 1 results published (version 2)',
      '2026-01-12 academics: Report card issued (Term 1, 2025/2026)',
      '2026-02-02 journey: Moved to Form 1 B',
      '2026-02-10 care: Special need ended: Low vision',
      '2026-07-28 academics: Term 3 results published (version 1)',
      '2026-08-10 journey: Promoted to Form 2 A',
      '2026-08-10 journey: Form 1 result for 2025/2026: Promoted',
      '2026-09-15 journey: Left the school',
    ])
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length)
    expect(events.find((e) => e.title === 'Term 1 results published (version 2)')?.summary)
      .toBe('2025/2026 · Average 82.0 · Pass')
  })

  it('keeps the welfare details of the ended need out of the story, for every role', async () => {
    for (const role of ['admin', 'finance', 'library', 'academic', 'hr'] as const) {
      expect(JSON.stringify(await story(role))).not.toMatch(/Front row seat|Large print|Glasses now fitted/)
    }
  })

  it('keeps one revision and one audit entry for the phone edit, and no revision for a class move or leaving', () => {
    expect(kept.beforePhoneEdit).toEqual({ revisions: 0, edits: 0 })
    expect(kept.afterPhoneEdit).toEqual({ revisions: 1, edits: 1 })
    // The class move is audited as an edit, but changes no identity detail.
    expect(kept.beforeExit).toEqual({ revisions: 1, edits: 2 })
    expect(kept.afterExit).toEqual(kept.beforeExit)
  })

  it.each(['finance', 'library', 'academic', 'hr'] as const)('gives %s only the chapters it may see', async (role) => {
    const all = (await story('admin')).events
    const { events, chapters } = await story(role)
    expect(chapters).toEqual(CHAPTERS[role])
    // Academics is told differently without the permission for version history: checked below.
    // The Care chapter also holds cases and risk, so having it does not mean seeing the special needs: those ask for
    // the welfare permission, which of these four roles only HR holds.
    const welfare = (e: ApiTimelineEvent) => e.title.startsWith('Special need ')
    expect(events.filter((e) => e.chapter !== 'academics').map((e) => e.id))
      .toEqual(all
        .filter((e) => e.chapter !== 'academics' && CHAPTERS[role].includes(e.chapter) && (role === 'hr' || !welfare(e)))
        .map((e) => e.id))
    expect(told(events.filter((e) => e.chapter === 'academics'))).toEqual(chapters.includes('academics') ? [
      '2025-12-18 academics: Term 1 2025/2026 results',
      '2026-07-28 academics: Term 3 2025/2026 results',
    ] : [])
  })

  it('reads the published card the same after the class, teacher and scale change', async () => {
    expect(await card(1)).toEqual(cards.published)
  })

  it('still holds the first release exactly as it was published', async () => {
    const versions = await db.prisma.termResultRevision.findMany({
      where: { studentId, academicYear: YEAR, term: 1 }, orderBy: { revisionNo: 'asc' },
    })
    expect(versions.map((v) => v.revisionNo)).toEqual([1, 2])
    const rebuilt = reportCardFromRevision(
      versions[0]!.content as unknown as SealedTermResult, { promotionStatus: null, nextClass: undefined },
    )
    expect(cards.first).toMatchObject(JSON.parse(JSON.stringify(rebuilt)))
    expect(cards.first!.subjects).toMatchObject([{ subject: 'English', total: 70 }])
    expect(cards.published!.subjects).toMatchObject([{ subject: 'English', total: 82 }])
  })
})
