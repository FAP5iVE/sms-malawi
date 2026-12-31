/**
 * studentCases.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-5.5.
 *
 * On a REAL Postgres: the one-open-case index under a race, the case queries with the real risk assessment and audit
 * trail, welfare isolation, and data check IC-13.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createTestDb, integrationEnabled, type TestDb } from './harness'

vi.setConfig({ testTimeout: 240_000 })

const holder = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
  settings: { current_academic_year: '2026/2027', current_term: 1 } as Record<string, unknown>,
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
vi.mock('@/lib/verifyAuth', () => ({ getAdminApp: () => ({}) }))
vi.mock('firebase-admin', () => ({ auth: () => ({}) }))
vi.mock('@/server/services/settingsService', () => ({
  get: vi.fn(async (key: string) => holder.settings[key]),
}))

import * as studentCaseService from '../services/studentCaseService'
import { runIntegrityReport } from '../services/studentIntegrityService'

const admin = { uid: 'uid-admin', role: 'admin' as const }
const academic = { uid: 'uid-teacher', role: 'academic' as const }
const page = { page: 1, pageSize: 25, skip: 0 }

let db: TestDb
let studentId: string

describe.skipIf(!integrationEnabled())('Student 360 SIS-5: cases', () => {
  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    const form = await db.prisma.class.create({ data: { name: 'Form 1A', form: 1, academicYear: '2026/2027' } })
    const student = await db.prisma.student.create({
      data: {
        registrationNo: 'SMS-CASE-1', firstName: 'Thoko', lastName: 'Banda', dateOfBirth: new Date('2012-02-02'),
        sex: 'FEMALE', district: 'Zomba', guardianName: 'G', guardianPhone: '0990000000', guardianRelation: 'Parent',
        classId: form.id,
      },
    })
    studentId = student.id
    for (const [uid, role] of [[admin.uid, 'admin'], [academic.uid, 'academic']] as const) {
      await db.prisma.staffProfile.create({
        data: {
          uid, role, firstName: role, lastName: 'Person', email: `${role}@school.test`, employeeNo: `S-${role}`,
          jobTitle: role, department: 'Office', dateJoined: new Date('2020-01-01'),
        },
      })
    }
  })

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  const open = (domain: 'ACADEMIC' | 'ATTENDANCE' | 'WELFARE', ownerUid = academic.uid, viewer = admin as studentCaseService.CaseViewer) =>
    studentCaseService.openCase(studentId, { domain, title: 'Follow up', ownerUid }, viewer)

  it('lets one of two simultaneous openings through and names it to the other', async () => {
    const results = await Promise.allSettled([open('ACADEMIC'), open('ACADEMIC')])
    const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.id] : []))
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as { status?: number; caseId?: string }] : []))
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    expect(lost[0]).toMatchObject({ status: 409, caseId: won[0] })
  })

  it('reads, notes, updates and closes a case, and keeps welfare apart', async () => {
    const welfare = await open('WELFARE', admin.uid)
    const attendance = await studentCaseService.openCase(
      studentId,
      { domain: 'ATTENDANCE', title: 'Missing Mondays', ownerUid: academic.uid, dueDate: '2099-01-01' },
      academic,
    )

    await studentCaseService.addNote(attendance.id, 'Spoke to the class teacher.', academic)
    await studentCaseService.updateCase(attendance.id, { status: 'IN_PROGRESS', dueDate: null }, academic)
    const detail = await studentCaseService.getCase(attendance.id, academic)
    expect(detail).toMatchObject({ status: 'IN_PROGRESS', dueDate: null, ownerName: 'academic Person' })
    expect(detail.notes.map((n) => n.body)).toEqual(['Spoke to the class teacher.'])

    const mine = await studentCaseService.listCases({ owner: 'me', state: 'open' }, page, academic)
    expect(mine.cases.map((c) => c.domain).sort()).toEqual(['ACADEMIC', 'ATTENDANCE'])
    await expect(studentCaseService.getCase(welfare.id, academic)).rejects.toMatchObject({ status: 404 })
    expect((await studentCaseService.openCaseLabels([studentId])).get(studentId)).toHaveLength(2)

    await studentCaseService.updateCase(attendance.id, { status: 'CLOSED', outcomeType: 'RESOLVED', outcome: 'Back in class.' }, academic)
    await expect(studentCaseService.addNote(attendance.id, 'Late', admin)).rejects.toMatchObject({ status: 409 })
    expect((await studentCaseService.listCases({ state: 'closed' }, page, academic)).total).toBe(1)
    await expect(open('ATTENDANCE')).resolves.toBeDefined()

    const actions = (await db.prisma.auditLog.findMany({ where: { entityType: 'StudentCase' } })).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(['case.opened', 'case.note_added', 'case.updated', 'case.closed']))
  })

  it('IC-13 counts a student who left with a case still open', async () => {
    const ic13 = async () => (await runIntegrityReport()).checks.find((c) => c.code === 'IC-13')!.count
    expect(await ic13()).toBe(0)
    await db.prisma.student.update({ where: { id: studentId }, data: { status: 'ARCHIVED' } })
    expect(await ic13()).toBe(1)
  })
})
