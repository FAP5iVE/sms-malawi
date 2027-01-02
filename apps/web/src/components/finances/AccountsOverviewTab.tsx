'use client'

/**
 * apps/web/src/components/finances/AccountsOverviewTab.tsx
 *
 * Every payment account: what the books say it holds, and the statement it was last reconciled to.
 */
import { useAccountsOverview } from '@/hooks/useFinanceLists'
import { formatMWK } from '@shared/constants/malawi'
import { ListError, listDay, words } from './ListParts'

const cents = (value: number) => Math.round(value * 100)

export function AccountsOverviewTab() {
  const list = useAccountsOverview()
  const accounts = list.data
  const total = (accounts ?? []).reduce((sum, a) => sum + cents(a.bookBalance), 0) / 100

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-heading font-semibold text-body">Payment accounts</h2>
        <p className="text-xs text-muted mt-0.5">The balance in the books now, beside the last signed-off statement.</p>
      </div>

      {list.isError ? (
        <ListError what="the accounts" onRetry={() => void list.refetch()} />
      ) : !accounts ? (
        <div className="h-32 rounded-lg bg-page animate-pulse" />
      ) : accounts.length === 0 ? (
        <p className="text-sm text-muted">No payment accounts are open yet. They are added in Settings, under Finance.</p>
      ) : (
        <>
          <p className="text-sm text-body">All accounts, in the books: <span className="font-semibold tabular">{formatMWK(total)}</span></p>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {accounts.map((a) => (
              <li key={a.id} className="rounded-xl border border-base p-4 space-y-3">
                <div>
                  <p className="font-heading font-semibold text-body break-words">{a.displayName}</p>
                  <p className="text-xs text-muted">
                    {[words(a.category), a.providerName, a.accountNumberMasked].filter(Boolean).join(' · ')}
                    {a.status === 'INACTIVE' ? ' · Inactive' : ''}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">In the books</p>
                  <p className={`font-heading font-bold text-xl tabular ${a.bookBalance < 0 ? 'text-tone-coral' : 'text-body'}`}>{formatMWK(a.bookBalance)}</p>
                </div>
                {!a.requiresReconciliation ? (
                  <p className="text-xs text-muted">Not reconciled to a statement.</p>
                ) : a.reconciledThrough && a.statementBalance !== null ? (
                  <div className="text-xs text-muted">
                    <p>
                      Statement to {listDay(a.reconciledThrough)}:{' '}
                      <span className="font-semibold text-body tabular">{formatMWK(a.statementBalance)}</span>
                    </p>
                    {a.movedSince !== null && a.movedSince !== 0 && (
                      <p>
                        The books have {a.movedSince > 0 ? 'gone up' : 'gone down'} {formatMWK(Math.abs(a.movedSince))} since that sign-off.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-status-warning">Never reconciled.</p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
