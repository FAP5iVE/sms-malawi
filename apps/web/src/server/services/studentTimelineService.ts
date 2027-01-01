/**
 * apps/web/src/server/services/studentTimelineService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.1 (Part 4 §9, decision D-10, row 6A-19), with Historical Continuity INT-1.
 * [PURPOSE]: A student's story, composed when it is read from the tables that already hold it. There is no event
 *   table. A source returns nothing the viewer may not see; the chapter map below filters a second time.
 *
 *   To add events, add a source to SOURCES. To add a chapter, add it to TIMELINE_CHAPTERS and CHAPTER_PERMISSIONS.
 */
import 'server-only'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAttendanceHistory } from '@/server/services/attendanceService'
import * as studentCaseService from '@/server/services/studentCaseService'
import { may, publishedResults, recordWelfareView, type StudentViewer } from '@/server/services/student360Service'
import { historyTimelineSources } from '@/server/services/history/timelineSources' // HC-SEAM:timeline
import { formatMWK } from '@shared/constants/malawi/currency'
import {
  ADMISSION_TYPE_LABELS, EXIT_REASON_LABELS,
} from '@shared/constants/malawi/demographics'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi/finance'
import { SUPPORT_NEED_LABELS } from '@shared/constants/malawi/demographics'
import { CASE_DOMAIN_LABELS } from '@shared/constants/studentCases'
import { ABSENCE_STREAK_DAYS, TIMELINE_CHAPTERS, type TimelineChapter, type TimelineQuery } from '@shared/schemas/studentTimeline'
import type { Permission } from '@shared/types/permissions'
import type { ApiTimelineEvent, ApiTimelineResponse } from '@shared/types/api'

/** A viewer needs any one of a chapter's permissions. Academics follows who may see released results (V-11). */
export const CHAPTER_PERMISSIONS: Readonly<Record<TimelineChapter, readonly Permission[]>> = {
  admission:  ['student.view'],
  journey:    ['student.view'],
  academics:  ['exam.viewReleasedResults'],
  attendance: ['student.viewAttendance'],
  accounts:   ['student.viewFeeStatus'],
  library:    ['student.viewLibraryStatus'],
  care:       ['student.viewWelfare', 'student.viewRiskStatus'],
  outcome:    ['student.view'],
  records:    ['student.edit'],
}

export const permittedChapters = (viewer: StudentViewer): TimelineChapter[] =>
  TIMELINE_CHAPTERS.filter((chapter) => CHAPTER_PERMISSIONS[chapter].some((p) => may(viewer, p)))

/** An event before it is cut to the page. */
interface Draft {
  id: string
  at: Date
  chapter: string
  type: string
  title: string
  summary?: string
  href?: string
  /** The staff member behind it; their role is looked up for the events on the page. */
  actorUid?: string | null
  actor?: { role: string }
  /** Reading it is a read of welfare information. */
  welfare?: boolean
}

interface SourceContext {
  db: Prisma.TransactionClient
  studentId: string
  viewer: StudentViewer
  before?: Date
  limit: number
}

/** Returns the newest `limit + 1` events older than `before`. */
type Source = (context: SourceContext) => Promise<Draft[]>

const newestFirst = (a: Draft, b: Draft) => b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id)

/** A student's own records are few enough to read whole and cut here. */
const wholeRecord = (chapter: TimelineChapter, load: (context: SourceContext) => Promise<Draft[]>): Source =>
  async (context) => {
    if (!CHAPTER_PERMISSIONS[chapter].some((p) => may(context.viewer, p))) return []
    const events = await load(context)
    const { before } = context
    return events
      .filter((e) => !before || e.at < before)
      .sort(newestFirst)
      .slice(0, context.limit + 1)
  }

const day = (date: Date) =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const midnight = (isoDay: string) => new Date(`${isoDay}T00:00:00.000Z`)
const money = (value: unknown) => formatMWK(Number(value))
const sentence = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ')

// ─── 1 Admission ────────────────────────────────────────────────────────────

