/**
 * studentAdmissions.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 plan SIS-3 (acceptance tests AT-03, AT-05 and invariants INV-A1, INV-A2).
 *
 * On a REAL Postgres: the one-transaction admission, the database link, duplicate detection, returnee
 * reactivation and the duplicate refusal when a student is added by hand.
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
const auth = vi.hoisted(() => {
  let n = 0
  return {
    createUser: vi.fn(async (_input: { email: string }) => ({ uid: `uid-new-${++n}` })),
    setCustomUserClaims: vi.fn(async () => {}),
    getUser: vi.fn(async (_uid: string) => ({ customClaims: { role: 'student' } as Record<string, unknown> })),
    revokeRefreshTokens: vi.fn(async (_uid: string) => {}),
    updateUser: vi.fn(async (_uid: string, _change: { disabled: boolean }) => {}),
    deleteUser: vi.fn(async (_uid: string) => {}),
  }
})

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
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn(async () => ({ ok: true })), getSchoolDisplayName: vi.fn(async () => 'School') }))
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
import { findDuplicateStudents } from '../services/studentDuplicateService'
import { runIntegrityReport } from '../services/studentIntegrityService'
import { CREATE_NEW_CONFIRMATION } from '@shared/constants/admissions'
import type { DuplicateResolution } from '@shared/schemas/student'

const YEAR = '2026/2027'
const ACTOR = 'uid-admin'
const BORN = new Date('2012-02-02T00:00:00Z')

let db: TestDb
let seq = 0

const newClass = (name: string, form: number, academicYear = YEAR) =>
  db.prisma.class.create({ data: { name, form, academicYear } })

function newStudent(overrides: Record<string, unknown> = {}) {
  seq += 1
  return db.prisma.student.create({
    data: {
      registrationNo: `IT-${seq}`,
      firstName: `First${seq}`,
      lastName: `Last${seq}`,
      dateOfBirth: BORN,
      sex: 'FEMALE',
      district: 'Blantyre',
      guardianName: 'Guardian',
      guardianPhone: '0990000000',
      guardianRelation: 'Parent',
      ...overrides,
    },
  })
}

function newApplication(overrides: Record<string, unknown> = {}) {
  seq += 1
  return db.prisma.application.create({
    data: {
      firstName: 'Tadala',
      lastName: 'Banda',
      dateOfBirth: BORN,
      sex: 'MALE',
      nationality: 'Malawian',
      district: 'Zomba',
      guardianName: 'Guardian',
      guardianPhone: '0880000000',
      guardianRelation: 'Parent',
      applyingForForm: 1,
      status: 'APPROVED',
      ...overrides,
    },
  })
}

/** A student who left, with the placement ledger an exit leaves behind. */
async function leaver(overrides: Record<string, unknown> = {}) {
  const old = await newClass(`Old ${++seq}`, 1, '2024/2025')
  const s = await newStudent({ firstName: 'Tadala', lastName: 'Banda', ...overrides })
  await db.prisma.student.update({
    where: { id: s.id },
    data: { status: 'ARCHIVED', classId: old.id, exitReason: 'TRANSFERRED_OUT', exitDate: new Date('2025-06-01') },
  })
  await db.prisma.studentEnrollment.create({
    data: {
      studentId: s.id, classId: old.id, academicYear: '2024/2025', form: 1, createdByUid: ACTOR,
      startDate: new Date('2024-09-10'), startReason: 'ADMISSION',
      endDate: new Date('2025-06-01'), endReason: 'EXITED', exitReason: 'TRANSFERRED_OUT',
    },
  })
  return s
}

const invoice = (studentId: string, balance: number) =>
  db.prisma.invoice.create({
    data: {
      invoiceNumber: `INV-${++seq}`, studentId, academicYear: '2024/2025', term: 3,
      subtotal: balance, totalAmount: balance, paidAmount: 0, balance,
      status: 'UNPAID', dueDate: new Date('2025-05-01'),
    },
  })

