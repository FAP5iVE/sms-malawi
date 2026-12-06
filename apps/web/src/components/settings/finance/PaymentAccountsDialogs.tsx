'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsDialogs.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1; SM-18).
 * [PURPOSE]: The decisions on a payment account: approve or send back (a submitted draft, or a change to a live
 *   account, with the whole difference shown), and deactivate, activate or archive. When archiving is refused the
 *   server's reasons are listed one by one. An approver who created or submitted the item is told they cannot decide
 *   it; the server refuses them in any case.
 * [API]: POST /finances/financial-accounts/:id/(decision|pending-change/decision|deactivate|activate|archive)
 */

import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_DANGER, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import {
  useAccountLifecycle, useDecideFinancialAccount,
  type AccountLifecycleAction, type FinancialAccount,
} from '@/hooks/useFinancialAccounts'
import { useAuthStore } from '@/store/authStore'
import { AccountFacts, PendingChangeTable } from './PaymentAccountsFacts'
import { ErrorNote, errorInfo, inputCls, labelCls } from './PaymentAccountsShared'

export function AccountReviewDialog({ account, accounts, canReveal, onClose, onDone }: {
  account: FinancialAccount
  accounts: readonly FinancialAccount[]
  canReveal: boolean
  onClose: () => void
  onDone: (message: string) => void
}) {
  const uid = useAuthStore((s) => s.user?.uid)
  const decide = useDecideFinancialAccount()
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>('APPROVE')
  const [note, setNote] = useState('')

  const isChange = account.pendingChange !== null
  const mine = isChange
    ? account.pendingChange!.proposedByUid === uid
    : account.createdByUid === uid || account.submittedByUid === uid

  function submit(event: FormEvent) {
    event.preventDefault()
    if (mine) return
    decide.mutate(
      { id: account.id, target: isChange ? 'change' : 'draft', decision, note: note.trim() },
      {
        onSuccess: () => onDone(
          decision === 'APPROVE'
            ? (isChange ? 'Change approved.' : `${account.accountCode} ${account.displayName} is now active.`)
            : (isChange ? 'Change rejected.' : 'Sent back to the preparer as a draft.'),
        ),
      },
    )
  }

  return (
    <Modal
      title={isChange ? `Review the change to ${account.displayName}` : `Review ${account.accountCode} ${account.displayName}`}
      onClose={onClose}
      size="lg"
      busy={decide.isPending}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={decide.isPending}>Cancel</button>
          {!mine && (
            <button type="submit" className={decision === 'APPROVE' ? MODAL_BTN_PRIMARY : MODAL_BTN_DANGER}
              disabled={decide.isPending || (decision === 'REJECT' && !note.trim())}>
              {decide.isPending
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</>
                : decision === 'APPROVE' ? (isChange ? 'Approve change' : 'Approve account') : (isChange ? 'Reject change' : 'Send back')}
            </button>
          )}
        </>
      }
    >
      {isChange ? <PendingChangeTable account={account} /> : <AccountFacts account={account} accounts={accounts} canReveal={canReveal} />}

      {mine ? (
        <p role="status" className="text-sm text-muted">
          {isChange ? 'You proposed this change' : 'You created or submitted this account'}, so another approver must decide it.
        </p>
      ) : (
        <>
          <fieldset className="flex gap-5">
            <legend className="sr-only">Decision</legend>
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pa-decision" checked={decision === 'APPROVE'} onChange={() => setDecision('APPROVE')} /> Approve
            </label>
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pa-decision" checked={decision === 'REJECT'} onChange={() => setDecision('REJECT')} />
              {isChange ? 'Reject' : 'Send back'}
            </label>
          </fieldset>
          <div>
            <label htmlFor="pa-note" className={labelCls}>{decision === 'REJECT' ? 'Why?' : 'Note (optional)'}</label>
            <textarea id="pa-note" className={inputCls} rows={2} maxLength={500} required={decision === 'REJECT'} value={note}
              onChange={(e) => setNote(e.target.value)} />
          </div>
        </>
      )}
      <ErrorNote error={decide.error} fallback="Could not record the decision." />
    </Modal>
  )
}

const LIFECYCLE: Record<AccountLifecycleAction, { title: string; explain: string; confirm: string; done: string; destructive: boolean }> = {
  deactivate: {
    title: 'Deactivate', confirm: 'Deactivate account', done: 'deactivated', destructive: true,
    explain: 'It disappears from payment screens at once. Its records and balance stay, and it can be activated again.',
  },
  activate: {
    title: 'Activate', confirm: 'Activate account', done: 'active again', destructive: false,
    explain: 'It is offered on payment screens again.',
  },
  archive: {
    title: 'Archive', confirm: 'Archive account', done: 'archived', destructive: true,
    explain: 'Archiving retires the account for good: it cannot be edited or brought back. Its records and ledger account are kept.',
  },
}

export function AccountLifecycleDialog({ account, action, onClose, onDone }: {
  account: FinancialAccount
  action: AccountLifecycleAction
  onClose: () => void
  onDone: (message: string) => void
}) {
  const run = useAccountLifecycle()
  const [reason, setReason] = useState('')
  const text = LIFECYCLE[action]
  const needsReason = action !== 'activate'
  const info = errorInfo(run.error)
  const blockers = info.code === 'ARCHIVE_BLOCKED' ? (info.details.blockers as string[] | undefined) ?? [] : []

  function submit(event: FormEvent) {
    event.preventDefault()
    run.mutate(
      { id: account.id, action, reason: reason.trim() },
      { onSuccess: () => onDone(`${account.accountCode} ${account.displayName} is ${text.done}.`) },
    )
  }

  return (
    <Modal
      title={`${text.title} ${account.displayName}`}
      onClose={onClose}
      size="sm"
      busy={run.isPending}
      onSubmit={submit}
      bodyClassName="space-y-3"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={run.isPending}>Cancel</button>
          <button type="submit" className={text.destructive ? MODAL_BTN_DANGER : MODAL_BTN_PRIMARY}
            disabled={run.isPending || (needsReason && !reason.trim())}>
            {run.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : text.confirm}
          </button>
        </>
      }
    >
      <p className="text-sm text-body">{text.explain}</p>
      <div>
        <label htmlFor="pa-life-reason" className={labelCls}>{needsReason ? 'Why?' : 'Note (optional)'}</label>
        <textarea id="pa-life-reason" className={inputCls} rows={2} maxLength={500} required={needsReason} value={reason}
          onChange={(e) => setReason(e.target.value)} />
      </div>
      {blockers.length > 0 ? (
        <div role="alert" className="space-y-1">
          <p className="text-sm font-heading font-semibold text-tone-coral">It cannot be archived yet:</p>
          <ul className="list-disc pl-5 text-sm text-body space-y-1">
            {blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
          </ul>
        </div>
      ) : (
        <ErrorNote error={run.error} fallback="Could not do that." />
      )}
    </Modal>
  )
}
