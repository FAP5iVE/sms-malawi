/**
 * apps/web/src/components/cases/OpenCaseDialog.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3 (Part 5 §4.8).
 * [PURPOSE]: Open a case: what it is about, a short title, who follows it up and by when. The current risk flags are
 *   shown to read only; the server takes its own snapshot when the case is opened.
 */
'use client'

import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { caseFieldCls, caseLabelCls } from '@/components/cases/caseView'
import { useCaseOwners, useOpenCase } from '@/hooks/useCases'
import { usePermissions } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { ApiError } from '@/lib/api-client'
import { OpenCaseSchema } from '@shared/schemas/studentCase'
import { CASE_DOMAINS, CASE_DOMAIN_LABELS, CASE_TITLE_MAX, type CaseDomain } from '@shared/constants/studentCases'
import { todayInSchool } from '@shared/utils/assignment'

export interface OpenCaseStudent {
  id: string
  name: string
  /** Lines of the current risk flags, shown to read. */
  riskLines?: string[]
}

export function OpenCaseDialog({
  student,
  onClose,
  onOpened,
}: {
  student: OpenCaseStudent
  onClose: () => void
  /** The new case, or the one that was already open. */
  onOpened: (caseId: string) => void
}) {
  const { can } = usePermissions()
  const uid = useAuthStore((s) => s.user?.uid ?? '')
  const mayWelfare = can('student.viewWelfare') && can('student.editWelfare')
  const owners = useCaseOwners(true)
  const open = useOpenCase(student.id)

  const [domain, setDomain] = useState<CaseDomain | ''>('')
  const [title, setTitle] = useState('')
  const [ownerUid, setOwnerUid] = useState(uid)
  const [dueDate, setDueDate] = useState('')
  const [error, setError] = useState<string | null>(null)

  const choices = (owners.data?.owners ?? []).filter((o) => domain !== 'WELFARE' || o.welfare)

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const parsed = OpenCaseSchema.safeParse({
      domain,
      title,
      ownerUid: choices.some((o) => o.uid === ownerUid) ? ownerUid : '',
      ...(dueDate ? { dueDate } : {}),
    })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the details.')
      return
    }
    setError(null)
    open.mutate(parsed.data, {
      onSuccess: ({ id }) => {
        toast.success('Case opened.')
        onOpened(id)
      },
      onError: (err) => {
        const existing = err instanceof ApiError ? (err.details as { caseId?: string } | undefined)?.caseId : undefined
        if (existing) {
          toast.info('There is already an open case of this kind. Showing it.')
          onOpened(existing)
          return
        }
        setError(err instanceof Error ? err.message : 'The case could not be opened.')
      },
    })
  }

  return (
    <Modal
      title="Open a case"
      description={student.name}
      onClose={onClose}
      size="m"
      busy={open.isPending}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={open.isPending}>
            Cancel
          </button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={open.isPending || !owners.data}>
            {open.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Open case
          </button>
        </>
      }
    >
      {student.riskLines && student.riskLines.length > 0 && (
        <div>
          <p className={caseLabelCls}>Current risk flags</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-body">
            {student.riskLines.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      )}
      <div>
        <label className={caseLabelCls} htmlFor="case-domain">What it is about</label>
        <select
          id="case-domain"
          className={caseFieldCls}
          value={domain}
          onChange={(e) => setDomain(e.target.value as CaseDomain | '')}
        >
          <option value="">Select…</option>
          {CASE_DOMAINS.filter((d) => d !== 'WELFARE' || mayWelfare).map((d) => (
            <option key={d} value={d}>{CASE_DOMAIN_LABELS[d]}</option>
          ))}
        </select>
      </div>
      <div>
        <label className={caseLabelCls} htmlFor="case-title">Title</label>
        <input
          id="case-title"
          className={caseFieldCls}
          value={title}
          maxLength={CASE_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="For example: missing many Monday classes"
        />
      </div>
      <div>
        <label className={caseLabelCls} htmlFor="case-owner">Who follows it up</label>
        <select
          id="case-owner"
          className={caseFieldCls}
          value={ownerUid}
          onChange={(e) => setOwnerUid(e.target.value)}
          disabled={!owners.data}
        >
          <option value="">{owners.isLoading ? 'Loading staff…' : 'Select…'}</option>
          {choices.map((o) => (
            <option key={o.uid} value={o.uid}>{o.jobTitle ? `${o.name} · ${o.jobTitle}` : o.name}</option>
          ))}
        </select>
        {owners.isError && (
          <p role="alert" className="mt-1 text-sm text-tone-coral">
            The staff list could not be loaded.{' '}
            <button type="button" className="app-action" onClick={() => void owners.refetch()}>Try again</button>
          </p>
        )}
      </div>
      <div>
        <label className={caseLabelCls} htmlFor="case-due">Due date (optional)</label>
        <input
          id="case-due"
          type="date"
          className={caseFieldCls}
          min={todayInSchool()}
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
      </div>
      {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}
    </Modal>
  )
}
