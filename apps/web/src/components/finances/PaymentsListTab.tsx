'use client'

/**
 * apps/web/src/components/finances/PaymentsListTab.tsx
 *
 * Every student payment in one list, searched by student, receipt or reference.
 */
import { useState } from 'react'
import { RecordHistoryButton } from '@/components/finances/RecordHistoryButton'
import { Receipt } from 'lucide-react'
import { usePaymentList, LIST_PAGE_SIZE } from '@/hooks/useFinanceLists'
import { useFetchReceipt } from '@/hooks/useFinances'
import { useFinancialAccounts } from '@/hooks/useFinancialAccounts'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useAuthStore } from '@/store/authStore'
import { formatMWK, PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'
import { FIELD, LABEL, ListError, ServerPager, TD, TH, listDay } from './ListParts'

const NONE = { from: '', to: '', q: '', method: '', accountId: '', status: '' }

const methodLabel = (method: string) => PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS] ?? method

export function PaymentsListTab() {
  const { role } = useAuthStore()
  const access = useFinanceAccess()
  const [filters, setFilters] = useState(NONE)
  const [page, setPage] = useState(1)
  const list = usePaymentList(filters, page)
  const canSeeAccounts = access.offers('financialAccount.view', role === 'admin' || role === 'finance' || role === 'high_rank')
  const { data: accounts = [] } = useFinancialAccounts(canSeeAccounts)
  const receipt = useFetchReceipt()

  const set = (patch: Partial<typeof NONE>) => { setFilters((now) => ({ ...now, ...patch })); setPage(1) }
  const data = list.data

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-heading font-semibold text-body">Payments</h2>
        <p className="text-xs text-muted mt-0.5">Every student payment. Record or reverse one from its invoice.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="sm:col-span-3 lg:col-span-2">
          <label className={LABEL} htmlFor="payments-search">Search</label>
          <input id="payments-search" className={FIELD} value={filters.q} onChange={(e) => set({ q: e.target.value })}
            placeholder="Student, receipt, invoice or reference" />
        </div>
        <div>
          <label className={LABEL} htmlFor="payments-from">From</label>
          <input id="payments-from" type="date" className={FIELD} value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </div>
        <div>
          <label className={LABEL} htmlFor="payments-to">To</label>
          <input id="payments-to" type="date" className={FIELD} value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
        <div>
          <label className={LABEL} htmlFor="payments-method">Method</label>
          <select id="payments-method" className={FIELD} value={filters.method} onChange={(e) => set({ method: e.target.value })}>
            <option value="">All methods</option>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div>
          <label className={LABEL} htmlFor="payments-status">Status</label>
          <select id="payments-status" className={FIELD} value={filters.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">All</option>
            <option value="RECORDED">Recorded</option>
            <option value="REVERSED">Reversed</option>
          </select>
        </div>
        {canSeeAccounts && accounts.length > 0 && (
          <div className="sm:col-span-3 lg:col-span-2">
            <label className={LABEL} htmlFor="payments-account">Paid into</label>
            <select id="payments-account" className={FIELD} value={filters.accountId} onChange={(e) => set({ accountId: e.target.value })}>
              <option value="">All accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
          </div>
        )}
      </div>

      {list.isError ? (
        <ListError what="the payments" onRetry={() => void list.refetch()} />
      ) : !data ? (
        <div className="h-32 rounded-lg bg-page animate-pulse" />
      ) : (
        <>
          <p className="text-sm text-body">Received in this list: <span className="font-semibold tabular">{formatMWK(data.received)}</span></p>
          {data.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-200">
                <thead>
                  <tr className="border-b border-base bg-page">
                    <th className={TH}>Date</th><th className={TH}>Receipt</th><th className={TH}>Student</th>
                    <th className={TH}>Method</th><th className={TH}>Reference</th>
                    <th className={`${TH} text-right`}>Amount</th><th className={TH}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((p) => (
                    <tr key={p.id} className="border-b border-base last:border-0">
                      <td className={`${TD} whitespace-nowrap`}>{listDay(p.paidAt)}</td>
                      <td className={TD}>
                        <span className="font-mono text-xs">{p.number ?? '—'}</span>
                        <span className="block text-xs text-muted">{p.invoiceNumber}</span>
                      </td>
                      <td className={TD}>
                        {p.studentName ?? 'Unknown student'}
                        <span className="block text-xs text-muted">{p.registrationNo}</span>
                      </td>
                      <td className={TD}>
                        {methodLabel(p.method)}
                        <span className="block text-xs text-muted">{p.accountName}</span>
                      </td>
                      <td className={`${TD} break-all`}>{p.reference ?? '—'}</td>
                      <td className={`${TD} text-right tabular font-semibold`}>
                        <span className={p.status === 'REVERSED' ? 'line-through text-muted' : ''}>{formatMWK(p.amount)}</span>
                        {p.status === 'REVERSED' && <span className="block text-xs text-tone-coral">Reversed</span>}
                        {p.status !== 'REVERSED' && p.verificationStatus === 'DISPUTED' && <span className="block text-xs text-tone-coral">Disputed</span>}
                      </td>
                      <td className={TD}>
                        <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-tone-teal app-action min-h-11 disabled:opacity-40"
                          disabled={receipt.isPending} onClick={() => receipt.mutate(p.id)} aria-label={`Receipt ${p.number ?? p.invoiceNumber}`}>
                          <Receipt className="w-3.5 h-3.5" /> Receipt
                        </button>
                        <RecordHistoryButton number={p.number} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ServerPager page={page} total={data.total} pageSize={LIST_PAGE_SIZE} onPage={setPage} />
        </>
      )}
    </div>
  )
}
