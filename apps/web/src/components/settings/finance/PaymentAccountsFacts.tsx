'use client'

/**
 * apps/web/src/components/settings/finance/PaymentAccountsFacts.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-04 (Part 5 §4.1: masked details; an approver sees the full difference).
 * [PURPOSE]: One account's details as label and value, and a pending change as "now → proposed". Used by the detail
 *   panel and by the approval dialog, so what is approved is what is shown.
 */

import { useStaffPicker } from '@/hooks/useHR'
import { useChartAccounts } from '@/hooks/useFinanceLedger'
import type { FinancialAccount } from '@/hooks/useFinancialAccounts'
import type { FinancialAccountUse } from '@shared/schemas/finance'
import { showsField } from './PaymentAccountsFormModel'
import { CATEGORY_LABEL, METHOD_LABEL, MaskedAccountNumber, USE_LABEL, day, money } from './PaymentAccountsShared'

const methods = (values: readonly string[]) => (values.length ? values.map((v) => METHOD_LABEL[v] ?? v).join(', ') : 'None')
const uses = (values: readonly string[]) => (values.length ? values.map((v) => USE_LABEL[v as FinancialAccountUse] ?? v).join(', ') : 'None')

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-heading font-semibold text-muted">{label}</dt>
      <dd className="text-sm text-body break-words">{children || <span className="text-muted">—</span>}</dd>
    </div>
  )
}

export function AccountFacts({ account, accounts, canReveal }: {
  account: FinancialAccount
  accounts: readonly FinancialAccount[]
  canReveal: boolean
}) {
  const staff = useStaffPicker()
  const custodian = (staff.data ?? []).find((s) => s.id === account.custodianStaffId)
  const settles = accounts.find((a) => a.id === account.settlementAccountId)
  const shows = (field: Parameters<typeof showsField>[1]) => showsField(account.category, field)
  const fee = account.expectedFeeRule

  return (
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
      <Fact label="Kind">{CATEGORY_LABEL[account.category]}</Fact>
      <Fact label="Currency">{account.currency}</Fact>
      {shows('provider') && <Fact label="Bank or operator">{account.providerName}</Fact>}
      {shows('accountNumber') && (
        <Fact label="Account number"><MaskedAccountNumber account={account} canReveal={canReveal} /></Fact>
      )}
      {shows('registeredName') && <Fact label="Registered in the name of">{account.registeredName}</Fact>}
      {shows('branch') && <Fact label="Branch">{account.branch}</Fact>}
      {shows('custodian') && <Fact label="Custodian">{custodian ? `${custodian.firstName} ${custodian.lastName}` : account.custodianStaffId ? 'A staff member' : ''}</Fact>}
      {shows('location') && <Fact label="Kept at">{account.location}</Fact>}
      <Fact label="Ledger account">{`${account.ledgerAccountCode} ${account.ledgerAccountName}`}</Fact>
      <Fact label="Ledger balance">{money(account.ledgerBalance, account.currency)}</Fact>
      <Fact label="Payment methods">{methods(account.supportedMethods)}</Fact>
      <Fact label="Used for">{uses(account.allowedUses)}</Fact>
      {shows('settlement') && (
        <>
          <Fact label="Money moves on to">{settles ? `${settles.accountCode} ${settles.displayName}` : ''}</Fact>
          <Fact label="Settlement delay">{account.settlementDelayDays === null ? '' : `${account.settlementDelayDays} days`}</Fact>
          <Fact label="Expected fee">
            {fee ? [fee.percent !== undefined ? `${fee.percent}%` : '', fee.flatAmount !== undefined ? money(fee.flatAmount, account.currency) : '', fee.note ?? ''].filter(Boolean).join(', ') : ''}
          </Fact>
        </>
      )}
      <Fact label="Reconciliation">{account.requiresReconciliation ? 'Required' : 'Not required'}</Fact>
      {account.openingBalanceDate && (
        <Fact label={account.openingEntryId ? 'Opening balance as at' : 'Planned opening date'}>{day(account.openingBalanceDate)}</Fact>
      )}
      <Fact label="Purpose">{account.purpose}</Fact>
      {account.description && <Fact label="Notes">{account.description}</Fact>}
    </dl>
  )
}

const CHANGE_LABEL: Record<string, string> = {
  accountNumberMasked: 'Account number',
  providerName: 'Bank or operator',
  ledgerAccountId: 'Ledger account',
  supportedMethods: 'Payment methods',
  allowedUses: 'Used for',
}

export function PendingChangeTable({ account }: { account: FinancialAccount }) {
  const chart = useChartAccounts({ type: 'ASSET' })
  const pending = account.pendingChange
  if (!pending) return null

  const ledgerName = (id: unknown) => {
    const found = (chart.data?.accounts ?? []).find((a) => a.id === id)
    return found ? `${found.code} ${found.name}` : 'Another ledger account'
  }
  const pair = (key: string, value: unknown): [string, string] => {
    switch (key) {
      case 'accountNumberMasked': return [account.accountNumberMasked ?? 'None', String(value ?? 'None')]
      case 'providerName': return [account.providerName ?? 'None', String(value ?? 'None')]
      case 'ledgerAccountId': return [`${account.ledgerAccountCode} ${account.ledgerAccountName}`, ledgerName(value)]
      case 'supportedMethods': return [methods(account.supportedMethods), methods(value as string[])]
      default: return [uses(account.allowedUses), uses(value as string[])]
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">
        Proposed on {day(pending.proposedAt)}{pending.reason ? `: ${pending.reason}` : ''}
      </p>
      <div className="overflow-x-auto border border-base rounded-xl">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th scope="col" className="px-3 py-2 font-heading font-semibold">Detail</th>
              <th scope="col" className="px-3 py-2 font-heading font-semibold">Now</th>
              <th scope="col" className="px-3 py-2 font-heading font-semibold">Proposed</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(pending.changes)
              .filter(([key]) => key in CHANGE_LABEL)
              .map(([key, value]) => {
                const [now, next] = pair(key, value)
                return (
                  <tr key={key} className="border-t border-base">
                    <th scope="row" className="px-3 py-2 text-left font-normal text-muted">{CHANGE_LABEL[key]}</th>
                    <td className="px-3 py-2 text-body">{now}</td>
                    <td className="px-3 py-2 text-body font-semibold">{next}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
