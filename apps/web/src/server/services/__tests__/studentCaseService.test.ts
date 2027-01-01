// @vitest-environment node
/**
 * studentCaseService.test.ts
 * [PLAN]: Student 360 SIS-5.5. One open case per student and area, welfare isolation, who may own a case, notes are
 *   only added, and a closed case stays closed. Runs on a small in-memory Prisma that really applies the `where`
 *   clauses, so what a viewer can see is tested by the rows that come back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  students: [] as Row[],
  staff: [] as Row[],
  cases: [] as Row[],
  notes: [] as Row[],
  /** Makes the next insert fail like the partial unique index does when two people race. */
  raceOnCreate: null as null | Row,
}))
const audit = vi.hoisted(() => ({ log: vi.fn(async () => {}), logAfterCommit: vi.fn(async () => {}) }))

vi.mock('@/lib/prisma', async () => {
  const { Prisma } = await import('@prisma/client')

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === 'AND') return (cond as Row[]).every((w) => matches(row, w))
      if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w))
      const value = row[key]
      if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime()
      if (cond !== null && typeof cond === 'object') {
        const c = cond as { not?: unknown; in?: unknown[]; lt?: Date }
        if ('not' in c) return value !== c.not
        if (c.in) return c.in.includes(value)
        if (c.lt) return value instanceof Date && value < c.lt
        throw new Error(`Unsupported filter on ${key}`)
      }
      return value === cond
    })

  const withRelations = (row: Row) => ({
    ...row,
    student: db.students.find((s) => s['id'] === row['studentId']),
    notes: db.notes.filter((n) => n['caseId'] === row['id']),
  })
  const find = (rows: Row[], where: Row = {}) => rows.filter((r) => matches(r, where))
  let ids = 0

  const client = {
    student: {
      findUnique: async ({ where }: { where: Row }) => find(db.students, where)[0] ?? null,
    },
    staffProfile: {
      findUnique: async ({ where }: { where: Row }) => find(db.staff, where)[0] ?? null,
      findMany: async ({ where }: { where: Row }) => find(db.staff, where),
    },
    studentCase: {
      count: async ({ where }: { where: Row }) => find(db.cases, where).length,
      findFirst: async ({ where }: { where: Row }) => {
        const row = find(db.cases, where)[0]
        return row ? withRelations(row) : null
      },
      findMany: async ({ where }: { where: Row }) => find(db.cases, where).map(withRelations),
      create: async ({ data }: { data: Row }) => {
        if (db.raceOnCreate) {
          db.cases.push(db.raceOnCreate)
          db.raceOnCreate = null
          throw new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' })
        }
        const row = {
          status: 'OPEN', outcomeType: null, outcome: null, closedAt: null, closedByUid: null,
          openedAt: new Date(), updatedAt: new Date(Date.now() - 1000), ...data, id: `case-${++ids}`,
        }
        db.cases.push(row)
        return row
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = find(db.cases, where)
        for (const row of rows) Object.assign(row, { updatedAt: new Date() }, data)
        return { count: rows.length }
      },
    },
    studentCaseNote: {
      create: async ({ data }: { data: Row }) => {
        const row = { ...data, id: `note-${++ids}`, createdAt: new Date() }
        db.notes.push(row)
        return row
      },
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
  }
  return { prisma: client }
})
vi.mock('@/server/services/auditService', () => audit)
vi.mock('@/server/services/riskService', () => ({
  resolveRiskPeriod: vi.fn(async () => ({ academicYear: '2026/2027', term: 1 })),
  assessStudents: vi.fn(async () => new Map([['stu-1', {
    riskLevel: 'HIGH', riskScore: 70,
    factors: [
      { id: 'att', domain: 'ATTENDANCE', severity: 'HIGH', detail: 'Attendance is 55%.' },
      { id: 'fee', domain: 'FEES', severity: 'MEDIUM', detail: 'MWK 80,000 is overdue.' },
    ],
  }]])),
  riskViewerFor: vi.fn((role: string) => ({
    canViewRisk: ['admin', 'high_rank', 'academic', 'exam_officer'].includes(role),
    visibility: { fees: ['admin', 'high_rank'].includes(role) },
  })),
  redactFactors: vi.fn((factors: Array<{ domain: string }>, visibility: { fees: boolean }) =>
    factors.filter((f) => visibility.fees || f.domain !== 'FEES')),
}))

