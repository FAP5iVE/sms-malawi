'use client'

/**
 * apps/web/src/components/dashboards/StudentDashboard.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE (stat-card data-wiring, the StudentResultsView
 *   identity fix, and quick-action link targets only — the overall visual
 *   layout, including the fee-gate notice, is unaffected)
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency
 * [PURPOSE]:
 *   (1) All four stat cards were permanent '—' placeholders. Wired through
 *       useStudentMe() (W/hooks/useStudents.ts, same phase) — the
 *       student-role self-lookup over GET /students/me, which resolves the
 *       signed-in Firebase UID to the real Student row server-side: My
 *       Class ← className (+ form as trendLabel); Books Borrowed ←
 *       currentBorrowings; Fees Balance ← feeBalance via formatMWK;
 *       Upcoming Exams ← useExams(me.classId, year, term) filtered through
 *       the shared examsInNextSevenDays predicate. Year/term come from
 *       useCurrentAcademicPeriod() (SETTING_KEYS, same phase).
 *   (2) StudentResultsView previously received studentId={user.uid} — a
 *       Firebase UID passed where examService.getStudentResults() queries
 *       TermResult.studentId (the Prisma Student.id space), so a student's
 *       own dashboard could never find their results. It now receives the
 *       resolved Student.id from useStudentMe(), the same UID→Student.id
 *       resolution R7/R8 established server-side.
 *   (3) The fee-gate notice banner was always visible regardless of the
 *       student's actual balance; it now renders only when the real
 *       feeBalance (the R9-established balance figure /students/me
 *       returns) is outstanding, and states the actual amount.
 *   (4) Quick actions already pointed at real pages; My Results now
 *       deep-links to /exams?tab=results (the page reads ?tab= as of this
 *       phase). PlaceholderWidget import moved to its new shared home.
 *       The unused destructured `role` variable is gone with the
 *       useAuthStore dependency itself — identity now flows through
 *       useStudentMe().
 * [DEPENDS ON]: W/hooks/useStudents.ts (useStudentMe, same phase),
 *   W/hooks/useExams.ts, W/hooks/useSettings.ts (useCurrentAcademicPeriod,
 *   same phase), W/lib/examFilters.ts (same phase),
 *   W/components/shared/PlaceholderWidget.tsx (same phase),
 *   W/components/shared/StatCard.tsx (statValue, same phase),
 *   @shared/constants/malawi (formatMWK)
 */

import {
  Library,
  Clock,
  Bell,
  BarChart3,
  AlertCircle,
} from 'lucide-react'
import { QuickActions } from '@/components/shared/QuickActions'
import { ListCard } from '@/components/shared/ListCard'
import { TodaysTimetableList } from '@/components/shared/TodaysTimetableList'
import { Chart } from '@/components/shared/chart'
import type { ChartDataPoint } from '@/components/shared/chart'
import type { QuickAction } from '@/components/shared/QuickActions'
import { StudentResultsView } from '@/components/exams/StudentResultsView'
import { StudentIdentityLine } from '@/components/students/StudentIdentity'
import { formatCountedRange } from '@/lib/reportFormat'
import { useStudentMe } from '@/hooks/useStudents'
import { useStudentPerformanceTrend, useOwnAttendance } from '@/hooks/useAnalytics'
import { useMyOverview, useMyAttention } from '@/hooks/reporting/useStudentReporting'
import { DashboardAttention } from './DashboardReport'
import { PrimaryOverviewKpis, ReportLinks, SecondaryKpis, TrendCard } from './DashboardSections'
import type { ReportLink } from './DashboardSections'
import { useMyTimetableToday } from '@/hooks/useClasses'
import { useViewingPeriod } from '@/hooks/useViewingPeriod'
import { formatMWK } from '@shared/constants/malawi'

const QUICK_ACTIONS: QuickAction[] = [
  {
    label: 'My timetable',
    href: '/timetable',
    icon: Clock,
    color: 'bg-brand-teal/10',
    text: 'text-tone-teal',
  },
  { label: 'Library', href: '/library', icon: Library, color: 'bg-blue-50', text: 'text-blue-600' },
  {
    label: 'My results',
    // R15: results live in the My Results tab (page reads ?tab= as of this phase)
    href: '/exams?tab=results',
    icon: BarChart3,
    color: 'bg-purple-50',
    text: 'text-purple-600',
  },
  {
    label: 'Announcements',
    href: '/announcements',
    icon: Bell,
    color: 'bg-brand-amber/10',
    text: 'text-tone-amber',
  },
]

/** A student leads with results, attendance, fees and handed-in work; the rest sit in "More about my term". */
const PREFERRED = ['average', 'attendance', 'feeBalance', 'assignments']

const REPORT_LINKS: ReportLink[] = [
  { label: 'Progress', href: '/reports?tab=progress', description: 'Results by subject' },
  { label: 'Assignments', href: '/reports?tab=assignments', description: 'Handed in and due' },
  { label: 'Attendance', href: '/reports?tab=attendance', description: 'Days present, absent, late' },
  { label: 'Fees', href: '/reports?tab=fees', description: 'Invoices and balance' },
  { label: 'Library', href: '/reports?tab=library', description: 'Books out and fines' },
  { label: 'Placement', href: '/reports?tab=placement', description: 'Your university placement' },
]

