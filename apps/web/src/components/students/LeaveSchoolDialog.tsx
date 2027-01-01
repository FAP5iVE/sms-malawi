/**
 * apps/web/src/components/students/LeaveSchoolDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE (replaces the Archive dialog that lived in students/page.tsx)
 * [PLAN]: Student 360 SIS-4.2 (Part 5 §4.3; manifest rows 6A-3, 6A-4).
 * [PURPOSE]: The one way a student is recorded as having left, from the list ("Archive", one or many) and from the
 *   profile ("Leave school" / "Request exit"). Reason, date and note; what is still outstanding, read live; one
 *   confirmation when something is, except for a death. It informs and records; it does not block (D-08).
 *   A lower_rank request goes to the approvals page through the same endpoint.
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { ExitFields, type ExitFieldsValue } from '@/components/students/ExitFields'
import { ClearanceItems, clearanceWarningBox } from '@/components/students/ClearanceItems'
import { useArchiveStudent, useExitClearances } from '@/hooks/useStudents'
import { useAuthStore } from '@/store/authStore'
import { StudentExitSchema } from '@shared/schemas/student'

export interface LeavingStudent {
  id: string
  name: string
}

interface Failure extends LeavingStudent {
  message: string
}

export function LeaveSchoolDialog({ students, onClose }: { students: LeavingStudent[]; onClose: () => void }) {
  const request = useAuthStore((s) => s.role) === 'lower_rank'
  const archive = useArchiveStudent()
  // Those still to be recorded: after a partial failure only the refused students stay.
  const [leaving, setLeaving] = useState(students)
  const [exit, setExit] = useState<ExitFieldsValue>(() => ({
    exitReason: '',
    exitDate:   new Date().toISOString().slice(0, 10),
    exitNote:   '',
  }))
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [saving, setSaving] = useState(false)

  const clearances = useExitClearances(leaving.map((s) => s.id))
  const loading = clearances.some((q) => q.isLoading)
  const unread = clearances.some((q) => q.isError)
  const outstanding = leaving.flatMap((student, i) => {
    const snapshot = clearances[i]?.data
    return snapshot && !snapshot.clear ? [{ student, snapshot }] : []
  })
  const deceased = exit.exitReason === 'DECEASED'
  const needsAck = !deceased && outstanding.length > 0
  const many = students.length > 1

  async function submit() {
    const parsed = StudentExitSchema.safeParse(exit)
    if (!parsed.success) {
      setError(exit.exitReason ? (parsed.error.issues[0]?.message ?? 'Check the details.') : 'Choose the reason for leaving.')
      return
    }
    // A death is recorded even when the check could not be read.
    if (!deceased && unread) return setError('What is outstanding could not be checked. Try the check again first.')
    if (needsAck && !acknowledged) return setError('Confirm that you have seen the outstanding items.')
    setError(null)
    setSaving(true)
    const refused: Failure[] = []
    let done = 0
    let loginFailed = 0
    // One at a time: each exit is its own database transaction, and one refusal does not stop the rest.
    for (const student of leaving) {
      try {
        const result = await archive.mutateAsync({
          id: student.id, ...parsed.data, ...(needsAck ? { clearanceAck: true } : {}),
        })
        done += 1
        if ('loginSyncFailed' in result && result.loginSyncFailed) loginFailed += 1
      } catch (err) {
        refused.push({ ...student, message: err instanceof Error ? err.message : 'It could not be saved.' })
      }
    }
    setSaving(false)

    if (done > 0) {
      toast.success(
        request
          ? (done === 1 ? 'Exit request submitted for approval.' : `${done} exit requests submitted for approval.`)
          : (done === 1 ? 'Student archived.' : `${done} students archived.`),
      )
    }
    if (loginFailed > 0) {
      toast.warning(loginFailed === 1
        ? 'The login could not be switched off. Open the student to re-sync it.'
        : `${loginFailed} logins could not be switched off. Open each student to re-sync.`)
    }
    if (refused.length === 0) return onClose()

    // What is outstanding may be why it was refused: read it again and ask again.
    setLeaving(refused.map(({ id, name }) => ({ id, name })))
    setFailures(refused)
    setAcknowledged(false)
    clearances.forEach((q) => void q.refetch())
  }

  return (
    <Modal
      title={many ? `Leave school: ${students.length} students` : `Leave school: ${students[0]?.name ?? 'student'}`}
      description={
        request
          ? `Ask for ${many ? 'these students' : 'this student'} to be recorded as having left. Nothing changes until it is approved.`
          : `${many ? 'These students' : 'This student'} will be archived and lose access to their login. Records are kept, and ${many ? 'they' : 'the student'} can be reactivated.`
      }
      onClose={onClose}
      size="m"
      busy={saving}
      bodyClassName="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      footer={
        <>
          <button type="button" disabled={saving} onClick={onClose} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button
            type="submit"
            disabled={saving || (loading && !deceased)}
            className={request ? MODAL_BTN_PRIMARY : MODAL_BTN_DANGER}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {request ? 'Request approval' : 'Archive'}
          </button>
        </>
      }
    >
      {failures.length > 0 && (
        <div role="alert" className="text-sm text-tone-coral">
          <p>{request ? 'Not submitted:' : 'Not archived:'}</p>
          <ul className="list-disc pl-4">
            {failures.map((f) => <li key={f.id}>{f.name}: {f.message}</li>)}
          </ul>
        </div>
      )}

      <ExitFields value={exit} onChange={setExit} />

      {loading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking what is outstanding…
        </p>
      ) : unread ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-tone-coral">What is outstanding could not be checked.</p>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => clearances.forEach((q) => void q.refetch())}>
            Try again
          </button>
        </div>
      ) : outstanding.length === 0 ? (
        <p className="text-sm text-muted">{leaving.length > 1 ? 'No student has outstanding items.' : 'Nothing outstanding.'}</p>
      ) : (
        <div className={clearanceWarningBox}>
          <p className="mb-1 font-semibold">
            {leaving.length > 1
              ? `${outstanding.length} of ${leaving.length} students have outstanding items`
              : 'Still outstanding'}
          </p>
          {leaving.length > 1 ? (
            <ul className="space-y-2">
              {outstanding.map(({ student, snapshot }) => (
                <li key={student.id}>
                  <p className="font-medium">{student.name}</p>
                  <ClearanceItems record={snapshot} />
                </li>
              ))}
            </ul>
          ) : (
            outstanding[0] && <ClearanceItems record={outstanding[0].snapshot} links />
          )}
          {needsAck && (
            <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-3 pt-2">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-brand-teal"
              />
              <span>I have seen the outstanding items.</span>
            </label>
          )}
        </div>
      )}

      {error && <p className="text-sm text-tone-coral" role="alert">{error}</p>}
    </Modal>
  )
}
