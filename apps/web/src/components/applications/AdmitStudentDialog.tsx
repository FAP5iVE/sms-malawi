'use client'

/**
 * apps/web/src/components/applications/AdmitStudentDialog.tsx
 *
 * [PURPOSE]: Asks which stream of the applicant's form to admit them to. Lists every live class
 *   of the form they applied for, one row each, with how many students are already in it, and
 *   pre-selects the one with the fewest. A form with one class shows a single confirmed line; a
 *   form with no classes lets the school admit without one and place the student later.
 *   The server also checks that the class is live and in the right form.
 *   It also asks for the admission type (new intake / transferred in / returnee), which is no longer
 *   collected on the application form. Pre-selected from the form applied for.
 *
 *   Student 360 SIS-3: before admitting, it asks whether this person is already on file. A match means
 *   choosing to bring that record back or to make a new one (reason and typed confirmation); an NRB
 *   number held by a student who has not left stops the admission. The server enforces the same rules.
 */
import { useMemo, useState } from 'react'
import type { ApiApplication } from '@shared/types/api'
import { ADMISSION_TYPES, ADMISSION_TYPE_LABELS, type AdmissionTypeValue } from '@shared/constants/malawi'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useClasses } from '@/hooks/useClasses'
import { useEffectiveViewingPeriod } from '@/hooks/useViewingPeriod'
import { useApplicationDuplicateCheck } from '@/hooks/useApplications'
import { statusWord } from '@/lib/hills/statusWord'
import {
  DuplicateMatchCard,
  DuplicateReasonField,
  TypedConfirmationField,
  isNewRecordConfirmed,
} from '@/components/students/DuplicateMatchCard'
import { CREATE_NEW_CONFIRMATION, DUPLICATE_REASON_MIN, duplicateOptions } from '@shared/constants/admissions'
import type { DuplicateResolution } from '@shared/schemas/student'

interface Props {
  application: ApiApplication
  busy: boolean
  error: string | null
  onClose: () => void
  /** classId is undefined only when the form has no class at all; resolution only when a record matched. */
  onConfirm: (classId: string | undefined, admissionType: AdmissionTypeValue, resolution?: DuplicateResolution) => void
}

const CREATE = 'create'
const radioRowCls = 'flex items-center gap-3 min-h-[44px] cursor-pointer text-body'

