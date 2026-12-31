/**
 * student360.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-6.1 to 6.4, 6.6 and 6.7.
 *
 * The story and section routes over HTTP against a REAL Postgres, with only sign-in stubbed: the role comes from a
 * test header. What each role may see is worked out here from the real ROLE_PERMISSIONS, not from the service.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import express, { type NextFunction, type Request, type Response } from 'express'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createTestDb, integrationEnabled, type TestDb } from './harness'
import { hasPermission, type Permission } from '@shared/types/permissions'
import type { UserRole } from '@shared/types/roles'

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
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (key: string) => (key.toLowerCase().includes('term') ? '1' : '2026/2027')),
}))

import { studentsRouter } from '@/server/routes/students'

let db: TestDb
let server: Server
let base = ''
let id = ''

const at = (iso: string) => new Date(`${iso}T08:00:00.000Z`)
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

/** Every staff role that may open a student page. */
const ROLES: UserRole[] = ['admin', 'high_rank', 'finance', 'library', 'lower_rank', 'academic', 'hr', 'exam_officer']

const CHAPTER_NEEDS: Array<[string, Permission[]]> = [
  ['admission',  ['student.view']],
  ['journey',    ['student.view']],
  ['academics',  ['exam.viewReleasedResults']],
  ['attendance', ['student.viewAttendance']],
  ['accounts',   ['student.viewFeeStatus']],
  ['library',    ['student.viewLibraryStatus']],
  ['care',       ['student.viewWelfare', 'student.viewRiskStatus']],
  ['outcome',    ['student.view']],
  ['records',    ['student.edit']],
]
const chaptersFor = (role: UserRole) =>
  CHAPTER_NEEDS.filter(([, any]) => any.some((p) => hasPermission(role, p))).map(([chapter]) => chapter)

/** Words that exist only inside welfare fields: no story or section response may ever carry them. */
const SECRETS = ['SECRET-NOTE', 'SECRET-MEDICAL', 'SECRET-EXIT', 'SECRET-CASE', 'SECRET-NEED']

type Body = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

async function get(role: string, path: string) {
  const res = await fetch(`${base}${path}`, { headers: { 'x-role': role } })
  return { status: res.status, body: (await res.json()) as Body }
}

const story = (role: string, query = 'limit=100') => get(role, `/students/${id}/timeline?${query}`)

const welfareReads = () => db.prisma.auditLog.findMany({ where: { action: 'student.welfare_viewed' } })

/** One student with something in every chapter. */
async function seed() {
  const p = db.prisma
  const form1 = await p.class.create({ data: { name: 'Form 1', stream: 'A', form: 1, academicYear: '2025/2026' } })
  const student = await p.student.create({
    data: {
      registrationNo: 'S6-1', firstName: 'Chikondi', lastName: 'Banda', dateOfBirth: day('2010-01-01'), sex: 'FEMALE',
      district: 'Blantyre', guardianName: 'Guardian', guardianPhone: '0990000000', guardianRelation: 'Parent',
      classId: form1.id, createdAt: at('2025-09-01'),
      isVulnerable: true, vulnerabilityNote: 'SECRET-NOTE', vulnerabilityReviewedAt: at('2026-02-03'),
      medicalAlert: 'SECRET-MEDICAL', exitNote: 'SECRET-EXIT',
    },
  })
  id = student.id

  await p.application.create({
    data: {
      firstName: 'Chikondi', lastName: 'Banda', dateOfBirth: day('2010-01-01'), sex: 'FEMALE', nationality: 'Malawian',
      district: 'Blantyre', guardianName: 'Guardian', guardianPhone: '0990000000', guardianRelation: 'Parent',
      applyingForForm: 1, status: 'ADMITTED', reviewedByUid: 'uid-admin', reviewedAt: at('2025-08-20'),
      convertedStudentId: id, createdAt: at('2025-08-01'),
    },
  })
  await p.studentEnrollment.create({
    data: {
      studentId: id, classId: form1.id, academicYear: '2025/2026', form: 1, startDate: day('2025-09-02'),
      startReason: 'ADMISSION', createdByUid: 'uid-admin',
    },
  })

  // Term 1 is released; term 2 is still being worked on.
  for (const [term, status] of [[1, 'RESULTS_RELEASED'], [2, 'MARKS_FINAL']] as const) {
    await p.exam.create({
      data: {
        type: 'END_TERM', subject: 'English', classId: form1.id, title: `End of term ${term}`, date: at('2025-12-01'),
        timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', academicYear: '2025/2026', term, status,
        createdByUid: 'uid-admin',
      },
    })
    await p.termResult.create({
      data: {
        studentId: id, classId: form1.id, academicYear: '2025/2026', term, totalMark: 400, average: 66 + term,
        grade: 'B', passStatus: true, subjectResults: [], releasedAt: term === 1 ? at('2025-12-18') : null,
      },
    })
  }

  // Six school days absent in a row, then one present.
  for (const [date, status] of [
    ['2025-10-06', 'ABSENT'], ['2025-10-07', 'ABSENT'], ['2025-10-08', 'ABSENT'], ['2025-10-09', 'ABSENT'],
    ['2025-10-10', 'ABSENT'], ['2025-10-13', 'ABSENT'], ['2025-10-14', 'PRESENT'],
  ] as const) {
    await p.attendance.create({ data: { studentId: id, classId: form1.id, date: day(date), status, markedBy: 'uid-t' } })
  }

  const invoice = await p.invoice.create({
    data: {
      invoiceNumber: 'INV-S6-1', studentId: id, academicYear: '2025/2026', term: 1, subtotal: 120000,
      totalAmount: 120000, paidAmount: 20000, balance: 100000, status: 'PARTIAL', dueDate: day('2025-10-01'),
      createdAt: at('2025-09-05'),
    },
  })
  await p.payment.create({
    data: { invoiceId: invoice.id, amount: 20000, method: 'CASH', recordedByUid: 'uid-finance', paidAt: at('2025-09-10') },
  })

  const book = await p.book.create({ data: { title: 'Things Fall Apart', author: 'Achebe', category: 'FICTION' } })
  await p.borrowing.create({
    data: {
      bookId: book.id, borrowerType: 'STUDENT', studentId: id, issuedByUid: 'uid-library',
      issuedAt: at('2025-10-01'), dueDate: day('2025-10-15'), status: 'OVERDUE',
    },
  })

  for (const [domain, title] of [['ACADEMIC', 'Mathematics support'], ['WELFARE', 'SECRET-CASE']] as const) {
    await p.studentCase.create({
      data: {
        studentId: id, domain, source: 'MANUAL', title, ownerUid: 'uid-admin', openedByUid: 'uid-admin',
        openedAt: at('2025-11-03'), academicYear: '2025/2026', term: 1,
      },
    })
  }
  await p.studentSupportNeed.create({
    data: { studentId: id, type: 'LOW_VISION', accommodation: 'SECRET-NEED', recordedByUid: 'uid-admin', createdAt: at('2025-09-03') },
  })
}

