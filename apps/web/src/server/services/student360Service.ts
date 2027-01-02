/**
 * apps/web/src/server/services/student360Service.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.2 to 6.4 and 6.6 (Part 4 §10, rows 6A-18, 6A-20, 6A-25).
 * [PURPOSE]: The Academics, Accounts and Care sections of the student page. Each asks the services that already own
 *   the figures, and leaves out every block the viewer may not see. Reads of welfare information are recorded here.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import * as attendanceService from '@/server/services/attendanceService'
import * as auditService from '@/server/services/auditService'
import * as enrollmentService from '@/server/services/enrollmentService'
import * as studentCaseService from '@/server/services/studentCaseService'
import * as studentClearanceService from '@/server/services/studentClearanceService'
import * as studentService from '@/server/services/studentService'
import { publicationKey, publishedTermKeys } from '@/server/services/termPublication'
import { hasPermission, type Permission } from '@shared/types/permissions'
import { ABSENCE_STREAK_DAYS } from '@shared/schemas/studentTimeline'
import type { UserRole } from '@shared/types/roles'
import type { ApiStudent360Academics, ApiStudent360Accounts, ApiStudent360Care } from '@shared/types/api'

export interface StudentViewer {
  uid: string
  role: UserRole
  superUser?: boolean | undefined
}

export const may = (viewer: StudentViewer, permission: Permission): boolean =>
  hasPermission(viewer.role, permission, viewer.superUser === true)

async function assertStudent(studentId: string): Promise<void> {
  const found = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true } })
  if (!found) throw Object.assign(new Error('Student not found.'), { status: 404 })
}

/** Which screen read the welfare information. The entry never carries the information itself. */
export type WelfareReadVia = 'welfare-card' | 'support-needs' | 'care-summary' | 'timeline'

/** SIS-6.6. Never throws: a failed audit write must not hide the record from the person entitled to it. */
export async function recordWelfareView(studentId: string, viewer: StudentViewer, via: WelfareReadVia): Promise<void> {
  await auditService.logAfterCommit({
    action:     'student.welfare_viewed',
    entityType: 'Student',
    entityId:   studentId,
    actorUid:   viewer.uid,
    actorRole:  viewer.role,
    metadata:   { context: { via } },
  })
}

/** Published terms only, newest first: a result still being worked on is not part of the student's record yet. */
export async function publishedResults(studentId: string) {
  const rows = await prisma.termResult.findMany({
    where:   { studentId },
    orderBy: [{ academicYear: 'desc' }, { term: 'desc' }],
    select:  {
      id: true, classId: true, academicYear: true, term: true, average: true, grade: true,
      aggregatePoints: true, passStatus: true, releasedAt: true, createdAt: true,
    },
  })
  const published = await publishedTermKeys(prisma, rows)
  return rows.filter((r) => published.has(publicationKey(r.classId, r.academicYear, r.term)))
}

export async function academics(studentId: string, viewer: StudentViewer): Promise<ApiStudent360Academics> {
  await assertStudent(studentId)
  const [classJourney, outcomes, results, attendance] = await Promise.all([
    enrollmentService.listForStudent(studentId),
    prisma.studentYearOutcome.findMany({
      where:   { studentId },
      orderBy: { academicYear: 'desc' },
      select:  { academicYear: true, form: true, outcome: true },
    }),
    may(viewer, 'exam.viewReleasedResults') ? publishedResults(studentId) : null,
    may(viewer, 'student.viewAttendance') ? attendanceService.getAttendanceHistory(studentId, ABSENCE_STREAK_DAYS) : null,
  ])

  return {
    classJourney,
    outcomes,
    ...(results ? {
      results: results.map((r) => ({
        academicYear:    r.academicYear,
        term:            r.term,
        average:         Number(r.average),
        grade:           r.grade,
        aggregatePoints: r.aggregatePoints,
        passStatus:      r.passStatus,
      })),
    } : {}),
    ...(attendance ? {
      attendance: [...attendance.terms].reverse().map((t) => ({
        academicYear: t.academicYear,
        term:         t.term,
        daysPresent:  t.daysPresent,
        daysAbsent:   t.daysAbsent,
        daysLate:     t.daysLate,
        totalDays:    t.totalDays,
      })),
    } : {}),
  }
}

export async function accounts(studentId: string, viewer: StudentViewer): Promise<ApiStudent360Accounts> {
  const snapshot = await studentClearanceService.compute(studentId) // 404 when the student does not exist
  const out: ApiStudent360Accounts = {}

  if (may(viewer, 'student.viewFeeStatus')) {
    const [invoices, scholarships] = await Promise.all([
      prisma.invoice.findMany({
        where:   { studentId, status: { not: 'VOID' }, balance: { gt: 0 } },
        orderBy: [{ academicYear: 'asc' }, { term: 'asc' }],
        select:  {
          id: true, invoiceNumber: true, academicYear: true, term: true,
          totalAmount: true, balance: true, dueDate: true,
        },
      }),
      studentClearanceService.listActiveScholarships(studentId, snapshot.academicYear),
    ])
    out.fees = {
      outstanding:     snapshot.fees.outstanding,
      unappliedCredit: snapshot.fees.unappliedCredit,
      sponsorBalances: snapshot.schol.sponsorBalances,
      openInvoices:    invoices.map((i) => ({
        id:            i.id,
        invoiceNumber: i.invoiceNumber,
        academicYear:  i.academicYear,
        term:          i.term,
        totalAmount:   Number(i.totalAmount).toFixed(2),
        balance:       Number(i.balance).toFixed(2),
        dueDate:       i.dueDate.toISOString().slice(0, 10),
      })),
      scholarships,
    }
  }

  if (may(viewer, 'student.viewLibraryStatus')) out.library = snapshot.library
  return out
}

export async function care(studentId: string, viewer: StudentViewer): Promise<ApiStudent360Care> {
  await assertStudent(studentId)
  const visible = [{ studentId }, studentCaseService.visibleWhere(viewer)]
  const [open, closed, welfare] = await Promise.all([
    prisma.studentCase.count({ where: { AND: [...visible, { status: { not: 'CLOSED' } }] } }),
    prisma.studentCase.count({ where: { AND: [...visible, { status: 'CLOSED' }] } }),
    may(viewer, 'student.viewWelfare') ? studentService.getWelfare(studentId) : null,
  ])
  if (welfare) await recordWelfareView(studentId, viewer, 'care-summary')

  return {
    cases: { open, closed },
    ...(welfare ? {
      welfare: {
        supportNeeds:    welfare.supportNeeds.map((n) => n.type),
        isVulnerable:    welfare.isVulnerable,
        hasMedicalAlert: !!welfare.medicalAlert,
        reviewedAt:      welfare.vulnerabilityReviewedAt,
      },
    } : {}),
  }
}