const admission = wholeRecord('admission', async ({ db, studentId }) => {
  const [student, applications] = await Promise.all([
    db.student.findUnique({ where: { id: studentId }, select: { createdAt: true, admissionType: true } }),
    db.application.findMany({
      where:  { convertedStudentId: studentId },
      select: { id: true, createdAt: true, reviewedAt: true, reviewedByUid: true, status: true, applyingForForm: true },
    }),
  ])
  const events: Draft[] = []
  for (const a of applications) {
    events.push({
      id: `applications:${a.id}:applied`, at: a.createdAt, chapter: 'admission', type: 'applied',
      title: `Applied for Form ${a.applyingForForm}`,
    })
    // Admissions recorded before INT-8 wrote their own date over the approval's: that date is not told as an approval.
    const overwritten = !!a.reviewedAt && !!student && Math.abs(a.reviewedAt.getTime() - student.createdAt.getTime()) < 60_000
    if (a.reviewedAt && !overwritten && a.status !== 'PENDING' && a.status !== 'DENIED') {
      events.push({
        id: `applications:${a.id}:approved`, at: a.reviewedAt, chapter: 'admission', type: 'approved',
        title: 'Application approved', actorUid: a.reviewedByUid,
      })
    }
  }
  if (student) {
    events.push({
      id: `students:${studentId}:admitted`, at: student.createdAt, chapter: 'admission', type: 'admitted',
      title: 'Admitted', summary: ADMISSION_TYPE_LABELS[student.admissionType],
    })
  }
  return events
})

// ─── 2 Class journey ────────────────────────────────────────────────────────

const START_TITLES = {
  ADMISSION:    'Placed in',
  PROMOTION:    'Promoted to',
  REPEAT:       'Repeating the year in',
  CLASS_CHANGE: 'Moved to',
  REACTIVATION: 'Returned to school, placed in',
  CORRECTION:   'Placement corrected to',
} as const

const className = (c: { name: string; stream: string | null }) =>
  c.stream && !c.name.toLowerCase().endsWith(c.stream.toLowerCase()) ? `${c.name} ${c.stream}` : c.name

const journey = wholeRecord('journey', async ({ db, studentId }) => {
  const [placements, outcomes] = await Promise.all([
    db.studentEnrollment.findMany({
      where:  { studentId },
      select: {
        id: true, academicYear: true, startDate: true, endDate: true, startReason: true, endReason: true,
        exitReason: true, createdByUid: true, endedByUid: true, class: { select: { name: true, stream: true } },
      },
    }),
    db.studentYearOutcome.findMany({
      where:  { studentId },
      select: { id: true, academicYear: true, form: true, outcome: true, createdAt: true },
    }),
  ])
  const events: Draft[] = []
  for (const p of placements) {
    events.push({
      id: `enrollments:${p.id}:started`, at: p.startDate, chapter: 'journey', type: p.startReason.toLowerCase(),
      title: `${START_TITLES[p.startReason]} ${className(p.class)}`, summary: p.academicYear, actorUid: p.createdByUid,
    })
    // Other endings are told by the placement that follows. The free-text exit note is welfare-gated: never here.
    if (p.endDate && (p.endReason === 'EXITED' || p.endReason === 'GRADUATED')) {
      events.push({
        id: `enrollments:${p.id}:ended`, at: p.endDate, chapter: 'journey', type: p.endReason.toLowerCase(),
        title: p.endReason === 'GRADUATED' ? 'Graduated' : 'Left the school',
        ...(p.endReason === 'EXITED' && p.exitReason ? { summary: EXIT_REASON_LABELS[p.exitReason] } : {}),
        actorUid: p.endedByUid,
      })
    }
  }
  for (const o of outcomes) {
    events.push({
      id: `yearOutcomes:${o.id}:recorded`, at: o.createdAt, chapter: 'journey', type: 'outcome',
      title: `Form ${o.form} result for ${o.academicYear}: ${sentence(o.outcome).replace('maneb', 'MANEB')}`,
    })
  }
  return events
})

// ─── 3 Academics ────────────────────────────────────────────────────────────

/**
 * The publications the version history already tells (INT-8: each moment once). Only for a viewer who is shown the
 * versions; everyone else who sees the chapter keeps the plain "results" event.
 */
async function publicationsToldAsVersions({ db, studentId, viewer }: SourceContext): Promise<Set<string>> {
  if (!may(viewer, 'report.viewAnyStudentPerformance')) return new Set()
  const versions = await db.termResultRevision.findMany({
    where: { studentId }, select: { termResultId: true, releasedAt: true },
  })
  return new Set(versions.map((v) => `${v.termResultId}:${v.releasedAt.getTime()}`))
}

