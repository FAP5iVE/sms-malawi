'use client'

/**
 * apps/web/src/components/finances/LedgerStatements.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; Part 5 §4.13).
 * [PURPOSE]: The statements read from the ledger, as panels of the Accounting tab: trial balance, income statement,
 *   balance sheet (six owner questions), cash flow and ageing. Each has a period or date chooser, says whether it agrees
 *   with itself (debits against credits, assets against liabilities and equity, register against ledger) and can be
 *   downloaded as CSV. Where a control account has a sub-ledger, the line says whether the two agree.
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, Download, FileText } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { useFinancialPeriods } from '@/hooks/useFinanceLedger'
import {
  rangeQuery, useAgeing, useBalanceSheet, useCashFlow, useControlAccounts, useIncomeStatement, useTrialBalance, type StatementRange,
} from '@/hooks/useFinanceStatements'
import { openDocument } from '@/lib/openFinancePdf'
import { csvFilename, downloadCsv, type CsvColumn } from '@/lib/csv'
import { formatMWK } from '@shared/constants/malawi'
import { todayInSchool } from '@shared/utils/assignment'
import type { AgeingBucketKey, ControlTie } from '@shared/types/finance-statements'
import { toast } from 'sonner'

const FIELD = 'min-h-11 border border-base rounded-xl px-3 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const LABEL = 'block text-xs font-heading font-semibold text-muted mb-1.5'
const TH = 'px-4 py-3 text-xs font-heading font-semibold text-muted'
const money = (text: string) => formatMWK(Number(text))
const nonZero = (text: string) => Number(text) !== 0
const monthName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })

// ─── Shared pieces ───────────────────────────────────────────────────────────

/** A financial period, or two dates of the person's choosing. */
function RangePicker({ value, onChange }: { value: StatementRange; onChange: (next: StatementRange) => void }) {
  const periods = useFinancialPeriods()
  const rows = periods.data?.periods ?? []
  const today = todayInSchool(new Date())
  return (
    <div className="flex items-end gap-4 flex-wrap">
      <div>
        <label htmlFor="range-kind" className={LABEL}>Cover</label>
        <select id="range-kind" className={FIELD} value={value.kind}
          onChange={(e) => onChange(e.target.value === 'period'
            ? { kind: 'period', periodId: rows.find((p) => p.startDate <= today && today <= p.endDate)?.id ?? rows[0]?.id ?? '' }
            : { kind: 'dates', from: `${today.slice(0, 4)}-01-01`, to: today })}>
          <option value="period" disabled={rows.length === 0}>A financial period</option>
          <option value="dates">Two dates</option>
        </select>
      </div>
      {value.kind === 'period' ? (
        <div>
          <label htmlFor="range-period" className={LABEL}>Period</label>
          <select id="range-period" className={FIELD} value={value.periodId} onChange={(e) => onChange({ kind: 'period', periodId: e.target.value })}>
            {rows.length === 0 && <option value="">No periods yet</option>}
            {[...rows].reverse().map((p) => (
              <option key={p.id} value={p.id}>{monthName(p.startDate)} ({p.status === 'OPEN' ? 'open' : p.status === 'CLOSED' ? 'closed' : 'closing'})</option>
            ))}
          </select>
        </div>
      ) : (
        <>
          <div>
            <label htmlFor="range-from" className={LABEL}>From</label>
            <input id="range-from" type="date" className={FIELD} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          </div>
          <div>
            <label htmlFor="range-to" className={LABEL}>To</label>
            <input id="range-to" type="date" className={FIELD} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
          </div>
        </>
      )}
    </div>
  )
}

const defaultRange = (): StatementRange => {
  const today = todayInSchool(new Date())
  return { kind: 'dates', from: `${today.slice(0, 4)}-01-01`, to: today }
}

function PdfButton({ path }: { path: string }) {
  return (
    <button type="button" className="min-h-11 px-4 inline-flex items-center gap-2 rounded-xl border border-base text-sm font-heading font-semibold text-body hover:bg-page"
      onClick={() => void openDocument(`/finances/reports/${path}`, 'the PDF')}>
      <FileText className="w-4 h-4" aria-hidden="true" /> PDF
    </button>
  )
}

function DownloadButton<T>({ label, rows, columns }: { label: string; rows: readonly T[]; columns: readonly CsvColumn<T>[] }) {
  return (
    <button type="button" className="min-h-11 px-4 inline-flex items-center gap-2 rounded-xl border border-base text-sm font-heading font-semibold text-body hover:bg-page"
      onClick={() => { if (!downloadCsv(csvFilename(label), rows, columns)) toast.error('There is nothing to download yet.') }}>
      <Download className="w-4 h-4" aria-hidden="true" /> Download CSV
    </button>
  )
}

