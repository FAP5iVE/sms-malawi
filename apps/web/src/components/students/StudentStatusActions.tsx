/**
 * apps/web/src/components/students/StudentStatusActions.tsx
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [PLAN]: Student 360 SIS-2.10, SIS-4.2 (Part 5 §4.2–§4.4; manifest rows 6A-2, 6A-3).
 * [PURPOSE]: The profile's "Change status" menu and "Leave school" button. It offers only the changes the server
 *   allows (ALLOWED_STATUS_CHANGES, the same list the server enforces). Leaving opens the same LeaveSchoolDialog as
 *   the students list; a lower_rank user's button reads "Request exit" and goes to the approvals page.
 */
'use client'

import { useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/shared/Modal'
import { ClearanceItems, exitDay } from '@/components/students/ClearanceItems'
import { LeaveSchoolDialog } from '@/components/students/LeaveSchoolDialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useChangeStudentStatus, useExitClearances, type ChangeStudentStatusInput } from '@/hooks/useStudents'
import { useClasses } from '@/hooks/useClasses'
import { useEffectiveAcademicPeriod } from '@/hooks/useSettings'
import { usePermissions } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { ApiError } from '@/lib/api-client'
import { studentClassWithStream, type StudentClassSource } from '@/lib/hills/studentClass'
import { ALLOWED_STATUS_CHANGES, type LifecycleStatus } from '@shared/constants/studentLifecycle'
import { STUDENT_STATUS_LABELS } from '@shared/schemas/student'
import { EXIT_REASON_LABELS } from '@shared/constants/malawi'
import type { ApiStudent } from '@shared/types/api'

type Action = 'graduate' | 'reactivate' | 'correct'

const FINAL_FORM = 4

const ACTION_LABELS: Record<Action, string> = {
  graduate:   'Graduate',
  reactivate: 'Reactivate',
  correct:    'Correct status',
}

const triggerCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-base px-3.5 text-sm font-medium text-body transition-colors hover:bg-page'
const labelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'
const controlCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body'

type StatusStudent = StudentClassSource &
  Pick<ApiStudent, 'id' | 'status' | 'classId' | 'firstName' | 'lastName' | 'exitReason' | 'exitDate'>

/** The status changes this person may make. Leaving school is its own button. */
function actionsFor(status: LifecycleStatus, role: string | null): Action[] {
  const allowed = ALLOWED_STATUS_CHANGES[status] ?? []
  if (role !== 'admin' && role !== 'high_rank') return []
  const actions: Action[] = []
  if (allowed.includes('GRADUATED')) actions.push('graduate')
  if (allowed.includes('ACTIVE')) actions.push(status === 'ARCHIVED' ? 'reactivate' : 'correct')
  return actions
}

export function StudentStatusActions({ student }: { student: StatusStudent }) {
  const { can } = usePermissions()
  const role = useAuthStore((s) => s.role)
  const [action, setAction] = useState<Action | null>(null)
  const [leaving, setLeaving] = useState(false)

  const status = student.status as LifecycleStatus
  const actions = can('student.edit') ? actionsFor(status, role) : []
  const mayExit =
    can('student.softDelete') &&
    (role === 'admin' || role === 'high_rank' || role === 'lower_rank') &&
    (ALLOWED_STATUS_CHANGES[status] ?? []).includes('ARCHIVED')
  if (actions.length === 0 && !mayExit && !leaving) return null

  return (
    <>
      {actions.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={triggerCls}>
              Change status <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {actions.map((a) => (
              <DropdownMenuItem key={a} className="min-h-11" onSelect={() => setAction(a)}>
                {ACTION_LABELS[a]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {mayExit && (
        <button type="button" className={triggerCls} onClick={() => setLeaving(true)}>
          {role === 'lower_rank' ? 'Request exit' : 'Leave school'}
        </button>
      )}
      {action && <StatusDialog action={action} student={student} onClose={() => setAction(null)} />}
      {leaving && (
        <LeaveSchoolDialog
          students={[{ id: student.id, name: `${student.firstName} ${student.lastName}` }]}
          onClose={() => setLeaving(false)}
        />
      )}
    </>
  )
}

function description(action: Action, name: string, status: string): string {
  switch (action) {
    case 'graduate':
      return `${name} will be marked as graduated and will leave the class.`
    case 'reactivate':
      return `${name} will become active again.`
    case 'correct':
      return status === 'GRADUATED'
        ? `${name} will become active again and the graduation is taken off the year history.`
        : `${name} will become active again.`
  }
}

function StatusDialog({ action, student, onClose }: { action: Action; student: StatusStudent; onClose: () => void }) {
  const change = useChangeStudentStatus(student.id)
  const [reason, setReason] = useState('')
  const [classId, setClassId] = useState('')
  const [error, setError] = useState<string | null>(null)

  // Coming back after leaving: show what was left open, so it is not forgotten.
  const { can } = usePermissions()
  const [clearance] = useExitClearances(action === 'reactivate' && can('student.softDelete') ? [student.id] : [])
  const stillOpen = clearance?.data && !clearance.data.clear ? clearance.data : null

  const toActive = action === 'reactivate' || action === 'correct'
  const reasonNeeded =
    toActive || (action === 'graduate' && student.status === 'ACTIVE' && student.classForm !== FINAL_FORM)

  const { academicYear } = useEffectiveAcademicPeriod()
  const { data: allClasses } = useClasses(undefined, false, toActive)
  const classes = (allClasses ?? []).filter((c) => c.academicYear === academicYear && c.id !== student.classId)
  const currentClass = studentClassWithStream(student)
  const name = `${student.firstName} ${student.lastName}`

  function buildInput(): ChangeStudentStatusInput | null {
    const text = reason.trim()
    if (reasonNeeded && !text) {
      setError(
        action === 'graduate'
          ? `Give a reason: this student is not in Form ${FINAL_FORM}.`
          : 'Give a reason for this change.',
      )
      return null
    }
    return {
      status: action === 'graduate' ? 'GRADUATED' : 'ACTIVE',
      ...(text ? { reason: text } : {}),
      ...(toActive && classId ? { classId } : {}),
    }
  }

  async function submit() {
    const input = buildInput()
    if (!input) return
    setError(null)
    try {
      const result = await change.mutateAsync(input)
      toast.success('pendingActionId' in result ? result.message : 'Status changed.')
      onClose()
    } catch (err) {
      // A refused change (409) says why; when it does not already name the allowed states, name them here.
      const message = err instanceof Error ? err.message : 'The status could not be changed.'
      const allowed = err instanceof ApiError ? (err.details as { allowed?: LifecycleStatus[] } | undefined)?.allowed : undefined
      setError(
        allowed && !message.includes('Allowed:')
          ? `${message} Allowed now: ${allowed.map((s) => STUDENT_STATUS_LABELS[s]).join(', ')}.`
          : message,
      )
    }
  }

  return (
    <Modal
      title={`${ACTION_LABELS[action]}: ${name}`}
      description={description(action, name, student.status)}
      onClose={onClose}
      size="m"
      busy={change.isPending}
      bodyClassName="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      footer={
        <>
          <button
            type="button"
            disabled={change.isPending}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-base text-sm font-semibold"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={change.isPending}
            className="min-h-[44px] px-4 rounded-xl bg-brand-deep text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-1.5"
          >
            {change.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {ACTION_LABELS[action]}
          </button>
        </>
      }
    >
      {action === 'reactivate' && student.exitReason && (
        <p className="text-sm text-muted">
          Left: {EXIT_REASON_LABELS[student.exitReason]}
          {student.exitDate ? `, ${exitDay(student.exitDate)}` : ''}.
        </p>
      )}
      {stillOpen && (
        <div className="rounded-xl border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-body">
          <p className="mb-1 font-semibold">Still outstanding</p>
          <ClearanceItems record={stillOpen} />
        </div>
      )}
      {toActive && (
        <div>
          <label className={labelCls} htmlFor="status-class">Class</label>
          <select id="status-class" value={classId} onChange={(e) => setClassId(e.target.value)} className={controlCls}>
            <option value="">{currentClass ? `Keep ${currentClass}` : 'No class'}</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className={labelCls} htmlFor="status-reason">{reasonNeeded ? 'Reason' : 'Reason (optional)'}</label>
        <textarea
          id="status-reason"
          rows={2}
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="w-full border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body"
        />
      </div>
      {error && <p className="text-sm text-tone-coral" role="alert">{error}</p>}
    </Modal>
  )
}