describe.skipIf(!integrationEnabled)('Student 360 story and sections over a real database', () => {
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
    await seed()
  }, 240_000)

  afterAll(async () => {
    server?.close()
    await db?.teardown()
  })

  it('tells the whole story, newest first, to an administrator', async () => {
    const res = await story('admin')
    expect(res.body.error).toBeUndefined()
    const events = res.body.events as Body[]
    const times = events.map((e) => e.at as string)
    expect(times).toEqual([...times].sort().reverse())
    expect([...new Set(events.map((e) => e.chapter))].sort()).toEqual(
      ['academics', 'accounts', 'admission', 'attendance', 'care', 'journey', 'library'],
    )
    const titles = events.map((e) => e.title as string)
    expect(titles).toEqual(expect.arrayContaining([
      'Applied for Form 1', 'Application approved', 'Admitted', 'Placed in Form 1 A', 'Term 1 2025/2026 results',
      'Absent 6 school days in a row', 'Term 1 2025/2026 attendance', 'Invoice INV-S6-1 issued',
      'Book overdue: Things Fall Apart', 'Academic case opened', 'Welfare case opened', 'Welfare follow-up flag reviewed',
      'Special need recorded: Low vision',
    ]))
    // An entry names the kind of need (owner decision, 30 Dec 2026), never what is written about it.
    expect(JSON.stringify(res.body)).not.toContain('SECRET-NEED')
    expect(titles).not.toContain('Term 2 2025/2026 results')
    expect(res.body.nextCursor).toBeNull()
  })

  it.each(ROLES)('shows %s only the chapters their permissions allow, and never welfare text', async (role) => {
    const res = await story(role)
    expect(res.status).toBe(200)
    const expected = chaptersFor(role)
    expect(res.body.chapters).toEqual(expected)
    for (const event of res.body.events as Body[]) expect(expected).toContain(event.chapter)

    const text = JSON.stringify(res.body)
    for (const secret of SECRETS) expect(text).not.toContain(secret)
    if (!hasPermission(role, 'student.viewFeeStatus')) expect(text).not.toMatch(/INV-S6|MK ?\d|MWK/)
    if (!hasPermission(role, 'student.viewLibraryStatus')) expect(text).not.toContain('Things Fall Apart')
    if (!hasPermission(role, 'student.viewWelfare')) expect(text).not.toMatch(/Welfare|Low vision|Special need/i)
  })

  it.each(['student', 'parent'])('refuses the story to a %s', async (role) => {
    expect((await story(role)).status).toBe(403)
  })

  it('pages backwards without losing or repeating an event', async () => {
    const all = (await story('admin')).body.events.map((e: Body) => e.id)
    const paged: string[] = []
    let cursor: string | null = null
    do {
      const res: { body: Body } = await story('admin', `limit=2${cursor ? `&before=${cursor}` : ''}`)
      paged.push(...res.body.events.map((e: Body) => e.id))
      cursor = res.body.nextCursor
    } while (cursor)
    expect(paged).toEqual(all)
    expect(new Set(paged).size).toBe(paged.length)
  })

  it('filters by chapter, but never beyond what the viewer may see', async () => {
    const fees = await story('finance', 'chapters=accounts')
    expect(fees.body.events.length).toBeGreaterThan(0)
    expect(fees.body.events.every((e: Body) => e.chapter === 'accounts')).toBe(true)

    const refused = await story('academic', 'chapters=accounts')
    expect(refused.status).toBe(200)
    expect(refused.body.events).toEqual([])
  })

  it('tells no approval date where an older admission wrote its own over it', async () => {
    const application = await db.prisma.application.findFirstOrThrow({ where: { convertedStudentId: id } })
    await db.prisma.application.update({ where: { id: application.id }, data: { reviewedAt: at('2025-09-01') } })
    try {
      const titles = ((await story('admin')).body.events as Body[]).map((e) => e.title)
      expect(titles).toContain('Admitted')
      expect(titles).not.toContain('Application approved')
    } finally {
      await db.prisma.application.update({ where: { id: application.id }, data: { reviewedAt: application.reviewedAt } })
    }
  })

  it('refuses a cursor that is not a date, and an unknown student', async () => {
    expect((await story('admin', 'before=yesterday')).status).toBe(400)
    expect((await get('admin', '/students/nobody/timeline')).status).toBe(404)
    for (const section of ['academics', 'accounts', 'care']) {
      expect((await get('admin', `/students/nobody/360/${section}`)).status).toBe(404)
    }
  })

  it.each(ROLES)('gives %s the academics blocks they may see', async (role) => {
    const res = await get(role, `/students/${id}/360/academics`)
    expect(res.status).toBe(200)
    expect(res.body.classJourney).toHaveLength(1)
    expect('results' in res.body).toBe(hasPermission(role, 'exam.viewReleasedResults'))
    expect('attendance' in res.body).toBe(hasPermission(role, 'student.viewAttendance'))
    if (res.body.results) expect(res.body.results.map((r: Body) => r.term)).toEqual([1])
    if (res.body.attendance) {
      expect(res.body.attendance).toEqual([
        { academicYear: '2025/2026', term: 1, daysPresent: 1, daysAbsent: 6, daysLate: 0, totalDays: 7 },
      ])
    }
  })

  it.each(ROLES)('gives %s the accounts blocks they may see', async (role) => {
    const res = await get(role, `/students/${id}/360/accounts`)
    const fees = hasPermission(role, 'student.viewFeeStatus')
    const library = hasPermission(role, 'student.viewLibraryStatus')
    expect(res.status).toBe(fees || library ? 200 : 403)
    expect('fees' in res.body).toBe(fees)
    expect('library' in res.body).toBe(library)
    if (fees) {
      expect(res.body.fees.outstanding).toBe('100000.00')
      expect(res.body.fees.openInvoices).toEqual([expect.objectContaining({ invoiceNumber: 'INV-S6-1', balance: '100000.00' })])
    }
    if (library) expect(res.body.library.activeLoans).toEqual([expect.objectContaining({ bookTitle: 'Things Fall Apart', overdue: true })])
  })

  it.each(ROLES)('gives %s the care summary they may see, and records a welfare read', async (role) => {
    await db.prisma.auditLog.deleteMany()
    const welfare = hasPermission(role, 'student.viewWelfare')
    const risk = hasPermission(role, 'student.viewRiskStatus')
    const res = await get(role, `/students/${id}/360/care`)
    expect(res.status).toBe(welfare || risk ? 200 : 403)
    expect('welfare' in res.body).toBe(welfare)
    for (const secret of SECRETS) expect(JSON.stringify(res.body)).not.toContain(secret)
    if (welfare) {
      expect(res.body.welfare).toMatchObject({ supportNeeds: ['LOW_VISION'], isVulnerable: true, hasMedicalAlert: true })
    }
    const reads = await welfareReads()
    expect(reads.map((r) => r.actorUid)).toEqual(welfare ? [`uid-${role}`] : [])
  })

  it('records who opened each welfare screen, without the information itself', async () => {
    await db.prisma.auditLog.deleteMany()
    await get('hr', `/students/${id}/welfare`)
    await get('hr', `/students/${id}/support-needs`)
    await story('hr')
    await story('hr', 'chapters=journey')   // nothing welfare on this page
    await story('academic')                 // may not see welfare at all

    const reads = await welfareReads()
    expect(reads.map((r) => (r.metadata as Body).context.via).sort()).toEqual(['support-needs', 'timeline', 'welfare-card'])
    expect(reads.every((r) => r.entityId === id && r.actorUid === 'uid-hr')).toBe(true)
    for (const secret of SECRETS) expect(JSON.stringify(reads)).not.toContain(secret)
  })
})
