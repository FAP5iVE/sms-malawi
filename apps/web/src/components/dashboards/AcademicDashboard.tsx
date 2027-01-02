'use client'

/**
 * apps/web/src/components/dashboards/AcademicDashboard.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE (stat-card data-wiring and quick-action
 *   link targets only — the layout, including R8's real "Students Needing
 *   Attention" widget, is unaffected)
 * [R-PHASE]: R15 — UI/UX Polish: Shared Components, Dashboards,
 *   Confirmation Dialogs & Data-Display Consistency (earlier R8 TARGETED
 *   EDIT — the StudentRiskBadge widget — retained verbatim)
 * [PURPOSE]: The four stat cards were permanent '—' placeholders. Wired to
 *   endpoints the academic role really holds: Active Classes ←
 *   useClasses(year) (class.view); Total Students ←
 *   useStudents({status:'ACTIVE'}).total (student.view — academic is on
 *   the students page's own allow-list); Exams This Week ← useExams for
 *   the current year/term filtered to the next 7 days; Marks Pending ←
 *   the same exam list filtered to MARKS_PENDING/MARKS_DRAFT status. The
 *   first card is relabelled from "My Classes" to "Active Classes" — no
 *   endpoint scopes classes to the signed-in teacher (Class.teacherId is a
 *   StaffProfile id with no client-side mapping from the auth UID), and
 *   showing the real school-wide figure honestly beats faking a personal
 *   one. Year/term come from useCurrentAcademicPeriod() (SETTING_KEYS,
 *   same phase). Quick actions: Enter Marks deep-links to
 *   /exams?tab=exams (page reads ?tab= as of this phase); the rest already
 *   pointed at real pages. PlaceholderWidget import moved to its new
 *   shared home.
 * [DEPENDS ON]: W/hooks/useClasses.ts, W/hooks/useStudents.ts,
 *   W/hooks/useExams.ts, W/hooks/useSettings.ts (useCurrentAcademicPeriod,
 *   same phase), W/lib/examFilters.ts (same phase),
 *   W/components/shared/PlaceholderWidget.tsx (same phase),
 *   W/components/shared/StatCard.tsx (statValue, same phase),
 *   W/components/shared/StudentRiskBadge.tsx (R8)
 */

import {
  ClipboardCheck,
  PenLine,
  Clock,
  Bell,
} from 'lucide-react'
import { QuickActions } from '@/components/shared/QuickActions'
import { ListCard } from '@/components/shared/ListCard'
import { TodaysTimetableList } from '@/components/shared/TodaysTimetableList'
import { useHighRiskStudents } from '@/hooks/useStudents'
import { AtRiskCaseAction } from '@/components/cases/StudentCases'
import { useMyTimetableToday } from '@/hooks/useClasses'
import { useAcademicOverview, useAcademicAttention } from '@/hooks/reporting/useAcademicReporting'
import { DashboardAttention } from './DashboardReport'
import { PrimaryOverviewKpis, ReportLinks, SecondaryKpis } from './DashboardSections'
import type { ReportLink } from './DashboardSections'
import { useViewingPeriod } from '@/hooks/useViewingPeriod'
import { StudentRiskBadge } from '@/components/shared/StudentRiskBadge'
import Link from 'next/link'
import type { QuickAction } from '@/components/shared/QuickActions'

const QUICK_ACTIONS: QuickAction[] = [
  {
    label: 'Mark attendance',
    href: '/classes',
    icon: ClipboardCheck,
    color: 'bg-brand-teal/10',
    text: 'text-tone-teal',
  },
  {
    label: 'Enter marks',
    // R15: marks entry lives in the Exams tab (page reads ?tab= as of this phase)
    href: '/exams?tab=exams',
    icon: PenLine,
    color: 'bg-blue-50',
    text: 'text-blue-600',
  },
  {
    label: 'View timetable',
    href: '/timetable',
    icon: Clock,
    color: 'bg-brand-amber/10',
    text: 'text-tone-amber',
  },
  {
    label: 'Announcements',
    href: '/announcements',
    icon: Bell,
    color: 'bg-purple-50',
    text: 'text-purple-600',
  },
]

