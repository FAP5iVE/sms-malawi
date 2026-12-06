'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsDetail.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: detail panel — masked details and reveal, ledger link, balance,
 *   recent transactions, reconciliation status, history).
 * [PURPOSE]: Everything about one payment account, with the actions the viewer may take. The dialogs themselves are
 *   opened by the list screen, which owns them.
 * [API]: GET /finances/financial-accounts/:id/(transactions|revisions)
 */

import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { useAccountRevisions, useAccountTransactions, type FinancialAccount } from '@/hooks/useFinancialAccounts'
import { AccountFacts, PendingChangeTable } from './PaymentAccountsFacts'
import { AccountStatus, ErrorNote, btnPrimary, btnQuiet, day, money } from './PaymentAccountsShared'

export type AccountAction = 'edit' | 'submit' | 'review' | 'deactivate' | 'activate' | 'archive' | 'openingBalance'

/** What can be done with an account in its present state by someone with these rights. */
export function actionsFor(account: FinancialAccount, rights: { manage: boolean; approve: boolean; openingView?: boolean }): AccountAction[] {
  const actions: AccountAction[] = []
  const { status, submittedAt, pendingChange } = account
  if (rights.approve && ((status === 'DRAFT' && submittedAt) || pendingChange)) actions.push('review')
  if (rights.manage && status === 'DRAFT' && !submittedAt) actions.push('submit')
  if (rights.manage && status !== 'ARCHIVED') actions.push('edit')
  if (rights.manage && status === 'ACTIVE') actions.push('deactivate')
  if (rights.approve && status === 'INACTIVE') actions.push('activate')
  if (rights.approve && (status === 'DRAFT' || status === 'INACTIVE')) actions.push('archive')
  // [P2-06] Offered on an account that has been approved; one that has its opening balance can still be looked at.
  if (rights.openingView && (status === 'ACTIVE' || status === 'INACTIVE' || account.openingEntryId)) actions.push('openingBalance')
  return actions
}

export const ACTION_LABEL: Record<AccountAction, string> = {
  review: 'Review', submit: 'Submit for approval', edit: 'Edit', deactivate: 'Deactivate', activate: 'Activate', archive: 'Archive',
  openingBalance: 'Opening balance',
}

const REVISION_LABEL: Record<string, string> = {
  created: 'Created', updated: 'Details changed', change_proposed: 'Bank detail change proposed',
  change_approved: 'Change approved', change_rejected: 'Change rejected', submitted: 'Submitted for approval',
  approved: 'Approved', rejected: 'Sent back', deactivated: 'Deactivated', activated: 'Activated', archived: 'Archived',
  opening_balance: 'Opening balance posted',
}

const heading = 'font-heading font-semibold text-sm text-body'

export function PaymentAccountsDetail({ account, accounts, rights, onAction, onClose }: {
  account: FinancialAccount
  accounts: readonly FinancialAccount[]
  rights: { manage: boolean; approve: boolean; reveal: boolean; openingView?: boolean }
  onAction: (action: AccountAction) => void
  onClose: () => void
}) {
  const transactions = useAccountTransactions(account.id)
  const revisions = useAccountRevisions(account.id)
  const actions = actionsFor(account, rights)

  return (
    <Modal
      title={`${account.accountCode} ${account.displayName}`}
      onClose={onClose}
      size="xl"
      bodyClassName="space-y-6"
      footer={<button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Close</button>}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AccountStatus account={account} />
        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <button key={action} type="button" className={action === 'review' || action === 'submit' ? btnPrimary : btnQuiet}
                onClick={() => onAction(action)}>
                {ACTION_LABEL[action]}
              </button>
            ))}
          </div>
        )}
      </div>
      {account.status === 'INACTIVE' && account.deactivationReason && (
        <p className="text-sm text-muted">Deactivated on {day(account.deactivatedAt)}: {account.deactivationReason}</p>
      )}

      {account.pendingChange && (
        <section className="space-y-2" aria-label="Change waiting for approval">
          <h3 className={heading}>Change waiting for approval</h3>
          <PendingChangeTable account={account} />
        </section>
      )}

      <section className="space-y-3" aria-label="Details">
        <h3 className={heading}>Details</h3>
        <AccountFacts account={account} accounts={accounts} canReveal={rights.reveal} />
      </section>

      <section className="space-y-2" aria-label="Recent transactions">
        <h3 className={heading}>Recent transactions</h3>
        {transactions.isLoading && <p className="text-sm text-muted">Loading…</p>}
        <ErrorNote error={transactions.error} fallback="Could not load the transactions." />
        {transactions.data?.length === 0 && <p className="text-sm text-muted">Nothing has been posted to its ledger account yet.</p>}
        {!!transactions.data?.length && (
          <div className="overflow-x-auto border border-base rounded-xl">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Date</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Entry</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Description</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold text-right">Money in</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold text-right">Money out</th>
                </tr>
              </thead>
              <tbody>
                {transactions.data.map((line, index) => (
                  <tr key={`${line.journalEntryId}-${index}`} className="border-t border-base">
                    <td className="px-3 py-2 whitespace-nowrap">{day(line.entryDate)}</td>
                    <td className="px-3 py-2 font-mono whitespace-nowrap">{line.entryNumber}</td>
                    <td className="px-3 py-2">{line.description}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">{Number(line.moneyIn) ? money(line.moneyIn, account.currency) : ''}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">{Number(line.moneyOut) ? money(line.moneyOut, account.currency) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-1" aria-label="Reconciliation">
        <h3 className={heading}>Reconciliation</h3>
        <p className="text-sm text-muted">
          {account.requiresReconciliation
            ? 'Not reconciled yet. Matching against bank and operator statements arrives in a later phase.'
            : 'Reconciliation is not required for this account.'}
        </p>
      </section>

      <section className="space-y-2" aria-label="History">
        <h3 className={heading}>History</h3>
        {revisions.isLoading && <p className="text-sm text-muted">Loading…</p>}
        <ErrorNote error={revisions.error} fallback="Could not load the history." />
        <ul className="space-y-1.5 text-sm">
          {(revisions.data ?? []).map((revision) => (
            <li key={revision.id} className="text-body">
              {REVISION_LABEL[revision.action] ?? revision.action}
              <span className="text-muted"> · {day(revision.createdAt)} · {revision.changedByName ?? 'A team member'}</span>
              {revision.reason && <span className="block text-xs text-muted">{revision.reason}</span>}
            </li>
          ))}
        </ul>
      </section>
    </Modal>
  )
}
