'use client'

/**
 * apps/web/src/components/history/useRegisterHistory.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Historical Continuity HC-1.2.
 * [PURPOSE]: Everything Historical Continuity adds to the class register, so the register itself changes by a few
 *   lines (HC-SEAM:ui-att): the reason question for a past day, the "Edited" marker and each day's history.
 *
 *   While a reason is being asked for, nothing has been saved, so every mark of the refused saves is held here and
 *   sent again with the reason. Answers can come back late or in any order, so each day has its own question (the
 *   date picker may have moved on by then), for each student and day only the newest tap counts, and saving an
 *   answer releases only the marks it sent.
 */
import { useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@/lib/api-client'
import type { AttendanceMark, CorrectionReason, ReasonRequiredBody } from '@shared/schemas/history'
import { AttendanceCorrectionDialog } from './AttendanceCorrectionDialog'
import { AttendanceDayHistory } from './AttendanceDayHistory'
import { formatRegisterDay, MARK_LABEL } from './attendanceCorrectionText'
import { useClassCorrections } from './useAttendanceCorrections'

interface Entry { studentId: string; status: AttendanceMark }
type Save = (request: { classId: string; date: string; entries: Entry[] } & CorrectionReason) => Promise<unknown>

interface Waiting {
  date: string
  marks: Record<string, AttendanceMark>
  changes: Record<string, ReasonRequiredBody['changes'][number]>
}

/** The open questions once these students' marks for that day are saved. A day with none left is dropped. */
function release(open: Waiting[], date: string, studentIds: string[]): Waiting[] {
  return open.flatMap((question) => {
    if (question.date !== date) return [question]
    const marks = { ...question.marks }
    const changes = { ...question.changes }
    for (const id of studentIds) { delete marks[id]; delete changes[id] }
    return Object.keys(marks).length ? [{ date, marks, changes }] : []
  })
}

const refusal = (error: unknown) =>
  error instanceof ApiError && error.status === 422 && (error.details as ReasonRequiredBody | undefined)?.code === 'REASON_REQUIRED'
    ? (error.details as ReasonRequiredBody)
    : null

interface Options {
  classId: string
  /** "YYYY-MM-DD" being viewed. */
  date: string
  students: Array<{ id: string; firstName: string; lastName: string }>
  /** True once the register has marks: only then can there be history to read. */
  hasMarks: boolean
  save: Save
  /** The person kept the old marks of `date`: show the register as saved again. */
  onDiscard: (date: string) => void
}

export function useRegisterHistory({ classId, date, students, hasMarks, save, onDiscard }: Options) {
  const history = useClassCorrections(classId, date, hasMarks)
  const [openFor, setOpenFor] = useState<string | null>(null)
  // One question per day, oldest first; only the first is on screen.
  const [questions, setQuestions] = useState<Waiting[]>([])
  const [answered, setAnswered] = useState(0)
  const sent = useRef(0)
  const newestFor = useRef(new Map<string, number>())

  const nameOf = (studentId: string) => {
    const s = students.find((x) => x.id === studentId)
    return s ? `${s.firstName} ${s.lastName}` : 'A student'
  }
  const dayOf = (studentId: string) => history.data?.find((d) => d.studentId === studentId)
  const panelId = (studentId: string) => `attendance-history-${studentId}`

  /**
   * Saves marks for the day on screen, or for `day` when marks held from another day are sent again.
   * Resolves when saved or when a reason is now being asked for; rejects on any other failure.
   */
  async function record(entries: Entry[], day: string = date): Promise<void> {
    const order = ++sent.current
    const key = (studentId: string) => `${day}|${studentId}`
    for (const e of entries) newestFor.current.set(key(e.studentId), order)
    const stillNewest = () => entries.filter((e) => newestFor.current.get(key(e.studentId)) === order)
    try {
      await save({ classId, date: day, entries })
      // Saved without a question, so these no longer wait for one.
      const saved = stillNewest().map((e) => e.studentId)
      setQuestions((open) => release(open, day, saved))
    } catch (error) {
      const refused = refusal(error)
      if (!refused) throw error
      const held = stillNewest()
      if (held.length === 0) return
      setQuestions((open) => {
        const before = open.find((q) => q.date === day)
        const marks = { ...before?.marks }
        const changes = { ...before?.changes }
        for (const e of held) {
          marks[e.studentId] = e.status
          const change = refused.changes.find((c) => c.studentId === e.studentId)
          if (change) changes[e.studentId] = change
          else delete changes[e.studentId]
        }
        const question = { date: day, marks, changes }
        return before ? open.map((q) => (q === before ? question : q)) : [...open, question]
      })
    }
  }

  const question = questions[0]
  const dialog: ReactNode = question && (
    <AttendanceCorrectionDialog
      // A fresh dialog for each question, so an earlier answer's busy state and note do not carry over.
      key={`${question.date}:${answered}`}
      day={formatRegisterDay(question.date)}
      changes={Object.values(question.changes).map((c) => `${nameOf(c.studentId)}: ${MARK_LABEL[c.from]} → ${MARK_LABEL[c.to]}`)}
      onSave={async (reason) => {
        const entries = Object.entries(question.marks).map(([studentId, status]) => ({ studentId, status }))
        await save({ classId, date: question.date, entries, ...reason })
        setQuestions((open) => release(open, question.date, entries.map((e) => e.studentId)))
        setAnswered((n) => n + 1)
      }}
      onCancel={() => {
        setQuestions((open) => open.filter((q) => q.date !== question.date))
        onDiscard(question.date)
      }}
    />
  )

  function marker(studentId: string): ReactNode {
    if (!dayOf(studentId)) return null
    const open = openFor === studentId
    return (
      <button
        type="button"
        aria-label={`Edited: show changes for ${nameOf(studentId)}`}
        aria-expanded={open}
        aria-controls={open ? panelId(studentId) : undefined}
        onClick={() => setOpenFor(open ? null : studentId)}
        className="ml-2 inline-flex min-h-11 items-center align-middle text-xs font-semibold text-tone-teal underline underline-offset-2"
      >
        Edited
      </button>
    )
  }

  function panel(studentId: string): ReactNode {
    const day = dayOf(studentId)
    return day && openFor === studentId
      ? <AttendanceDayHistory id={panelId(studentId)} name={nameOf(studentId)} day={day} />
      : null
  }

  // Someone who may not read history is told nothing; a fault can be retried.
  const notice: ReactNode = history.isError && !(history.error instanceof ApiError && [401, 403].includes(history.error.status)) && (
    <p className="mt-3 text-xs text-muted" role="status">
      <span>Couldn’t load the change history.</span>{' '}
      <button type="button" onClick={() => history.refetch()} className="min-h-11 font-semibold text-tone-teal app-action">
        Retry history
      </button>
    </p>
  )

  return { record, dialog, marker, panel, notice }
}