/** Lead with how the classes are doing; the rest sit in "More figures". */
const PREFERRED = ['average', 'passRate', 'attendance', 'marks']

const REPORT_LINKS: ReportLink[] = [
  { label: 'Teaching overview', href: '/reports?tab=teaching', description: 'Results and attendance for your classes' },
  { label: 'Students needing support', href: '/reports?tab=students', description: 'Low average, absence, decline' },
  { label: 'Assignments', href: '/reports?tab=assignments', description: 'Completion and overdue work' },
  { label: 'Marks', href: '/reports?tab=marks', description: 'Entered and missing marks' },
  { label: 'Exam readiness', href: '/reports?tab=readiness', description: 'Upcoming exams and preparation' },
]

export function AcademicDashboard() {
  const { academicYear, term } = useViewingPeriod()

  const period = { academicYear: academicYear ?? '', term: term ?? undefined }
  const overview = useAcademicOverview(period)
  const attention = useAcademicAttention(period)

  const { data: timetableToday, isLoading: timetableLoading, isError: timetableError, refetch: refetchTimetable } = useMyTimetableToday()
  const { data: riskData, isLoading: riskLoading, isError: riskError, refetch: refetchRisk } = useHighRiskStudents(6)
  const highRiskStudents = riskData?.students ?? []

  return (
    <div className="space-y-4 md:space-y-6">
      <PrimaryOverviewKpis
        title="Teaching"
        summary="See how your classes are doing and follow up on missing marks or students who may need help."
        academicYear={academicYear}
        term={term}
        overview={overview}
        preferred={PREFERRED}
        reportsHref="/reports?tab=teaching"
      />
      <div className="grid md:grid-cols-2 gap-3 md:gap-4">
        <ListCard
          title="Today's timetable"
          sub="Your classes today"
          isLoading={timetableLoading}
          isEmpty={(timetableToday ?? []).length === 0}
          isError={timetableError}
          onRetry={() => void refetchTimetable()}
          emptyMessage="No classes on your timetable today."
        >
          <TodaysTimetableList slots={timetableToday ?? []} />
        </ListCard>
        <ListCard
          title="Students needing attention"
          sub="High-risk active students"
          isLoading={riskLoading}
          isEmpty={highRiskStudents.length === 0}
          isError={riskError}
          onRetry={() => void refetchRisk()}
          emptyMessage="No high-risk students right now."
        >
          <ul className="space-y-2">
            {highRiskStudents.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/students/${s.id}`}
                  className="flex items-center justify-between gap-2 text-sm hover:bg-page rounded-lg px-2 py-1.5 -mx-2 transition-colors"
                >
                  <span className="text-body truncate">
                    {s.firstName} {s.lastName}
                    {s.className ? <span className="text-muted"> · {s.className}</span> : null}
                  </span>
                  <StudentRiskBadge riskLevel={s.riskLevel} variant="dot" hint={s.topFactor ?? undefined} />
                </Link>
                <AtRiskCaseAction
                  student={{
                    id:        s.id,
                    name:      `${s.firstName} ${s.lastName}`,
                    riskLines: s.topFactor ? [s.topFactor] : [],
                  }}
                  openCases={s.openCases ?? []}
                />
              </li>
            ))}
          </ul>
        </ListCard>
      </div>
      <DashboardAttention query={attention} title="Your intervention queue" limit={5} />
      <SecondaryKpis title="More figures and findings" overview={overview} preferred={PREFERRED} showInsights />
      <QuickActions actions={QUICK_ACTIONS} compact />
      <ReportLinks links={REPORT_LINKS} />
    </div>
  )
}
