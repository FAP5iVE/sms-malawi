'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsForm.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: add/edit form that changes with the kind of account).
 * [PURPOSE]: Add a payment account, or edit one. Bank and mobile money accounts are checked for a number that is
 *   already registered as soon as the number is typed. A change to bank details of an account that has left draft asks
 *   why, because it waits for an approver. The number is write-only: the stored one is never put back into the field.
 * [API]: POST /finances/financial-accounts, PATCH /:id, POST /check-duplicate, GET /providers, GET /finance-ledger/chart
 */

import { useMemo, useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StaffSelect } from '@/components/shared/StaffSelect'
import { useChartAccounts } from '@/hooks/useFinanceLedger'
import {
  useCheckDuplicateAccount, useCreateFinancialAccount, useFinancialProviders, useUpdateFinancialAccount,
  type DuplicateCheck, type FinancialAccount,
} from '@/hooks/useFinancialAccounts'
import {
  FINANCIAL_ACCOUNT_CATEGORIES, FINANCIAL_ACCOUNT_USES, METHODS_BY_FINANCIAL_CATEGORY,
  type FinancialAccountCategory,
} from '@shared/schemas/finance'
import {
  blankAccountForm, formFromAccount, hasAccountNumber, needsReason, showsField, toCreatePayload, toUpdatePayload,
  type AccountFormState,
} from './PaymentAccountsFormModel'
import {
  CATEGORY_LABEL, ErrorNote, METHOD_LABEL, USE_LABEL, inputCls, labelCls,
} from './PaymentAccountsShared'

interface Props {
  /** null = a new account. */
  account: FinancialAccount | null
  accounts: readonly FinancialAccount[]
  onClose: () => void
  onSaved: (message: string) => void
}

