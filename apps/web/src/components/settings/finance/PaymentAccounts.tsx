'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccounts.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: Settings → Finance → Payment Accounts).
 * [PURPOSE]: The school's bank, mobile money, cash and clearing accounts, grouped by kind, with filters. Finance adds
 *   and submits; High Rank approves; Admin reads. Nothing here needs a deployment: a new account is data.
 *   [P2-06] The opening balance of an account is opened from its detail panel.
 * [API]: GET /finances/financial-accounts, POST /:id/submit; the other changes are in the dialogs.
 */

import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { useFinanceAccess } from '@/hooks/usePermissions'
import {
  useFinancialAccounts, useSubmitFinancialAccount,
  type AccountLifecycleAction, type FinancialAccount,
} from '@/hooks/useFinancialAccounts'
import { apiFetch } from '@/lib/api-client'
import {
  FINANCIAL_ACCOUNT_CATEGORIES, FINANCIAL_ACCOUNT_STATUSES,
  type FinancialAccountCategory, type FinancialAccountStatus,
} from '@shared/schemas/finance'
import { PaymentAccountsDetail, actionsFor, ACTION_LABEL, type AccountAction } from './PaymentAccountsDetail'
import { AccountLifecycleDialog, AccountReviewDialog } from './PaymentAccountsDialogs'
import { PaymentAccountsForm } from './PaymentAccountsForm'
import { PaymentAccountsOpeningBalance } from './PaymentAccountsOpeningBalance'
import {
  AccountStatus, CATEGORY_LABEL, ErrorNote, btnPrimary, btnQuiet, inputCls, money,
} from './PaymentAccountsShared'

const STATUS_LABEL: Record<FinancialAccountStatus, string> = {
  DRAFT: 'Draft', ACTIVE: 'Active', INACTIVE: 'Inactive', ARCHIVED: 'Archived',
}

export const EMPTY_TEXT =
  'No payment accounts yet — add the school’s real bank, wallet and cash accounts. Payments cannot be recorded until at least one active account exists for the method used.'

type Open =
  | { kind: 'form'; account: FinancialAccount | null }
  | { kind: 'submit' | 'review' | 'openingBalance'; id: string }
  | { kind: 'lifecycle'; id: string; action: AccountLifecycleAction }
  | null

/** Whether changes can be saved at all: the registry is behind finance.v2.accountsRegistry. */
function useRegistrySwitch(): boolean | undefined {
  const query = useQuery({
    queryKey: ['settings', 'finance', 'rollout'],
    queryFn: () => apiFetch<{ modules: Array<{ module: string; enabled: boolean }> }>('/settings/finance/rollout'),
    staleTime: 60_000,
  })
  return query.data?.modules.find((row) => row.module === 'accountsRegistry')?.enabled
}

