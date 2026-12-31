/**
 * apps/web/src/components/cases/CaseDrawer.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5.3 (Part 5 §4.8).
 * [PURPOSE]: One case: its details, the risk picture when it was opened, the notes in time order, and what the viewer
 *   may do with it (add a note, reassign, change the due date, start work, close with an outcome).
 */
'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { FactList } from '@/components/students/FactList'
import { CaseStatusText, caseDay, caseFieldCls, caseLabelCls } from '@/components/cases/caseView'
import { useAddCaseNote, useCase, useCaseOwners, useUpdateCase } from '@/hooks/useCases'
import { CaseNoteSchema, UpdateCaseSchema, type UpdateCaseInput } from '@shared/schemas/studentCase'
import {
  CASE_DOMAIN_LABELS,
  CASE_NOTE_MAX,
  CASE_OUTCOME_MAX,
  CASE_OUTCOME_TYPE_LABELS,
  CASE_OUTCOME_TYPES,
  type CaseOutcomeType,
} from '@shared/constants/studentCases'
import { todayInSchool } from '@shared/utils/assignment'
import { statusWord } from '@/lib/hills/statusWord'
import type { ApiStudentCaseDetail } from '@shared/types/api'

const heading = 'mb-2 font-heading text-sm font-semibold text-body'

export function CaseDrawer({ caseId, onClose }: { caseId: string; onClose: () => void }) {
  const { data, isLoading, isError, error, refetch } = useCase(caseId)

  return (
    <Modal
      title={data?.title ?? 'Case'}
      description={data ? `${data.studentName} · ${CASE_DOMAIN_LABELS[data.domain]}` : undefined}
      onClose={onClose}
      size="l"
      bodyClassName="space-y-5"
    >
      {isLoading ? (
        <div role="status" aria-label="Loading case" className="space-y-3">
          <div className="skeleton h-5 w-2/3 rounded" />
          <div className="skeleton h-24 rounded-xl" />
        </div>
      ) : isError || !data ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">{error instanceof Error ? error.message : 'The case could not be loaded.'}</p>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => void refetch()}>Try again</button>
        </div>
      ) : (
        <CaseBody item={data} />
      )}
    </Modal>
  )
}