import * as cases from '../studentCaseService'
import { casesRouter } from '@/server/routes/cases'
import { OpenCaseSchema, UpdateCaseSchema, CaseListQuerySchema } from '@shared/schemas/studentCase'
import { ROLE_PERMISSIONS } from '@shared/types/permissions'
import { getAllowedRolesForPath } from '@shared/constants/pageAccess'
import { USER_ROLES, type UserRole } from '@shared/types/roles'

const who = (role: UserRole, uid = `uid-${role}`): cases.CaseViewer => ({ uid, role })
const admin = who('admin')
const academic = who('academic')
const hr = who('hr')
const examOfficer = who('exam_officer')

const input = (domain: 'ACADEMIC' | 'ATTENDANCE' | 'WELFARE' | 'FEES', ownerUid = 'uid-academic') =>
  ({ domain, title: 'Follow up', ownerUid })
const page = { page: 1, pageSize: 25, skip: 0 }
const visibleTo = async (viewer: cases.CaseViewer) =>
  (await cases.listCases({}, page, viewer)).cases.map((c) => c.domain).sort()

beforeEach(() => {
  vi.clearAllMocks()
  db.students = [
    { id: 'stu-1', status: 'ACTIVE', firstName: 'Thoko', lastName: 'Banda', registrationNo: 'R1' },
    { id: 'stu-gone', status: 'ARCHIVED', firstName: 'Left', lastName: 'School', registrationNo: 'R2' },
  ]
  db.staff = ['admin', 'academic', 'hr', 'exam_officer', 'finance'].map((role) => ({
    uid: `uid-${role}`, role, status: 'ACTIVE', firstName: role, lastName: 'Person', jobTitle: role,
  }))
  db.cases = []
  db.notes = []
  db.raceOnCreate = null
})

describe('opening a case', () => {
  it('allows one unclosed case per student and area, and says which one', async () => {
    const first = await cases.openCase('stu-1', input('ATTENDANCE'), academic)
    await expect(cases.openCase('stu-1', input('ATTENDANCE'), admin))
      .rejects.toMatchObject({ status: 409, caseId: first.id })
    await expect(cases.openCase('stu-1', input('ACADEMIC'), academic)).resolves.toBeDefined()

    await cases.updateCase(first.id, { status: 'CLOSED', outcomeType: 'RESOLVED', outcome: 'Back in class.' }, academic)
    await expect(cases.openCase('stu-1', input('ATTENDANCE'), academic)).resolves.toBeDefined()
  })

  it('answers 409 with the winner when two people open the same case at once', async () => {
    db.raceOnCreate = { id: 'case-winner', studentId: 'stu-1', domain: 'ACADEMIC', status: 'OPEN' }
    await expect(cases.openCase('stu-1', input('ACADEMIC'), academic))
      .rejects.toMatchObject({ status: 409, caseId: 'case-winner' })
  })

  it('takes the period, source and risk snapshot from the server', async () => {
    await cases.openCase('stu-1', input('ATTENDANCE'), academic)
    await cases.openCase('stu-1', input('ACADEMIC'), academic)
    expect(db.cases[0]).toMatchObject({ source: 'RISK_ALERT', academicYear: '2026/2027', term: 1, openedByUid: 'uid-academic' })
    expect(db.cases[1]).toMatchObject({ source: 'MANUAL' })
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'case.opened' }), expect.anything())
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain('Follow up')
  })

  it('refuses a departed student, a past due date and a role that may not manage cases', async () => {
    await expect(cases.openCase('stu-gone', input('ACADEMIC'), admin)).rejects.toMatchObject({ status: 409 })
    await expect(cases.openCase('stu-1', { ...input('ACADEMIC'), dueDate: '2000-01-01' }, admin))
      .rejects.toMatchObject({ status: 400 })
    await expect(cases.openCase('stu-1', input('ACADEMIC'), examOfficer)).rejects.toMatchObject({ status: 403 })
    await expect(cases.openCase('stu-1', input('WELFARE', 'uid-admin'), academic)).rejects.toMatchObject({ status: 403 })
    expect(db.cases).toHaveLength(0)
  })

  it('gives a case only to someone who may manage it', async () => {
    for (const ownerUid of ['uid-hr', 'uid-exam_officer', 'uid-finance', 'uid-nobody']) {
      await expect(cases.openCase('stu-1', input('ACADEMIC', ownerUid), admin)).rejects.toMatchObject({ status: 400 })
    }
    await expect(cases.openCase('stu-1', input('WELFARE', 'uid-academic'), admin)).rejects.toMatchObject({ status: 400 })

    const open = await cases.openCase('stu-1', input('ACADEMIC'), admin)
    await expect(cases.updateCase(open.id, { ownerUid: 'uid-hr' }, admin)).rejects.toMatchObject({ status: 400 })

    const owners = await cases.listOwners(admin)
    expect(owners.map((o) => o.uid).sort()).toEqual(['uid-academic', 'uid-admin'])
    expect(owners.find((o) => o.uid === 'uid-academic')?.welfare).toBe(false)
  })
})

