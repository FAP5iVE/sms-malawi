'use client'

/**
 * apps/web/src/components/settings/finance/ChartOfAccounts.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-01 (Part 5 §4.1: Settings → Finance → Chart of Accounts, list part).
 * [PURPOSE]: The school's list of ledger accounts. Everyone who may see the ledger can read it; Finance adds accounts,
 *   renames the ones that are not wired into the posting rules, and switches accounts off and on. The server decides
 *   what is allowed and says why when it refuses; this screen only hides what the signed-in role cannot use.
 *   Cash, bank, mobile-money and clearing accounts are made from Payment Accounts, not here.
 * [API]: GET /finance-ledger/chart, POST /finance-ledger/chart, PATCH /finance-ledger/chart/:id,
 *        POST /finance-ledger/chart/:id/(deactivate|reactivate)
 */

import { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { useFinanceAccess } from '@/hooks/usePermissions'
import {
  useChartAccounts, useCreateChartAccount, useSetChartAccountActive, useUpdateChartAccount,
  type ChartAccount,
} from '@/hooks/useFinanceLedger'
import {
  CODE_FIRST_DIGIT, LEDGER_ACCOUNT_TYPES, SECTIONS_BY_TYPE, SECTION_LABELS, isRegistryCode,
  type LedgerAccountType, type StatementSection,
} from '@shared/constants/chartOfAccounts'

const inputCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const btnPrimary = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'
const btnQuiet = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-base text-body hover:bg-page transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'

const TYPE_LABEL: Record<LedgerAccountType, string> = {
  ASSET: 'Assets', LIABILITY: 'Liabilities', EQUITY: 'Equity', REVENUE: 'Revenue', EXPENSE: 'Expenses',
}

function money(text: string): string {
  const n = Number(text)
  return Number.isFinite(n) ? n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : text
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

interface FormState {
  code: string
  name: string
  type: LedgerAccountType
  statementSection: StatementSection
  isPostable: boolean
  parentId: string
}
const blankForm = (type: LedgerAccountType = 'EXPENSE'): FormState => ({
  code: CODE_FIRST_DIGIT[type], name: '', type, statementSection: SECTIONS_BY_TYPE[type][0]!, isPostable: true, parentId: '',
})

export function ChartOfAccounts() {
  const finance = useFinanceAccess()
  const canManage = finance.can('chart.manage')

  const [type, setType] = useState<LedgerAccountType | ''>('')
  const [search, setSearch] = useState('')
  const [includeInactive, setIncludeInactive] = useState(false)
  const filter = useMemo(
    () => ({ ...(type ? { type } : {}), includeInactive, search }),
    [type, includeInactive, search],
  )
  const { data, isLoading, error, refetch } = useChartAccounts(filter)
  const headings = useChartAccounts({ includeInactive: false })

  const create = useCreateChartAccount()
  const update = useUpdateChartAccount()
  const setActive = useSetChartAccountActive()

  const [creating, setCreating] = useState<FormState | null>(null)
  const [editing, setEditing] = useState<{ account: ChartAccount; name: string } | null>(null)
  const [switching, setSwitching] = useState<{ account: ChartAccount; reason: string } | null>(null)
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null)

  const accounts = data?.accounts ?? []
  const grouped = useMemo(
    () => LEDGER_ACCOUNT_TYPES.map((t) => ({ type: t, rows: accounts.filter((a) => a.type === t) })).filter((g) => g.rows.length > 0),
    [accounts],
  )
  const possibleParents = (headings.data?.accounts ?? []).filter(
    (a) => !a.isPostable && a.type === creating?.type && !a.parentId,
  )

  function submitCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!creating) return
    setMessage(null)
    create.mutate(
      {
        code: creating.code.trim(), name: creating.name.trim(), type: creating.type,
        statementSection: creating.statementSection, isPostable: creating.isPostable,
        parentId: creating.parentId || null,
      },
      {
        onSuccess: () => { setCreating(null); setMessage({ tone: 'success', text: 'Account added.' }) },
        onError: (err) => setMessage({ tone: 'error', text: messageOf(err, 'Could not add the account.') }),
      },
    )
  }

  function submitRename(e: React.FormEvent) {
    e.preventDefault()
    if (!editing) return
    setMessage(null)
    update.mutate(
      { id: editing.account.id, patch: { name: editing.name.trim() } },
      {
        onSuccess: () => { setEditing(null); setMessage({ tone: 'success', text: 'Account renamed.' }) },
        onError: (err) => setMessage({ tone: 'error', text: messageOf(err, 'Could not rename the account.') }),
      },
    )
  }

  function submitSwitch(e: React.FormEvent) {
    e.preventDefault()
    if (!switching) return
    setMessage(null)
    const turnOn = !switching.account.isActive
    setActive.mutate(
      { id: switching.account.id, active: turnOn, reason: switching.reason.trim() },
      {
        onSuccess: () => { setSwitching(null); setMessage({ tone: 'success', text: turnOn ? 'Account switched on.' : 'Account switched off.' }) },
        onError: (err) => setMessage({ tone: 'error', text: messageOf(err, 'Could not change the account.') }),
      },
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading font-bold text-lg text-brand-navy">Chart of accounts</h2>
          <p className="text-sm text-muted mt-0.5 max-w-2xl">
            Every account the school keeps books in. Accounts marked “Posting rule” are used by automatic postings and
            cannot be renamed or switched off. Cash, bank and mobile-money accounts are added under Payment Accounts.
          </p>
        </div>
        {canManage && !creating && (
          <button type="button" className={btnPrimary} onClick={() => { setCreating(blankForm()); setMessage(null) }}>
            Add account
          </button>
        )}
      </div>

      {!canManage && <p className="text-sm text-muted">Only Finance can change the chart of accounts.</p>}
      {message && (
        <p className={`text-sm ${message.tone === 'error' ? 'text-tone-coral' : 'text-body'}`} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {canManage && creating && (
        <form onSubmit={submitCreate} className="border border-base rounded-xl p-4 space-y-4" aria-label="Add account">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
            <div>
              <label htmlFor="coa-type" className="block text-xs font-heading font-semibold text-muted mb-1.5">Type</label>
              <select
                id="coa-type" className={inputCls} value={creating.type}
                onChange={(e) => setCreating(blankForm(e.target.value as LedgerAccountType))}
              >
                {LEDGER_ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="coa-code" className="block text-xs font-heading font-semibold text-muted mb-1.5">Code</label>
              <input
                id="coa-code" className={inputCls} inputMode="numeric" maxLength={4} required value={creating.code}
                onChange={(e) => setCreating({ ...creating, code: e.target.value.replace(/\D/g, '') })}
              />
              <p className="text-xs text-muted mt-1">
                Four digits starting with {CODE_FIRST_DIGIT[creating.type]}.
                {creating.code.length === 4 && isRegistryCode(creating.code) && (
                  <span className="text-tone-coral"> This range is for payment accounts.</span>
                )}
              </p>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="coa-name" className="block text-xs font-heading font-semibold text-muted mb-1.5">Name</label>
              <input
                id="coa-name" className={inputCls} maxLength={120} required value={creating.name}
                onChange={(e) => setCreating({ ...creating, name: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="coa-section" className="block text-xs font-heading font-semibold text-muted mb-1.5">Shown in the statements as</label>
              <select
                id="coa-section" className={inputCls} value={creating.statementSection}
                onChange={(e) => setCreating({ ...creating, statementSection: e.target.value as StatementSection })}
              >
                {SECTIONS_BY_TYPE[creating.type].map((s) => <option key={s} value={s}>{SECTION_LABELS[s]}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="coa-parent" className="block text-xs font-heading font-semibold text-muted mb-1.5">Under heading (optional)</label>
              <select
                id="coa-parent" className={inputCls} value={creating.parentId}
                onChange={(e) => setCreating({ ...creating, parentId: e.target.value })}
              >
                <option value="">None</option>
                {possibleParents.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-body sm:col-span-2 min-h-[44px]">
              <input
                type="checkbox" checked={!creating.isPostable}
                onChange={(e) => setCreating({ ...creating, isPostable: !e.target.checked })}
              />
              This is a heading that only groups other accounts (it cannot take postings)
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={create.isPending || creating.name.trim() === '' || creating.code.length !== 4}>
              {create.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Adding…</> : 'Add account'}
            </button>
            <button type="button" className={btnQuiet} disabled={create.isPending} onClick={() => setCreating(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-48">
          <label htmlFor="coa-filter-type" className="block text-xs font-heading font-semibold text-muted mb-1.5">Type</label>
          <select id="coa-filter-type" className={inputCls} value={type} onChange={(e) => setType(e.target.value as LedgerAccountType | '')}>
            <option value="">All types</option>
            {LEDGER_ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </div>
        <div className="w-full sm:w-64">
          <label htmlFor="coa-search" className="block text-xs font-heading font-semibold text-muted mb-1.5">Search</label>
          <input id="coa-search" className={inputCls} placeholder="Code or name" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm text-body min-h-[44px]">
          <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
          Show switched-off accounts
        </label>
      </div>

      {isLoading && <div className="flex items-center gap-2 text-muted text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>}
      {error && (
        <div className="space-y-3">
          <p className="text-sm text-tone-coral">{messageOf(error, 'Could not load the chart of accounts.')}</p>
          <button type="button" className={btnQuiet} onClick={() => void refetch()}>Try again</button>
        </div>
      )}
      {!isLoading && !error && accounts.length === 0 && (
        <p className="text-sm text-muted">No accounts match. Clear the search or show switched-off accounts.</p>
      )}

      {grouped.map((group) => (
        <section key={group.type} aria-label={TYPE_LABEL[group.type]} className="space-y-2">
          <h3 className="font-heading font-semibold text-sm text-body">{TYPE_LABEL[group.type]}</h3>
          <div className="overflow-x-auto border border-base rounded-xl">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Code</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Name</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Shown as</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold text-right">Balance</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Status</th>
                  {canManage && <th scope="col" className="px-3 py-2 font-heading font-semibold"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-base,theme(colors.gray.200))]">
                {group.rows.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2 font-mono text-body">{a.code}</td>
                    <td className="px-3 py-2 text-body">
                      <span className={a.parentId ? 'pl-4' : ''}>{a.name}</span>
                      {a.parentCode && <span className="block text-xs text-muted pl-4">Under {a.parentCode}</span>}
                    </td>
                    <td className="px-3 py-2 text-muted">{a.statementSection ? SECTION_LABELS[a.statementSection] : '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{a.isPostable ? money(a.balance) : '—'}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1.5">
                        <StatusText tone={a.isActive ? 'success' : 'neutral'}>{a.isActive ? 'Active' : 'Switched off'}</StatusText>
                        {a.isSystem && <StatusText tone="neutral">Posting rule</StatusText>}
                        {!a.isPostable && <StatusText tone="neutral">Heading</StatusText>}
                      </div>
                    </td>
                    {canManage && (
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-2 justify-end">
                          {!a.isSystem && (
                            <button type="button" className={btnQuiet} onClick={() => { setEditing({ account: a, name: a.name }); setMessage(null) }}>
                              Rename
                            </button>
                          )}
                          {(!a.isSystem || !a.isActive) && (
                            <button type="button" className={btnQuiet} onClick={() => { setSwitching({ account: a, reason: '' }); setMessage(null) }}>
                              {a.isActive ? 'Switch off' : 'Switch on'}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {canManage && editing && (
        <form onSubmit={submitRename} className="border border-base rounded-xl p-4 space-y-3 max-w-xl" aria-label={`Rename account ${editing.account.code}`}>
          <label htmlFor="coa-rename" className="block text-xs font-heading font-semibold text-muted">New name for account {editing.account.code}</label>
          <input id="coa-rename" className={inputCls} maxLength={120} required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={update.isPending || editing.name.trim() === '' || editing.name.trim() === editing.account.name}>
              {update.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : 'Save name'}
            </button>
            <button type="button" className={btnQuiet} disabled={update.isPending} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {canManage && switching && (
        <form onSubmit={submitSwitch} className="border border-base rounded-xl p-4 space-y-3 max-w-xl" aria-label={`Switch ${switching.account.isActive ? 'off' : 'on'} account ${switching.account.code}`}>
          <label htmlFor="coa-reason" className="block text-xs font-heading font-semibold text-muted">
            Why switch {switching.account.isActive ? 'off' : 'on'} account {switching.account.code}?
          </label>
          <textarea id="coa-reason" className={inputCls} rows={2} maxLength={500} required value={switching.reason} onChange={(e) => setSwitching({ ...switching, reason: e.target.value })} />
          {switching.account.isActive && (
            <p className="text-xs text-muted">
              A switched-off account keeps its history but takes no new postings. It needs a zero balance and nothing mapped to it.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={setActive.isPending || switching.reason.trim() === ''}>
              {setActive.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : switching.account.isActive ? 'Switch off' : 'Switch on'}
            </button>
            <button type="button" className={btnQuiet} disabled={setActive.isPending} onClick={() => setSwitching(null)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}