function CaseBody({ item }: { item: ApiStudentCaseDetail }) {
  const editable = item.canWrite && item.status !== 'CLOSED'
  // Welfare cases never print.
  const printing = item.domain === 'WELFARE' ? 'print:hidden' : ''

  return (
    <div className={`space-y-5 ${printing}`}>
      <CaseStatusText item={item} />
      <FactList
        rows={[
          ['Student', (
            <Link key="student" href={`/students/${item.studentId}`} className="app-action">
              {item.studentName} · {item.registrationNo}
            </Link>
          )],
          ['Follow-up by', item.ownerName],
          ['Due date', item.dueDate ? caseDay(item.dueDate) : null],
          ['Opened', `${caseDay(item.openedAt)} by ${item.openedByName} · Term ${item.term}, ${item.academicYear}`],
          ...(item.closedAt
            ? ([
                ['Closed', `${caseDay(item.closedAt)}${item.closedByName ? ` by ${item.closedByName}` : ''}`],
                ['How it ended', item.outcomeType ? CASE_OUTCOME_TYPE_LABELS[item.outcomeType] : null],
                ['Outcome', item.outcome],
              ] as const)
            : []),
        ]}
      />

      {item.riskSnapshot && item.riskSnapshot.factors.length > 0 && (
        <section>
          <h3 className={heading}>Risk when it was opened</h3>
          <p className="mb-1 text-xs text-muted">
            {statusWord(item.riskSnapshot.level)} risk · score {item.riskSnapshot.score} of 100
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-body">
            {item.riskSnapshot.factors.map((f) => <li key={f.id}>{f.detail}</li>)}
          </ul>
        </section>
      )}

      <section>
        <h3 className={heading}>Notes</h3>
        {item.notes.length === 0 ? (
          <p className="text-sm text-muted">No notes yet.</p>
        ) : (
          <ol className="divide-y divide-base">
            {item.notes.map((n) => (
              <li key={n.id} className="py-2.5 first:pt-0">
                <p className="whitespace-pre-line text-sm text-body [overflow-wrap:anywhere]">{n.body}</p>
                <p className="mt-0.5 text-xs text-muted">{n.authorName} · {caseDay(n.createdAt)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      {editable && (
        <>
          <NoteComposer caseId={item.id} />
          <CaseActions item={item} />
        </>
      )}
    </div>
  )
}

function NoteComposer({ caseId }: { caseId: string }) {
  const add = useAddCaseNote(caseId)
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)

  function save() {
    const parsed = CaseNoteSchema.safeParse({ body })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the note.')
      return
    }
    setError(null)
    add.mutate(parsed.data.body, {
      onSuccess: () => setBody(''),
      onError:   (err) => setError(err instanceof Error ? err.message : 'The note could not be saved.'),
    })
  }

  return (
    <section className="space-y-2">
      <label className={caseLabelCls} htmlFor="case-note">Add a note</label>
      <textarea
        id="case-note"
        rows={3}
        className={caseFieldCls}
        maxLength={CASE_NOTE_MAX}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="What was done, said or agreed. A note cannot be edited later."
      />
      {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}
      <button type="button" className={MODAL_BTN_PRIMARY} onClick={save} disabled={add.isPending}>
        {add.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        Save note
      </button>
    </section>
  )
}

function CaseActions({ item }: { item: ApiStudentCaseDetail }) {
  const update = useUpdateCase(item.id)
  const owners = useCaseOwners(true)
  const [ownerUid, setOwnerUid] = useState(item.ownerUid)
  const [dueDate, setDueDate] = useState(item.dueDate ?? '')
  const [closing, setClosing] = useState(false)
  const [outcomeType, setOutcomeType] = useState<CaseOutcomeType | ''>('')
  const [outcome, setOutcome] = useState('')
  const [error, setError] = useState<string | null>(null)

  const choices = (owners.data?.owners ?? []).filter((o) => item.domain !== 'WELFARE' || o.welfare)
  const ownerChanged = ownerUid !== item.ownerUid
  const dueChanged = dueDate !== (item.dueDate ?? '')

  function send(input: UpdateCaseInput, done: string) {
    const parsed = UpdateCaseSchema.safeParse(input)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the details.')
      return
    }
    setError(null)
    update.mutate(parsed.data, {
      onSuccess: () => toast.success(done),
      onError:   (err) => setError(err instanceof Error ? err.message : 'The case could not be changed.'),
    })
  }

  return (
    <section className="space-y-3 border-t border-base pt-4">
      <h3 className={heading}>Manage</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={caseLabelCls} htmlFor="case-reassign">Follow-up by</label>
          <select id="case-reassign" className={caseFieldCls} value={ownerUid} onChange={(e) => setOwnerUid(e.target.value)}>
            {!choices.some((o) => o.uid === item.ownerUid) && <option value={item.ownerUid}>{item.ownerName}</option>}
            {choices.map((o) => <option key={o.uid} value={o.uid}>{o.name}</option>)}
          </select>
        </div>
        <div>
          <label className={caseLabelCls} htmlFor="case-new-due">Due date</label>
          <input
            id="case-new-due"
            type="date"
            className={caseFieldCls}
            min={todayInSchool()}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </div>
      </div>

      {closing && (
        <div>
          <label className={caseLabelCls} htmlFor="case-outcome-type">How it ended</label>
          <select
            id="case-outcome-type"
            className={`${caseFieldCls} mb-3`}
            value={outcomeType}
            onChange={(e) => setOutcomeType(CASE_OUTCOME_TYPES.find((t) => t === e.target.value) ?? '')}
          >
            <option value="">Choose…</option>
            {CASE_OUTCOME_TYPES.map((t) => <option key={t} value={t}>{CASE_OUTCOME_TYPE_LABELS[t]}</option>)}
          </select>
          <label className={caseLabelCls} htmlFor="case-outcome">Outcome</label>
          <textarea
            id="case-outcome"
            rows={2}
            className={caseFieldCls}
            maxLength={CASE_OUTCOME_MAX}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            placeholder="How it ended. A closed case cannot be reopened."
          />
        </div>
      )}

      {error && <p role="alert" className="text-sm text-tone-coral">{error}</p>}

      <div className="flex flex-wrap gap-2">
        {(ownerChanged || dueChanged) && (
          <button
            type="button"
            className={MODAL_BTN_PRIMARY}
            disabled={update.isPending}
            onClick={() => send(
              { ...(ownerChanged ? { ownerUid } : {}), ...(dueChanged ? { dueDate: dueDate || null } : {}) },
              'Case updated.',
            )}
          >
            Save changes
          </button>
        )}
        {item.status === 'OPEN' && !closing && (
          <button
            type="button"
            className={MODAL_BTN_SECONDARY}
            disabled={update.isPending}
            onClick={() => send({ status: 'IN_PROGRESS' }, 'Marked as in progress.')}
          >
            Move to In progress
          </button>
        )}
        {closing ? (
          <>
            <button
              type="button"
              className={MODAL_BTN_PRIMARY}
              disabled={update.isPending}
              onClick={() => send({ status: 'CLOSED', outcomeType: outcomeType || undefined, outcome }, 'Case closed.')}
            >
              {update.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              Close case
            </button>
            <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => { setClosing(false); setError(null) }}>
              Keep it open
            </button>
          </>
        ) : (
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={() => setClosing(true)}>
            Close…
          </button>
        )}
      </div>
    </section>
  )
}
