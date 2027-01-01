/**
 * historyDataChecks.itest.ts
 * [CHANGE TYPE]: NEW FILE. HC INT-3: IC-15 to IC-18 run inside Student 360's Data checks report, and each sample opens
 * the person (or the setting) to act on.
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

import { runIntegrityReport } from '../services/studentIntegrityService'
import { sealClassResults } from '../services/history/resultSealing'
import type { ApiIntegrityReport } from '@shared/types/api'

const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const YEAR = '2025/2026'

describe.skipIf(!integrationEnabled())('history data checks on the Data checks page (INT-3)', () => {
  let db: TestDb
  let report: ApiIntegrityReport
  let studentId = ''

  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    const klass = await db.prisma.class.create({ data: { name: 'Form 2A', form: 2, stream: 'A', academicYear: YEAR } })
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'SMS-HDC-001', firstName: 'Test', lastName: 'Pupil', dateOfBirth: day('2011-03-01'),
        sex: 'FEMALE', district: 'Lilongwe', guardianName: 'G', guardianPhone: '0991000000', guardianRelation: 'MOTHER',
        classId: klass.id,
        transcriptKey: 'transcript/no-longer-issued.pdf', // IC-16
      },
    })
    studentId = student.id
    // IC-15: released, every end-of-term exam released, and never sealed.
    await db.prisma.exam.create({
      data: {
        type: 'END_TERM', subject: 'English', classId: klass.id, title: 'English', date: day('2025-11-20'),
        timeStart: '08:00', timeEnd: '10:00', venue: 'Hall', academicYear: YEAR, term: 1,
        status: 'RESULTS_RELEASED', createdByUid: 'u1',
      },
    })
    await db.prisma.termResult.create({
      data: {
        studentId, classId: klass.id, academicYear: YEAR, term: 1, totalMark: 75, average: 75, grade: 'B',
        passStatus: true, subjectResults: {}, releasedAt: day('2025-12-10'),
      },
    })
    // IC-17: the history says a mark was changed, and the register row is gone.
    await db.prisma.attendanceCorrection.create({
      data: {
        attendanceId: 'gone', studentId, classId: klass.id, date: day('2025-10-06'),
        previousStatus: 'ABSENT', newStatus: 'PRESENT', correctedByUid: 'u1',
      },
    })
    // IC-18: attendance in a year whose term dates were never entered.
    await db.prisma.academicTerm.deleteMany({})
    await db.prisma.attendance.create({
      data: { studentId, classId: klass.id, date: day('2025-10-07'), status: 'PRESENT', markedBy: 'u1' },
    })
    report = await runIntegrityReport()
  })
  afterAll(async () => {
    holder.current = null
    await db?.teardown().catch(() => undefined)
  })

  const found = (code: string) => report.checks.find((c) => c.code === code)!

  it.each([
    ['IC-15', `${YEAR} Term 1`],
    ['IC-16', 'transcript'],
    ['IC-17', 'attendance on 2025-10-06'],
  ])('%s counts the problem and links to the student', (code, note) => {
    expect(found(code)).toMatchObject({ count: 1 })
    expect(found(code).samples).toHaveLength(1)
    expect(found(code).samples[0]).toMatchObject({ entity: 'student', id: studentId })
    expect(found(code).samples[0]!.label).toContain(note)
  })

  it('IC-18 names the year whose term dates are missing', () => {
    expect(found('IC-18')).toMatchObject({
      count: 1, samples: [{ entity: 'academicYear', id: YEAR, label: `Enter the term dates for ${YEAR}` }],
    })
  })

  // Last: it repairs what the tests above read.
  it('clears each one once its problem is put right', async () => {
    const p = db.prisma
    const { classId } = await p.student.findUniqueOrThrow({ where: { id: studentId }, select: { classId: true } })
    await sealClassResults(classId!, YEAR, 1, { uid: 'u1', role: 'admin' })                                   // IC-15
    await p.student.update({ where: { id: studentId }, data: { transcriptKey: null } })                       // IC-16
    await p.attendance.create({                                                                               // IC-17
      data: { id: 'gone', studentId, classId: classId!, date: day('2025-10-06'), status: 'PRESENT', markedBy: 'u1' },
    })
    await p.academicTerm.create({                                                                             // IC-18
      data: { academicYear: YEAR, term: 1, startDate: day('2025-09-01'), endDate: day('2025-12-19') },
    })
    const after = (await runIntegrityReport()).checks.filter((c) => /^IC-1[5-8]$/.test(c.code))
    expect(after.map((c) => [c.code, c.count])).toEqual([['IC-15', 0], ['IC-16', 0], ['IC-17', 0], ['IC-18', 0]])
  })
})
