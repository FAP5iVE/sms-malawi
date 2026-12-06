'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsShared.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §2 and §4.1).
 * [PURPOSE]: Labels, formats and small pieces the Payment Accounts screens share: the masked account number with its
 *   audited "Show number" button, the status in words, and the message for a server that is not ready (no finance data
 *   key, or the registry not switched on).
 */

import { useEffect, useState } from 'react'
import { Eye, EyeOff, Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { useRevealAccountNumber, type FinancialAccount } from '@/hooks/useFinancialAccounts'
import { ApiError } from '@/lib/api-client'
import { formatMWK } from '@shared/constants/malawi'
import type { FinancialAccountCategory, FinancialAccountUse } from '@shared/schemas/finance'

export const inputCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
export const labelCls = 'block text-xs font-heading font-semibold text-muted mb-1.5'
export const btnPrimary = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'
export const btnQuiet = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-base text-body hover:bg-page transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'

export const CATEGORY_LABEL: Record<FinancialAccountCategory, string> = {
  BANK: 'Bank', MOBILE_MONEY: 'Mobile money', CASH: 'Cash', CLEARING: 'Clearing',
}

export const METHOD_LABEL: Record<string, string> = {
  BANK_TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', POS_CARD: 'Card (POS)', MOBILE_MONEY: 'Mobile money',
  AIRTEL_MONEY: 'Airtel Money', TNM_MPAMBA: 'TNM Mpamba', CASH: 'Cash',
}

export const USE_LABEL: Record<FinancialAccountUse, string> = {
  RECEIVE_STUDENT_PAYMENTS: 'Receive student fees',
  RECEIVE_FINES: 'Receive library fines',
  RECEIVE_SPONSOR_FUNDS: 'Receive sponsor funds',
  PAY_EXPENSES: 'Pay expenses',
  PAY_SUPPLIERS: 'Pay suppliers',
  PAY_PAYROLL: 'Pay salaries',
  PAY_STATUTORY: 'Pay PAYE and pension',
  DISBURSE_LOANS: 'Pay out staff loans',
  TRANSFERS: 'Move money between accounts',
  REFUNDS: 'Pay refunds',
}

/** "MWK 1,250,000.00" from the server's two-decimal text. */
export function money(value: string | number, currency = 'MWK'): string {
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  if (currency === 'MWK') return formatMWK(n)
  return `${currency} ${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export const day = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''

export const messageOf = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback)

/** The server's machine code ("NOT_CONFIGURED", "ARCHIVE_BLOCKED", …) and any details sent with it. */
export function errorInfo(err: unknown): { code: string | null; details: Record<string, unknown> } {
  const body = err instanceof ApiError ? (err.details as { code?: string; details?: Record<string, unknown> } | undefined) : undefined
  return { code: body?.code ?? null, details: body?.details ?? {} }
}

/** An error in words. "Not configured" is a setup step for the owner, not a failure, so it is set apart. */
export function ErrorNote({ error, fallback }: { error: unknown; fallback: string }) {
  if (!error) return null
  if (errorInfo(error).code === 'NOT_CONFIGURED') {
    return (
      <div role="alert" className="border border-base rounded-xl p-3 text-sm text-body">
        <p className="font-heading font-semibold">Not set up yet</p>
        <p className="text-muted mt-0.5">{messageOf(error, fallback)}</p>
      </div>
    )
  }
  return <p role="alert" className="text-sm text-tone-coral">{messageOf(error, fallback)}</p>
}

export function AccountStatus({ account }: { account: FinancialAccount }) {
  if (account.status === 'DRAFT') {
    return account.submittedAt
      ? <StatusText tone="warning">Waiting for approval</StatusText>
      : <StatusText tone="neutral">Draft</StatusText>
  }
  return (
    <span className="inline-flex flex-col">
      {account.status === 'ACTIVE' && <StatusText tone="success">Active</StatusText>}
      {account.status === 'INACTIVE' && <StatusText tone="neutral">Inactive</StatusText>}
      {account.status === 'ARCHIVED' && <StatusText tone="neutral">Archived</StatusText>}
      {account.pendingChange && <StatusText tone="warning">Change waiting</StatusText>}
    </span>
  )
}

/** How long a revealed number stays on screen. */
const REVEAL_MS = 30_000

/**
 * "••••1234", with a button for whoever may see the whole number. Showing it is recorded in the audit log. The number
 * is held in this component only and hidden again after 30 seconds.
 */
export function MaskedAccountNumber({ account, canReveal }: { account: FinancialAccount; canReveal: boolean }) {
  const reveal = useRevealAccountNumber()
  const [shown, setShown] = useState<string | null>(null)

  useEffect(() => {
    if (shown === null) return
    const timer = setTimeout(() => setShown(null), REVEAL_MS)
    return () => clearTimeout(timer)
  }, [shown])

  if (!account.accountNumberMasked) return <span className="text-muted">—</span>

  function toggle() {
    if (shown !== null) {
      setShown(null)
      return
    }
    reveal.mutate(account.id, {
      onSuccess: (result) => { setShown(result.accountNumber); reveal.reset() },
    })
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="font-mono">{shown ?? account.accountNumberMasked}</span>
        {canReveal && (
          <button type="button" className={btnQuiet} disabled={reveal.isPending} onClick={toggle}
            aria-label={`${shown === null ? 'Show' : 'Hide'} the full number of ${account.displayName}`}>
            {reveal.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : shown === null ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
            {shown === null ? 'Show number' : 'Hide'}
          </button>
        )}
      </span>
      {shown !== null && <span className="text-xs text-muted">Recorded in the audit log. Hides again in 30 seconds.</span>}
      <ErrorNote error={reveal.error} fallback="Could not show the number." />
    </span>
  )
}
