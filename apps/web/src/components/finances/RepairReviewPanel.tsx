'use client'

/**
 * apps/web/src/components/finances/RepairReviewPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-02 (Part 6 §5.3 class C: a person decides each record; §5.1 unverifiable = manual review).
 * [PURPOSE]: The manual-review list: what no rule may change, who is looking at it, and what was done.
 * [API]: see hooks/useFinanceRepair.ts
 */

import { useState } from 'react'
import { StatusText } from '@/components/shared/StatusText'
import { useRepairAssignees, useRepairReview, useRepairReviewStep } from '@/hooks/useFinanceRepair'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnQuiet, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import type { RepairReviewAssignee, RepairReviewItemView, RepairScanDetail } from '@shared/types/finance-repair'

function Finding({ item, mayDecide, people }: { item: RepairReviewItemView; mayDecide: boolean; people: RepairReviewAssignee[] }) {
  const step = useRepairReviewStep()
  const [note, setNote] = useState('')
  const open = item.status === 'OPEN'
  const who = `${item.ruleId} ${item.sourceType} ${item.sourceId}`
  return (
    <li className="border border-base rounded-2xl p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-heading font-semibold text-sm text-brand-navy">{item.ruleId}</span>
        <span className="text-sm text-body">{money(item.amount)}</span>
        <StatusText tone={open ? 'warning' : 'success'}>{open ? 'Open' : 'Resolved'}</StatusText>
        <span className="text-xs text-muted break-all">{item.sourceType} {item.sourceId}</span>
      </div>
      <p className="text-sm text-body break-words">{item.evidence}</p>
      {!open && <p className="text-sm text-muted">{item.resolvedByName ?? 'Someone'}: {item.resolutionNote}</p>}
      {open && !mayDecide && <p className="text-sm text-muted">{item.assigneeName ? `With ${item.assigneeName}.` : 'Nobody has this yet.'}</p>}
      {open && mayDecide && (
        <form className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => { e.preventDefault(); step.mutate({ step: 'resolve', id: item.id, note: note.trim() }) }}>
          <label className="min-w-40">
            <span className={labelCls}>Who looks at it</span>
            <select className={inputCls} aria-label={`Who looks at ${who}`} value={item.assigneeUid ?? ''} disabled={step.isPending}
              onChange={(e) => step.mutate({ step: 'assign', id: item.id, assigneeUid: e.target.value || null })}>
              <option value="">Nobody yet</option>
              {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
            </select>
          </label>
          <label className="flex-1 min-w-48">
            <span className={labelCls}>What was done</span>
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit" className={btnQuiet} disabled={step.isPending || note.trim().length < 5}>Mark resolved</button>
        </form>
      )}
      <ErrorNote error={step.error} fallback="The review list was not changed." />
    </li>
  )
}

export function RepairReviewPanel({ scan }: { scan: RepairScanDetail | undefined }) {
  const finance = useFinanceAccess()
  const mayDecide = finance.can('repair.review')
  const review = useRepairReview()
  const people = useRepairAssignees(mayDecide)
  const sync = useRepairReviewStep()
  const items = review.data?.items ?? []
  return (
    <section aria-labelledby="rp-review" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="rp-review" className="font-heading font-semibold text-base text-brand-navy">Manual review</h3>
          <p className="text-sm text-muted">
            {review.data ? `${review.data.open.toLocaleString('en-GB')} open. ` : ''}Records no rule may change on its own.
          </p>
        </div>
        {scan && mayDecide && (
          <button type="button" className={btnQuiet} disabled={sync.isPending} onClick={() => sync.mutate({ step: 'sync', scanId: scan.id })}>
            List class C from scan {scan.scanNumber}
          </button>
        )}
      </div>
      <ErrorNote error={sync.error} fallback="Could not list the findings." />
      <ErrorNote error={review.error} fallback="Could not load the review list." />
      {review.data && items.length === 0 && <p className="text-sm text-muted">Nothing is on the review list.</p>}
      {items.length > 0 && (
        <details>
          <summary className="cursor-pointer min-h-11 inline-flex items-center text-sm font-heading font-semibold text-brand-navy">
            Show the review list ({items.length.toLocaleString('en-GB')})
          </summary>
          <ul className="space-y-3 mt-2">
            {items.map((item) => <Finding key={item.id} item={item} mayDecide={mayDecide} people={people.data ?? []} />)}
          </ul>
        </details>
      )}
    </section>
  )
}
