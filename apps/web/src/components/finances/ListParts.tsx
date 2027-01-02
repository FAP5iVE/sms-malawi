'use client'

/** Small pieces the staff lists share: wording, the date cells, filters' labels and the pager. */
export const LABEL = 'block text-xs font-heading font-semibold text-muted mb-1.5'
export const FIELD = 'input min-h-11 w-full'
export const TH = 'text-left px-3 py-2.5 font-heading text-xs text-muted font-semibold'
export const TD = 'px-3 py-2.5 align-top'

export const listDay = (value: string) =>
  new Date(value.length === 10 ? `${value}T12:00:00` : value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

/** 'STUDENT_PAYMENT' reads "Student payment". */
export const words = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ')

export function ServerPager({ page, total, pageSize, onPage }: {
  page: number
  total: number
  pageSize: number
  onPage: (page: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const button = 'rounded-lg border border-base px-3 text-sm font-heading font-semibold min-h-11 disabled:opacity-40'
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted">
      <span role="status">{total === 0 ? 'Nothing found' : `${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, total)} of ${total}`}</span>
      {pages > 1 && (
        <span className="inline-flex items-center gap-2">
          <button type="button" className={button} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
          <button type="button" className={button} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </span>
      )}
    </div>
  )
}

export function ListError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p role="alert" className="text-sm text-status-danger">
      Could not load {what}. <button type="button" className="app-action min-h-11" onClick={onRetry}>Try again</button>
    </p>
  )
}
