'use client'

/**
 * apps/web/src/components/finances/RepairConsoleTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3 classes A, B, C; §5.4 what a scan reports; SoD-12), P9-02.
 * [PURPOSE]: Accounting, Repair. The historical repair: Finance runs a scan, and everyone with access reads the kept
 *   report by class. A scan only reads the books and keeps its own report. Changes happen through repair batches
 *   (RepairBatchesPanel), each approved by a different person than the one who scanned or prepared it; records no rule may
 *   change are on the manual-review list (RepairReviewPanel).
 * [API]: see hooks/useFinanceRepair.ts
 */

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText, type StatusTone } from '@/components/shared/StatusText'
import { useRepairScan, useRepairScans, useRunRepairScan } from '@/hooks/useFinanceRepair'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { ErrorNote, btnQuiet, money } from '@/components/settings/finance/PaymentAccountsShared'
import { RepairBatchesPanel } from '@/components/finances/RepairBatchesPanel'
import { RepairReviewPanel } from '@/components/finances/RepairReviewPanel'
import type { ProposedRepairEntry, RepairClass, RepairItem, RepairRuleResult, RepairScanDetail } from '@shared/types/finance-repair'

const CLASSES: Array<{ id: RepairClass; title: string; note: string }> = [
  { id: 'A', title: 'Class A: mechanical fixes', note: 'Filled in from facts already in the books. No new ledger entry.' },
  { id: 'B', title: 'Class B: need approval', note: 'Would post adjusting entries. Finance signs the plan and High Rank approves it.' },
  { id: 'C', title: 'Class C: manual review', note: 'Never corrected by rule. A person decides each one.' },
]

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date')
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`

const evidenceText = (evidence: Record<string, unknown>) =>
  Object.entries(evidence)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(', ')

function Proposed({ entry }: { entry: ProposedRepairEntry }) {
  return (
    <div className="mt-1 text-xs text-muted">
      <p>Entry that would be posted{entry.entryDate ? ` on ${day(entry.entryDate)}` : ''}:</p>
      <ul>
        {entry.lines.map((l, i) => (
          <li key={i}>
            {l.accountCode} {l.debit ? `debit ${money(l.debit)}` : `credit ${money(l.credit ?? '0')}`}, {l.description}
          </li>
        ))}
      </ul>
    </div>
  )
}

function ItemRow({ item }: { item: RepairItem }) {
  const text = evidenceText(item.evidence)
  return (
    <tr className="border-t border-base align-top">
      <td className="py-2 pr-3">{item.sourceType}<span className="block text-xs text-muted break-all">{item.sourceId}</span></td>
      <td className="py-2 pr-3 whitespace-nowrap">{item.amount === null ? '' : money(item.amount)}</td>
      <td className="py-2 pr-3 whitespace-nowrap">{day(item.occurredAt)}</td>
      <td className="py-2 text-muted">{text}{item.proposed && <Proposed entry={item.proposed} />}</td>
    </tr>
  )
}

function RuleCard({ rule, itemLimit }: { rule: RepairRuleResult; itemLimit: number }) {
  const status: { word: string; tone: StatusTone } = rule.failed
    ? { word: 'Could not be checked', tone: 'danger' }
    : rule.count === 0
      ? { word: 'None found', tone: 'success' }
      : { word: `${rule.note ? 'At least ' : ''}${plural(rule.count, 'record', 'records')}`, tone: rule.class === 'C' ? 'warning' : 'info' }
  return (
    <li className="border border-base rounded-2xl p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-heading font-semibold text-sm text-brand-navy">{rule.id}</span>
        <span className="text-sm text-body">{rule.title}</span>
        <span className="ml-auto"><StatusText tone={status.tone}>{status.word}</StatusText></span>
      </div>
      {rule.failed && <p className="text-sm text-body">This check did not finish, so this is not a clean result. {rule.error}</p>}
      {!rule.failed && rule.count > 0 && (
        <p className="text-sm text-muted">
          {rule.amount !== null && <>Total {money(rule.amount)}. </>}
          Owner: {rule.owner}. When applied: {rule.action}
        </p>
      )}
      {rule.note && <p className="text-sm text-muted">{rule.note}</p>}
      {rule.breakdown && rule.count > 0 && (
        <p className="text-sm text-muted">{Object.entries(rule.breakdown).map(([k, n]) => `${k}: ${n.toLocaleString('en-GB')}`).join(', ')}</p>
      )}
      {rule.items.length > 0 && (
        <details>
          <summary className="cursor-pointer min-h-11 inline-flex items-center text-sm font-heading font-semibold text-brand-navy">
            {rule.truncated ? `Show the first ${rule.items.length} of ${rule.count.toLocaleString('en-GB')}` : `Show the ${plural(rule.items.length, 'record', 'records')}`}
          </summary>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{rule.id} records, oldest first, at most {itemLimit}</caption>
              <thead>
                <tr className="text-left text-xs font-heading font-semibold text-muted">
                  <th scope="col" className="py-2 pr-3">Record</th>
                  <th scope="col" className="py-2 pr-3">Amount</th>
                  <th scope="col" className="py-2 pr-3">Date</th>
                  <th scope="col" className="py-2">Detail</th>
                </tr>
              </thead>
              <tbody>{rule.items.map((item) => <ItemRow key={`${item.sourceType}:${item.sourceId}`} item={item} />)}</tbody>
            </table>
          </div>
        </details>
      )}
    </li>
  )
}

function Report({ scan }: { scan: RepairScanDetail }) {
  const { report } = scan
  const differing = report.controlAccountsBefore.differences.filter((d) => d.status === 'DIFFERS')
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="font-heading font-semibold text-base text-brand-navy">Scan {scan.scanNumber}</h3>
        <span className="text-sm text-muted">{when(scan.createdAt)}{scan.createdByName ? `, run by ${scan.createdByName}` : ''}</span>
        {scan.hashVerified
          ? <StatusText tone="success">Fingerprint matches ({scan.reportHash.slice(0, 12)})</StatusText>
          : <StatusText tone="danger">This report no longer matches its stored fingerprint. Do not rely on it.</StatusText>}
      </div>

      {report.totals.failed > 0 && (
        <p role="alert" className="text-sm text-body border border-base rounded-2xl p-4">
          {plural(report.totals.failed, 'check', 'checks')} did not finish. A check that did not finish is not a clean result: run the scan again before relying on this report.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {CLASSES.map((c) => {
          const t = report.totals.byClass[c.id]
          return (
            <div key={c.id} className="border border-base rounded-2xl p-4 space-y-1.5">
              <p className="text-xs font-heading font-semibold text-muted">{c.title}</p>
              <p><StatusText tone={t.records === 0 ? 'success' : c.id === 'C' ? 'warning' : 'info'} size="md">{t.records === 0 ? 'Nothing found' : plural(t.records, 'record', 'records')}</StatusText></p>
              <p className="text-sm text-muted">{plural(t.rulesWithFindings, 'check', 'checks')} with findings. {c.note}</p>
            </div>
          )
        })}
      </div>

      <section aria-labelledby="rp-before" className="space-y-2">
        <h3 id="rp-before" className="font-heading font-semibold text-base text-brand-navy">Before any repair</h3>
        <p className="text-sm text-body">
          Legacy cash account 1000: {report.legacyCashBalance === null ? 'could not be checked' : money(report.legacyCashBalance)}.
        </p>
        <p className="text-sm text-body">
          Control accounts: {differing.length === 0 ? 'none differ from their records' : `${differing.length} differ (${differing.map((d) => `${d.account} by ${money(d.difference ?? '0')}`).join(', ')})`}.
          {!report.controlAccountsBefore.cutoverApplied && differing.length > 0 && ' This is expected until the opening balances are brought across.'}
        </p>
      </section>

      {CLASSES.map((c) => (
        <section key={c.id} aria-labelledby={`rp-class-${c.id}`} className="space-y-3">
          <div>
            <h3 id={`rp-class-${c.id}`} className="font-heading font-semibold text-base text-brand-navy">{c.title}</h3>
            <p className="text-sm text-muted">{c.note}</p>
          </div>
          <ul className="space-y-3">
            {report.rules.filter((r) => r.class === c.id).map((r) => <RuleCard key={r.id} rule={r} itemLimit={report.itemLimit} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function RepairConsoleTab() {
  const finance = useFinanceAccess()
  const scans = useRepairScans()
  const run = useRunRepairScan()
  const [picked, setPicked] = useState<string | null>(null)
  const list = scans.data?.scans ?? []
  const selectedId = picked ?? list[0]?.id ?? null
  const scan = useRepairScan(selectedId)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-muted max-w-prose">
          The historical repair. A scan is a dry run: it reads the books and keeps its own report, and it changes no money. Records change only
          through a batch that someone other than the person who scanned or prepared it has approved.
        </p>
        {finance.can('repair.scan') && (
          <button type="button" className={btnQuiet} disabled={run.isPending} onClick={() => run.mutate(undefined, { onSuccess: (s) => setPicked(s.id) })}>
            {run.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Run a scan
          </button>
        )}
      </div>
      <ErrorNote error={run.error} fallback="Could not run the scan." />

      {scans.isLoading && <div aria-busy="true" aria-label="Loading the scans" className="h-24 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={scans.error} fallback="Could not load the scans." />
      {scans.data && list.length === 0 && <p className="text-sm text-muted">No scan has been run yet.</p>}

      {list.length > 0 && (
        <div role="group" aria-label="Scans, newest first" className="flex flex-wrap gap-2">
          {list.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === selectedId} onClick={() => setPicked(s.id)}
              className={`${btnQuiet} ${s.id === selectedId ? 'bg-page' : ''}`}>
              Scan {s.scanNumber}, {day(s.createdAt)}
            </button>
          ))}
        </div>
      )}

      <RepairBatchesPanel scan={scan.data} />
      <RepairReviewPanel scan={scan.data} />

      {selectedId && scan.isLoading && <div aria-busy="true" aria-label="Loading the report" className="h-32 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />}
      <ErrorNote error={scan.error} fallback="Could not load the report." />
      {scan.data && <Report scan={scan.data} />}
    </div>
  )
}
