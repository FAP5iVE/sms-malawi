/**
 * retentionReport.itest.ts
 * [CHANGE TYPE]: NEW FILE. Student 360 SIS-7.1 (AT-14) and HC INT-6: the retention review counts what was seeded at
 * known ages, rule by rule, and nothing younger.
 *
 * [RUN]  TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

import { runRetentionReport } from '../services/retentionReportService'
import type { ApiRetentionReport, ApiRetentionRuleId } from '@shared/types/api'

/** Every age below is measured from this moment. */
const NOW = new Date('2029-06-15T10:00:00.000Z')
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)
const LONG_AGO = day('2027-01-10') // more than 2 years before NOW
const RECENTLY = day('2028-01-10') // less than 2 years before NOW

let db: TestDb
let classId = ''
let seq = 0

async function student(data: Record<string, unknown> = {}) {
  seq += 1
  return db.prisma.student.create({
    data: {
      registrationNo: `SMS-RET-${String(seq).padStart(3, '0')}`, firstName: 'Test', lastName: `Pupil${seq}`,
      dateOfBirth: day('2010-03-01'), sex: 'FEMALE', district: 'Lilongwe',
      guardianName: 'Grace Banda', guardianPhone: '0991000000', guardianRelation: 'MOTHER',
      ...data,
    },
  })
}

const left = (exitDate: Date, data: Record<string, unknown> = {}) =>
  student({ status: 'ARCHIVED', exitReason: 'WITHDRAWN', exitDate, ...data })

async function application(data: Record<string, unknown>) {
  seq += 1
  return db.prisma.application.create({
    data: {
      firstName: 'Applicant', lastName: `Number${seq}`, dateOfBirth: day('2014-03-01'), sex: 'MALE',
      nationality: 'Malawian', district: 'Zomba', guardianName: 'John Phiri', guardianPhone: '0992000000',
      guardianRelation: 'FATHER', applyingForForm: 1,
      ...data,
    },
  })
}

const ruleOf = (report: ApiRetentionReport, id: ApiRetentionRuleId) => report.rules.find((r) => r.id === id)!
const counts = (report: ApiRetentionReport, id: ApiRetentionRuleId) =>
  Object.fromEntries(ruleOf(report, id).groups.map((g) => [g.label, g.count]))
const ids = (report: ApiRetentionReport, id: ApiRetentionRuleId) =>
  [...new Set(ruleOf(report, id).groups.flatMap((g) => g.samples.map((s) => s.id)))].sort()

