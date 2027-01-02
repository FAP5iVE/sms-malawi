'use client'

/**
 * apps/web/src/components/finances/TransactionRegisterTab.tsx
 *
 * The register of every money event, with the journal entry behind it. Read only.
 */
import { useState } from 'react'
import { RecordHistoryButton } from '@/components/finances/RecordHistoryButton'
import { useRegisterList, LIST_PAGE_SIZE } from '@/hooks/useFinanceLists'
import { formatMWK } from '@shared/constants/malawi'
import { FIELD, LABEL, ListError, ServerPager, TD, TH, listDay, words } from './ListParts'
import type { ApiRegisterRow } from '@shared/types/api'

const NONE = { from: '', to: '', q: '', direction: '', status: '' }
const DIRECTION: Record<ApiRegisterRow['direction'], string> = { IN: 'Money in', OUT: 'Money out', INTERNAL: 'Between accounts', NONE: 'No money moved' }
const STATUS: Record<ApiRegisterRow['status'], string> = {
  PENDING_POSTING: 'Waiting to post', POSTED: 'Posted', POSTING_FAILED: 'Posting failed', REVERSED: 'Reversed',
}

export function TransactionRegisterTab() {
  const [filters, setFilters] = useState(NONE)
  const [page, setPage] = useState(1)
  const list = useRegisterList(filters, page)
  const set = (patch: Partial<typeof NONE>) => { setFilters((now) => ({ ...now, ...patch })); setPage(1) }
  const data = list.data

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-heading font-semibold text-body">Transaction register</h2>
        <p className="text-xs text-muted mt-0.5">Every money event and the journal entry behind it.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="sm:col-span-2">
          <label className={LABEL} htmlFor="register-search">Search</label>
          <input id="register-search" className={FIELD} value={filters.q} onChange={(e) => set({ q: e.target.value })}
            placeholder="Transaction number, reference or description" />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-from">From</label>
          <input id="register-from" type="date" className={FIELD} value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-to">To</label>
          <input id="register-to" type="date" className={FIELD} value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-direction">Direction</label>
          <select id="register-direction" className={FIELD} value={filters.direction} onChange={(e) => set({ direction: e.target.value })}>
            <option value="">All</option>
            {Object.entries(DIRECTION).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div>
          <label className={LABEL} htmlFor="register-status">Status</label>
          <select id="register-status" className={FIELD} value={filters.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">All</option>
            {Object.entries(STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>

      {list.isError ? (
        <ListError what="the register" onRetry={() => void list.refetch()} />
      ) : !data ? (
        <div className="h-32 rounded-lg bg-page animate-pulse" />
      ) : (
        <>
          {data.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-200">
                <thead>
                  <tr className="border-b border-base bg-page">
                    <th className={TH}>Number</th><th className={TH}>Date</th><th className={TH}>What</th>
                    <th className={TH}>Account</th><th className={TH}>Status</th><th className={`${TH} text-right`}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((t) => (
                    <tr key={t.id} className="border-b border-base last:border-0">
                      <td className={`${TD} font-mono text-xs whitespace-nowrap`}>
                        {t.transactionNumber}
                        {t.journalReference && <span className="block text-muted">{t.journalReference}</span>}
                        <RecordHistoryButton number={t.transactionNumber} />
                      </td>
                      <td className={`${TD} whitespace-nowrap`}>{listDay(t.occurredAt)}</td>
                      <td className={TD}>
                        {words(t.type)}
                        {t.description && <span className="block text-xs text-muted">{t.description}</span>}
                        {t.reverses && <span className="block text-xs text-muted">Reverses {t.reverses}</span>}
                        {t.reversedBy && <span className="block text-xs text-muted">Reversed by {t.reversedBy}</span>}
                      </td>
                      <td className={TD}>
                        {t.accountName ?? '—'}
                        <span className="block text-xs text-muted">{t.actorName}</span>
                      </td>
                      <td className={TD}>
                        <span className={t.status === 'POSTING_FAILED' ? 'text-tone-coral font-medium' : ''}>{STATUS[t.status]}</span>
                        {t.lastError && <span className="block text-xs text-muted break-words">{t.lastError}</span>}
                      </td>
                      <td className={`${TD} text-right tabular font-semibold`}>
                        {formatMWK(t.amount)}
                        <span className="block text-xs font-normal text-muted">{DIRECTION[t.direction]}</span>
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
