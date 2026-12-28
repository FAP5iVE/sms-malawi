'use client'

/**
 * apps/web/src/components/finances/RepairBatchesPanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE (the console tab already holds the scan report; batches are their own screenful)
 * [PLAN]: Finance Hardening Plan P9-02, P9-03 (class B form in RepairClassBForm) (Part 6 §5.1 dry run, approval, batch, reversal; §5.5 verification; SoD-12).
 * [PURPOSE]: Prepare a repair batch from a scan, read every change it would make, approve or reject it, apply it after a
 *   backup, read the checks that ran afterwards, and reverse it. Each button shows only to who may press it; the server
 *   decides again.
 * [API]: see hooks/useFinanceRepair.ts
 */

import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { useRepairBatch, useRepairBatches, usePrepareRepairBatch, useRepairBatchStep } from '@/hooks/useFinanceRepair'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import { RepairClassBForm } from '@/components/finances/RepairClassBForm'
import { CutoverEffectSummary, RepairCutoverPanel } from '@/components/finances/RepairCutoverPanel'
import type {
  PreparableRuleId, RepairBatchDetail, RepairBatchItemView, RepairBatchStatus, RepairBatchSummary, RepairItemStatus,
  RepairRuleResult, RepairScanDetail, RepairVerification,
} from '@shared/types/finance-repair'

const STATUS: Record<RepairBatchStatus, { word: string; tone: StatusTone }> = {
  PENDING_APPROVAL: { word: 'Waiting for approval', tone: 'warning' },
  APPROVED: { word: 'Approved, not applied', tone: 'info' },
  APPLIED: { word: 'Applied', tone: 'success' },
  REJECTED: { word: 'Rejected', tone: 'neutral' },
  CANCELLED: { word: 'Cancelled', tone: 'neutral' },
  REVERSED: { word: 'Reversed', tone: 'neutral' },
}

const ITEM_STATUS: Record<RepairItemStatus, { word: string; tone: StatusTone }> = {
  PLANNED: { word: 'Planned', tone: 'neutral' },
  APPLIED: { word: 'Done', tone: 'success' },
  SKIPPED: { word: 'Skipped', tone: 'warning' },
  REVERSED: { word: 'Undone', tone: 'neutral' },
}