describe('welfare isolation', () => {
  let welfareId: string
  beforeEach(async () => {
    welfareId = (await cases.openCase('stu-1', input('WELFARE', 'uid-admin'), admin)).id
    await cases.openCase('stu-1', input('ACADEMIC'), admin)
    vi.clearAllMocks()
  })

  it('lists welfare cases only to holders of student.viewWelfare', async () => {
    expect(await visibleTo(admin)).toEqual(['ACADEMIC', 'WELFARE'])
    expect(await visibleTo(academic)).toEqual(['ACADEMIC'])
    expect(await visibleTo(examOfficer)).toEqual(['ACADEMIC'])
    expect(await visibleTo(hr)).toEqual(['WELFARE'])
    expect(await visibleTo(who('finance'))).toEqual([])
  })

  it('a filter cannot widen what a viewer sees', async () => {
    expect((await cases.listCases({ domain: 'WELFARE' }, page, academic)).total).toBe(0)
    // The only case owned by this person is the welfare one.
    expect((await cases.listCases({ studentId: 'stu-1', owner: 'uid-admin' }, page, academic)).total).toBe(0)
    expect((await cases.listCases({ studentId: 'stu-1' }, page, academic)).cases.map((c) => c.domain)).toEqual(['ACADEMIC'])
  })

  it('does not admit that a welfare case exists', async () => {
    await expect(cases.getCase(welfareId, academic)).rejects.toMatchObject({ status: 404 })
    await expect(cases.addNote(welfareId, 'x', academic)).rejects.toMatchObject({ status: 404 })
    await expect(cases.updateCase(welfareId, { status: 'IN_PROGRESS' }, academic)).rejects.toMatchObject({ status: 404 })
  })

  it('lets a read-only viewer read but not write, and records the read', async () => {
    await expect(cases.getCase(welfareId, hr)).resolves.toMatchObject({ canWrite: false, riskSnapshot: null })
    expect(audit.logAfterCommit).toHaveBeenCalledWith(expect.objectContaining({ action: 'case.welfare_viewed' }))
    await expect(cases.addNote(welfareId, 'x', hr)).rejects.toMatchObject({ status: 403 })
  })

  it('leaves welfare cases out of the risk views', async () => {
    const labels = await cases.openCaseLabels(['stu-1'])
    expect(labels.get('stu-1')?.map((c) => c.domain)).toEqual(['ACADEMIC'])
  })
})

