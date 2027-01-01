// @vitest-environment node
/**
 * Historical Continuity HC-1.4 — every path that overwrites a student's identity details keeps what was there:
 * the student form (directly or after approval), the guardians card and the first-login form. The real
 * studentService runs against a small in-memory database whose transactions roll back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const h = vi.hoisted(() => {
  const data = { student: {} as Row, guardians: [] as Row[], revisions: [] as Row[], audit: [] as Row[] }
  const flags = { auditFails: false }
  const steps: string[] = []

  const pick = (row: Row, select?: Row) =>
    select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : { ...row }
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => row[key] === value)

  const db = {
    student: {
      findUnique: async ({ where, select }: { where: Row; select?: Row }) =>
        matches(data.student, where) ? structuredClone(pick(data.student, select)) : null,
      findFirst: async () => null,
      update: async ({ data: patch }: { data: Row }) => {
        steps.push('write')
        Object.assign(data.student, patch)
        return { ...data.student }
      },
    },
    studentGuardian: {
      count: async () => data.guardians.length,
      findMany: async () => data.guardians.map((g) => ({ ...g })),
      findFirst: async ({ where }: { where: Row }) => data.guardians.find((g) => matches(g, where)) ?? null,
      create: async ({ data: row }: { data: Row }) => {
        steps.push('guardian')
        const created = { id: `g${data.guardians.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...row }
        data.guardians.push(created)
        return created
      },
      update: async ({ where, data: patch }: { where: Row; data: Row }) => {
        steps.push('guardian')
        return Object.assign(data.guardians.find((g) => matches(g, where))!, patch)
      },
      updateMany: async ({ where, data: patch }: { where: Row; data: Row }) => {
        data.guardians.filter((g) => matches(g, where)).forEach((g) => Object.assign(g, patch))
        return { count: 1 }
      },
    },
    studentIdentityRevision: {
      create: async ({ data: row }: { data: Row }) => { data.revisions.push(row); return row },
    },
    $queryRaw: async () => { steps.push('lock'); return [] },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const before = structuredClone(data)
      try {
        return await run(db)
      } catch (err) {
        Object.assign(data, before)
        throw err
      }
    },
  }
  return { data, flags, steps, db }
})

vi.mock('@/lib/prisma', () => ({ prisma: h.db, withRetry: (run: () => unknown) => run() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/server/services/auditService', () => ({
  createDiff: () => ({}),
  log: async (entry: Row) => {
    if (h.flags.auditFails) throw new Error('audit is down')
    h.data.audit.push(entry)
  },
}))
vi.mock('@/server/services/settingsService', () => ({ get: async () => null, getMany: async () => ({}) }))
vi.mock('@/server/services/manebRegistrationService', () => ({ registrationSummaryForStudent: async () => null }))
vi.mock('@/server/services/riskService', () => ({
  NO_RISK_VIEWER: {}, assessStudents: async () => new Map(), resolveRiskPeriod: async () => ({}),
  riskFields: () => ({ riskLevel: null, riskScore: null, riskFactors: [], insights: [] }),
}))
// SIS-2: a class change goes through the placement ledger, which has its own tests.
vi.mock('@/server/services/enrollmentService', () => ({
  currentPlacement: async () => null,
  changeClass: async (_tx: unknown, { toClassId }: { toClassId: string }) => {
    h.data.student['classId'] = toClassId
    return { changed: true, feeStructureDiffers: false }
  },
}))
vi.mock('@/server/services/algoliaService', () => ({ updateStudent: vi.fn(), indexStudent: vi.fn() }))
vi.mock('@/server/services/guardian/guardianDirectorySync', () => ({ syncAfterWrite: vi.fn() }))
vi.mock('@/lib/verifyAuth', () => ({ getAdminApp: () => ({}) }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(), getSchoolDisplayName: vi.fn() }))
vi.mock('firebase-admin', () => ({
  auth: () => ({ getUser: async () => ({ customClaims: {} }), setCustomUserClaims: async () => {} }),
}))

import * as studentService from '@/server/services/studentService'

beforeEach(() => {
  h.flags.auditFails = false
  h.steps.length = 0
  h.data.student = {
    id: 's1', firebaseUid: 'uid-student', registrationNo: 'R1', firstName: 'Mary', lastName: 'Banda', otherNames: null,
    dateOfBirth: new Date('2009-03-14T00:00:00Z'), sex: 'FEMALE', nationality: 'Malawian', district: 'Zomba',
    village: 'Old village', address: null, phone: '0999000111', email: null, guardianName: 'John Banda',
    guardianPhone: '0888000111', guardianRelation: 'Father', nrbNumber: 'ABC12345', traditionalAuthority: null,
    religion: null, homeLanguage: null, physicalAddress: null, admissionType: 'NEW', previousSchool: null,
    reasonForTransfer: null, classId: 'c1', status: 'ACTIVE', photoKey: null, class: null, borrowings: [],
    yearOutcomes: [], exitReason: null, exitDate: null, createdAt: new Date(), updatedAt: new Date(),
  }
  h.data.guardians = [{
    id: 'g1', studentId: 's1', fullName: 'John Banda', relation: 'Father', phone: '0888000111', isPrimary: true,
    isEmergencyContact: true, isFeePayer: false, altPhone: null, email: null, address: null, nrbNumber: null,
    livesWithStudent: null, createdAt: new Date(), updatedAt: new Date(),
  }]
  h.data.revisions = []
  h.data.audit = []
})

const edit = (input: Record<string, unknown>) => studentService.update('s1', input as never, 'uid-head', 'high_rank')

describe('the student form', () => {
  it('records the old and new values of what changed, and who changed it', async () => {
    await edit({ village: 'New village', phone: '0999000222', lastName: 'Banda' })

    expect(h.data.revisions).toEqual([expect.objectContaining({
      studentId: 's1', changedByUid: 'uid-head', nrbChanged: false,
      changedFields: ['village', 'phone'],
      before: { village: 'Old village', phone: '0999000111' },
      after: { village: 'New village', phone: '0999000222' },
    })])
  })

  it('locks the student before reading what is about to be replaced', async () => {
    await edit({ village: 'New village' })
    expect(h.steps).toEqual(['lock', 'write'])
  })

  it('says that the NRB number changed and never stores it', async () => {
    await edit({ nrbNumber: 'XYZ98765' })

    expect(h.data.revisions[0]).toMatchObject({ changedFields: ['nrbNumber'], nrbChanged: true })
    expect(JSON.stringify(h.data.revisions)).not.toMatch(/ABC12345|XYZ98765/)
  })

  it('writes nothing when the form is saved unchanged, as it sends every field', async () => {
    await edit({ firstName: 'Mary', dateOfBirth: '2009-03-14', village: 'Old village', otherNames: '', religion: '', nrbNumber: 'ABC12345' })
    expect(h.data.revisions).toEqual([])
  })

  it('writes nothing for a class change alone', async () => {
    // SIS-2.4: the form can no longer change the status; it sends the current one back.
    await edit({ classId: 'c2', status: 'ACTIVE' })
    expect(h.data.student['classId']).toBe('c2')
    expect(h.data.revisions).toEqual([])
    expect(h.data.audit).toHaveLength(1)
  })

  it('undoes the change when the audit entry cannot be written', async () => {
    h.flags.auditFails = true
    await expect(edit({ village: 'New village' })).rejects.toThrow('audit is down')

    expect(h.data.student['village']).toBe('Old village')
    expect(h.data.revisions).toEqual([])
  })
})

describe('the guardians card', () => {
  it('records a change to the primary guardian, which the student record copies', async () => {
    await studentService.updateGuardian('s1', 'g1', { phone: '0888999999' } as never, 'uid-head', 'high_rank')

    expect(h.data.revisions).toEqual([expect.objectContaining({
      changedByUid: 'uid-head', changedFields: ['guardianPhone'],
      before: { guardianPhone: '0888000111' }, after: { guardianPhone: '0888999999' },
    })])
  })

  it('records a new primary guardian', async () => {
    await studentService.addGuardian('s1', { fullName: 'Grace Banda', relation: 'Mother', phone: '0888222333', isPrimary: true } as never, 'uid-head', 'high_rank')

    expect(h.data.revisions).toEqual([expect.objectContaining({
      changedFields: ['guardianName', 'guardianRelation', 'guardianPhone'],
    })])
  })

  // Saving an NRB number needs the whole student row (it is unique). A guardian row added first holds a share of
  // that row, and the two then wait for each other.
  it('locks the student before it touches a guardian row', async () => {
    await studentService.addGuardian('s1', { fullName: 'Grace Banda', relation: 'Mother', phone: '0888222333' } as never, 'uid-head', 'high_rank')
    expect(h.steps[0]).toBe('lock')
    h.steps.length = 0
    await studentService.updateGuardian('s1', 'g1', { altPhone: '0888444555' } as never, 'uid-head', 'high_rank')
    expect(h.steps[0]).toBe('lock')
  })

  it('writes nothing for details the student record does not hold', async () => {
    await studentService.updateGuardian('s1', 'g1', { altPhone: '0888444555' } as never, 'uid-head', 'high_rank')
    expect(h.data.revisions).toEqual([])
  })
})

describe('the first-login form', () => {
  it('records what the student replaced, under the student', async () => {
    await studentService.completeOwnRegistration('uid-student', { village: 'Home village', nrbNumber: 'IGNORED1' } as never)

    expect(h.data.revisions).toEqual([expect.objectContaining({
      changedByUid: 'uid-student', changedFields: ['village'],
      before: { village: 'Old village' }, after: { village: 'Home village' },
    })])
  })
})
