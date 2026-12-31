'use client'

/**
 * apps/web/src/components/finances/CorrectionsPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-07: reversals and manual journals.
 * [PURPOSE]: Finances, Accounting, Corrections. One person asks, another decides. High Rank approves or rejects; the
 *   person who asked may withdraw; Finance writes manual journals here and asks to reverse a posted one. The server
 *   enforces every rule whatever the screen shows.
 */

import { useState, type FormEvent } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import { useReasonDialog } from '@/components/shared/ReasonDialog'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls } from '@/components/settings/finance/PaymentAccountsShared'
import {
  useApproveCorrection, useCancelCorrection, useCorrections, useJournalAccounts, useRejectCorrection,
  useRequestManualJournal, useRequestReversal,
} from '@/hooks/useCorrections'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { ApiError } from '@/lib/api-client'
import { formatMWK } from '@shared/constants/malawi'
import { ManualJournalSchema } from '@shared/schemas/finance'
import { CORRECTION_KIND_LABELS, type CorrectionStatus, type CorrectionView } from '@shared/types/finance-control'

const STATUS_WORD: Record<CorrectionStatus, string> = {
  REQUESTED: 'Waiting', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Withdrawn',
}
const STATUS_TONE = { REQUESTED: 'warning', APPROVED: 'success', REJECTED: 'danger', CANCELLED: 'neutral' } as const
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

interface DraftLine { accountCode: string; debit: string; credit: string; memo: string }
const emptyLine = (): DraftLine => ({ accountCode: '', debit: '', credit: '', memo: '' })
const cents = (text: string) => Math.round((Number(text) || 0) * 100)

