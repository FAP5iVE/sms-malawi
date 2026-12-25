/**
 * apps/web/src/components/students/StudentStatusActions.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-2.10 (Part 5 §4.2, §4.4; manifest row 6A-2).
 * [PURPOSE]: The profile's "Change status" menu and its dialogs. It offers only the changes the server allows
 *   (ALLOWED_STATUS_CHANGES, the same list the server enforces). Leaving school stays on the students list
 *   ("Archive"); a lower_rank user gets "Request exit" here, which goes to the approvals page.
 */
'use client'

import { useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/shared/Modal'
import { ExitFields, type ExitFieldsValue } from '@/components/students/ExitFields'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useChangeStudentStatus, type ChangeStudentStatusInput } from '@/hooks/useStudents'
import { useClasses } from '@/hooks/useClasses'
import { useEffectiveAcademicPeriod } from '@/hooks/useSettings'
import { usePermissions } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { ApiError } from '@/lib/api-client'
import { studentClassWithStream, type StudentClassSource } from '@/lib/hills/studentClass'
import { ALLOWED_STATUS_CHANGES, type LifecycleStatus } from '@shared/constants/studentLifecycle'
import { StudentExitSchema, STUDENT_STATUS_LABELS } from '@shared/schemas/student'
import { EXIT_REASON_LABELS } from '@shared/constants/malawi'
import type { ApiStudent } from '@shared/types/api'

type Action = 'graduate' | 'reactivate' | 'correct' | 'requestExit'

const FINAL_FORM = 4

const ACTION_LABELS: Record<Action, string> = {
  graduate:    'Graduate',
  reactivate:  'Reactivate',
  correct:     'Correct status',
  requestExit: 'Request exit',
}

const triggerCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-base px-3.5 text-sm font-medium text-body transition-colors hover:bg-page'
const labelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'
const controlCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body'

type StatusStudent = StudentClassSource &
  Pick<ApiStudent, 'id' | 'status' | 'classId' | 'firstName' | 'lastName' | 'exitReason' | 'exitDate'>

/** The changes this person may ask for. Exit is left out for administrators: it is the list's "Archive". */
function actionsFor(status: LifecycleStatus, role: string | null): Action[] {
  const allowed = ALLOWED_STATUS_CHANGES[status] ?? []
  if (role === 'lower_rank') return allowed.includes('ARCHIVED') ? ['requestExit'] : []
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

  const actions = can('student.edit') ? actionsFor(student.status as LifecycleStatus, role) : []
  const [first] = actions
  if (!first) return null

  return (
    <>
      {first === 'requestExit' ? (
        <button type="button" className={triggerCls} onClick={() => setAction('requestExit')}>
          {ACTION_LABELS.requestExit}
        </button>
      ) : (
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
      {action && <StatusDialog action={action} student={student} onClose={() => setAction(null)} />}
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
    case 'requestExit':
      return `Ask for ${name} to be recorded as having left the school. Nothing changes until it is approved.`
  }
}

function StatusDialog({ action, student, onClose }: { action: Action; student: StatusStudent; onClose: () => void }) {
  const change = useChangeStudentStatus(student.id)
  const [reason, setReason] = useState('')
  const [classId, setClassId] = useState('')
  const [exit, setExit] = useState<ExitFieldsValue>(() => ({
    exitReason: '',
    exitDate:   new Date().toISOString().slice(0, 10),
    exitNote:   '',
  }))
  const [error, setError] = useState<string | null>(null)

  const toActive = action === 'reactivate' || action === 'correct'
  const reasonNeeded =
    toActive || (action === 'graduate' && student.status === 'ACTIVE' && student.classForm !== FINAL_FORM)

  const { academicYear } = useEffectiveAcademicPeriod()
  const { data: allClasses } = useClasses(undefined, false, toActive)
  const classes = (allClasses ?? []).filter((c) => c.academicYear === academicYear && c.id !== student.classId)
  const currentClass = studentClassWithStream(student)
  const name = `${student.firstName} ${student.lastName}`

  function buildInput(): ChangeStudentStatusInput | null {
    if (action === 'requestExit') {
      const parsed = StudentExitSchema.safeParse(exit)
      if (!parsed.success) {
        setError(exit.exitReason ? (parsed.error.issues[0]?.message ?? 'Check the details.') : 'Choose the reason for leaving.')
        return null
      }
      return { status: 'ARCHIVED', ...parsed.data }
    }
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
            {action === 'requestExit' ? 'Request approval' : ACTION_LABELS[action]}
          </button>
        </>
      }
    >
      {action === 'reactivate' && student.exitReason && (
        <p className="text-sm text-muted">
          Left: {EXIT_REASON_LABELS[student.exitReason]}
          {student.exitDate
            ? `, ${new Date(student.exitDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`
            : ''}
          .
        </p>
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
      {action === 'requestExit' ? (
        <ExitFields value={exit} onChange={setExit} />
      ) : (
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
      )}
      {error && <p className="text-sm text-tone-coral" role="alert">{error}</p>}
    </Modal>
  )
}