export function AdmitStudentDialog({ application, busy, error, onClose, onConfirm }: Props) {
  const { academicYear: viewingYear } = useEffectiveViewingPeriod()
  // Classes are per year: offer the year applied for, which the server enforces.
  const academicYear = application.academicYear ?? viewingYear
  const { data: classes, isLoading } = useClasses(academicYear ?? undefined)
  const form = application.applyingForForm

  const options = useMemo(
    () => (classes ?? [])
      .filter((c) => c.form === form && c.status === 'ACTIVE' && (!academicYear || c.academicYear === academicYear))
      .map((c) => ({ id: c.id, name: c.name, students: c._count?.students ?? 0 })),
    [classes, form, academicYear],
  )
  const fewest = useMemo(
    () => options.reduce<(typeof options)[number] | null>((low, o) => (low === null || o.students < low.students ? o : low), null),
    [options],
  )
  const [picked, setPicked] = useState<string | null>(null)
  // Form 2+ applicants are usually moving in from another school; Form 1 is the normal intake.
  const [admissionType, setAdmissionType] = useState<AdmissionTypeValue>(
    application.admissionType ?? (form >= 2 ? 'TRANSFER_IN' : 'NEW_INTAKE'),
  )
  const chosen = picked ?? fewest?.id ?? null
  const needsChoice = options.length > 0
  const only = options.length === 1 ? options[0] : undefined
  const name = `${application.firstName} ${application.lastName}`

  const check = useApplicationDuplicateCheck(application.id)
  const matches = check.data?.duplicates ?? []
  const { blockedBy, canCreateNew, reactivatable } = duplicateOptions(matches)
  // The answer belongs to the records that were on screen: a change in them asks again.
  const shown = matches.map((m) => m.studentId).join()
  const [answer, setAnswer] = useState<{ shown: string; choice: string } | null>(null)
  const choice = answer?.shown === shown ? answer.choice : null
  const choose = (next: string) => setAnswer({ shown, choice: next })
  const [reason, setReason] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)

  const returning = reactivatable.find((m) => m.studentId === choice)
  const creating = choice === CREATE && canCreateNew

  let resolution: DuplicateResolution | undefined
  if (returning && reason.trim().length >= DUPLICATE_REASON_MIN && (!returning.hasOutstandingFees || acknowledged)) {
    resolution = {
      action: 'REACTIVATE',
      studentId: returning.studentId,
      reason: reason.trim(),
      ...(returning.hasOutstandingFees ? { acknowledgeOutstanding: true } : {}),
    }
  } else if (creating && isNewRecordConfirmed(reason, confirmation)) {
    resolution = {
      action: 'CREATE_NEW',
      reason: reason.trim(),
      confirmation: CREATE_NEW_CONFIRMATION,
      confirmedDuplicateIds: matches.map((m) => m.studentId),
    }
  }

  const sentType: AdmissionTypeValue = returning ? 'RETURNEE' : admissionType
  const answered = matches.length === 0 || resolution !== undefined
  const ready = !isLoading && !check.isLoading && !check.isError && answered && (!needsChoice || chosen !== null)

  return (
    <Modal
      title={`Admit ${name}`}
      description={`Applied for Form ${form}${academicYear ? ` · ${academicYear}` : ''}`}
      onClose={onClose}
      busy={busy}
      size="m"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready) return
        if (resolution) onConfirm(chosen ?? undefined, sentType, resolution)
        else onConfirm(chosen ?? undefined, sentType)
      }}
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={busy || !ready}>
            {busy ? 'Admitting…' : returning ? 'Reactivate and admit' : 'Admit student'}
          </button>
        </>
      }
    >
      {check.isLoading ? (
        <div className="mb-4">
          <p role="status" className="sr-only">Checking whether this person is already on file</p>
          <div className="skeleton h-16 rounded-xl" aria-hidden />
        </div>
      ) : check.isError ? (
        <div role="alert" className="mb-4 flex flex-col items-start gap-2 text-sm text-tone-coral">
          <p>Could not check whether this person is already on file.</p>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => void check.refetch()}>Try again</button>
        </div>
      ) : blockedBy ? (
        <div className="mb-4 space-y-2">
          <p role="alert" className="text-sm text-tone-coral">
            This NRB number already belongs to another student ({statusWord(blockedBy.status).toLowerCase()}), so
            this applicant cannot be admitted. Check the record below.
          </p>
          {matches.map((m) => <DuplicateMatchCard key={m.studentId} match={m} />)}
        </div>
      ) : matches.length > 0 ? (
        <fieldset className="mb-4 space-y-2" disabled={busy}>
          <legend className="text-sm text-body mb-2">
            {application.firstName} may already be on file. Choose what to do.
          </legend>
          {matches.map((m) => {
            const canReturn = reactivatable.some((r) => r.studentId === m.studentId)
            return (
              <DuplicateMatchCard key={m.studentId} match={m} selected={choice === m.studentId}>
                {canReturn && (
                  <label className={radioRowCls}>
                    <input
                      type="radio"
                      name="admit-duplicate"
                      checked={choice === m.studentId}
                      onChange={() => choose(m.studentId)}
                      className="accent-brand-navy"
                    />
                    <span className="font-heading font-semibold">Reactivate {m.registrationNo}</span>
                  </label>
                )}
                {m.nrbDiffers && (
                  <p className="text-muted">The NRB number on this record is different, so it cannot be reactivated here.</p>
                )}
              </DuplicateMatchCard>
            )
          })}
          {canCreateNew && (
            <label className={`app-tint rounded-xl px-4 py-3 ${radioRowCls} ${creating ? 'ring-2 ring-inset ring-brand-navy' : ''}`}>
              <input
                type="radio"
                name="admit-duplicate"
                checked={creating}
                onChange={() => choose(CREATE)}
                className="accent-brand-navy"
              />
              <span className="text-sm"><span className="font-heading font-semibold">Create a new record</span>: this is a different person</span>
            </label>
          )}
          {(returning || creating) && (
            <div className="space-y-3 pt-1">
              {returning && (
                <p className="text-sm text-body">
                  Their existing record is kept. Health, support, guardian and contact details on this application are
                  not copied, so check the record against it afterwards.
                </p>
              )}
              <DuplicateReasonField
                id="admit-reason"
                label={returning ? 'Reason for bringing them back' : 'Why is this a different person?'}
                value={reason}
                onChange={setReason}
                disabled={busy}
              />
              {returning?.hasOutstandingFees && (
                <label className={radioRowCls}>
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                    className="accent-brand-navy"
                  />
                  <span className="text-sm">I have seen the unpaid fees and want to admit them anyway</span>
                </label>
              )}
              {creating && (
                <TypedConfirmationField id="admit-confirm" value={confirmation} onChange={setConfirmation} disabled={busy} />
              )}
            </div>
          )}
        </fieldset>
      ) : null}
      {isLoading ? (
        <div className="skeleton h-24 rounded-xl" aria-hidden />
      ) : options.length === 0 ? (
        <p className="text-sm text-body">
          Form {form} has no classes{academicYear ? ` for ${academicYear}` : ''} yet. You can admit {application.firstName} now and
          place them in a class later from their student record.
        </p>
      ) : only ? (
        <p className="text-sm text-body">
          {application.firstName} will join <span className="font-heading font-semibold text-brand-navy">{only.name}</span>
          {' '}({only.students} {only.students === 1 ? 'student' : 'students'} now), the only Form {form} class.
        </p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-sm text-body mb-2">Choose the stream for Form {form}. The count is the students already in each.</legend>
          {options.map((o) => {
            const selected = chosen === o.id
            return (
              <label
                key={o.id}
                className={`app-tint rounded-xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer min-h-[44px] transition-colors hover:bg-surface ${selected ? 'ring-2 ring-inset ring-brand-navy' : ''}`}
              >
                <span className="flex items-center gap-3">
                  <input
                    type="radio"
                    name="admit-class"
                    value={o.id}
                    checked={selected}
                    onChange={() => setPicked(o.id)}
                    className="accent-brand-navy"
                  />
                  <span className="font-heading font-semibold text-brand-navy">{o.name}</span>
                  {fewest?.id === o.id && <span className="text-xs text-muted">Fewest students</span>}
                </span>
                <span className="text-sm text-muted tabular-nums">{o.students} {o.students === 1 ? 'student' : 'students'}</span>
              </label>
            )
          })}
        </fieldset>
      )}
      <div className="mt-4">
        <label htmlFor="admit-type" className="block text-sm text-body mb-1.5">Admission type</label>
        <select
          id="admit-type"
          value={sentType}
          onChange={(e) => setAdmissionType(e.target.value as AdmissionTypeValue)}
          className="w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body"
          disabled={busy || returning !== undefined}
        >
          {ADMISSION_TYPES.map((t) => (
            <option key={t} value={t}>{ADMISSION_TYPE_LABELS[t]}</option>
          ))}
        </select>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-tone-coral">{error}</p>}
    </Modal>
  )
}