describe.skipIf(!integrationEnabled())('retention review (SIS-7.1)', () => {
  let report: ApiRetentionReport
  const who: Record<string, string> = {}

  beforeAll(async () => {
    db = await createTestDb()
    holder.current = db.prisma as unknown as Record<string, unknown>
    classId = (await db.prisma.class.create({ data: { name: 'Form 4', form: 4, academicYear: '2026/2027' } })).id

    // Left over 2 years ago, with everything the rules reach.
    const old = await left(LONG_AGO, {
      vulnerabilityNote: 'Lives with an aunt', exitNote: 'Moved away', firebaseUid: 'uid-old',
    })
    who.old = old.id
    await db.prisma.studentGuardian.create({
      data: { studentId: old.id, fullName: 'Grace Banda', relation: 'MOTHER', phone: '0991000000', isPrimary: true },
    })
    // A parent with a portal profile made from that card, and one whose other child is still in school.
    const profile = async (name: string, studentIds: string[], extra: Record<string, unknown> = {}) =>
      db.prisma.guardianProfile.create({
        data: {
          fullName: name, normalizedName: name.toLowerCase(), nationalId: 'AB12CD34',
          contacts: { create: [
            { kind: 'PHONE', value: '+265991000000', normalizedValue: '+265991000000' },
            { kind: 'PHONE', value: '+265881000000', normalizedValue: '+265881000000' },
          ] },
          links: { create: studentIds.map((studentId) => ({
            studentId, relationship: 'Mother', verifiedSnapshot: { fullName: name, phone: '0991000000' },
          })) },
          ...extra,
        },
      })
    who.parent = (await profile('Grace Banda', [old.id])).id
    const sibling = await student({ status: 'ACTIVE', classId })
    who.shared = (await profile('Mary Banda', [old.id, sibling.id])).id
    who.account = (await profile('Ruth Banda', [old.id], { firebaseUid: 'uid-parent' })).id
    await db.prisma.studentSupportNeed.create({
      data: { studentId: old.id, type: 'LOW_VISION', accommodation: 'Front row', recordedByUid: 'nurse', endedAt: LONG_AGO, endedReason: 'Glasses given' },
    })
    // A need with only its type has no written detail to remove.
    await db.prisma.studentSupportNeed.create({ data: { studentId: old.id, type: 'DEAF', recordedByUid: 'nurse' } })
    const openCase = await db.prisma.studentCase.create({
      data: {
        studentId: old.id, domain: 'ACADEMIC', source: 'MANUAL', status: 'CLOSED', title: 'Falling behind', ownerUid: 't',
        openedByUid: 't', academicYear: '2026/2027', term: 1, closedAt: LONG_AGO, outcomeType: 'IMPROVED', outcome: 'Extra lessons given',
      },
    })
    await db.prisma.studentCaseNote.create({ data: { caseId: openCase.id, authorUid: 't', authorRole: 'academic', body: 'Met the family' } })
    await db.prisma.attendanceCorrection.create({
      data: { attendanceId: 'gone', studentId: old.id, classId, date: LONG_AGO, previousStatus: 'ABSENT', newStatus: 'PRESENT', correctedByUid: 't', reasonCode: 'OTHER', reasonText: 'Was at the clinic' },
    })
    await db.prisma.studentIdentityRevision.create({
      data: { studentId: old.id, changedFields: ['phone'], before: { phone: '1' }, after: { phone: '2' }, changedByUid: 'a' },
    })
    await application({
      status: 'ADMITTED', convertedStudentId: old.id, medicalAlert: 'Asthma', reviewedAt: day('2025-01-01'),
      supportNeeds: [{ type: 'LOW_VISION', accommodation: 'Front seat', assistiveDevice: 'Glasses' }],
    })

    // Left recently: nothing of theirs is due.
    const recent = await left(RECENTLY, { vulnerabilityNote: 'Recent note', firebaseUid: 'uid-recent' })
    await db.prisma.studentSupportNeed.create({ data: { studentId: recent.id, type: 'LOW_VISION', accommodation: 'Large print', recordedByUid: 'nurse' } })

    // Still at school: never due, however old the record.
    await student({ status: 'ACTIVE', classId, vulnerabilityNote: 'Current note' })

    // Left long ago but owes fees: welfare is due, guardian details are held.
    const owing = await left(LONG_AGO, { medicalAlert: 'Epilepsy' })
    who.owing = owing.id
    await db.prisma.invoice.create({
      data: {
        invoiceNumber: 'INV-RET-1', studentId: owing.id, academicYear: '2026/2027', term: 1, subtotal: 5000, totalAmount: 5000,
        balance: 5000, dueDate: LONG_AGO,
      },
    })

    // Graduated long ago: guardian and welfare due, the portal account stays.
    const graduate = await student({ status: 'GRADUATED', firebaseUid: 'uid-grad' })
    who.graduate = graduate.id
    await db.prisma.studentEnrollment.create({
      data: {
        studentId: graduate.id, classId, academicYear: '2026/2027', form: 4, startDate: day('2026-09-01'),
        endDate: LONG_AGO, startReason: 'ADMISSION', endReason: 'GRADUATED', createdByUid: 'a',
      },
    })

    // Left with no date: cannot be counted, only listed.
    who.undated = (await student({ status: 'ARCHIVED' })).id

    who.denied = (await application({ status: 'DENIED', reviewedAt: day('2028-05-01') })).id
    await application({ status: 'DENIED', reviewedAt: day('2029-01-01') }) // 5 months old
    await application({ status: 'DENIED', reviewedAt: day('2027-01-01'), firstName: 'Redacted', lastName: 'Redacted' })
    who.stale = (await application({ status: 'PENDING' })).id
    // `updatedAt` is written by the client, so the age is set directly.
    await db.prisma.$executeRaw`UPDATE "applications" SET "updatedAt" = ${day('2028-01-01')} WHERE "id" = ${who.stale}`

    report = await runRetentionReport(NOW)
  })

  afterAll(async () => {
    holder.current = null
    await db?.teardown()
  })

  it('counts the written welfare details of those who left over 2 years ago', () => {
    expect(counts(report, 'welfare')).toEqual({
      'Support needs with written details': 1,
      'Welfare and medical notes on the student record': 2,
      'Welfare notes on the admission application': 1,
      'Notes written about leaving': 1,
      'Cases with a written title, outcome or risk snapshot': 1,
      'Case notes': 1,
    })
    expect(ruleOf(report, 'welfare').due).toBe(2)
    expect(ids(report, 'welfare')).toEqual([who.old, who.owing].sort())
  })

  it('holds guardian details while fees are owing and counts graduation', () => {
    expect(counts(report, 'guardians')).toEqual({
      'Guardian contact cards': 1,
      'Guardian named on the student record': 2,
      'Guardian details on the admission application': 1,
      'Copies and notes on parent portal links': 3,
      'Parent portal accounts to close first': 1,
      'Parent profiles to clear': 1,
      'Kept for now: fees still owing': 1,
    })
    expect(ruleOf(report, 'guardians').due).toBe(2)
    const held = ruleOf(report, 'guardians').groups.find((g) => g.kind === 'held')!
    expect(held.samples.map((s) => s.id)).toEqual([who.owing])
    expect(held.samples[0]!.label).toContain('SMS-RET-')
  })

  it('lists refused applications after 12 months and undecided ones separately', () => {
    const rule = ruleOf(report, 'applications')
    expect(rule.due).toBe(1)
    expect(rule.groups.map((g) => [g.kind, g.count, g.samples[0]!.id])).toEqual([
      ['due', 1, who.denied],
      ['decide', 1, who.stale],
    ])
  })

  it('lists only the logins of those who left without graduating', () => {
    expect(ruleOf(report, 'logins').due).toBe(1)
    expect(ids(report, 'logins')).toEqual([who.old])
  })

  it('lists people with no leaving date on their own', () => {
    expect(report.undated?.samples.map((s) => s.id)).toEqual([who.undated])
  })

  it('counts the history rows of the same people (INT-6)', () => {
    const eligible = Object.fromEntries(report.history.map((r) => [r.table, r.eligibleCount]))
    expect(eligible).toMatchObject({
      attendance_corrections: 1,
      student_identity_revisions: 1,
      student_support_needs: 1,
      term_result_revisions: 0,
    })
  })

  it('keeps the academic and financial records', () => {
    expect(ruleOf(report, 'academic').due).toBeNull()
    expect(ruleOf(report, 'finance').due).toBeNull()
  })

  // SIS-7.3: the runbook's SQL and the report apply the same rules. Run last: it changes the seeded records.
  it('leaves nothing due once the runbook SQL has run', async () => {
    const sql = readFileSync(join(__dirname, '../../../docs/student-360/runbooks/retention-redact.sql'), 'utf8')
      .replace(/^\s*--.*$/gm, '')
      .replace('now()::timestamp(3)', `'${NOW.toISOString()}'::timestamp(3)`)
    const statements = sql.split(';').map((s) => s.trim()).filter((s) => s && s !== 'BEGIN')
    await db.prisma.$transaction(async (tx) => {
      for (const statement of statements) await tx.$executeRawUnsafe(statement)
    })

    const after = await runRetentionReport(NOW)
    // One parent account is still open: it is the only guardian item left, and it is closed by hand.
    expect(Object.fromEntries(after.rules.map((r) => [r.id, r.due]))).toEqual({
      academic: null, welfare: 0, guardians: 1, applications: 0, logins: 1, finance: null,
    })
    expect(counts(after, 'guardians')).toMatchObject({ 'Parent portal accounts to close first': 1 })
    const parents = await db.prisma.guardianProfile.findMany({ include: { contacts: true, links: true } })
    const parent = (id: string) => parents.find((p) => p.id === id)!
    expect([parent(who.parent!).fullName, parent(who.parent!).nationalId]).toEqual(['Redacted', null])
    expect(parent(who.parent!).contacts.map((c) => c.value)).toEqual(['Redacted', 'Redacted'])
    // A sibling in school keeps the parent; only the leaver's copy goes.
    expect(parent(who.shared!).fullName).toBe('Mary Banda')
    expect(parent(who.shared!).links.filter((l) => l.verifiedSnapshot !== null)).toHaveLength(1)
    expect(parent(who.account!).fullName).toBe('Ruth Banda')
    expect(after.history.filter((r) => r.eligibleCount > 0)).toEqual([])
    // What has to stay.
    const kept = await db.prisma.studentCase.findFirstOrThrow({ where: { studentId: who.old } })
    expect([kept.title, kept.outcome, kept.outcomeType]).toEqual(['Redacted', 'Redacted', 'IMPROVED'])
    const admission = await db.prisma.application.findFirstOrThrow({ where: { convertedStudentId: who.old } })
    expect([admission.supportNeeds, admission.medicalAlert]).toEqual([[{ type: 'LOW_VISION' }], null])
    const owing = await db.prisma.student.findUniqueOrThrow({ where: { id: who.owing } })
    expect([owing.guardianName, owing.medicalAlert]).toEqual(['Grace Banda', null])
    const noted = await db.prisma.student.findMany({ where: { status: 'ACTIVE', vulnerabilityNote: { not: null } } })
    expect(noted.map((s) => s.vulnerabilityNote)).toEqual(['Current note'])
  })
})