const academics = wholeRecord('academics', async (context) => {
  const { db, studentId } = context
  const [results, told, registrations] = await Promise.all([
    publishedResults(studentId),
    publicationsToldAsVersions(context),
    db.manebRegistration.findMany({
      where:  { studentId },
      select: { id: true, examType: true, academicYear: true, createdAt: true, withdrawnAt: true, createdById: true },
    }),
  ])
  const untold = results.filter((r) => !told.has(`${r.id}:${(r.releasedAt ?? r.createdAt).getTime()}`))
  const events: Draft[] = untold.map((r) => ({
    id: `termResults:${r.id}:published`, at: r.releasedAt ?? r.createdAt, chapter: 'academics', type: 'results',
    title: `Term ${r.term} ${r.academicYear} results`,
    summary: [
      `Average ${Number(r.average).toFixed(1)}`,
      ...(r.aggregatePoints !== null ? [`${r.aggregatePoints} points`] : []),
      r.passStatus ? 'Pass' : 'Not passed',
    ].join(' · '),
  }))
  for (const m of registrations) {
    events.push({
      id: `manebRegistrations:${m.id}:registered`, at: m.createdAt, chapter: 'academics', type: 'maneb',
      title: `Registered for ${m.examType}`, summary: m.academicYear, actorUid: m.createdById,
    })
    if (m.withdrawnAt) {
      events.push({
        id: `manebRegistrations:${m.id}:withdrawn`, at: m.withdrawnAt, chapter: 'academics', type: 'maneb',
        title: `Withdrawn from ${m.examType}`, summary: m.academicYear,
      })
    }
  }
  return events
})

// ─── 4 Attendance ───────────────────────────────────────────────────────────

const attendance = wholeRecord('attendance', async ({ studentId }) => {
  const history = await getAttendanceHistory(studentId, ABSENCE_STREAK_DAYS)
  const now = new Date()
  const events: Draft[] = history.terms
    // A term is summed up once it is over; the current one is on the Academics tab.
    .filter((t) => midnight(t.periodEnd) < now)
    .map((t) => ({
      id: `attendanceTerms:${studentId}-${t.academicYear}-${t.term}:summary`,
      at: midnight(t.periodEnd), chapter: 'attendance', type: 'term',
      title: `Term ${t.term} ${t.academicYear} attendance`,
      summary: `Present ${t.daysPresent + t.daysLate} of ${t.totalDays} days, ${t.daysLate} late, ${t.daysAbsent} absent`,
    }))
  for (const run of history.absenceRuns) {
    events.push({
      id: `attendanceRuns:${studentId}-${run.from}:absent`, at: midnight(run.to), chapter: 'attendance', type: 'absence',
      title: `Absent ${run.days} school days in a row`,
      summary: `${day(midnight(run.from))} to ${day(midnight(run.to))}`,
    })
  }
  return events
})

// ─── 5 Accounts ─────────────────────────────────────────────────────────────

const accounts = wholeRecord('accounts', async ({ db, studentId }) => {
  const [invoices, payments, credits, refunds, scholarships] = await Promise.all([
    db.invoice.findMany({
      where:  { studentId },
      select: {
        id: true, invoiceNumber: true, academicYear: true, term: true, totalAmount: true, createdAt: true,
        voidedAt: true, voidedByUid: true,
      },
    }),
    db.payment.findMany({
      where:  { invoice: { studentId } },
      select: {
        id: true, amount: true, method: true, paidAt: true, receiptNumber: true, recordedByUid: true,
        reversedAt: true, reversedByUid: true,
      },
    }),
    db.studentCredit.findMany({ where: { studentId }, select: { id: true, originalAmount: true, createdAt: true } }),
    db.refund.findMany({
      where:  { studentId, status: 'PAID' },
      select: { id: true, amount: true, paidAt: true, paidByUid: true, refundNumber: true },
    }),
    db.scholarship.findMany({
      where:  { studentId, approvalStatus: 'APPROVED' },
      select: { id: true, name: true, academicYear: true, approvedAt: true, createdAt: true, approvedByUid: true },
    }),
  ])
  const events: Draft[] = []
  const add = (event: Omit<Draft, 'chapter'>) => events.push({ ...event, chapter: 'accounts' })

  for (const i of invoices) {
    const term = `Term ${i.term} ${i.academicYear} · ${money(i.totalAmount)}`
    add({ id: `invoices:${i.id}:issued`, at: i.createdAt, type: 'invoice', title: `Invoice ${i.invoiceNumber} issued`, summary: term })
    if (i.voidedAt) {
      add({ id: `invoices:${i.id}:voided`, at: i.voidedAt, type: 'voided', title: `Invoice ${i.invoiceNumber} voided`, summary: term, actorUid: i.voidedByUid })
    }
  }
  for (const p of payments) {
    const summary = [PAYMENT_METHOD_LABELS[p.method], ...(p.receiptNumber ? [`receipt ${p.receiptNumber}`] : [])].join(' · ')
    add({ id: `payments:${p.id}:received`, at: p.paidAt, type: 'payment', title: `Payment of ${money(p.amount)} received`, summary, actorUid: p.recordedByUid })
    if (p.reversedAt) {
      add({ id: `payments:${p.id}:reversed`, at: p.reversedAt, type: 'reversal', title: `Payment of ${money(p.amount)} reversed`, summary, actorUid: p.reversedByUid })
    }
  }
  for (const c of credits) {
    add({ id: `credits:${c.id}:recorded`, at: c.createdAt, type: 'credit', title: `Credit of ${money(c.originalAmount)} recorded` })
  }
  for (const r of refunds) {
    if (!r.paidAt) continue
    add({ id: `refunds:${r.id}:paid`, at: r.paidAt, type: 'refund', title: `Refund of ${money(r.amount)} paid`, summary: r.refundNumber, actorUid: r.paidByUid })
  }
  for (const s of scholarships) {
    add({ id: `scholarships:${s.id}:applied`, at: s.approvedAt ?? s.createdAt, type: 'scholarship', title: `Scholarship applied: ${s.name}`, summary: s.academicYear, actorUid: s.approvedByUid })
  }
  return events
})

