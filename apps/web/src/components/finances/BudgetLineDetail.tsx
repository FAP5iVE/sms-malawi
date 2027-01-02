'use client'

/**
 * apps/web/src/components/finances/BudgetLineDetail.tsx
 *
 * One budget line: what has been spent from it and what is still promised against it.
 */
import { useBudgetDetail } from '@/hooks/useFinances'
import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { formatMWK } from '@shared/constants/malawi'

const day = (value: string) => new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const COMMITMENT: Record<string, string> = { RESERVED: 'Reserved', COMMITTED: 'Committed', CONSUMED: 'Spent', RELEASED: 'Released' }

export function BudgetLineDetailDialog({ budgetId, title, onClose }: { budgetId: string; title: string; onClose: () => void }) {
  const detail = useBudgetDetail(budgetId)
  const data = detail.data
  const position = data?.budget

  return (
    <Modal
      title={`${title}: spending and promises`}
      size="m"
      onClose={onClose}
      bodyClassName="space-y-4"
      footer={<button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Close</button>}
    >
      {detail.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load this budget line. <button type="button" className="app-action min-h-11" onClick={() => void detail.refetch()}>Try again</button>
        </p>
      ) : !data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          {position && (
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              {([['Allocated', position.allocated], ['Committed', position.committed], ['Spent', position.spent], ['Available', position.available]] as const).map(([name, value]) => (
                <div key={name}>
                  <dt className="text-xs text-muted">{name}</dt>
                  <dd className={`font-semibold tabular ${value < 0 ? 'text-tone-coral' : 'text-body'}`}>{formatMWK(value)}</dd>
                </div>
              ))}
            </dl>
          )}

          <section aria-label="Expenses charged">
            <h4 className="font-heading text-sm font-semibold text-body mb-1">Expenses charged</h4>
            {data.allocations.length === 0 ? (
              <p className="text-sm text-muted">Nothing has been charged to this line.</p>
            ) : (
              <ul className="divide-y divide-base">
                {data.allocations.map((a) => (
                  <li key={a.id} className="py-2 flex justify-between gap-3 text-sm">
                    <span className="min-w-0">
                      <span className="block break-words">{a.expense.description}</span>
                      <span className="block text-xs text-muted">{day(a.expense.incurredAt)}</span>
                    </span>
                    <span className="tabular font-semibold shrink-0">{formatMWK(a.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Commitments">
            <h4 className="font-heading text-sm font-semibold text-body mb-1">Promised to orders and requisitions</h4>
            {data.commitments.length === 0 ? (
              <p className="text-sm text-muted">Nothing is promised against this line.</p>
            ) : (
              <ul className="divide-y divide-base">
                {data.commitments.map((c) => (
                  <li key={c.id} className="py-2 flex justify-between gap-3 text-sm">
                    <span className="min-w-0">
                      <span className="block break-words">{c.what ?? 'Commitment'}</span>
                      <span className="block text-xs text-muted">{COMMITMENT[c.status] ?? c.status} · {day(c.createdAt)}</span>
                    </span>
                    <span className="tabular font-semibold shrink-0">{formatMWK(c.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Modal>
  )
}