function Loading({ what }: { what: string }) {
  return <div className="text-center py-12 text-muted text-sm" role="status">Loading {what}</div>
}

function Failed({ what }: { what: string }) {
  return <div className="text-center py-12 text-sm text-status-danger border border-dashed border-base rounded-xl" role="alert">Could not load the {what}. Try again in a moment.</div>
}

/** One line under a statement: does it agree with itself. A fault is shown, never hidden. */
function Check({ ok, agrees, differs }: { ok: boolean; agrees: string; differs: string }) {
  return (
    <p className="text-sm" role={ok ? undefined : 'alert'}>
      {ok
        ? <StatusText tone="success" size="md">{agrees}</StatusText>
        : <StatusText tone="danger" size="md">{differs}</StatusText>}
    </p>
  )
}

// ─── Trial balance ────────────────────────────────────────────────────────────

export function TrialBalancePanel() {
  const [asAt, setAsAt] = useState(() => todayInSchool(new Date()))
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(asAt)
  const { data, isLoading, isError } = useTrialBalance(`asAt=${asAt}`, ready)
  const columns: CsvColumn<NonNullable<typeof data>['rows'][number]>[] = [
    { label: 'Code', value: (r) => r.code }, { label: 'Account', value: (r) => r.name }, { label: 'Type', value: (r) => r.type },
    { label: 'Debit', value: (r) => r.closingDebit }, { label: 'Credit', value: (r) => r.closingCredit },
  ]
  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <div>
          <label htmlFor="tb-asat" className={LABEL}>As at</label>
          <input id="tb-asat" type="date" className={FIELD} value={asAt} onChange={(e) => setAsAt(e.target.value)} />
        </div>
        {data && <DownloadButton label={`trial-balance-${asAt}`} rows={data.rows} columns={columns} />}
        {data && <PdfButton path={`trial-balance/pdf?asAt=${asAt}`} />}
      </div>
      {isLoading && <Loading what="the trial balance" />}
      {isError && <Failed what="trial balance" />}
      {data && (
        <>
          <Check ok={data.balanced} agrees="Debits equal credits." differs={`Debits and credits differ by ${money(data.difference)}. The books need attention.`} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <caption className="sr-only">Trial balance as at {asAt}</caption>
              <thead>
                <tr className="bg-page border-b border-base">
                  <th scope="col" className={`${TH} text-left`}>Code</th><th scope="col" className={`${TH} text-left`}>Account</th>
                  <th scope="col" className={`${TH} text-left`}>Type</th><th scope="col" className={`${TH} text-right`}>Debit</th><th scope="col" className={`${TH} text-right`}>Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-base">
                {data.rows.filter((r) => nonZero(r.closing) || r.isActive).map((r) => (
                  <tr key={r.accountId} className="hover:bg-page transition-colors">
                    <td className="px-4 py-3 font-mono text-xs text-muted">{r.code}</td>
                    <td className="px-4 py-3 font-medium">{r.name}{!r.isActive && <span className="text-xs text-muted"> (retired)</span>}</td>
                    <td className="px-4 py-3 text-xs text-muted">{r.type.toLowerCase()}</td>
                    <td className="px-4 py-3 text-right tabular">{nonZero(r.closingDebit) ? money(r.closingDebit) : ''}</td>
                    <td className="px-4 py-3 text-right tabular">{nonZero(r.closingCredit) ? money(r.closingCredit) : ''}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-page border-t-2 border-base font-bold">
                  <td colSpan={3} className="px-4 py-3 text-xs text-muted">Totals</td>
                  <td className="px-4 py-3 text-right tabular">{money(data.totals.closingDebit)}</td>
                  <td className="px-4 py-3 text-right tabular">{money(data.totals.closingCredit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

// ─── Income statement ─────────────────────────────────────────────────────────

export function IncomeStatementPanel() {
  const [range, setRange] = useState<StatementRange>(defaultRange)
  const { data, isLoading, isError } = useIncomeStatement(range)
  const rows = useMemo(() => (data?.sections ?? []).flatMap((s) => s.lines.map((l) => ({ section: s.label, ...l }))), [data])
  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <RangePicker value={range} onChange={setRange} />
        {data && <PdfButton path={`income-statement/pdf?${rangeQuery(range)}`} />}
        {data && (
          <DownloadButton label={`income-statement-${data.basis.from}-${data.basis.to}`} rows={rows}
            columns={[{ label: 'Section', value: (r) => r.section }, { label: 'Code', value: (r) => r.code }, { label: 'Account', value: (r) => r.name }, { label: 'Amount', value: (r) => r.amount }]} />
        )}
      </div>
      {isLoading && <Loading what="the income statement" />}
      {isError && <Failed what="income statement" />}
      {data && (
        <div className="space-y-4">
          <div className={`rounded-2xl p-6 border ${Number(data.netResult) >= 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-brand-coral/8 border-brand-coral/25'}`}>
            <p className="text-xs font-heading font-semibold text-muted mb-1">{Number(data.netResult) >= 0 ? 'Surplus for the period' : 'Deficit for the period'}</p>
            <p className="text-3xl font-bold font-heading tabular">{money(data.netResult)}</p>
            <p className="text-xs text-muted mt-2">Revenue after scholarships and waivers {money(data.netRevenue)}, less expenses {money(data.totalExpenses)}.</p>
          </div>
          <div className="grid md:grid-cols-2 gap-5">
            {data.sections.filter((s) => s.lines.length > 0).map((section) => (
              <div key={section.key} className="overflow-hidden">
                <div className="bg-page border-b border-base px-4 py-3 flex items-center justify-between">
                  <h3 className="font-heading font-semibold text-sm">{section.label}</h3>
                  <span className="font-bold font-heading tabular">{money(section.total)}</span>
                </div>
                <div className="divide-y divide-base">
                  {section.lines.map((l) => (
                    <div key={l.code} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span className="text-muted">{l.code} {l.name}</span>
                      <span className="font-medium tabular text-body">{money(l.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {data.sections.every((s) => s.lines.length === 0) && (
            <p className="text-center py-8 text-muted text-sm border border-dashed border-base rounded-xl">Nothing was posted in this period.</p>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Balance sheet ────────────────────────────────────────────────────────────

const TILES: ReadonlyArray<{ key: keyof NonNullable<ReturnType<typeof useBalanceSheet>['data']>['tiles']; label: string; hint: string }> = [
  { key: 'schoolOwns', label: 'The school owns', hint: 'Cash, money owed to the school and other assets' },
  { key: 'owedToSchool', label: 'Owed to the school', hint: 'Fees, fines, sponsors, staff loans and advances' },
  { key: 'owedToSuppliers', label: 'Owed to suppliers', hint: 'Approved bills not yet paid' },
  { key: 'owedToStaffAndStatutory', label: 'Owed to staff and the tax office', hint: 'Salaries, PAYE and pensions to pay over' },
  { key: 'studentAdvanceCredit', label: 'Students paid in advance', hint: 'Credit held for students and fees received early' },
  { key: 'accumulatedSurplus', label: 'Accumulated surplus', hint: 'What the school has kept over the years' },
]

export function BalanceSheetPanel() {
  const [asAt, setAsAt] = useState(() => todayInSchool(new Date()))
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(asAt)
  const { data, isLoading, isError } = useBalanceSheet(`asAt=${asAt}`, ready)
  const control = useControlAccounts()
  const rows = useMemo(() => data ? [...data.assets, ...data.liabilities, ...data.equity].flatMap((s) => s.lines.map((l) => ({ section: s.label, ...l }))) : [], [data])
  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <div>
          <label htmlFor="bs-asat" className={LABEL}>As at</label>
          <input id="bs-asat" type="date" className={FIELD} value={asAt} onChange={(e) => setAsAt(e.target.value)} />
        </div>
        {data && <PdfButton path={`balance-sheet/pdf?asAt=${asAt}`} />}
        {data && <DownloadButton label={`balance-sheet-${asAt}`} rows={rows}
          columns={[{ label: 'Section', value: (r) => r.section }, { label: 'Code', value: (r) => r.code }, { label: 'Account', value: (r) => r.name }, { label: 'Amount', value: (r) => r.amount }]} />}
      </div>
      {isLoading && <Loading what="the balance sheet" />}
      {isError && <Failed what="balance sheet" />}
      {data && (
        <>
          <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3" aria-label="The balance sheet in six questions">
            {TILES.map((tile) => (
              <li key={tile.key} className="rounded-2xl border border-base p-4">
                <p className="text-xs font-heading font-semibold text-muted">{tile.label}</p>
                <p className="text-2xl font-bold font-heading tabular mt-1">{money(data.tiles[tile.key])}</p>
                <p className="text-xs text-muted mt-1">{tile.hint}</p>
              </li>
            ))}
          </ul>
          <Check ok={data.balanced} agrees="Assets equal liabilities plus equity." differs={`Assets differ from liabilities plus equity by ${money(data.difference)}. The books need attention.`} />
          <div className="grid md:grid-cols-2 gap-5">
            <div className="space-y-4">
              {data.assets.filter((s) => s.lines.length > 0).map((s) => <SectionBlock key={s.key} label={s.label} total={s.total} lines={s.lines} ties={control.data?.ties} />)}
              <TotalRow label="Total assets" value={data.totalAssets} />
            </div>
            <div className="space-y-4">
              {[...data.liabilities, ...data.equity].filter((s) => s.lines.length > 0).map((s) => <SectionBlock key={s.key} label={s.label} total={s.total} lines={s.lines} ties={control.data?.ties} />)}
              <TotalRow label="Total liabilities and equity" value={data.totalLiabilitiesAndEquity} />
            </div>
          </div>
          {data.priorYearsResult !== '0.00' && (
            <p className="text-xs text-muted">
              Earlier years are not carried forward by a closing entry, so their result of {money(data.priorYearsResult)} is added to equity here.
              This year began on {data.currentYearStart}.
            </p>
          )}
          <p className="text-xs text-muted">Fixed assets and stock valuation are not in use yet; the school owns no recorded assets of those kinds.</p>
        </>
      )}
    </div>
  )
}

function TieNote({ tie }: { tie: ControlTie }) {
  if (tie.status === 'AGREES') return <StatusText tone="success">Agrees with {tie.subLedger.toLowerCase()}</StatusText>
  if (tie.status === 'DIFFERS') return <StatusText tone="warning">Differs from {tie.subLedger.toLowerCase()} by {money(tie.difference ?? '0')}</StatusText>
  return <span className="text-xs text-muted">Not checked</span>
}

function SectionBlock({ label, total, lines, ties }: { label: string; total: string; lines: Array<{ code: string; name: string; amount: string }>; ties: ControlTie[] | undefined }) {
  return (
    <div className="overflow-hidden">
      <div className="bg-page border-b border-base px-4 py-3 flex items-center justify-between">
        <h3 className="font-heading font-semibold text-sm">{label}</h3>
        <span className="font-bold font-heading tabular">{money(total)}</span>
      </div>
      <div className="divide-y divide-base">
        {lines.map((l) => {
          const tie = ties?.find((t) => t.accountCode === l.code)
          return (
            <div key={`${l.code}-${l.name}`} className="px-4 py-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted">{l.code} {l.name}</span>
                <span className="font-medium tabular text-body">{money(l.amount)}</span>
              </div>
              {tie && tie.status !== 'NOT_CHECKED' && <div className="mt-0.5" title={tie.note ?? undefined}><TieNote tie={tie} /></div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TotalRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between px-4 py-3 border-t-2 border-base font-bold font-heading">
      <span>{label}</span><span className="tabular">{money(value)}</span>
    </div>
  )
}

// ─── Cash flow ───────────────────────────────────────────────────────────────

export function CashFlowPanel() {
  const [range, setRange] = useState<StatementRange>(defaultRange)
  const { data, isLoading, isError } = useCashFlow(range)
  const rows = useMemo(() => data ? [
    ...data.received.map((l) => ({ direction: 'Received', ...l })),
    ...data.paid.map((l) => ({ direction: 'Paid', ...l })),
  ] : [], [data])
  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <RangePicker value={range} onChange={setRange} />
        {data && <PdfButton path={`cash-flow/pdf?${rangeQuery(range)}`} />}
        {data && <DownloadButton label={`cash-flow-${data.basis.from}-${data.basis.to}`} rows={rows}
          columns={[{ label: 'Direction', value: (r) => r.direction }, { label: 'What for', value: (r) => r.label }, { label: 'Amount', value: (r) => r.amount }]} />}
      </div>
      {isLoading && <Loading what="the cash flow" />}
      {isError && <Failed what="cash flow" />}
      {data && (
        <>
          <Check ok={data.reconciles} agrees="The recorded movements explain the ledger's cash." differs={`The recorded movements and the ledger's cash differ by ${money(data.difference)}.`} />
          <div className="grid md:grid-cols-2 gap-5">
            <FlowBlock title="Money received" lines={data.received} total={data.totalReceived} />
            <FlowBlock title="Money paid" lines={data.paid} total={data.totalPaid} />
          </div>
          <dl className="grid sm:grid-cols-3 gap-3">
            {[['Cash at the start', data.openingCash], ['Net movement', data.netMovement], ['Cash at the end', data.closingCash]].map(([term, value]) => (
              <div key={term} className="rounded-2xl border border-base p-4">
                <dt className="text-xs font-heading font-semibold text-muted">{term}</dt>
                <dd className="text-2xl font-bold font-heading tabular mt-1">{money(value!)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  )
}

function FlowBlock({ title, lines, total }: { title: string; lines: Array<{ label: string; amount: string }>; total: string }) {
  return (
    <div className="overflow-hidden">
      <div className="bg-page border-b border-base px-4 py-3 flex items-center justify-between">
        <h3 className="font-heading font-semibold text-sm">{title}</h3>
        <span className="font-bold font-heading tabular">{money(total)}</span>
      </div>
      {lines.length === 0
        ? <p className="px-4 py-6 text-sm text-muted">Nothing in this period.</p>
        : <div className="divide-y divide-base">{lines.map((l) => (
          <div key={l.label} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <span className="text-muted">{l.label}</span><span className="font-medium tabular">{money(l.amount)}</span>
          </div>
        ))}</div>}
    </div>
  )
}

// ─── Ageing ───────────────────────────────────────────────────────────────────

const BUCKET_TONE: Record<AgeingBucketKey, string> = { current: '', d1_30: '', d31_60: 'text-status-warning', d61_90: 'text-status-warning', d90_plus: 'text-status-danger' }

export function AgeingPanel() {
  const [kind, setKind] = useState<'receivables' | 'payables'>('receivables')
  const { data, isLoading, isError } = useAgeing(kind)
  return (
    <div className="space-y-5">
      <div className="flex items-end gap-4 flex-wrap">
        <div>
          <label htmlFor="ageing-kind" className={LABEL}>Show</label>
          <select id="ageing-kind" className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="receivables">Who owes the school</option>
            <option value="payables">Whom the school owes</option>
          </select>
        </div>
        {data && <DownloadButton label={`${kind}-ageing-${data.asAt}`} rows={data.rows}
          columns={[{ label: 'Name', value: (r) => r.name }, { label: 'Reference', value: (r) => r.reference }, { label: 'Due', value: (r) => r.dueDate }, { label: 'Days', value: (r) => r.daysPastDue }, { label: 'Outstanding', value: (r) => r.outstanding }]} />}
      </div>
      {isLoading && <Loading what="the ageing report" />}
      {isError && <Failed what="ageing report" />}
      {data && (
        <>
          <p className="text-xs text-muted">
            As at {data.asAt}. {data.agedFrom === 'DUE_DATE' ? 'Counted from each invoice due date.' : 'Counted from the day each bill was recorded; no payment terms are stored.'}
          </p>
          <ul className="grid sm:grid-cols-5 gap-3" aria-label="Amounts by age">
            {data.buckets.map((b) => (
              <li key={b.key} className="rounded-2xl border border-base p-4">
                <p className="text-xs font-heading font-semibold text-muted">{b.label}</p>
                <p className={`text-lg font-bold font-heading tabular mt-1 ${BUCKET_TONE[b.key]}`}>{money(b.amount)}</p>
                <p className="text-xs text-muted">{b.count} {b.count === 1 ? 'item' : 'items'}</p>
              </li>
            ))}
          </ul>
          <p className="font-heading font-semibold">Total {money(data.total)}</p>
          {data.rows.length === 0 ? (
            <p className="text-center py-8 text-muted text-sm border border-dashed border-base rounded-xl">Nothing is outstanding.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">Outstanding items, largest first</caption>
                <thead>
                  <tr className="bg-page border-b border-base">
                    <th scope="col" className={`${TH} text-left`}>Name</th><th scope="col" className={`${TH} text-left`}>Reference</th>
                    <th scope="col" className={`${TH} text-left`}>{data.agedFrom === 'DUE_DATE' ? 'Due' : 'Age'}</th><th scope="col" className={`${TH} text-right`}>Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-base">
                  {data.rows.map((r) => (
                    <tr key={r.id} className="hover:bg-page transition-colors">
                      <td className="px-4 py-3 font-medium">{r.name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-muted">{r.reference ?? ''}</td>
                      <td className="px-4 py-3 text-xs text-muted">{r.dueDate ?? `${Math.max(r.daysPastDue, 0)} days`}</td>
                      <td className="px-4 py-3 text-right tabular">{money(r.outstanding)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.truncated && (
            <p className="text-xs text-muted flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> Showing the largest {data.rows.length}. The totals above include every item.</p>
          )}
        </>
      )}
    </div>
  )
}