describe('the stored risk snapshot', () => {
  it('is redacted for each viewer', async () => {
    const { id } = await cases.openCase('stu-1', input('ATTENDANCE'), admin)
    expect((await cases.getCase(id, admin)).riskSnapshot?.factors.map((f) => f.domain)).toEqual(['ATTENDANCE', 'FEES'])
    expect((await cases.getCase(id, academic)).riskSnapshot?.factors.map((f) => f.domain)).toEqual(['ATTENDANCE'])
  })
})

describe('notes and closing', () => {
  it('only ever adds notes', async () => {
    const { id } = await cases.openCase('stu-1', input('ACADEMIC'), academic)
    await cases.addNote(id, 'Spoke to the class teacher.', academic)
    await cases.addNote(id, 'Met the guardian.', admin)
    expect((await cases.getCase(id, academic)).notes.map((n) => [n.body, n.authorRole])).toEqual([
      ['Spoke to the class teacher.', 'academic'],
      ['Met the guardian.', 'admin'],
    ])
    // No way to change or remove one, in the service or over HTTP.
    expect(Object.keys(cases).filter((k) => /note/i.test(k))).toEqual(['addNote'])
    const noteRoutes = (casesRouter.stack as unknown as Array<{ route?: { path: string; methods: Record<string, boolean> } }>)
      .flatMap((l) => (l.route?.path.includes('notes') ? Object.keys(l.route.methods) : []))
    expect(noteRoutes).toEqual(['post'])
  })

  it('needs an outcome to close, and a closed case stays closed', async () => {
    expect(UpdateCaseSchema.safeParse({ status: 'CLOSED' }).success).toBe(false)
    expect(UpdateCaseSchema.safeParse({ status: 'CLOSED', outcome: '   ' }).success).toBe(false)
    expect(UpdateCaseSchema.safeParse({ status: 'OPEN' }).success).toBe(false)
    expect(UpdateCaseSchema.safeParse({ outcome: 'Done' }).success).toBe(false)
    // The type is what survives retention, so a closed case must have one.
    expect(UpdateCaseSchema.safeParse({ status: 'CLOSED', outcome: 'Done' }).success).toBe(false)
    expect(UpdateCaseSchema.safeParse({ status: 'IN_PROGRESS', outcomeType: 'RESOLVED' }).success).toBe(false)

    const { id } = await cases.openCase('stu-1', input('ACADEMIC'), academic)
    await cases.updateCase(id, { status: 'CLOSED', outcomeType: 'IMPROVED', outcome: 'Marks recovered.' }, academic)
    expect(db.cases[0]).toMatchObject({ status: 'CLOSED', outcomeType: 'IMPROVED', outcome: 'Marks recovered.', closedByUid: 'uid-academic' })
    await expect(cases.updateCase(id, { status: 'IN_PROGRESS' }, admin)).rejects.toMatchObject({ status: 409 })
    await expect(cases.addNote(id, 'Late note', admin)).rejects.toMatchObject({ status: 409 })
    expect(db.notes).toHaveLength(0)
  })
})

describe('what the schemas and pages accept', () => {
  it('refuses fields the server decides', () => {
    const base = { domain: 'ACADEMIC', title: 'Follow up', ownerUid: 'u' }
    expect(OpenCaseSchema.safeParse(base).success).toBe(true)
    for (const extra of [{ source: 'RISK_ALERT' }, { status: 'CLOSED' }, { term: 2 }, { dueDate: '2027-02-30' }]) {
      expect(OpenCaseSchema.safeParse({ ...base, ...extra }).success).toBe(false)
    }
    expect(CaseListQuerySchema.safeParse({ state: 'all' }).success).toBe(false)
  })

  it('opens the Cases page to exactly the roles that can see some case', () => {
    const readers = USER_ROLES.filter((r) =>
      ROLE_PERMISSIONS[r].has('student.viewRiskStatus') || ROLE_PERMISSIONS[r].has('student.viewWelfare'))
    expect([...(getAllowedRolesForPath('/cases') ?? [])].sort()).toEqual([...readers].sort())
  })
})