function ManualJournalDialog({ onClose }: { onClose: () => void }) {
  const accounts = useJournalAccounts(true)
  const send = useRequestManualJournal()
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [description, setDescription] = useState('')
  const [reason, setReason] = useState('')
  const [lines, setLines] = useState<DraftLine[]>(() => [emptyLine(), emptyLine()])

  const parsed = ManualJournalSchema.safeParse({
    entryDate, description, reason,
    lines: lines.map((l) => ({ accountCode: l.accountCode, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, ...(l.memo.trim() ? { memo: l.memo.trim() } : {}) })),
  })
  const debits = lines.reduce((sum, l) => sum + cents(l.debit), 0)
  const credits = lines.reduce((sum, l) => sum + cents(l.credit), 0)
  const change = (i: number, patch: Partial<DraftLine>) => setLines((all) => all.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (parsed.success) send.mutate(parsed.data, { onSuccess: onClose })
  }

  return (
    <Modal
      title="New manual journal" description="It is posted only after someone else approves it."
      onClose={onClose} size="l" busy={send.isPending} onSubmit={submit} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={send.isPending}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={!parsed.success || send.isPending}>
            {send.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Send for approval
          </button>
        </>
      }
    >
      <ErrorNote error={accounts.error} fallback="Could not load the accounts." />
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <div>
          <label htmlFor="journal-date" className={labelCls}>Date</label>
          <input id="journal-date" type="date" className={inputCls} value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
        </div>
        <div>
          <label htmlFor="journal-description" className={labelCls}>Description</label>
          <input id="journal-description" className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
        </div>
      </div>
      <div>
        <label htmlFor="journal-reason" className={labelCls}>Why it is needed</label>
        <textarea id="journal-reason" className={inputCls} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </div>
      <fieldset className="space-y-3">
        <legend className={labelCls}>Lines</legend>
        {lines.map((l, i) => (
          <div key={i} className="grid gap-2 grid-cols-2 sm:grid-cols-[1fr_7rem_7rem_2.75rem] border-t border-base pt-3">
            <select aria-label={`Account, line ${i + 1}`} className={`${inputCls} col-span-2 sm:col-span-1`} value={l.accountCode} onChange={(e) => change(i, { accountCode: e.target.value })}>
              <option value="">Choose an account</option>
              {(accounts.data ?? []).map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
            </select>
            <input aria-label={`Debit, line ${i + 1}`} placeholder="Debit" inputMode="decimal" type="number" min="0" step="0.01" className={inputCls}
              value={l.debit} onChange={(e) => change(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} />
            <input aria-label={`Credit, line ${i + 1}`} placeholder="Credit" inputMode="decimal" type="number" min="0" step="0.01" className={inputCls}
              value={l.credit} onChange={(e) => change(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} />
            <button type="button" className="min-h-[44px] flex items-center justify-center text-muted hover:text-tone-coral disabled:opacity-40"
              aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => setLines((all) => all.filter((_, j) => j !== i))}>
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        ))}
        <button type="button" className={btnQuiet} disabled={lines.length >= 20} onClick={() => setLines((all) => [...all, emptyLine()])}>
          <Plus className="w-4 h-4" aria-hidden="true" /> Add line
        </button>
      </fieldset>
      <p className="text-sm text-body" role="status">
        Debits {formatMWK(debits / 100)}, credits {formatMWK(credits / 100)}
        {debits !== credits && <span className="text-tone-coral">. They must be equal.</span>}
      </p>
    </Modal>
  )
}

export function CorrectionsPanel() {
  const finance = useFinanceAccess()
  const { role, user } = useAuthStore()
  const canApprove = finance.offers('correction.approve', role === 'high_rank')
  const canJournal = finance.offers('journal.request', role === 'finance')
  const canReverse = finance.offers('correction.reverse', role === 'high_rank' || role === 'finance')
  const { data: items = [], isLoading, error } = useCorrections()
  const approve = useApproveCorrection()
  const reject = useRejectCorrection()
  const cancel = useCancelCorrection()
  const reverse = useRequestReversal()
  const { ask, dialog } = useReasonDialog()
  const [writing, setWriting] = useState(false)

  /** A closed month refuses the posting; High Rank may override it and say why. */
  function approveOne(id: string) {
    approve.mutate({ id }, {
      onError: async (err) => {
        const code = err instanceof ApiError ? (err.details as { code?: unknown } | undefined)?.code : undefined
        if (code !== 'PERIOD_CLOSED') return
        const periodOverrideReason = await ask('That month is closed. Why should this still be posted in it?')
        if (periodOverrideReason) approve.mutate({ id, periodOverrideReason })
      },
    })
  }

  const row = (c: CorrectionView) => {
    const mine = user?.uid === c.requestedByUid
    return (
      <li key={c.id} className="py-3 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <StatusText tone={STATUS_TONE[c.status]}>{STATUS_WORD[c.status]}</StatusText>
          <span className="text-sm font-heading font-semibold text-body">{CORRECTION_KIND_LABELS[c.kind]}</span>
          <span className="text-sm text-body break-words">{c.title}</span>
          <span className="text-sm tabular text-body sm:ml-auto">{formatMWK(c.amount)}</span>
        </div>
        <p className="text-xs text-muted break-words">
          Asked by {c.requestedByName ?? 'a user'} on {day(c.requestedAt)}: {c.reason}
          {c.decidedAt ? `. ${STATUS_WORD[c.status]}${c.decidedByName ? ` by ${c.decidedByName}` : ''} on ${day(c.decidedAt)}` : ''}
          {c.decisionNotes ? `: ${c.decisionNotes}` : ''}
        </p>
        {c.lines.length > 0 && (
          <ul className="text-xs text-muted">
            {c.entryDate && <li>Dated {day(c.entryDate)}</li>}
            {c.lines.map((l, i) => (
              <li key={i} className="break-words">
                {l.debit > 0 ? 'Debit' : 'Credit'} {l.accountCode} {l.accountName}: {formatMWK(l.debit > 0 ? l.debit : l.credit)}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {c.status === 'REQUESTED' && canApprove && !mine && (
            <>
              <button type="button" className={btnPrimary} disabled={approve.isPending} onClick={() => approveOne(c.id)} aria-label={`Approve ${c.title}`}>
                Approve and post
              </button>
              <button type="button" className={btnQuiet} disabled={reject.isPending} aria-label={`Reject ${c.title}`}
                onClick={async () => { const notes = await ask('Why is this rejected?'); if (notes) reject.mutate({ id: c.id, notes }) }}>
                Reject
              </button>
            </>
          )}
          {c.status === 'REQUESTED' && mine && (
            <>
              <span className="text-xs text-muted self-center">Waiting for another approver.</span>
              <button type="button" className={btnQuiet} disabled={cancel.isPending} onClick={() => cancel.mutate(c.id)} aria-label={`Withdraw ${c.title}`}>
                Withdraw
              </button>
            </>
          )}
          {c.canRequestReversal && canReverse && (
            <button type="button" className={btnQuiet} disabled={reverse.isPending} aria-label={`Ask to reverse ${c.title}`}
              onClick={async () => { const reason = await ask('Why should this journal be reversed?'); if (reason) reverse.mutate({ target: 'journals', id: c.id, reason }) }}>
              Ask to reverse
            </button>
          )}
        </div>
      </li>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-3 justify-between">
        <div>
          <h2 className="font-heading font-bold text-xl text-brand-navy">Corrections</h2>
          <p className="text-sm text-muted mt-0.5">
            Reversals and manual journals. One person asks and another approves. Ask to reverse an expense or a payment from the Expenses page.
          </p>
        </div>
        {canJournal && (
          <button type="button" className={btnPrimary} onClick={() => setWriting(true)}>
            <Plus className="w-4 h-4" aria-hidden="true" /> New manual journal
          </button>
        )}
      </div>
      <ErrorNote error={error} fallback="Could not load the corrections." />
      {isLoading ? (
        <div className="skeleton h-24 rounded-xl" />
      ) : !error && items.length === 0 ? (
        <p className="text-sm text-muted">No reversals or manual journals yet.</p>
      ) : (
        <ul className="divide-y divide-base">{items.map(row)}</ul>
      )}
      {writing && <ManualJournalDialog onClose={() => setWriting(false)} />}
      {dialog}
    </div>
  )
}
