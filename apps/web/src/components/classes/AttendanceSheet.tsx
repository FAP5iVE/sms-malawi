/**
 * apps/web/src/components/classes/AttendanceSheet.tsx
 *
 * [CHANGE TYPE]: MAJOR REWRITE (production fix, 2026-07-31 — full
 *   classes/attendance audit, tracked in ATTENDANCE_AUDIT.md)
 * [PURPOSE]: Was a single button per student that cycled PRESENT → ABSENT
 *   → LATE → PRESENT on repeated taps, no way to jump directly to a
 *   specific status, no date navigation (permanently locked to "today"),
 *   no bulk action, no read-only mode, and no responsive layout — the
 *   name/status pairing had genuine room to visually collide on narrow
 *   viewports since every other list in this app has an established
 *   mobile-card/desktop-row split and this one had neither.
 *
 *   Rebuilt against researched real-world attendance-marking UX patterns:
 *   a date-scoped roster with a segmented, always-visible Present/Absent/
 *   Late control per row (tap the one you want directly), a "Mark all
 *   present" bulk action, and a read-only mode for staff with oversight
 *   visibility but no marking rights for this specific class (the parent
 *   page — classes/[id]/page.tsx — now decides who gets which mode based
 *   on real Class.teacherId ownership, not just the broad role
 *   permission).
 *
 * [FIX 2026-10 — "Something went wrong loading this page"]
 *   ROOT CAUSE: `const { data: fetched = [] } = useClassAttendance(...)`
 *   creates a brand-new [] on EVERY render while `data` is undefined (the
 *   query is loading, retrying, or has failed — e.g. a 403 for a viewer who
 *   isn't allowed). The "adjust state during render" block below compares
 *   `fetched !== prevFetched` by reference, so it saw a "change" on every
 *   pass, called setState during render, re-rendered, saw another new [] ...
 *   until React threw "Too many re-renders", which the app shell's
 *   ErrorBoundary rendered as the full-page "Something went wrong" screen.
 *   Any non-teacher opening the Attendance tab hit it (their GET 403'd, so
 *   `data` stayed undefined for good). Fixed by using ONE module-level
 *   constant as the fallback, so the reference is stable.
 *
 *   The sheet now also renders failures INLINE instead of letting them
 *   escape: a 403 shows a clear "restricted" panel, anything else a retry
 *   button, and the page around it keeps working.
 * [HC-1.2] Changing a mark on a past day asks for a reason, and a changed mark is
 *   marked "Edited" with its history. Both live in components/history
 *   (useRegisterHistory); this file only calls them (HC-SEAM:ui-att).
 * [DEPENDS ON]: apps/web/src/hooks/useAttendance.ts,
 *   apps/web/src/components/history/useRegisterHistory.tsx
 */
'use client'

import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useClassAttendance, useMarkAttendance } from '@/hooks/useAttendance'
import { CheckCircle2, XCircle, Clock3, AlertTriangle, ChevronLeft, ChevronRight, CalendarDays, Users, Lock, RefreshCw } from 'lucide-react'
import { format, addDays, subDays, isToday as isTodayFn } from 'date-fns'
import type { ApiAttendanceRecord } from '@shared/types/api'
import { ApiError, queryKeys } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { useRegisterHistory } from '@/components/history/useRegisterHistory' // HC-SEAM:ui-att

// Stable fallback for "no data yet". MUST be a module-level constant, never an
// inline `= []` default: a fresh array each render defeats the reference
// comparison used below to re-seed local state (see file header).
const NO_RECORDS: ApiAttendanceRecord[] = []

interface Student {
  id: string
  firstName: string
  lastName: string
}

interface AttendanceSheetProps {
  classId: string
  students: Student[]
  /** Staff with oversight visibility (e.g. class.viewAnalytics) but not
   *  this specific class's assigned teacher see the roster and can
   *  navigate dates, but get status badges instead of marking controls,
   *  and no save/bulk actions at all. */
  readOnly?: boolean
  /** Display name of the class's assigned teacher — used to tell read-only
   *  viewers *who* can mark this register. null/undefined = none assigned. */
  classTeacherName?: string | null
}

type Status = 'PRESENT' | 'ABSENT' | 'LATE'
type AttendanceRecord = Record<string, Status>

/** The register as the server has it. */
function savedMarks(students: Student[], fetched: ApiAttendanceRecord[]): AttendanceRecord {
  const marks: AttendanceRecord = {}
  for (const student of students) {
    const existing = fetched.find((r) => r.studentId === student.id)
    if (existing) marks[student.id] = existing.status
  }
  return marks
}