export function PaymentAccountsForm({ account, accounts, onClose, onSaved }: Props) {
  const [form, setForm] = useState<AccountFormState>(() => (account ? formFromAccount(account) : blankAccountForm()))
  const [duplicate, setDuplicate] = useState<DuplicateCheck | null>(null)
  const [nothing, setNothing] = useState(false)
  const create = useCreateFinancialAccount()
  const update = useUpdateFinancialAccount()
  const check = useCheckDuplicateAccount()
  const providers = useFinancialProviders()
  const assets = useChartAccounts({ type: 'ASSET' })

  const category = form.category
  const shows = (field: Parameters<typeof showsField>[1]) => showsField(category, field)
  const set = <K extends keyof AccountFormState>(key: K, value: AccountFormState[K]) => {
    setNothing(false)
    setForm((previous) => ({ ...previous, [key]: value }))
  }
  const toggle = (key: 'supportedMethods' | 'allowedUses', value: string) => {
    const current = form[key] as string[]
    set(key, (current.includes(value) ? current.filter((v) => v !== value) : [...current, value]) as never)
  }

  const providerList = providers.data ?? []
  const patch = account ? toUpdatePayload(form, account, providerList) : null
  const askReason = account !== null && patch !== null && needsReason(patch, account)
  const saving = create.isPending || update.isPending

  const ledgerChoices = useMemo(() => {
    const taken = new Set(accounts.filter((a) => a.id !== account?.id).map((a) => a.ledgerAccountId))
    return (assets.data?.accounts ?? []).filter((a) => a.isActive && a.isPostable && !taken.has(a.id))
  }, [assets.data, accounts, account])
  const settlementChoices = accounts.filter((a) => a.id !== account?.id && a.status !== 'ARCHIVED' && a.category !== 'CLEARING')

  function checkNumber() {
    setDuplicate(null)
    if (!hasAccountNumber(category) || !form.accountNumber.trim()) return
    check.mutate(
      {
        category,
        providerName: form.providerName.trim() || null,
        accountNumber: form.accountNumber.trim(),
        ...(account ? { excludeId: account.id } : {}),
      },
      { onSuccess: setDuplicate },
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!account) {
      create.mutate(toCreatePayload(form, providerList), {
        onSuccess: (made) => onSaved(`${made.accountCode} ${made.displayName} saved as a draft. Submit it for approval when it is complete.`),
      })
      return
    }
    const changes = toUpdatePayload(form, account, providerList)
    if (Object.keys(changes).length === 0) {
      setNothing(true)
      return
    }
    update.mutate({ id: account.id, patch: changes }, {
      onSuccess: () => onSaved(askReason ? 'Change sent for approval. The account keeps its current details until then.' : 'Account saved.'),
    })
  }

  return (
    <Modal
      title={account ? `Edit ${account.displayName}` : 'Add a payment account'}
      onClose={onClose}
      size="lg"
      busy={saving}
      onSubmit={submit}
      bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={saving || (askReason && !form.reason.trim())}>
            {saving ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : account ? (askReason ? 'Send change for approval' : 'Save changes') : 'Save draft'}
          </button>
        </>
      }
    >
      {!account && (
        <div>
          <label htmlFor="pa-category" className={labelCls}>Kind of account</label>
          <select id="pa-category" className={inputCls} value={category}
            onChange={(e) => {
              const next = e.target.value as FinancialAccountCategory
              setDuplicate(null)
              setForm((previous) => ({
                ...blankAccountForm(next), displayName: previous.displayName, purpose: previous.purpose, currency: previous.currency,
              }))
            }}>
            {FINANCIAL_ACCOUNT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
        </div>
      )}

      <div>
        <label htmlFor="pa-name" className={labelCls}>Name staff will see</label>
        <input id="pa-name" className={inputCls} required maxLength={120} value={form.displayName}
          onChange={(e) => set('displayName', e.target.value)} placeholder="e.g. Fees collection account" />
      </div>

      {shows('provider') && (
        <div>
          <label htmlFor="pa-provider" className={labelCls}>
            {category === 'BANK' ? 'Bank' : category === 'MOBILE_MONEY' ? 'Mobile money operator' : 'Channel or provider'}
          </label>
          <input id="pa-provider" className={inputCls} list="pa-providers" maxLength={120} value={form.providerName}
            disabled={account !== null && category === 'CLEARING'}
            onChange={(e) => set('providerName', e.target.value)} onBlur={checkNumber} />
          <datalist id="pa-providers">
            {providerList.filter((p) => p.category === category).map((p) => <option key={p.id} value={p.name} />)}
          </datalist>
          <p className="text-xs text-muted mt-1">Pick a suggestion or type the name.</p>
        </div>
      )}

      {shows('registeredName') && (
        <div>
          <label htmlFor="pa-registered" className={labelCls}>Name the account is registered in</label>
          <input id="pa-registered" className={inputCls} maxLength={160} value={form.registeredName}
            onChange={(e) => set('registeredName', e.target.value)} />
        </div>
      )}

      {shows('accountNumber') && (
        <div>
          <label htmlFor="pa-number" className={labelCls}>{category === 'BANK' ? 'Account number' : 'Wallet number'}</label>
          <input id="pa-number" className={`${inputCls} font-mono`} maxLength={60} autoComplete="off" inputMode={category === 'BANK' ? 'text' : 'tel'}
            value={form.accountNumber}
            onChange={(e) => { set('accountNumber', e.target.value); setDuplicate(null) }} onBlur={checkNumber}
            placeholder={account?.accountNumberMasked ? `Leave blank to keep ${account.accountNumberMasked}` : ''} />
          {check.isPending && <p className="text-xs text-muted mt-1">Checking whether this number is already registered…</p>}
          {duplicate?.duplicate && (
            <p role="alert" className="text-sm text-tone-coral mt-1">
              That number is already registered as {duplicate.account.accountCode} {duplicate.account.displayName}{' '}
              ({duplicate.account.accountNumberMasked}, {duplicate.account.status.toLowerCase()}).
            </p>
          )}
          <ErrorNote error={check.error} fallback="Could not check the number." />
        </div>
      )}

      {shows('branch') && (
        <div>
          <label htmlFor="pa-branch" className={labelCls}>Branch (optional)</label>
          <input id="pa-branch" className={inputCls} maxLength={120} value={form.branch} onChange={(e) => set('branch', e.target.value)} />
        </div>
      )}

      {shows('location') && (
        <div>
          <label htmlFor="pa-location" className={labelCls}>Where the cash is kept</label>
          <input id="pa-location" className={inputCls} maxLength={160} value={form.location} onChange={(e) => set('location', e.target.value)} />
        </div>
      )}

      {shows('custodian') && (
        <div>
          <label htmlFor="pa-custodian" className={labelCls}>Custodian (who holds the cash)</label>
          <StaffSelect id="pa-custodian" value={form.custodianStaffId} onChange={(id) => set('custodianStaffId', id)} />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label htmlFor="pa-currency" className={labelCls}>Currency</label>
          <input id="pa-currency" className={inputCls} required pattern="[A-Za-z]{3}" maxLength={3} value={form.currency}
            onChange={(e) => set('currency', e.target.value.toUpperCase())} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="pa-purpose" className={labelCls}>Purpose (optional)</label>
          <input id="pa-purpose" className={inputCls} maxLength={200} value={form.purpose} onChange={(e) => set('purpose', e.target.value)} />
        </div>
      </div>

      <fieldset>
        <legend className={labelCls}>Payment methods it takes</legend>
        <div className="flex flex-wrap gap-x-5">
          {METHODS_BY_FINANCIAL_CATEGORY[category].map((method) => (
            <label key={method} className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="checkbox" checked={form.supportedMethods.includes(method)} onChange={() => toggle('supportedMethods', method)} />
              {METHOD_LABEL[method] ?? method}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className={labelCls}>What it is used for</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5">
          {FINANCIAL_ACCOUNT_USES.map((use) => (
            <label key={use} className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="checkbox" checked={form.allowedUses.includes(use)} onChange={() => toggle('allowedUses', use)} />
              {USE_LABEL[use]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className={labelCls}>Ledger account (where its balance is kept)</legend>
        {!account && (
          <div className="flex flex-wrap gap-x-5">
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pa-ledger-mode" checked={form.ledgerMode === 'create'} onChange={() => set('ledgerMode', 'create')} />
              Create a new one
            </label>
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pa-ledger-mode" checked={form.ledgerMode === 'existing'} onChange={() => set('ledgerMode', 'existing')} />
              Use one already on the chart
            </label>
          </div>
        )}
        {form.ledgerMode === 'existing' && (
          <>
            <select aria-label="Ledger account" className={inputCls} required value={form.ledgerAccountId}
              onChange={(e) => set('ledgerAccountId', e.target.value)}>
              <option value="">Choose an asset account</option>
              {ledgerChoices.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
            {account && <p className="text-xs text-muted">The link can move only while the current ledger account has no postings.</p>}
          </>
        )}
      </fieldset>

      {shows('settlement') && (
        <fieldset className="space-y-3 border border-base rounded-xl p-3">
          <legend className={labelCls}>Settlement</legend>
          <div>
            <label htmlFor="pa-settles" className={labelCls}>
              Money moves on to{category === 'CLEARING' ? '' : ' (optional)'}
            </label>
            <select id="pa-settles" className={inputCls} value={form.settlementAccountId} onChange={(e) => set('settlementAccountId', e.target.value)}>
              <option value="">No account chosen</option>
              {settlementChoices.map((a) => <option key={a.id} value={a.id}>{a.accountCode} {a.displayName}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="pa-delay" className={labelCls}>Delay in days</label>
              <input id="pa-delay" type="number" min={0} max={60} step={1} className={inputCls} value={form.settlementDelayDays}
                onChange={(e) => set('settlementDelayDays', e.target.value)} />
            </div>
            <div>
              <label htmlFor="pa-fee-percent" className={labelCls}>Fee (%)</label>
              <input id="pa-fee-percent" type="number" min={0} max={100} step="0.01" className={inputCls} value={form.feePercent}
                onChange={(e) => set('feePercent', e.target.value)} />
            </div>
            <div>
              <label htmlFor="pa-fee-flat" className={labelCls}>Flat fee</label>
              <input id="pa-fee-flat" type="number" min={0} step="0.01" className={inputCls} value={form.feeFlat}
                onChange={(e) => set('feeFlat', e.target.value)} />
            </div>
          </div>
          <div>
            <label htmlFor="pa-fee-note" className={labelCls}>Fee note (optional)</label>
            <input id="pa-fee-note" className={inputCls} maxLength={200} value={form.feeNote} onChange={(e) => set('feeNote', e.target.value)} />
          </div>
        </fieldset>
      )}

      {shows('reconciliationToggle') && (
        <label className="flex items-center gap-2 text-sm min-h-[44px]">
          <input type="checkbox" checked={!form.requiresReconciliation} onChange={(e) => set('requiresReconciliation', !e.target.checked)} />
          Reconciliation not required
        </label>
      )}

      {shows('openingBalanceDate') && !account?.openingEntryId && (
        <div>
          <label htmlFor="pa-opening-date" className={labelCls}>Planned opening balance date (optional)</label>
          <input id="pa-opening-date" type="date" className={inputCls} value={form.openingBalanceDate}
            onChange={(e) => set('openingBalanceDate', e.target.value)} />
          <p className="text-xs text-muted mt-1">The balance itself is entered after the account is approved.</p>
        </div>
      )}

      <div>
        <label htmlFor="pa-description" className={labelCls}>Notes (optional)</label>
        <textarea id="pa-description" className={inputCls} rows={2} maxLength={1000} value={form.description}
          onChange={(e) => set('description', e.target.value)} />
      </div>

      {askReason && (
        <div>
          <label htmlFor="pa-reason" className={labelCls}>Why are these bank details changing?</label>
          <textarea id="pa-reason" className={inputCls} rows={2} maxLength={500} required value={form.reason}
            onChange={(e) => set('reason', e.target.value)} />
          <p className="text-xs text-muted mt-1">An approver sees this. The account keeps its current details until they decide.</p>
        </div>
      )}

      {nothing && <p role="alert" className="text-sm text-muted">Nothing has changed.</p>}
      <ErrorNote error={create.error ?? update.error} fallback="Could not save the account." />
    </Modal>
  )
}
