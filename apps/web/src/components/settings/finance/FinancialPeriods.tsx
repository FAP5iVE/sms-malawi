'use client'

/**
 * apps/web/src/components/settings/finance/FinancialPeriods.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-05 (D-19; Part 5 §4.3: calendar of periods with status and a lock on closed ones).
 * [PURPOSE]: The monthly periods by fiscal year, generating a fiscal year, and (P8-03) closing and reopening a month.
 * [API]: GET /finance-ledger/periods, POST /finance-ledger/periods/generate
 */

import { useState } from 'react'
import { Loader2, Lock } from 'lucide-react'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import { StatusText } from '@/components/shared/StatusText'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useFinancialPeriods, useGeneratePeriods, type FinancialPeriodRow } from '@/hooks/useFinanceLedger'
import { PeriodClosePanel } from './PeriodClosePanel'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls } from './PaymentAccountsShared'

const monthName = (iso: string, withYear = true) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' })

/** "2026" for a calendar year, "2026/27" when the fiscal year starts later than January. */
export const fiscalYearName = (year: number, startMonth: number) =>
  startMonth === 1 ? String(year) : `${year}/${String(year + 1).slice(2)}`

const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: i + 1,
  name: new Date(Date.UTC(2026, i, 1)).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
}))

function PeriodStatus({ status }: { status: FinancialPeriodRow['status'] }) {
  if (status === 'OPEN') return <StatusText tone="success">Open</StatusText>
  if (status === 'SOFT_CLOSED') return <StatusText tone="warning">Being closed</StatusText>
  return (
    <span className="inline-flex items-center gap-1.5">
      <Lock className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
      <StatusText tone="neutral">Closed</StatusText>
    </span>
  )
}

export function FinancialPeriods() {
  const finance = useFinanceAccess()
  const mayGenerate = finance.can('period.generate')
  const { data, isLoading, error, refetch } = useFinancialPeriods()
  const generate = useGeneratePeriods()
  const [startMonth, setStartMonth] = useState<number | null>(null)
  const [confirmYear, setConfirmYear] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = data?.periods.find((p) => p.id === selectedId) ?? null

  const chosenMonth = startMonth ?? data?.fiscalYearStartMonth ?? 1
  const years = [...new Set((data?.periods ?? []).map((p) => p.fiscalYear))].sort((a, b) => b - a)
  // With no periods, which year holds today depends on the start month being chosen.
  const generatable = !data ? [] : data.periods.length === 0
    ? [new Date().getFullYear() - (new Date().getMonth() + 1 >= chosenMonth ? 0 : 1)]
    : data.generatable

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-heading font-bold text-lg text-brand-navy">Financial periods</h2>
        <p className="text-sm text-muted mt-0.5 max-w-2xl">
          The ledger is kept in monthly periods. Once periods exist and the accounts registry is switched on, nothing can be
          posted to a date outside an open period. High Rank closes a month once its checklist has passed.
        </p>
      </div>

      {isLoading && (
        <div aria-busy="true" aria-label="Loading periods" className="space-y-2">
          {[0, 1, 2].map((row) => <div key={row} className="h-12 rounded-xl bg-page animate-pulse motion-reduce:animate-none" />)}
        </div>
      )}
      {error && (
        <div className="space-y-3">
          <ErrorNote error={error} fallback="Could not load the periods." />
          <button type="button" className={btnQuiet} onClick={() => void refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          <p className="text-sm text-body">
            {data.enforced ? 'Postings are checked against these periods.' : 'Postings are not checked against periods yet.'}
          </p>
          {data.periods.length > 0 && data.uncoveredMonths.length > 0 && (
            <p role="alert" className="text-sm text-tone-coral">
              No period for {data.uncoveredMonths.map((m) => monthName(m)).join(', ')}. Generate the missing fiscal year before then.
            </p>
          )}
          {data.periods.length === 0 && (
            <p className="text-sm text-body max-w-2xl">
              No periods have been generated. Generate the current fiscal year before switching the accounts registry on.
            </p>
          )}

          {mayGenerate && (
            <div className="flex flex-wrap items-end gap-3">
              {!data.startMonthLocked && (
                <div>
                  <label htmlFor="fp-start" className={labelCls}>Fiscal year starts in</label>
                  <select id="fp-start" className={inputCls} value={chosenMonth} onChange={(e) => setStartMonth(Number(e.target.value))}>
                    {MONTHS.map((m) => <option key={m.value} value={m.value}>{m.name}</option>)}
                  </select>
                </div>
              )}
              {generatable.map((year) => (
                <button key={year} type="button" className={data.periods.length === 0 ? btnPrimary : btnQuiet}
                  disabled={generate.isPending}
                  onClick={() => { setMessage(null); generate.reset(); setConfirmYear(year) }}>
                  {generate.isPending && generate.variables?.fiscalYear === year && <Loader2 className="w-4 h-4 animate-spin" />}
                  Generate {fiscalYearName(year, chosenMonth)}
                </button>
              ))}
            </div>
          )}
          {message && <p role="status" className="text-sm text-body">{message}</p>}
          <ErrorNote error={generate.error} fallback="Could not generate the periods." />

          {years.map((year) => (
            <section key={year} aria-label={`Fiscal year ${fiscalYearName(year, data.fiscalYearStartMonth)}`} className="space-y-2">
              <h3 className="font-heading font-semibold text-sm text-body">Fiscal year {fiscalYearName(year, data.fiscalYearStartMonth)}</h3>
              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {data.periods.filter((p) => p.fiscalYear === year).map((period) => (
                  <li key={period.id}>
                    <button
                      type="button"
                      aria-pressed={selectedId === period.id}
                      onClick={() => setSelectedId(selectedId === period.id ? null : period.id)}
                      className={`w-full min-h-[44px] flex items-center justify-between gap-3 border rounded-xl px-3 py-2.5 text-sm text-left hover:bg-page transition-colors ${selectedId === period.id ? 'border-brand-teal' : 'border-base'}`}
                    >
                      <span className="text-body">{monthName(period.startDate)}</span>
                      <PeriodStatus status={period.status} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {selected && <PeriodClosePanel period={selected} monthLabel={monthName(selected.startDate)} />}
        </>
      )}

      <ConfirmDialog
        open={confirmYear !== null}
        title={`Generate fiscal year ${confirmYear === null ? '' : fiscalYearName(confirmYear, chosenMonth)}?`}
        description={
          data?.startMonthLocked
            ? 'Twelve open monthly periods are created.'
            : `Twelve open monthly periods are created, starting in ${MONTHS[chosenMonth - 1]!.name}. The start month cannot be changed afterwards.`
        }
        confirmLabel="Generate"
        confirming={generate.isPending}
        confirmingLabel="Generating…"
        onCancel={() => setConfirmYear(null)}
        onConfirm={() => {
          if (confirmYear === null) return
          generate.mutate(
            { fiscalYear: confirmYear, ...(data?.startMonthLocked ? {} : { startMonth: chosenMonth }) },
            {
              onSuccess: (result) => {
                setConfirmYear(null)
                setMessage(`${result.created} periods created.`)
              },
              onError: () => setConfirmYear(null),
            },
          )
        }}
      />
    </div>
  )
}