const STATUS_CONFIG: Record<Status, { icon: typeof CheckCircle2; label: string; short: string }> = {
  PRESENT: { icon: CheckCircle2, label: 'Present', short: 'P' },
  ABSENT:  { icon: XCircle,      label: 'Absent',  short: 'A' },
  LATE:    { icon: Clock3,       label: 'Late',     short: 'L' },
}

// Active-state styling per status — filled and coloured when selected,
// a plain outline otherwise, so the currently-marked status is
// unambiguous at a glance without relying on colour alone (icon differs
// too, for colour-blind accessibility).
const ACTIVE_CLS: Record<Status, string> = {
  PRESENT: 'bg-emerald-500 border-emerald-500 text-white',
  ABSENT:  'bg-btn-danger border-btn-danger text-btn-danger-fg',
  LATE:    'bg-brand-amber border-brand-amber text-white',
}
const BADGE_CLS: Record<Status, string> = {
  PRESENT: 'text-status-success',
  ABSENT:  'text-status-danger',
  LATE:    'text-status-warning',
}

/** The student ids a refused register names. */
function offendersIn(err: ApiError): string[] {
  const named = (err.details as { offenders?: unknown } | undefined)?.offenders
  return Array.isArray(named) ? named.filter((id): id is string => typeof id === 'string') : []
}

