'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsOpeningBalance.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-06 (Part 5 §4.1: "form (as-of date, amount, evidence upload) → submits for High Rank
 *   approval; shows resulting journal once approved").
 * [PURPOSE]: The opening balance of one payment account: what has been asked and decided, with the evidence; the form
 *   for the preparer; approve or reject for someone else.
 * [API]: GET/POST /finances/opening-balances, POST /:id/(approve|reject)
 */

import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import type { FinancialAccount } from '@/hooks/useFinancialAccounts'
import {
  useDecideOpeningBalance, useOpeningBalances, usePrepareOpeningBalance, type OpeningBalance,
} from '@/hooks/useOpeningBalances'
import { openPdfPreview } from '@/lib/pdfPreview'
import { useAuthStore } from '@/store/authStore'
import { OpeningBalanceAmountSchema } from '@shared/schemas/finance'
import { todayInSchool } from '@shared/utils/assignment'
import { ErrorNote, btnQuiet, day, inputCls, labelCls, money } from './PaymentAccountsShared'

const MAX_BYTES = 4 * 1024 * 1024
const FILE_TYPES = 'application/pdf,image/jpeg,image/png,image/webp'

function Evidence({ files }: { files: OpeningBalance['evidence'] }) {
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {files.map((file) => (
        <button key={file.url} type="button" className={btnQuiet}
          onClick={() => {
            setProblem(null)
            openPdfPreview(file.url).catch((err: unknown) => setProblem(err instanceof Error ? err.message : 'Could not open the file.'))
          }}>
          View {file.fileName}
        </button>
      ))}
      {problem && <span role="alert" className="text-sm text-tone-coral">{problem}</span>}
    </span>
  )
}

function Request({ request, currency }: { request: OpeningBalance; currency: string }) {
  return (
    <li className="border border-base rounded-xl p-3 space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-heading font-semibold text-body">
          {money(request.amount, currency)} as at {day(request.asOfDate)}
        </span>
        {request.status === 'PENDING' && <StatusText tone="warning">Waiting for approval</StatusText>}
        {request.status === 'APPROVED' && <StatusText tone="success">Posted</StatusText>}
        {request.status === 'REJECTED' && <StatusText tone="neutral">Rejected</StatusText>}
      </div>
      <p className="text-muted">
        Prepared by {request.preparedByName ?? 'a team member'} on {day(request.preparedAt)}
        {request.decidedAt && ` · ${request.status === 'APPROVED' ? 'approved' : 'rejected'} by ${request.decidedByName ?? 'a team member'} on ${day(request.decidedAt)}`}
      </p>
      {request.entryNumber && <p className="text-body">Journal entry <span className="font-mono">{request.entryNumber}</span></p>}
      {request.note && <p className="text-body">{request.note}</p>}
      {request.decisionNote && <p className="text-muted">Approver’s note: {request.decisionNote}</p>}
      <Evidence files={request.evidence} />
    </li>
  )
}