export function PaymentAccounts() {
  const finance = useFinanceAccess()
  const rights = {
    manage: finance.can('financialAccount.manage'),
    approve: finance.can('financialAccount.approve'),
    reveal: finance.can('financialAccount.viewDetails'),
    openingView: finance.can('openingBalance.view'),
  }
  const openingRights = { prepare: finance.can('openingBalance.prepare'), approve: finance.can('openingBalance.approve') }
  const { data, isLoading, error, refetch } = useFinancialAccounts()
  const submit = useSubmitFinancialAccount()
  const switchedOn = useRegistrySwitch()

  const [category, setCategory] = useState<FinancialAccountCategory | ''>('')
  const [status, setStatus] = useState<FinancialAccountStatus | ''>('')
  const [provider, setProvider] = useState('')
  const [search, setSearch] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [open, setOpen] = useState<Open>(null)
  const [message, setMessage] = useState<string | null>(null)

  const accounts = useMemo(() => data ?? [], [data])
  const providers = useMemo(
    () => [...new Set(accounts.map((a) => a.providerName).filter((name): name is string => !!name))].sort(),
    [accounts],
  )
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((a) =>
      (!category || a.category === category)
      && (status ? a.status === status : a.status !== 'ARCHIVED')
      && (!provider || a.providerName === provider)
      && (!q || [a.accountCode, a.displayName, a.providerName, a.registeredName, a.accountNumberMasked, a.ledgerAccountCode]
        .some((value) => value?.toLowerCase().includes(q))))
  }, [accounts, category, status, provider, search])

  const detail = accounts.find((a) => a.id === detailId) ?? null
  const target = open && open.kind !== 'form' ? accounts.find((a) => a.id === open.id) ?? null : null

  const done = (text: string) => {
    setOpen(null)
    setMessage(text)
  }

  function act(account: FinancialAccount, action: AccountAction) {
    setMessage(null)
    submit.reset()
    if (action === 'edit') setOpen({ kind: 'form', account })
    else if (action === 'submit' || action === 'review' || action === 'openingBalance') setOpen({ kind: action, id: account.id })
    else setOpen({ kind: 'lifecycle', id: account.id, action })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading font-bold text-lg text-brand-navy">Payment accounts</h2>
          <p className="text-sm text-muted mt-0.5 max-w-2xl">
            The school’s real bank, mobile money, cash and clearing accounts. Finance adds an account and High Rank approves
            it; only approved, active accounts are offered when money is recorded.
          </p>
        </div>
        {rights.manage && (
          <button type="button" className={btnPrimary} onClick={() => { setMessage(null); setOpen({ kind: 'form', account: null }) }}>
            <Plus className="w-4 h-4" /> Add account
          </button>
        )}
      </div>

      {switchedOn === false && (
        <p role="status" className="text-sm text-muted border border-base rounded-xl p-3">
          The accounts registry is not switched on, so changes cannot be saved yet. It is switched on under Feature rollout.
        </p>
      )}
      {message && <p role="status" className="text-sm text-body">{message}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <input aria-label="Search accounts" className={inputCls} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Filter by kind" className={inputCls} value={category} onChange={(e) => setCategory(e.target.value as FinancialAccountCategory | '')}>
          <option value="">All kinds</option>
          {FINANCIAL_ACCOUNT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
        </select>
        <select aria-label="Filter by bank or operator" className={inputCls} value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="">All banks and operators</option>
          {providers.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select aria-label="Filter by status" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as FinancialAccountStatus | '')}>
          <option value="">All but archived</option>
          {FINANCIAL_ACCOUNT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
      </div>

      {isLoading && (
        <div aria-busy="true" aria-label="Loading payment accounts" className="space-y-2">
          {[0, 1, 2].map((row) => <div key={row} className="h-12 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />)}
        </div>
      )}
      {error && (
        <div className="space-y-3">
          <ErrorNote error={error} fallback="Could not load the payment accounts." />
          <button type="button" className={btnQuiet} onClick={() => void refetch()}>Try again</button>
        </div>
      )}
      {data && accounts.length === 0 && <p className="text-sm text-body max-w-2xl">{EMPTY_TEXT}</p>}
      {accounts.length > 0 && shown.length === 0 && <p className="text-sm text-muted">No accounts match these filters.</p>}

      {FINANCIAL_ACCOUNT_CATEGORIES.map((group) => {
        const rows = shown.filter((a) => a.category === group)
        if (rows.length === 0) return null
        return (
          <section key={group} aria-label={CATEGORY_LABEL[group]} className="space-y-2">
            <h3 className="font-heading font-semibold text-sm text-body">{CATEGORY_LABEL[group]}</h3>
            <div className="overflow-x-auto border border-base rounded-xl">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted">
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Name</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Bank or operator</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Number</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Ledger account</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Status</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold text-right">Ledger balance</th>
                    <th scope="col" className="px-3 py-2 font-heading font-semibold">Last reconciled</th>
                    <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => {
                    const next = actionsFor(a, rights).find((action) => action === 'review' || action === 'submit')
                    return (
                      <tr key={a.id} className="border-t border-base">
                        <td className="px-3 py-2 text-body">
                          {a.displayName}
                          <span className="block text-xs text-muted font-mono">{a.accountCode}</span>
                        </td>
                        <td className="px-3 py-2">{a.providerName ?? <span className="text-muted">—</span>}</td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{a.accountNumberMasked ?? <span className="text-muted">—</span>}</td>
                        <td className="px-3 py-2"><span className="font-mono">{a.ledgerAccountCode}</span> — {a.ledgerAccountName}</td>
                        <td className="px-3 py-2"><AccountStatus account={a} /></td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">{money(a.ledgerBalance, a.currency)}</td>
                        <td className="px-3 py-2 text-muted whitespace-nowrap">{a.requiresReconciliation ? 'Not yet' : 'Not required'}</td>
                        <td className="px-3 py-2">
                          <div className="flex gap-2 justify-end">
                            {next && (
                              <button type="button" className={btnQuiet} onClick={() => act(a, next)} aria-label={`${ACTION_LABEL[next]}: ${a.displayName}`}>
                                {ACTION_LABEL[next]}
                              </button>
                            )}
                            <button type="button" className={btnQuiet} onClick={() => { setMessage(null); setDetailId(a.id) }} aria-label={`View ${a.displayName}`}>
                              View
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}

      <ErrorNote error={submit.error} fallback="Could not submit the account." />

      {detail && (
        <PaymentAccountsDetail account={detail} accounts={accounts} rights={rights}
          onAction={(action) => act(detail, action)} onClose={() => setDetailId(null)} />
      )}

      {open?.kind === 'form' && (
        <PaymentAccountsForm account={open.account} accounts={accounts} onClose={() => setOpen(null)} onSaved={done} />
      )}
      {open?.kind === 'review' && target && (
        <AccountReviewDialog account={target} accounts={accounts} canReveal={rights.reveal} onClose={() => setOpen(null)} onDone={done} />
      )}
      {open?.kind === 'lifecycle' && target && (
        <AccountLifecycleDialog account={target} action={open.action} onClose={() => setOpen(null)}
          onDone={(text) => { done(text); if (open.action === 'archive') setDetailId(null) }} />
      )}
      {open?.kind === 'openingBalance' && target && (
        <PaymentAccountsOpeningBalance account={target} rights={openingRights} onClose={() => setOpen(null)} onDone={done} />
      )}
      <ConfirmDialog
        open={open?.kind === 'submit' && target !== null}
        title={`Submit ${target?.displayName ?? 'this account'} for approval?`}
        description="High Rank will see every detail and approve it or send it back. Editing it afterwards withdraws it."
        confirmLabel="Submit for approval"
        confirming={submit.isPending}
        confirmingLabel="Submitting…"
        onCancel={() => setOpen(null)}
        onConfirm={() => {
          if (!target) return
          submit.mutate(target.id, {
            onSuccess: () => done(`${target.accountCode} ${target.displayName} is waiting for approval.`),
            onError: () => setOpen(null),
          })
        }}
      />
    </div>
  )
}