// ─── 6 Library ──────────────────────────────────────────────────────────────

const library = wholeRecord('library', async ({ db, studentId }) => {
  const now = new Date()
  const [loans, fines] = await Promise.all([
    db.borrowing.findMany({
      where:  { studentId, dueDate: { lt: now } },
      select: { id: true, dueDate: true, returnedAt: true, book: { select: { title: true } } },
    }),
    db.libraryFine.findMany({
      where:  { studentId },
      select: {
        id: true, bookTitle: true, amount: true, createdAt: true, paidAt: true, waivedAt: true, cancelledAt: true,
        markedByUid: true,
      },
    }),
  ])
  const events: Draft[] = []
  const add = (event: Omit<Draft, 'chapter'>) => events.push({ ...event, chapter: 'library' })
  const isoDay = (date: Date) => date.toISOString().slice(0, 10)

  for (const l of loans) {
    if (isoDay(l.returnedAt ?? now) <= isoDay(l.dueDate)) continue
    add({
      id: `borrowings:${l.id}:overdue`, at: l.dueDate, type: 'overdue', title: `Book overdue: ${l.book.title}`,
      summary: l.returnedAt ? `Returned ${day(l.returnedAt)}` : 'Not returned yet',
    })
  }
  for (const f of fines) {
    const summary = `${money(f.amount)} · ${f.bookTitle}`
    add({ id: `libraryFines:${f.id}:raised`, at: f.createdAt, type: 'fine', title: 'Library fine raised', summary, actorUid: f.markedByUid })
    if (f.paidAt) add({ id: `libraryFines:${f.id}:paid`, at: f.paidAt, type: 'fine', title: 'Library fine paid', summary })
    if (f.waivedAt) add({ id: `libraryFines:${f.id}:waived`, at: f.waivedAt, type: 'fine', title: 'Library fine waived', summary })
    if (f.cancelledAt) add({ id: `libraryFines:${f.id}:cancelled`, at: f.cancelledAt, type: 'fine', title: 'Library fine cancelled', summary })
  }
  return events
})

// ─── 7 Care ─────────────────────────────────────────────────────────────────

/** Welfare entries say that something exists, never what it says. */
const care = wholeRecord('care', async ({ db, studentId, viewer }) => {
  const seesWelfare = may(viewer, 'student.viewWelfare')
  const [cases, needs, student] = await Promise.all([
    db.studentCase.findMany({
      where:  { AND: [{ studentId }, studentCaseService.visibleWhere(viewer)] },
      select: { id: true, domain: true, title: true, openedAt: true, openedByUid: true, closedAt: true, closedByUid: true },
    }),
    // Ended needs stay in on purpose (endedAt is read, not filtered): this is history, not the list of what is needed now.
    seesWelfare
      ? db.studentSupportNeed.findMany({ where: { studentId }, select: { id: true, type: true, createdAt: true, recordedByUid: true, endedAt: true } })
      : [],
    seesWelfare
      ? db.student.findUnique({ where: { id: studentId }, select: { isVulnerable: true, vulnerabilityReviewedAt: true } })
      : null,
  ])
  const events: Draft[] = []
  const add = (event: Omit<Draft, 'chapter'>) => events.push({ ...event, chapter: 'care' })

  for (const c of cases) {
    const welfare = c.domain === 'WELFARE'
    const label = `${CASE_DOMAIN_LABELS[c.domain]} case`
    const detail = welfare ? { welfare: true } : { summary: c.title }
    add({ id: `studentCases:${c.id}:opened`, at: c.openedAt, type: 'case_opened', title: `${label} opened`, actorUid: c.openedByUid, ...detail })
    if (c.closedAt) {
      add({ id: `studentCases:${c.id}:closed`, at: c.closedAt, type: 'case_closed', title: `${label} closed`, actorUid: c.closedByUid, ...detail })
    }
  }
  for (const n of needs) {
    add({ id: `supportNeeds:${n.id}:recorded`, at: n.createdAt, type: 'need', title: `Special need recorded: ${SUPPORT_NEED_LABELS[n.type]}`, actorUid: n.recordedByUid, welfare: true })
  }
  if (student?.isVulnerable && student.vulnerabilityReviewedAt) {
    add({ id: `welfareFlag:${studentId}:reviewed`, at: student.vulnerabilityReviewedAt, type: 'flag', title: 'Welfare follow-up flag reviewed', welfare: true })
  }
  return events
})