const className_ = { A: 'Class A', B: 'Class B', CUTOVER: 'Cutover' } as const
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`
const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

function Busy({ on, children }: { on: boolean; children: ReactNode }) {
  return <>{on && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}{children}</>
}

// ─── Prepare ──────────────────────────────────────────────────────────────────────────────────────────────────────

function PrepareClassA({ scan }: { scan: RepairScanDetail }) {
  const prepare = usePrepareRepairBatch()
  const [left, setLeft] = useState<Set<string>>(new Set())
  const rules: RepairRuleResult[] = scan.report.rules.filter((r) => r.class === 'A' && !r.failed && r.count > 0)
  if (rules.length === 0) return <p className="text-sm text-muted">Scan {scan.scanNumber} found nothing for class A.</p>
  const chosen = rules.filter((r) => !left.has(r.id)).map((r) => r.id as PreparableRuleId)
  const toggle = (id: string) => setLeft((now) => {
    const next = new Set(now)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const done = prepare.data
  return (
    <div className="border border-base rounded-2xl p-4 space-y-3">
      <fieldset className="space-y-1">
        <legend className="text-sm font-heading font-semibold text-brand-navy">Prepare class A fixes from scan {scan.scanNumber}</legend>
        {rules.map((r) => (
          <label key={r.id} className="flex items-center gap-3 min-h-11 text-sm text-body">
            <input type="checkbox" className="w-4 h-4" checked={!left.has(r.id)} onChange={() => toggle(r.id)} />
            <span>{r.id}, {r.title} ({r.count.toLocaleString('en-GB')})</span>
          </label>
        ))}
      </fieldset>
      <button type="button" className={btnPrimary} disabled={chosen.length === 0 || prepare.isPending}
        onClick={() => prepare.mutate({ scanId: scan.id, repairClass: 'A', ruleIds: chosen })}>
        <Busy on={prepare.isPending}>Prepare batch</Busy>
      </button>
      <ErrorNote error={prepare.error} fallback="Could not prepare the batch." />
      {done && (
        <p role="status" className="text-sm text-body">
          {done.batchId ? `Batch prepared with ${count(done.itemCount, 'change', 'changes')}.` : 'Nothing new to change: these records are fixed or already in a waiting batch.'}
          {done.reviewCount > 0 && ` ${count(done.reviewCount, 'record was', 'records were')} left for manual review.`}
        </p>
      )}
    </div>
  )
}

// ─── One batch ────────────────────────────────────────────────────────────────────────────────────────────────────

function Verification({ v }: { v: RepairVerification }) {
  const differing = v.controlAccounts.filter((c) => c.status === 'DIFFERS')
  const still = v.remaining.filter((r) => r.failed || r.count > 0)
  return (
    <div className="border border-base rounded-xl p-3 space-y-1 text-sm">
      <p className="font-heading font-semibold text-brand-navy">Checks after the change, {when(v.checkedAt)}</p>
      <p><StatusText tone={v.trialBalance.balanced ? 'success' : 'danger'}>
        {v.trialBalance.balanced ? `Trial balance agrees at ${money(v.trialBalance.debit)}` : `Trial balance does not agree: ${money(v.trialBalance.debit)} against ${money(v.trialBalance.credit)}`}
      </StatusText></p>
      <p><StatusText tone={v.auditChain.ok ? 'success' : 'danger'}>
        {v.auditChain.ok ? `Audit chain intact (${v.auditChain.checked.toLocaleString('en-GB')} entries)` : `Audit chain broken: ${v.auditChain.reason ?? 'unknown'}`}
      </StatusText></p>
      <p className="text-body">
        Control accounts: {differing.length === 0 ? 'none differ from their records' : differing.map((c) => `${c.account} differs by ${money(c.difference ?? '0')}`).join(', ')}.
        {!v.cutoverApplied && differing.length > 0 && ' This is expected until the opening balances are brought across.'}
      </p>
      <p className="text-body">Legacy cash account 1000: {money(v.legacyCashBalance)}.</p>
      <p className="text-body">
        {still.length === 0 ? 'The batch’s own checks find nothing left.' : `Still found: ${still.map((r) => (r.failed ? `${r.ruleId} could not be checked` : `${r.ruleId} ${r.count}`)).join(', ')}.`}
      </p>
    </div>
  )
}

function Item({ item }: { item: RepairBatchItemView }) {
  const status = ITEM_STATUS[item.status]
  return (
    <tr className="border-t border-base align-top">
      <td className="py-2 pr-3 whitespace-nowrap">{item.seq}. {item.ruleId}</td>
      <td className="py-2 pr-3">
        {item.summary}
        <span className="block text-xs text-muted break-all">{item.sourceType} {item.sourceId}</span>
        {item.postings.map((p, i) => (
          <div key={i} className="mt-1 text-xs text-muted">
            <p>{p.description}, {p.date}</p>
            <ul>
              {p.lines.map((l, j) => <li key={j}>{l.accountCode} {l.debit ? `debit ${money(l.debit)}` : `credit ${money(l.credit ?? '0')}`}, {l.description}</li>)}
            </ul>
          </div>
        ))}
        {item.message && <span className="block text-xs text-body">{item.message}</span>}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap">{money(item.amount)}</td>
      <td className="py-2"><StatusText tone={status.tone}>{status.word}</StatusText></td>
    </tr>
  )
}

/** A step that needs words first: a reason, or the name of the backup. */
function WithText({ label, button, min, pending, onSubmit, hint }: {
  label: string; button: string; min: number; pending: boolean; hint?: string; onSubmit: (value: string) => void
}) {
  const [value, setValue] = useState('')
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); onSubmit(value.trim()) }}>
      <label className="flex-1 min-w-48">
        <span className={labelCls}>{label}</span>
        <input className={inputCls} value={value} onChange={(e) => setValue(e.target.value)} placeholder={hint} />
      </label>
      <button type="submit" className={btnQuiet} disabled={pending || value.trim().length < min}>{button}</button>
    </form>
  )
}

function Actions({ batch }: { batch: RepairBatchDetail }) {
  const finance = useFinanceAccess()
  const step = useRepairBatchStep()
  const waiting = batch.status === 'PENDING_APPROVAL'
  const approved = batch.status === 'APPROVED'
  const pending = step.isPending
  return (
    <div className="space-y-3">
      {waiting && finance.can('repair.approve') && (
        <>
          <button type="button" className={btnPrimary} disabled={pending} onClick={() => step.mutate({ step: 'approve', id: batch.id })}>
            <Busy on={pending}>Approve batch {batch.batchNumber}</Busy>
          </button>
          <WithText label="Why it is rejected" button="Reject" min={5} pending={pending}
            onSubmit={(reason) => step.mutate({ step: 'reject', id: batch.id, reason })} />
        </>
      )}
      {approved && finance.can('repair.apply') && (
        <WithText label="Backup taken before applying" button="Apply batch" min={5} pending={pending}
          hint={`pre-P9-batch-${batch.batchNumber}-${new Date().toISOString().slice(0, 10)}`}
          onSubmit={(backupReference) => step.mutate({ step: 'apply', id: batch.id, backupReference })} />
      )}
      {(waiting || approved) && finance.can('repair.prepare') && (
        <button type="button" className={btnQuiet} disabled={pending} onClick={() => step.mutate({ step: 'cancel', id: batch.id })}>
          Cancel batch
        </button>
      )}
      {batch.status === 'APPLIED' && finance.can('repair.reverse') && (
        <WithText label="Why the whole batch is reversed" button="Reverse batch" min={5} pending={pending}
          onSubmit={(reason) => step.mutate({ step: 'reverse', id: batch.id, reason })} />
      )}
      <ErrorNote error={step.error} fallback="The batch was not changed." />
    </div>
  )
}

function BatchDetail({ id }: { id: string }) {
  const query = useRepairBatch(id)
  if (query.isLoading) return <div aria-busy="true" aria-label="Loading the batch" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />
  if (!query.data) return <ErrorNote error={query.error} fallback="Could not load the batch." />
  const batch = query.data
  return (
    <div className="space-y-3">
      <div className="text-sm text-muted">
        <p>Prepared by {batch.preparedByName ?? 'a finance user'} on {when(batch.preparedAt)}, from scan {batch.scanNumber}.</p>
        {batch.decidedAt && <p>{batch.status === 'REJECTED' ? 'Rejected' : 'Decided'} by {batch.decidedByName ?? 'High Rank'} on {when(batch.decidedAt)}{batch.decisionNote ? `: ${batch.decisionNote}` : ''}.</p>}
        {batch.appliedAt && <p>Applied by {batch.appliedByName ?? 'a finance user'} on {when(batch.appliedAt)}. Backup: {batch.backupReference}.</p>}
        {batch.reversedAt && <p>Reversed by {batch.reversedByName ?? 'High Rank'} on {when(batch.reversedAt)}: {batch.reversalReason}.</p>}
      </div>
      {batch.verification && <Verification v={batch.verification} />}
      {batch.cutoverEffect && <CutoverEffectSummary effect={batch.cutoverEffect} />}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Changes of batch {batch.batchNumber}</caption>
          <thead>
            <tr className="text-left text-xs font-heading font-semibold text-muted">
              <th scope="col" className="py-2 pr-3">Item</th>
              <th scope="col" className="py-2 pr-3">What changes</th>
              <th scope="col" className="py-2 pr-3">Amount</th>
              <th scope="col" className="py-2">State</th>
            </tr>
          </thead>
          <tbody>{batch.items.map((item) => <Item key={item.id} item={item} />)}</tbody>
        </table>
      </div>
      {batch.itemsTruncated && <p className="text-sm text-muted">Showing the first {batch.items.length} of {batch.itemCount.toLocaleString('en-GB')}.</p>}
      <Actions batch={batch} />
    </div>
  )
}

function BatchCard({ batch, open, onToggle }: { batch: RepairBatchSummary; open: boolean; onToggle: () => void }) {
  const status = STATUS[batch.status]
  return (
    <li className="border border-base rounded-2xl p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-heading font-semibold text-sm text-brand-navy">Batch {batch.batchNumber}</span>
        <span className="text-sm text-body">
          {className_[batch.repairClass]} ({batch.ruleIds.join(', ')}), {count(batch.itemCount, 'change', 'changes')}, {money(batch.totalAmount)}
        </span>
        <StatusText tone={status.tone}>{status.word}</StatusText>
        <button type="button" className={`${btnQuiet} ml-auto`} aria-expanded={open} onClick={onToggle}>
          {open ? 'Close' : 'Open'} batch {batch.batchNumber}
        </button>
      </div>
      {open && <BatchDetail id={batch.id} />}
    </li>
  )
}

export function RepairBatchesPanel({ scan }: { scan: RepairScanDetail | undefined }) {
  const finance = useFinanceAccess()
  const batches = useRepairBatches()
  const [open, setOpen] = useState<string | null>(null)
  const list = batches.data?.batches ?? []
  return (
    <section aria-labelledby="rp-batches" className="space-y-3">
      <div>
        <h3 id="rp-batches" className="font-heading font-semibold text-base text-brand-navy">Repair batches</h3>
        <p className="text-sm text-muted">Each batch lists every change before anything happens. High Rank approves it, and a batch can be reversed as a whole.</p>
      </div>
      {scan && finance.can('repair.prepare') && (
        <>
          <PrepareClassA key={`a-${scan.id}`} scan={scan} />
          <RepairClassBForm key={`b-${scan.id}`} scan={scan} />
        </>
      )}
      <RepairCutoverPanel scan={scan} />
      <ErrorNote error={batches.error} fallback="Could not load the batches." />
      {batches.data && list.length === 0 && <p className="text-sm text-muted">No batch has been prepared.</p>}
      {list.length > 0 && (
        <ul className="space-y-3">
          {list.map((b) => <BatchCard key={b.id} batch={b} open={open === b.id} onToggle={() => setOpen(open === b.id ? null : b.id)} />)}
        </ul>
      )}
    </section>
  )
}