export function PaymentAccountsOpeningBalance({ account, rights, onClose, onDone }: {
  account: FinancialAccount
  rights: { prepare: boolean; approve: boolean }
  onClose: () => void
  onDone: (message: string) => void
}) {
  const uid = useAuthStore((s) => s.user?.uid)
  const requests = useOpeningBalances(account.id)
  const prepare = usePrepareOpeningBalance()
  const decide = useDecideOpeningBalance()

  const [asOfDate, setAsOfDate] = useState(account.openingBalanceDate?.slice(0, 10) ?? '')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [decisionNote, setDecisionNote] = useState('')

  const pending = requests.data?.find((r) => r.status === 'PENDING') ?? null
  const posted = !!account.openingEntryId || !!requests.data?.some((r) => r.status === 'APPROVED')
  const canPrepare = rights.prepare && account.status === 'ACTIVE' && !!requests.data && !pending && !posted
  const mine = pending?.preparedByUid === uid

  const typed = amount.replace(/,/g, '').trim()
  const amountProblem = typed === '' ? null : OpeningBalanceAmountSchema.safeParse(typed).error?.issues[0]?.message
    ?? (Number(typed) < 0 && account.category !== 'BANK' ? 'Only a bank account can open overdrawn.' : null)
  const fileProblem = file && file.size > MAX_BYTES ? 'The file is larger than 4 MB.' : null
  const ready = !!asOfDate && !!typed && !amountProblem && !!file && !fileProblem
  const busy = prepare.isPending || decide.isPending

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canPrepare || !ready) return
    prepare.mutate(
      { accountId: account.id, asOfDate, amount: typed, note: note.trim(), file: file! },
      { onSuccess: () => onDone(`The opening balance of ${account.displayName} is waiting for approval.`) },
    )
  }

  function settle(decision: 'approve' | 'reject') {
    if (!pending) return
    decide.mutate(
      { id: pending.id, decision, note: decisionNote.trim() },
      {
        onSuccess: () => onDone(
          decision === 'approve'
            ? `The opening balance of ${account.displayName} is posted.`
            : `The opening balance of ${account.displayName} was rejected.`,
        ),
      },
    )
  }

  return (
    <Modal
      title={`Opening balance of ${account.displayName}`}
      onClose={onClose}
      size="lg"
      busy={busy}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={busy}>Close</button>
          {canPrepare && (
            <button type="submit" className={MODAL_BTN_PRIMARY} disabled={busy || !ready}>
              {prepare.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Sending…</> : 'Send for approval'}
            </button>
          )}
          {pending && rights.approve && !mine && (
            <>
              <button type="button" className={MODAL_BTN_DANGER} disabled={busy || !decisionNote.trim()} onClick={() => settle('reject')}>
                Reject
              </button>
              <button type="button" className={MODAL_BTN_PRIMARY} disabled={busy} onClick={() => settle('approve')}>
                {decide.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : 'Approve and post'}
              </button>
            </>
          )}
        </>
      }
    >
      <p className="text-sm text-muted">
        What the account held on one day, taken from a bank or operator statement or a cash count. It is posted once, after
        another person approves it, against Opening balance equity.
      </p>

      {requests.isLoading && <p className="text-sm text-muted">Loading…</p>}
      <ErrorNote error={requests.error} fallback="Could not load the opening balance." />
      {!!requests.data?.length && (
        <ul className="space-y-2">
          {requests.data.map((request) => <Request key={request.id} request={request} currency={account.currency} />)}
        </ul>
      )}

      {canPrepare && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="ob-date" className={labelCls}>As at (end of this day)</label>
              <input id="ob-date" type="date" required max={todayInSchool()} className={inputCls} value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="ob-amount" className={labelCls}>Balance ({account.currency})</label>
              <input id="ob-amount" inputMode="decimal" required className={inputCls} value={amount}
                aria-invalid={!!amountProblem} aria-describedby="ob-amount-help" onChange={(e) => setAmount(e.target.value)} />
              <p id="ob-amount-help" className={`mt-1 text-xs ${amountProblem ? 'text-tone-coral' : 'text-muted'}`}>
                {amountProblem
                  ?? (typed ? money(typed, account.currency)
                    : account.category === 'BANK' ? 'Use a minus sign if the account was overdrawn.' : 'The amount held.')}
              </p>
            </div>
          </div>
          <div>
            <label htmlFor="ob-file" className={labelCls}>
              {account.category === 'CASH' ? 'Signed cash count' : 'Statement showing this balance'} (PDF or photo, up to 4 MB)
            </label>
            <input id="ob-file" type="file" required accept={FILE_TYPES} className={inputCls}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            {fileProblem && <p role="alert" className="mt-1 text-xs text-tone-coral">{fileProblem}</p>}
          </div>
          <div>
            <label htmlFor="ob-note" className={labelCls}>Note (optional)</label>
            <textarea id="ob-note" rows={2} maxLength={500} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      )}

      {pending && rights.approve && (mine ? (
        <p role="status" className="text-sm text-muted">You prepared this opening balance, so another approver must decide it.</p>
      ) : (
        <div>
          <label htmlFor="ob-decision-note" className={labelCls}>Note (needed to reject)</label>
          <textarea id="ob-decision-note" rows={2} maxLength={500} className={inputCls} value={decisionNote}
            onChange={(e) => setDecisionNote(e.target.value)} />
        </div>
      ))}

      {!pending && !posted && !canPrepare && requests.data && (
        <p className="text-sm text-muted">
          {account.status !== 'ACTIVE' ? 'Only an active account can be given an opening balance.' : 'No opening balance has been prepared.'}
        </p>
      )}

      <ErrorNote error={prepare.error ?? decide.error} fallback="Could not save that." />
    </Modal>
  )
}