export function StudentDashboard() {
  const { academicYear, term, isLoading: periodLoading } = useViewingPeriod()
  const { data: me, isLoading: meLoading, isError: meError, refetch: refetchMe } = useStudentMe()
  const period = { academicYear: academicYear ?? '', term: term ?? undefined }
  const overview = useMyOverview(period)
  const attention = useMyAttention(period)

  // Student performance trend (average % per term) — grade data sourced from
  // gradeService.ts via the R14 analytics endpoint. Unblocked by R7/R8's
  // grading reconciliation.
  const { data: perfTrend = [], isLoading: perfLoading, isError: perfError, refetch: refetchPerf } = useStudentPerformanceTrend(me?.id ?? '')
  const performanceData: ChartDataPoint[] = perfTrend.map((p) => ({
    x: `${p.academicYear} T${p.term}`,
    average: p.average,
  }))

  // Attendance breakdown (present / absent / late) for the current term —
  // unblocked by R6's Postgres Attendance model.
  const { data: attendance, isLoading: attendanceLoading, isError: attendanceError, refetch: refetchAttendance } = useOwnAttendance(
    me?.id ?? '',
    academicYear,
    term,
  )
  const attendanceData: ChartDataPoint[] = attendance
    ? [
        { x: 'Present', value: attendance.daysPresent },
        { x: 'Absent', value: attendance.daysAbsent },
        { x: 'Late', value: attendance.daysLate },
      ]
    : []
  const attendanceLoadingAll = periodLoading || meLoading || attendanceLoading
  const perfLoadingAll = meLoading || perfLoading

  const { data: timetableToday, isLoading: timetableLoading, isError: timetableError, refetch: refetchTimetable } = useMyTimetableToday()

  return (
    <div className="space-y-4 md:space-y-6">
      <StudentIdentityLine />
      <PrimaryOverviewKpis
        title="My term"
        summary="Check your results, attendance and assignments for the selected term."
        academicYear={academicYear}
        term={term}
        overview={overview}
        preferred={PREFERRED}
        reportsHref="/reports?tab=progress"
      />

      {/* Fee-gated exam results notice — R15: shown only when the student's
          real balance (R9's feeBalance from /students/me) is outstanding,
          instead of unconditionally for every student. */}
      {me !== undefined && (me.feeBalance ?? 0) > 0 && (
        <div className="bg-brand-amber/10 rounded-xl p-4 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-tone-amber shrink-0 mt-0.5" aria-hidden />
          <div>
            <p className="font-heading font-semibold text-sm text-brand-navy">
              Exam results are linked to your fee balance
            </p>
            <p className="text-xs text-muted mt-1">
              You have an outstanding balance of {formatMWK(me.feeBalance ?? 0)}. Your results will be
              visible once all outstanding fees for the term are cleared. Visit the Finances page
              to view your balance.
            </p>
          </div>
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-3 md:gap-4">
        <TrendCard
          title="My performance"
          sub="Average score per term"
          isLoading={perfLoadingAll}
          isError={perfError}
          onRetry={() => void refetchPerf()}
          height={220}
        >
          <Chart
            type="line"
            data={performanceData}
            series={[{ key: 'average', label: 'Average %' }]}
            height={220}
            emptyStateMessage="No results published yet."
            ariaLabel="My average exam score per term over time"
          />
        </TrendCard>
        <TrendCard
          title="My attendance"
          sub={[term ? `Term ${term} · ${academicYear}` : 'This term', formatCountedRange(attendance?.periodStart, attendance?.periodEnd)].filter(Boolean).join(' · ')}
          isLoading={attendanceLoadingAll}
          isError={attendanceError}
          onRetry={() => void refetchAttendance()}
          height={220}
        >
          <Chart
            type="donut"
            data={attendanceData}
            series={[{ key: 'value', label: 'Days' }]}
            height={220}
            emptyStateMessage="No attendance recorded for this term yet."
            ariaLabel={
              attendance
                ? `Attendance this term: ${attendance.daysPresent} days present, ${attendance.daysAbsent} absent, ${attendance.daysLate} late`
                : 'Attendance breakdown: no data available'
            }
          />
        </TrendCard>
      </div>
      <DashboardAttention query={attention} title="For you to look at" limit={5} />
      <ListCard
        title="Today's timetable"
        sub="Your schedule today"
        isLoading={timetableLoading}
        isEmpty={(timetableToday ?? []).length === 0}
        isError={timetableError}
        onRetry={() => void refetchTimetable()}
        emptyMessage="No classes on your timetable today."
      >
        <TodaysTimetableList slots={timetableToday ?? []} />
      </ListCard>
      <div className="app-tint rounded-xl p-5">
        <h3 className="font-heading font-semibold text-brand-navy mb-4">My exam results</h3>
        {/* R15: the real Student.id from /students/me — not the Firebase UID */}
        {me?.id
          ? <StudentResultsView studentId={me.id} />
          : (
            <p className="text-sm text-muted" role="status">
              {meLoading
                ? 'Loading your student record…'
                : meError
                  ? 'Your student record could not be loaded.'
                  : 'Your student record could not be found. Please contact the school office.'}
              {meError ? (
                <button type="button" onClick={() => void refetchMe()} className="ml-2 min-h-11 rounded-lg border border-base px-3 text-xs font-medium text-brand-navy hover:bg-page">
                  Retry
                </button>
              ) : null}
            </p>
          )}
      </div>
      <SecondaryKpis title="More about my term" overview={overview} preferred={PREFERRED} />
      <QuickActions actions={QUICK_ACTIONS} compact />
      <ReportLinks links={REPORT_LINKS} title="My reports" />
    </div>
  )
}
