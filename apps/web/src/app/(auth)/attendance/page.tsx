/**
 * apps/web/src/app/(auth)/attendance/page.tsx
 *
 * [CHANGE TYPE]: NEW FILE (production fix, 2026-07-31)
 * [PURPOSE]: Full attendance audit finding — a student had no way to see
 *   their own attendance history anywhere in the app. The class detail
 *   page's Attendance tab was purely a teacher marking tool with no
 *   student-facing mode, and the one hook that already existed for this
 *   (useStudentAttendance) had zero UI callers. Built as its own top-level
 *   page rather than squeezed into the class detail tabs, matching the
 *   standard pattern for this kind of self-service view (a distinct "My
 *   Attendance" nav entry, not nested under a page a student can't manage).
 *
 *   Design follows the researched standard for a student-facing attendance
 *   view: a stats summary (present/absent/late/rate) for the selected term,
 *   plus a real month calendar with colour-coded days — not just a flat
 *   list — since a calendar makes patterns (a string of Mondays, a bad
 *   week) visible at a glance in a way a table doesn't.
 * [DEPENDS ON]: useStudentMe (student's own Student.id), useCurrentAcademicPeriod,
 *   useOwnAttendance (analytics.ts — resolveStudentId bug fixed same pass),
 *   useStudentAttendance (attendance.ts — already correctly self-scoped,
 *   simply never had a caller)
 */
'use client'

import { useMemo, useState } from 'react'
import { RoleGuard } from '@/components/shared/RoleGuard'
import { ModuleSurface } from '@/components/shared/ModuleSurface'
import { useStudentMe } from '@/hooks/useStudents'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import { useOwnAttendance } from '@/hooks/useAnalytics'
import { formatCountedRange } from '@/lib/reportFormat'
import { useStudentAttendance } from '@/hooks/useAttendance'
import {
  startOfMonth, endOfMonth, eachDayOfInterval, format,
  addMonths, subMonths, isToday, isFuture,
} from 'date-fns'
import { ChevronLeft, ChevronRight, CheckCircle2, XCircle, Clock3, CalendarDays } from 'lucide-react'

export default function AttendancePage() {
  return (
    <RoleGuard allowed={['student']}>
      <AttendanceContent />
    </RoleGuard>
  )
}

type Status = 'PRESENT' | 'ABSENT' | 'LATE'

const STATUS_STYLE: Record<Status, { dot: string; bg: string; text: string }> = {
  PRESENT: { dot: 'bg-emerald-500', bg: 'app-tint', text: 'text-status-success' },
  ABSENT:  { dot: 'bg-brand-coral', bg: 'app-tint', text: 'text-tone-coral' },
  LATE:    { dot: 'bg-brand-amber', bg: 'app-tint', text: 'text-tone-amber' },
}
// Each status also has its own icon, so the calendar never relies on colour alone (R2.4).
const STATUS_ICON = { PRESENT: CheckCircle2, ABSENT: XCircle, LATE: Clock3 }