export function AttendanceSheet({ classId, students, readOnly = false, classTeacherName }: AttendanceSheetProps) {
  // [FINDING-08] Component now owns its own date navigation instead of a
  // fixed prop nobody ever varied — starts on today, moves freely to any
  // past day, capped at today (can't mark attendance for a day that
  // hasn't happened yet).
  const [viewDate, setViewDate] = useState(new Date())
  const dateStr = format(viewDate, 'yyyy-MM-dd')
  const onToday = isTodayFn(viewDate)

  const { data, isLoading, isError, error, refetch, isFetching } = useClassAttendance(classId, dateStr)
  const fetched = data ?? NO_RECORDS
  // mutateAsync: every save must report its own outcome. Callbacks passed to
  // mutate() fire only for the latest call, which would lose refused marks.
  const { mutateAsync: markAttendance, isPending: saving } = useMarkAttendance()

  const [record, setRecord] = useState<AttendanceRecord>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  // SIS-1.5: marks the server refused because the class list had changed, kept
  // per date until they are saved again after the list has been reloaded.
  // SIS-2.9: `refused` holds the students the server named for each date.
  const [unsaved, setUnsaved] = useState<{
    byDate: Record<string, AttendanceRecord>
    refused: Record<string, string[]>
    reloaded: boolean
  } | null>(null)
  const [reloading, setReloading] = useState(false)
  const queryClient = useQueryClient()

  // Re-seed local state whenever the server data actually changes (date
  // change, initial load, or a save's invalidation refetch) — React's own
  // documented "adjust state during render" pattern rather than an effect,
  // consistent with how finances/page.tsx's own tab-sync fix does this
  // elsewhere in this codebase.
  const [prevFetched, setPrevFetched] = useState(fetched)
  const [prevStudents, setPrevStudents] = useState(students)
  const [prevDateStr, setPrevDateStr] = useState(dateStr)
  if (fetched !== prevFetched || students !== prevStudents || dateStr !== prevDateStr) {
    setPrevFetched(fetched)
    setPrevStudents(students)
    setPrevDateStr(dateStr)
    const seeded = savedMarks(students, fetched)
    for (const student of students) {
      const kept = unsaved?.byDate[dateStr]?.[student.id]
      if (kept) seeded[student.id] = kept
    }
    setRecord(seeded)
    setSaveError(null)
  }

  const shownDate = useRef(dateStr)
  useEffect(() => { shownDate.current = dateStr }, [dateStr])

  /** Takes saved marks out of the held set; the rest stay until they are saved too. */
  function release(date: string, marks: AttendanceRecord) {
    setUnsaved((held) => {
      const waiting = held?.byDate[date]
      if (!held || !waiting) return held
      const left = Object.fromEntries(Object.entries(waiting).filter(([id]) => !(id in marks)))
      const byDate = { ...held.byDate, [date]: left }
      if (Object.keys(left).length === 0) delete byDate[date]
      return Object.keys(byDate).length === 0 ? null : { ...held, byDate }
    })
  }

  /** Holds marks the server refused because the class list had changed. */
  function hold(date: string, marks: AttendanceRecord, named: string[]) {
    setUnsaved((held) => ({
      byDate: { ...held?.byDate, [date]: { ...held?.byDate[date], ...marks } },
      refused: { ...held?.refused, [date]: named },
      reloaded: false,
    }))
  }

  // The one path to the server, for a tap and for an answered reason question. A class-list
  // refusal is held here (SIS-1.5); anything else goes back to the caller.
  async function send(request: Parameters<typeof markAttendance>[0]) {
    const marks: AttendanceRecord = Object.fromEntries(request.entries.map((e) => [e.studentId, e.status]))
    try {
      await markAttendance(request)
    } catch (err: unknown) {
      if (!(err instanceof ApiError && err.status === 409)) throw err
      hold(request.date, marks, offendersIn(err))
      return
    }
    release(request.date, marks)
  }

  const history = useRegisterHistory({ // HC-SEAM:ui-att
    classId, date: dateStr, students, hasMarks: fetched.length > 0, save: send,
    // Keeping the old marks also gives up any held marks of that day.
    onDiscard: (date) => { release(date, unsaved?.byDate[date] ?? {}); setRecord(savedMarks(students, fetched)); void refetch() },
  })

  /** Saves some marks for a date; `previous` is what the screen showed before them. */
  function save(marks: AttendanceRecord, previous: AttendanceRecord, date: string = dateStr) {
    const entries = Object.entries(marks).map(([studentId, status]) => ({ studentId, status }))
    // history.record() resolves when saved, or when it has to ask for a reason first.
    history.record(entries, date).catch(() => {
      setSaveError('Failed to save attendance. Please try again.')
      if (shownDate.current !== date) return
      // Put back only what this save changed; other saves stand on their own.
      setRecord((current) => {
        const next = { ...current }
        for (const id of Object.keys(marks)) {
          const before = previous[id]
          if (before) next[id] = before
          else delete next[id]
        }
        return next
      })
    })
  }

  async function reloadClassList() {
    setReloading(true)
    try {
      await queryClient.invalidateQueries({ queryKey: queryKeys.classes.detail(classId) })
      setUnsaved((held) => (held ? { ...held, reloaded: true } : held))
    } finally {
      setReloading(false)
    }
  }

  /** The date whose held marks the message is about: the one on screen first. */
  const heldDate = unsaved?.byDate[dateStr] ? dateStr : Object.keys(unsaved?.byDate ?? {})[0]
  /** Its held marks for students who are still in the class. */
  const unsavedStillHere: AttendanceRecord = {}
  /** Listed today, but the server says they were not in the class on that date. */
  const notThen: Student[] = []
  for (const student of students) {
    const status = heldDate ? unsaved?.byDate[heldDate]?.[student.id] : undefined
    if (!status) continue
    if (heldDate && unsaved?.refused[heldDate]?.includes(student.id)) notThen.push(student)
    else unsavedStillHere[student.id] = status
  }
  const unsavedCount = Object.keys(unsavedStillHere).length
  const notThenNote = notThen.length === 0 || !heldDate ? '' :
    `${notThen.map((s) => `${s.firstName} ${s.lastName}`).join(', ')} ${notThen.length === 1 ? 'was' : 'were'} not in this class on ${format(new Date(`${heldDate}T00:00:00`), 'd MMMM')}, so no mark is saved for them.`

  /** Gives up on the held marks of one date and takes them off the screen. */
  function dismiss(date: string) {
    const marks = unsaved?.byDate[date] ?? {}
    release(date, marks)
    if (date !== dateStr) return
    setRecord((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !(id in marks))))
  }
  const heldDay = heldDate && heldDate !== dateStr ? ` for ${format(new Date(`${heldDate}T00:00:00`), 'd MMMM')}` : ''

  function setStatus(studentId: string, status: Status) {
    if (readOnly) return
    setSaveError(null)
    setRecord({ ...record, [studentId]: status })
    save({ [studentId]: status }, record)
  }

  // [FINDING-09] Bulk mark-all-present — a real, expected feature for a
  // homeroom roster where most students are present most days; marking 40
  // students one at a time for the common case is avoidable friction.
  function markAllPresent() {
    if (readOnly || students.length === 0) return
    setSaveError(null)
    const marks: AttendanceRecord = {}
    for (const s of students) marks[s.id] = 'PRESENT'
    setRecord({ ...record, ...marks })
    save(marks, record)
  }

  const markedCount = Object.keys(record).length
  const presentCount = Object.values(record).filter((v) => v === 'PRESENT').length
  const absentCount = Object.values(record).filter((v) => v === 'ABSENT').length
  const lateCount = Object.values(record).filter((v) => v === 'LATE').length

  return (
    <div className="overflow-hidden">
      {/* ── Date navigation ──────────────────────────────────────────── */}
      <div className="flex items-center justify-between py-3 border-b border-base gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewDate((d) => subDays(d, 1))}
            aria-label="Previous day"
            className="p-2 rounded-lg hover:bg-page text-muted hover:text-body min-h-11 min-w-11 flex items-center justify-center"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <label className="relative flex items-center">
            <CalendarDays className="w-3.5 h-3.5 text-muted absolute left-2.5 pointer-events-none" aria-hidden />
            <span className="sr-only">Select date</span>
            <input
              type="date"
              value={dateStr}
              max={format(new Date(), 'yyyy-MM-dd')}
              onChange={(e) => e.target.value && setViewDate(new Date(`${e.target.value}T00:00:00`))}
              className="pl-8 pr-2 py-1.5 text-sm border border-base rounded-lg bg-page text-body min-h-11"
            />
          </label>
          <button
            type="button"
            onClick={() => setViewDate((d) => addDays(d, 1))}
            disabled={onToday}
            aria-label="Next day"
            className="p-2 rounded-lg hover:bg-page text-muted hover:text-body disabled:opacity-30 min-h-11 min-w-11 flex items-center justify-center"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {!onToday && (
            <button
              type="button"
              onClick={() => setViewDate(new Date())}
              className="text-xs font-semibold text-tone-teal app-action ml-1"
            >
              Today
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs text-muted">
          <span className="flex items-center gap-1"><Users className="w-3 h-3" /> {markedCount}/{students.length} marked</span>
          <span className="hidden sm:inline">·</span>
          <span className="hidden sm:flex items-center gap-2.5">
            <span className="text-status-success font-medium">{presentCount}P</span>
            <span className="text-tone-coral font-medium">{absentCount}A</span>
            <span className="text-tone-amber font-medium">{lateCount}L</span>
          </span>
          {saving && <span>· saving…</span>}
        </div>
      </div>

      {readOnly && (
        <div className="mt-3 px-4 py-2 rounded-xl bg-brand-teal/8 flex items-start gap-2">
          <Lock className="w-3.5 h-3.5 text-tone-teal shrink-0 mt-0.5" aria-hidden />
          <p className="text-xs text-tone-teal">
            View only: {classTeacherName
              ? <>only the assigned class teacher, <span className="font-semibold">{classTeacherName}</span>, can mark attendance for this class.</>
              : 'only the assigned class teacher can mark attendance, and this class has no teacher assigned yet.'}
          </p>
        </div>
      )}

      {saveError && (
        <div className="mt-3 px-4 py-2 rounded-xl bg-brand-coral/10 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-tone-coral shrink-0" aria-hidden />
          <p className="text-xs text-tone-coral">{saveError}</p>
        </div>
      )}

      {unsaved && (
        <div className="mt-3 px-4 py-2 rounded-xl bg-brand-amber/10 flex items-center justify-between gap-3 flex-wrap" role="alert">
          <p className="text-xs text-body flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-tone-amber shrink-0" aria-hidden />
            {!unsaved.reloaded
              ? 'The class list changed. Reload to continue.'
              : unsavedCount > 0
                ? `${unsavedCount} ${unsavedCount === 1 ? 'mark' : 'marks'}${heldDay} ${unsavedCount === 1 ? 'is' : 'are'} not saved yet.`
                : notThenNote || 'The students you marked are no longer in this class.'}
          </p>
          {unsaved.reloaded && unsavedCount > 0 && notThenNote && <p className="text-xs text-body basis-full">{notThenNote}</p>}
          {!unsaved.reloaded ? (
            <Button variant="outline" size="sm" className="min-h-11" loading={reloading} onClick={() => void reloadClassList()}>
              Reload class list
            </Button>
          ) : unsavedCount > 0 ? (
            <Button variant="outline" size="sm" className="min-h-11" loading={saving} onClick={() => save(unsavedStillHere, record, heldDate)}>
              Save marks
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="min-h-11" onClick={() => heldDate && dismiss(heldDate)}>
              Dismiss message
            </Button>
          )}
        </div>
      )}
      {history.notice}
      {history.dialog}

      {/* ── Bulk action ──────────────────────────────────────────────── */}
      {!readOnly && students.length > 0 && (
        <div className="py-2.5 border-b border-base">
          <button
            type="button"
            onClick={markAllPresent}
            disabled={saving}
            className="text-xs font-semibold text-status-success app-action disabled:opacity-50 min-h-11"
          >
            Mark all present
          </button>
        </div>
      )}

      {/* ── Roster ───────────────────────────────────────────────────── */}
      {isError ? (
        <AttendanceLoadError error={error} onRetry={() => refetch()} retrying={isFetching} />
      ) : isLoading ? (
        <div className="py-5 space-y-2">
          {students.map((s) => <div key={s.id} className="h-12 rounded-lg bg-page animate-pulse" />)}
        </div>
      ) : students.length === 0 ? (
        <p className="py-10 text-center text-muted text-sm">No students assigned to this class yet.</p>
      ) : (
        <div className="divide-y divide-base">
          {students.map((student) => {
            const status = record[student.id]
            return (
              <div key={student.id}>
                <div
                  className="flex items-center justify-between gap-3 px-2 -mx-2 py-3 rounded-lg hover:bg-page transition-colors flex-wrap sm:flex-nowrap"
                >
                  <p className="text-sm font-medium text-body min-w-0 flex-1">
                    {student.firstName} {student.lastName}
                    {history.marker(student.id)}
                  </p>

                  {readOnly ? (
                    status ? (
                      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 ${BADGE_CLS[status]}`}>
                        {STATUS_CONFIG[status].label}
                      </span>
                    ) : (
                      <span className="text-xs text-muted shrink-0">Not marked</span>
                    )
                  ) : (
                    // [FINDING-07] Segmented, always-visible controls — each
                    // status is its own button, tap the one you want
                    // directly. Replaces the old single cycling button that
                    // required repeated taps to reach a specific status.
                    <div className="flex items-center gap-1.5 shrink-0" role="group" aria-label={`Attendance for ${student.firstName} ${student.lastName}`}>
                      {(Object.keys(STATUS_CONFIG) as Status[]).map((s) => {
                        const { icon: Icon, label, short } = STATUS_CONFIG[s]
                        const active = status === s
                        return (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setStatus(student.id, s)}
                            aria-pressed={active}
                            aria-label={`Mark ${student.firstName} ${student.lastName} as ${label}`}
                            className={`min-h-11 min-w-11 px-2.5 rounded-lg border flex items-center justify-center gap-1 text-xs font-semibold transition-colors
                              ${active ? ACTIVE_CLS[s] : 'bg-page border-base text-muted hover:border-brand-teal/40 hover:text-body'}`}
                          >
                            <Icon className="w-3.5 h-3.5" aria-hidden />
                            <span className="hidden sm:inline">{label}</span>
                            <span className="sm:hidden">{short}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
                {history.panel(student.id)}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────
//  Inline load-failure panel — keeps a failed fetch contained to the
//  Attendance tab instead of letting it bubble up to the app-wide
//  ErrorBoundary. A 403 is an expected outcome for some viewers and gets a
//  plain "restricted" message (retrying would never help); anything else is
//  presented as a recoverable error with a retry.
// ─────────────────────────────────────────────────────────

function AttendanceLoadError({
  error,
  onRetry,
  retrying,
}: {
  error: unknown
  onRetry: () => void
  retrying: boolean
}) {
  const forbidden = error instanceof ApiError && error.status === 403
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" role="alert">
      <div className={`w-11 h-11 rounded-2xl flex items-center justify-center ${forbidden ? 'bg-brand-amber/10' : 'bg-brand-coral/10'}`}>
        {forbidden
          ? <Lock className="w-5 h-5 text-tone-amber" aria-hidden />
          : <AlertTriangle className="w-5 h-5 text-tone-coral" aria-hidden />}
      </div>
      <div className="space-y-1">
        <p className="font-heading font-semibold text-sm text-body">
          {forbidden ? 'Attendance is restricted' : 'Couldn\u2019t load attendance'}
        </p>
        <p className="text-xs text-muted max-w-xs">
          {forbidden
            ? 'Your account does not have permission to view this class\u2019s attendance register.'
            : 'Something went wrong while fetching the register. Please try again.'}
        </p>
      </div>
      {!forbidden && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="inline-flex items-center gap-2 min-h-11 px-4 rounded-xl border border-base text-sm font-semibold text-body hover:bg-page disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} aria-hidden />
          Try again
        </button>
      )}
    </div>
  )
}