// ─── 8 Outcome ──────────────────────────────────────────────────────────────

/** Verified places only: a student's own unchecked claim is not a fact yet. */
const outcome = wholeRecord('outcome', async ({ db, studentId }) => {
  const places = await db.universityPlacement.findMany({
    where:  { studentId, status: 'CONFIRMED' },
    select: { id: true, placedProgrammeName: true, placedUniversityName: true, verifiedAt: true, createdAt: true },
  })
  return places.map((p) => ({
    id: `universityPlacements:${p.id}:confirmed`, at: p.verifiedAt ?? p.createdAt, chapter: 'outcome', type: 'university',
    title: 'University place confirmed',
    summary: [p.placedProgrammeName, p.placedUniversityName].filter(Boolean).join(', '),
  }))
})

/** Historical Continuity's sources (INT-1). Its support-need events are welfare reads too. */
const history: Source[] = historyTimelineSources.map((source) => async ({ viewer, ...context }) => {
  const events = await source({ ...context, viewer: { uid: viewer.uid, role: viewer.role } })
  return events.map((e) => ({ ...e, ...(e.chapter === 'care' ? { welfare: true } : {}) }))
})

const SOURCES: ReadonlyArray<Source> = [
  admission, journey, academics, attendance, accounts, library, care, outcome, ...history,
]

export async function timeline(
  studentId: string,
  query: TimelineQuery,
  viewer: StudentViewer,
): Promise<ApiTimelineResponse> {
  const found = await prisma.student.findUnique({ where: { id: studentId }, select: { id: true } })
  if (!found) throw Object.assign(new Error('Student not found.'), { status: 404 })

  const chapters = permittedChapters(viewer)
  const wanted = new Set<string>(query.chapters.length ? chapters.filter((c) => query.chapters.includes(c)) : chapters)
  const before = query.before ? new Date(query.before) : undefined
  const context: SourceContext = { db: prisma, studentId, viewer, limit: query.limit, ...(before ? { before } : {}) }

  const results = wanted.size === 0 ? [] : await Promise.all(
    SOURCES.map(async (source) => (await source(context)).filter((e) => wanted.has(e.chapter))),
  )
  const merged = results.flat().sort(newestFirst)

  // Events sharing the last moment stay together, so "older than the cursor" never skips one.
  let end = Math.min(query.limit, merged.length)
  while (end < merged.length && merged[end]!.at.getTime() === merged[end - 1]!.at.getTime()) end++
  const page = merged.slice(0, end)
  const more = merged.length > end || results.some((events) => events.length > query.limit)

  if (page.some((e) => e.welfare)) await recordWelfareView(studentId, viewer, 'timeline')

  return {
    events:     await present(page),
    nextCursor: more && page.length > 0 ? page[page.length - 1]!.at.toISOString() : null,
    chapters,
  }
}

async function present(page: Draft[]): Promise<ApiTimelineEvent[]> {
  const uids = [...new Set(page.flatMap((e) => (e.actorUid ? [e.actorUid] : [])))]
  const staff = uids.length
    ? await prisma.staffProfile.findMany({ where: { uid: { in: uids } }, select: { uid: true, role: true } })
    : []
  const roles = new Map(staff.map((s) => [s.uid, s.role]))

  return page.map(({ at, chapter, actorUid, actor, welfare: _welfare, ...event }) => {
    const role = actorUid ? roles.get(actorUid) : undefined
    return {
      ...event,
      at:      at.toISOString(),
      chapter: chapter as TimelineChapter,
      ...(actor ? { actor } : role ? { actor: { role } } : {}),
    }
  })
}