function AttendanceContent() {
  const { data: me } = useStudentMe()
  // Year/term come only from the universal header filter. The page's own term
  // select was a second control writing through to the same value; it is now a
  // read-only label so the summary still says which period it describes.
  const { academicYear: defaultYear, term: activeTerm } = useEffectiveViewingPeriod()

  const { data: summary, isLoading: summaryLoading } = useOwnAttendance(
    me?.id ?? '', defaultYear ?? '', activeTerm,
  )
  const { data: records = [], isLoading: recordsLoading } = useStudentAttendance(me?.id ?? '')

  const [viewMonth, setViewMonth] = useState(new Date())
  const recordByDate = useMemo(() => {
    const map = new Map<string, Status>()
    for (const r of records) map.set(format(new Date(r.date), 'yyyy-MM-dd'), r.status)
    return map
  }, [records])

  const monthDays = useMemo(() => {
    const start = startOfMonth(viewMonth)
    const end = endOfMonth(viewMonth)
    // Pad to full weeks (Sun–Sat) so the grid stays rectangular.
    const startPad = start.getDay()
    const days = eachDayOfInterval({ start, end })
    return { leadingBlanks: startPad, days }
  }, [viewMonth])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-bold text-brand-navy dark:text-white flex items-center gap-2">
          <CalendarDays className="w-6 h-6 text-tone-teal" aria-hidden />
          My attendance
        </h1>
        <p className="text-sm text-muted mt-0.5">Your own attendance record. No other student&apos;s data is shown here.</p>
      </div>

      <ModuleSurface>
      {/* ── Term summary ─────────────────────────────────────────────── */}
      <div className="bg-surface rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <p className="font-heading font-semibold text-sm text-body">Term summary</p>
          <span className="text-xs text-muted" aria-label="Period shown">
            Term {activeTerm} · {defaultYear}
          </span>
        </div>
        {summary && (
          <p className="text-xs text-muted -mt-2 mb-4">{formatCountedRange(summary.periodStart, summary.periodEnd)}</p>
        )}
        {summaryLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => <div key={i} className="h-20 rounded-lg bg-page animate-pulse" />)}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-page">
              <p className="text-xs text-muted mb-1">Present</p>
              <p className="text-2xl font-heading font-bold text-status-success">{summary?.daysPresent ?? 0}</p>
            </div>
            <div className="p-3 rounded-lg bg-page">
              <p className="text-xs text-muted mb-1">Absent</p>
              <p className="text-2xl font-heading font-bold text-tone-coral">{summary?.daysAbsent ?? 0}</p>
            </div>
            <div className="p-3 rounded-lg bg-page">
              <p className="text-xs text-muted mb-1">Late</p>
              <p className="text-2xl font-heading font-bold text-tone-amber">{summary?.daysLate ?? 0}</p>
            </div>
            <div className="p-3 rounded-lg bg-page">
              <p className="text-xs text-muted mb-1">Attendance rate</p>
              <p className="text-2xl font-heading font-bold text-brand-navy dark:text-white">{summary?.attendanceRate ?? 0}%</p>
            </div>
          </div>
        )}
      </div>

      {/* ── Calendar ──────────────────────────────────────────────────── */}
      <div className="bg-surface rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <button
            type="button"
            onClick={() => setViewMonth((d) => subMonths(d, 1))}
            aria-label="Previous month"
            className="p-2 rounded-lg hover:bg-page text-muted hover:text-body min-h-11 min-w-11 flex items-center justify-center"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <p className="font-heading font-semibold text-body">{format(viewMonth, 'MMMM yyyy')}</p>
          <button
            type="button"
            onClick={() => setViewMonth((d) => addMonths(d, 1))}
            disabled={isFuture(startOfMonth(addMonths(viewMonth, 1)))}
            aria-label="Next month"
            className="p-2 rounded-lg hover:bg-page text-muted hover:text-body disabled:opacity-30 min-h-11 min-w-11 flex items-center justify-center"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {recordsLoading ? (
          <div className="h-64 rounded-lg bg-page animate-pulse" />
        ) : (
          <>
            <div className="grid grid-cols-7 gap-1.5 mb-1.5">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="text-center text-xs font-heading font-semibold text-muted py-1">{d}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {Array.from({ length: monthDays.leadingBlanks }).map((_, i) => <div key={`blank-${i}`} />)}
              {monthDays.days.map((day) => {
                const key = format(day, 'yyyy-MM-dd')
                const status = recordByDate.get(key)
                const style = status ? STATUS_STYLE[status] : null
                const StatusIcon = status ? STATUS_ICON[status] : null
                return (
                  <div
                    key={key}
                    className={`aspect-square rounded-lg flex flex-col items-center justify-center gap-0.5 text-xs
                      ${style ? style.bg : 'app-tint'}
                      ${isToday(day) ? 'ring-2 ring-brand-teal' : ''}`}
                  >
                    <span className={`font-medium ${style ? style.text : 'text-muted'}`}>{format(day, 'd')}</span>
                    {StatusIcon && <StatusIcon className={`w-3.5 h-3.5 ${style!.text}`} aria-hidden />}
                  </div>
                )
              })}
            </div>
          </>
        )}

        <div className="flex items-center gap-4 mt-4 pt-4 border-t border-base flex-wrap">
          <span className="flex items-center gap-1.5 text-xs text-muted"><CheckCircle2 className="w-3.5 h-3.5 text-status-success" /> Present</span>
          <span className="flex items-center gap-1.5 text-xs text-muted"><XCircle className="w-3.5 h-3.5 text-tone-coral" /> Absent</span>
          <span className="flex items-center gap-1.5 text-xs text-muted"><Clock3 className="w-3.5 h-3.5 text-tone-amber" /> Late</span>
          <span className="flex items-center gap-1.5 text-xs text-muted"><span className="w-3.5 h-3.5 rounded app-tint inline-block" aria-hidden /> No record</span>
        </div>
      </div>
      </ModuleSurface>
    </div>
  )
}