const admit = (applicationId: string, extra: Partial<studentService.ConvertApplicationInput> = {}) =>
  studentService.createFromApplication({ applicationId, actorUid: ACTOR, actorRole: 'admin', ...extra })

const createNew = (ids: string[]): DuplicateResolution => ({
  action: 'CREATE_NEW',
  reason: 'A cousin with the same name',
  confirmation: CREATE_NEW_CONFIRMATION,
  confirmedDuplicateIds: ids,
})
const reactivate = (studentId: string, acknowledgeOutstanding?: boolean): DuplicateResolution => ({
  action: 'REACTIVATE',
  studentId,
  reason: 'Back from the other school',
  ...(acknowledgeOutstanding === undefined ? {} : { acknowledgeOutstanding }),
})

describe.skipIf(!integrationEnabled())('Student 360 admissions (SIS-3)', () => {
  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
  }, 240_000)

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe(
      'TRUNCATE TABLE students, applications, classes, system_settings, audit_logs CASCADE',
    )
    holder.settings = {
      current_academic_year: YEAR,
      current_term: 1,
      student_registration_no_format: 'SMS-{YYYY}-0000',
    }
    auth.createUser.mockClear()
    auth.updateUser.mockClear()
    auth.deleteUser.mockClear()
  })

  // ── 3.2 / 3.3: at most once ─────────────────────────────
  describe('one admission per application', () => {
    it('two admissions at the same moment make one student; the other is refused (AT-03)', async () => {
      const cls = await newClass('Form 1A', 1)
      const app = await newApplication()
      const results = await Promise.allSettled([
        admit(app.id, { classId: cls.id }),
        admit(app.id, { classId: cls.id }),
      ])
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      expect(refused.reason).toMatchObject({ status: 409 })
      expect(await db.prisma.student.count()).toBe(1)
      expect(await db.prisma.studentEnrollment.count()).toBe(1)
      expect(await db.prisma.studentGuardian.count()).toBe(1)
      expect(await db.prisma.auditLog.count({ where: { action: 'application.converted_to_student' } })).toBe(1)
    })

    it('two applications for one person, admitted at the same moment, make one student', async () => {
      const [a, b] = [await newApplication(), await newApplication()]
      const results = await Promise.allSettled([admit(a.id), admit(b.id)])
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      expect(refused.reason).toMatchObject({ status: 409, code: 'DUPLICATE_RESOLUTION_REQUIRED' })
      expect(await db.prisma.student.count()).toBe(1)
      expect(await db.prisma.application.count({ where: { status: 'ADMITTED' } })).toBe(1)
    })

    it('two different applicants admitted at the same moment get different numbers', async () => {
      const a = await newApplication({ firstName: 'Ada' })
      const b = await newApplication({ firstName: 'Bina' })
      const [x, y] = await Promise.all([admit(a.id), admit(b.id)])
      expect(x.student.registrationNo).not.toBe(y.student.registrationNo)
    })

    it('a failure part way leaves nothing behind, and removes the login it made', async () => {
      const app = await newApplication({ email: 'tadala@example.org' })
      const cls = await newClass('Form 1A', 1)
      const spy = vi.spyOn(enrollmentService, 'openPlacement').mockRejectedValueOnce(new Error('ledger down'))
      await expect(admit(app.id, { classId: cls.id, createLoginAccount: true })).rejects.toThrow('ledger down')
      spy.mockRestore()
      expect(await db.prisma.student.count()).toBe(0)
      expect(await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } }))
        .toMatchObject({ status: 'APPROVED', convertedStudentId: null })
      expect(auth.deleteUser).toHaveBeenCalledTimes(1)
    })

    it('the database allows one first admission per student, and any number of returns', async () => {
      const s = await newStudent()
      await newApplication({ status: 'ADMITTED', convertedStudentId: s.id })
      await expect(newApplication({ status: 'ADMITTED', convertedStudentId: s.id }))
        .rejects.toMatchObject({ code: 'P2002' })
      await newApplication({ status: 'ADMITTED', convertedStudentId: s.id, admissionType: 'RETURNEE' })
      await newApplication({ status: 'ADMITTED', convertedStudentId: s.id, admissionType: 'RETURNEE' })
      const check = (await runIntegrityReport()).checks.find((c) => c.code === 'IC-07')!
      expect(check.count).toBe(0)
    })

    it('a student with an application cannot be deleted from under it', async () => {
      const s = await newStudent()
      await newApplication({ status: 'ADMITTED', convertedStudentId: s.id })
      await expect(db.prisma.student.delete({ where: { id: s.id } })).rejects.toMatchObject({ code: 'P2003' })
    })
  })

  // ── 3.4: duplicates ─────────────────────────────────────
  describe('duplicate people', () => {
    it('matches by NRB number or by name and birth date, and not twins', async () => {
      const byName = await newStudent({ firstName: ' tadala ', lastName: 'BANDA' })
      const byNrb = await newStudent({ nrbNumber: 'AB12' })
      await newStudent({ firstName: 'Tiyamike', lastName: 'Banda' }) // a twin
      await newStudent({ firstName: 'Tadala', lastName: 'Banda', dateOfBirth: new Date('2012-02-03') })
      await invoice(byNrb.id, 1500)
      const found = await findDuplicateStudents({
        firstName: 'Tadala', lastName: 'Banda', dateOfBirth: '2012-02-02', nrbNumber: ' ab12 ',
      })
      expect(found.map((m) => [m.studentId, m.matchedOn, m.outstandingBalance])).toEqual([
        [byNrb.id, ['NRB'], '1500.00'],
        [byName.id, ['NAME_AND_BIRTH_DATE'], null],
      ])
    })

    it('does not treat "_" in an NRB number as a wildcard', async () => {
      await newStudent({ nrbNumber: 'ABX2' })
      expect(await findDuplicateStudents({ firstName: 'No', lastName: 'One', dateOfBirth: BORN, nrbNumber: 'AB_2' }))
        .toEqual([])
    })

    it('refuses an NRB number held by a student who has not left, whatever the answer (AT-05)', async () => {
      const holderOfNumber = await newStudent({ nrbNumber: 'NRB-7' })
      const app = await newApplication({ nrbNumber: 'nrb-7' })
      for (const resolution of [undefined, createNew([holderOfNumber.id]), reactivate(holderOfNumber.id)]) {
        await expect(admit(app.id, resolution ? { resolution } : {}))
          .rejects.toMatchObject({ status: 409, code: 'DUPLICATE_NRB' })
      }
      expect(await db.prisma.student.count()).toBe(1)
    })

    it('a name match needs an answer that covers every record shown', async () => {
      const existing = await newStudent({ firstName: 'Tadala', lastName: 'Banda' })
      const app = await newApplication()
      await expect(admit(app.id)).rejects.toMatchObject({
        status: 409, code: 'DUPLICATE_RESOLUTION_REQUIRED',
        duplicates: [expect.objectContaining({ studentId: existing.id })],
      })
      await expect(admit(app.id, { resolution: createNew([]) })).rejects.toMatchObject({ status: 409 })
      expect(auth.createUser).not.toHaveBeenCalled()

      const result = await admit(app.id, { resolution: createNew([existing.id]) })
      expect(result.reactivated).toBe(false)
      expect(await db.prisma.student.count()).toBe(2)
      const entry = await db.prisma.auditLog.findFirstOrThrow({ where: { action: 'application.converted_to_student' } })
      expect(entry.metadata).toMatchObject({
        context: { duplicateReason: 'A cousin with the same name', matchedStudentIds: [existing.id] },
      })
    })

    it('offers only the record that holds the NRB number, not a namesake who also left', async () => {
      const holderOfNumber = await leaver({ nrbNumber: 'NRB-9' })
      const namesake = await leaver()
      const app = await newApplication({ nrbNumber: 'NRB-9' })
      await expect(admit(app.id, { resolution: reactivate(namesake.id) }))
        .rejects.toMatchObject({ status: 409, code: 'DUPLICATE_RESOLUTION_REQUIRED' })
      await expect(admit(app.id, { resolution: reactivate(holderOfNumber.id) }))
        .resolves.toMatchObject({ reactivated: true })
    })

    it('never creates a second record over an NRB match, even with a student who left', async () => {
      const gone = await leaver({ nrbNumber: 'NRB-8' })
      const app = await newApplication({ nrbNumber: 'NRB-8' })
      await expect(admit(app.id, { resolution: createNew([gone.id]) }))
        .rejects.toMatchObject({ status: 409, code: 'DUPLICATE_RESOLUTION_REQUIRED' })
      expect(await db.prisma.student.count()).toBe(1)
    })
  })

  // ── 3.5: returnees ──────────────────────────────────────
  describe('reactivating a returnee', () => {
    it('keeps the number and the history, opens a REACTIVATION placement and links the application', async () => {
      const gone = await leaver({ firebaseUid: 'uid-old' })
      const cls = await newClass('Form 1A', 1)
      const app = await newApplication({ nrbNumber: 'NRB-NEW', guardianName: 'Someone else' })

      const result = await admit(app.id, { classId: cls.id, createLoginAccount: true, resolution: reactivate(gone.id) })

      expect(result).toMatchObject({ reactivated: true, firebaseUid: 'uid-old', tempPassword: null })
      expect(result.student.registrationNo).toBe(gone.registrationNo)
      expect(await db.prisma.student.count()).toBe(1)
      expect(await db.prisma.student.findUniqueOrThrow({ where: { id: gone.id } })).toMatchObject({
        status: 'ACTIVE', classId: cls.id, exitReason: null, exitDate: null,
        nrbNumber: 'NRB-NEW', admissionType: 'RETURNEE', guardianName: 'Guardian',
      })
      const ledger = await db.prisma.studentEnrollment.findMany({ where: { studentId: gone.id }, orderBy: { startDate: 'asc' } })
      expect(ledger.map((r) => [r.startReason, r.endReason, r.exitReason])).toEqual([
        ['ADMISSION', 'EXITED', 'TRANSFERRED_OUT'],
        ['REACTIVATION', null, null],
      ])
      expect(await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } }))
        .toMatchObject({ status: 'ADMITTED', convertedStudentId: gone.id, admissionType: 'RETURNEE' })
      expect(auth.createUser).not.toHaveBeenCalled()
      expect(auth.updateUser).toHaveBeenCalledWith('uid-old', { disabled: false })
      const change = await db.prisma.auditLog.findFirstOrThrow({ where: { action: 'student.status_changed' } })
      expect(change.metadata).toMatchObject({ context: { applicationId: app.id } })
      // HC-1.4: what the returnee's record said before is kept; the NRB number itself is never copied.
      expect(await db.prisma.studentIdentityRevision.findMany({ where: { studentId: gone.id } }))
        .toMatchObject([{ changedFields: ['nrbNumber', 'admissionType'], nrbChanged: true }])
    })

    it('with no class chosen, leaves them unplaced rather than in the old class', async () => {
      const gone = await leaver()
      const app = await newApplication()
      const result = await admit(app.id, { resolution: reactivate(gone.id) })
      expect(result.student.classId).toBeNull()
      expect(await db.prisma.studentEnrollment.count({ where: { studentId: gone.id, endDate: null } })).toBe(0)
    })

    it('makes a login when the old record has none', async () => {
      const gone = await leaver()
      const app = await newApplication({ email: 'tadala@example.org' })
      const result = await admit(app.id, { createLoginAccount: true, resolution: reactivate(gone.id) })
      expect(result.firebaseUid).toMatch(/^uid-new-/)
      expect((await db.prisma.student.findUniqueOrThrow({ where: { id: gone.id } })).firebaseUid).toBe(result.firebaseUid)
    })

    it('asks for an acknowledgement when fees are still owed (OQ-02: warn, never block)', async () => {
      const gone = await leaver()
      await invoice(gone.id, 2500)
      const app = await newApplication()
      await expect(admit(app.id, { resolution: reactivate(gone.id) }))
        .rejects.toMatchObject({ status: 409, code: 'OUTSTANDING_FEES' })
      expect((await db.prisma.student.findUniqueOrThrow({ where: { id: gone.id } })).status).toBe('ARCHIVED')

      await admit(app.id, { resolution: reactivate(gone.id, true) })
      expect((await db.prisma.student.findUniqueOrThrow({ where: { id: gone.id } })).status).toBe('ACTIVE')
      const entry = await db.prisma.auditLog.findFirstOrThrow({ where: { action: 'application.converted_to_student' } })
      expect(entry.metadata).toMatchObject({ context: { outstandingAcknowledged: true, outstandingBalance: '2500.00' } })
    })

    it('refuses a record whose NRB number says it is someone else', async () => {
      const gone = await leaver({ nrbNumber: 'ONE' })
      const app = await newApplication({ nrbNumber: 'TWO' })
      await expect(admit(app.id, { resolution: reactivate(gone.id) })).rejects.toMatchObject({ status: 409 })
    })

    it('two applications cannot both bring the same record back', async () => {
      const gone = await leaver()
      const [a, b] = [await newApplication(), await newApplication()]
      const results = await Promise.allSettled([
        admit(a.id, { resolution: reactivate(gone.id) }),
        admit(b.id, { resolution: reactivate(gone.id) }),
      ])
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(await db.prisma.application.count({ where: { status: 'ADMITTED' } })).toBe(1)
    })

    it('is a reviewer decision', async () => {
      const gone = await leaver()
      const app = await newApplication()
      await expect(admit(app.id, { actorRole: 'lower_rank', resolution: reactivate(gone.id) }))
        .rejects.toMatchObject({ status: 403 })
      expect((await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe('APPROVED')
    })
  })

  // ── 3.4: adding a student by hand ───────────────────────
  describe('adding a student by hand', () => {
    const input = (extra: Partial<studentService.CreateStudentInput> = {}) => ({
      firstName: 'Tadala', lastName: 'Banda', dateOfBirth: '2012-02-02', sex: 'MALE' as const,
      nationality: 'Malawian', district: 'Zomba', email: 'new@example.org',
      guardianName: 'G', guardianPhone: '0880000000', guardianRelation: 'Parent', ...extra,
    })
    const answer = (ids: string[]) => ({
      confirmNotDuplicate: true, duplicateReason: 'A cousin with the same name',
      duplicateConfirmation: CREATE_NEW_CONFIRMATION, confirmedDuplicateIds: ids,
    })
    const create = (extra: Partial<studentService.CreateStudentInput> = {}) =>
      studentService.create(input(extra), ACTOR, 'admin')

    it('shows the match, makes no login, and creates only once confirmed', async () => {
      const existing = await newStudent({ firstName: 'Tadala', lastName: 'Banda' })
      await expect(create()).rejects.toMatchObject({
        status: 409, code: 'DUPLICATE_RESOLUTION_REQUIRED',
        duplicates: [expect.objectContaining({ studentId: existing.id })],
      })
      await expect(create(answer([]))).rejects.toMatchObject({ status: 409 })
      await expect(create({ ...answer([existing.id]), duplicateReason: 'x' })).rejects.toMatchObject({ status: 400 })
      expect(auth.createUser).not.toHaveBeenCalled()

      await create(answer([existing.id]))
      expect(await db.prisma.student.count()).toBe(2)
      const entry = await db.prisma.auditLog.findFirstOrThrow({ where: { action: 'student.create' } })
      expect(entry.metadata).toMatchObject({ context: { matchedStudentIds: [existing.id] } })
    })

    it('an NRB match cannot be confirmed away', async () => {
      const gone = await leaver({ nrbNumber: 'NRB-5' })
      await expect(create({ nrbNumber: 'NRB-5', ...answer([gone.id]) }))
        .rejects.toMatchObject({ status: 409, code: 'DUPLICATE_NRB' })
      expect(await db.prisma.student.count()).toBe(1)
    })
  })
})
