'use client'

/**
 * apps/web/src/components/finances/RepairClassBForm.tsx
 *
 * [CHANGE TYPE]: NEW FILE (the batches panel holds class A and the batches; attesting payments is its own form)
 * [PLAN]: Finance Hardening Plan P9-03 (Part 6 §5.3 class B), P9-05 (RB-10, PR-29).
 * [PURPOSE]: Prepare a class B batch from a scan. RB-1 to RB-5 are worked out from the books. RB-6 to RB-8 post only what
 *   Finance attests here (which record, which day, which reference), with one evidence file for the batch. RB-10 moves
 *   legacy cash to a payment account: which account, how much, as at which day, and what shows it.
 * [API]: see hooks/useFinanceRepair.ts
 */

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { usePrepareRepairBatch } from '@/hooks/useFinanceRepair'
import { useFinancialAccounts } from '@/hooks/useFinancialAccounts'
import { ErrorNote, btnPrimary, btnQuiet, inputCls, labelCls, money } from '@/components/settings/finance/PaymentAccountsShared'
import type { RepairAttestation } from '@shared/schemas/finance-repair'
import type { PreparableRuleId, RepairItem, RepairRuleResult, RepairScanDetail } from '@shared/types/finance-repair'

const WORKED_OUT: readonly string[] = ['RB-1', 'RB-2', 'RB-3', 'RB-4', 'RB-5']
const ATTESTED: readonly string[] = ['RB-6', 'RB-7', 'RB-8']
const PARTS = [
  { component: 'PAYROLL_NET', field: 'net', done: 'PAYROLL_NET', label: 'Net salaries' },
  { component: 'PAYE', field: 'paye', done: 'PAYROLL_PAYE', label: 'PAYE' },
  { component: 'PENSION', field: 'pension', done: 'PAYROLL_PENSION', label: 'Pension' },
] as const

interface Line { key: string; rule: 'RB-6' | 'RB-7' | 'RB-8'; id: string; component?: (typeof PARTS)[number]['component']; label: string }
interface Entry { paidOn: string; reference: string }
interface CashMove { financialAccountId: string; amount: string; asOfDate: string; reference: string }
const NO_MOVE: CashMove = { financialAccountId: '', amount: '', asOfDate: '', reference: '' }
const moveStarted = (m: CashMove) => Object.values(m).some((v) => v.trim() !== '')
const moveComplete = (m: CashMove) => Boolean(m.financialAccountId && Number(m.amount) > 0 && m.asOfDate && m.reference.trim())

/** The things that can be attested for one finding: a payroll run has up to three, a loan or advance has one. */
function linesOf(rule: string, item: RepairItem): Line[] {
  if (rule === 'RB-7') return [{ key: `RB-7|${item.sourceId}`, rule, id: item.sourceId, label: `Loan of ${money(item.amount ?? '0')}` }]
  if (rule === 'RB-8') return [{ key: `RB-8|${item.sourceId}`, rule, id: item.sourceId, label: `Advance of ${money(item.amount ?? '0')}` }]
  const attested = Array.isArray(item.evidence.attested) ? item.evidence.attested : []
  const run = String(item.evidence.reference ?? item.sourceId)
  return PARTS
    .filter((p) => Number(item.evidence[p.field] ?? 0) > 0 && !attested.includes(p.done))
    .map((p) => ({
      key: `RB-6|${item.sourceId}|${p.component}`, rule: 'RB-6' as const, id: item.sourceId, component: p.component,
      label: `${run}, ${p.label} ${money(String(item.evidence[p.field]))}`,
    }))
}

function attestationOf(line: Line, entry: Entry): RepairAttestation {
  const said = { paidOn: entry.paidOn, reference: entry.reference.trim() }
  if (line.rule === 'RB-6') return { ruleId: 'RB-6', payrollRunId: line.id, component: line.component!, ...said }
  if (line.rule === 'RB-7') return { ruleId: 'RB-7', loanId: line.id, ...said }
  return { ruleId: 'RB-8', advanceId: line.id, ...said }
}

export function RepairClassBForm({ scan }: { scan: RepairScanDetail }) {
  const prepare = usePrepareRepairBatch()
  const [left, setLeft] = useState<Set<string>>(new Set())
  const [ticked, setTicked] = useState<Record<string, Entry>>({})
  const [file, setFile] = useState<File | null>(null)
  const [moves, setMoves] = useState<CashMove[]>([NO_MOVE])

  const found = (ids: readonly string[]): RepairRuleResult[] =>
    scan.report.rules.filter((r) => ids.includes(r.id) && !r.failed && r.count > 0)
  const worked = found(WORKED_OUT)
  const attested = found(ATTESTED)
  const legacy = found(['RB-10'])[0]
  const accounts = useFinancialAccounts(Boolean(legacy))
  if (worked.length === 0 && attested.length === 0 && !legacy) return <p className="text-sm text-muted">Scan {scan.scanNumber} found nothing for class B.</p>

  const lines = attested.flatMap((r) => r.items.flatMap((item) => linesOf(r.id, item)))
  const chosenLines = lines.filter((l) => ticked[l.key])
  const chosenRules = worked.filter((r) => !left.has(r.id)).map((r) => r.id as PreparableRuleId)
  const chosenMoves = legacy ? moves.filter(moveStarted) : []
  const ruleIds: PreparableRuleId[] = [
    ...chosenRules, ...new Set(chosenLines.map((l) => l.rule)), ...(chosenMoves.length > 0 ? ['RB-10' as const] : []),
  ]
  const attestations: RepairAttestation[] = [
    ...chosenLines.map((l) => attestationOf(l, ticked[l.key]!)),
    ...chosenMoves.map((m) => ({
      ruleId: 'RB-10' as const, financialAccountId: m.financialAccountId, amount: Number(m.amount), asOfDate: m.asOfDate,
      reference: m.reference.trim(),
    })),
  ]
  const unfinished = chosenLines.some((l) => !ticked[l.key]!.paidOn || !ticked[l.key]!.reference.trim())
    || !chosenMoves.every(moveComplete)
  const needsFile = attestations.length > 0 && !file
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Blantyre' })

  const toggleRule = (id: string) => setLeft((now) => {
    const next = new Set(now)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const toggleLine = (key: string) => setTicked((now) => {
    const next = { ...now }
    if (next[key]) delete next[key]
    else next[key] = { paidOn: '', reference: '' }
    return next
  })
  const edit = (key: string, change: Partial<Entry>) => setTicked((now) => ({ ...now, [key]: { ...now[key]!, ...change } }))
  const done = prepare.data
  const active = (accounts.data ?? []).filter((a) => a.status === 'ACTIVE')
  const editMove = (index: number, change: Partial<CashMove>) =>
    setMoves((now) => now.map((m, i) => (i === index ? { ...m, ...change } : m)))

  return (
    <form
      className="border border-base rounded-2xl p-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        prepare.mutate({
          scanId: scan.id, repairClass: 'B', ruleIds,
          ...(attestations.length > 0 ? { attestations, file: file! } : {}),
        })
      }}
    >
      <div>
        <p className="text-sm font-heading font-semibold text-brand-navy">Prepare class B adjusting entries from scan {scan.scanNumber}</p>
        <p className="text-sm text-muted">Apply RB-1 and RB-2 before RB-4 and RB-5, and RB-5 before attesting PAYE or pension.</p>
      </div>
      {worked.length > 0 && (
        <fieldset className="space-y-1">
          <legend className={labelCls}>Worked out from the books</legend>
          {worked.map((r) => (
            <label key={r.id} className="flex items-center gap-3 min-h-11 text-sm text-body">
              <input type="checkbox" className="w-4 h-4" checked={!left.has(r.id)} onChange={() => toggleRule(r.id)} />
              <span>{r.id}, {r.title} ({r.count.toLocaleString('en-GB')})</span>
            </label>
          ))}
        </fieldset>
      )}
      {attested.map((r) => (
        <fieldset key={r.id} className="space-y-2">
          <legend className={labelCls}>{r.id}, {r.title}. Tick only what a statement or voucher shows.</legend>
          {r.items.flatMap((item) => linesOf(r.id, item)).map((line) => {
            const entry = ticked[line.key]
            return (
              <div key={line.key} className="flex flex-wrap items-end gap-2">
                <label className="flex items-center gap-3 min-h-11 text-sm text-body flex-1 min-w-48">
                  <input type="checkbox" className="w-4 h-4" checked={Boolean(entry)} onChange={() => toggleLine(line.key)} />
                  <span>{line.label}</span>
                </label>
                {entry && (
                  <>
                    <label>
                      <span className={labelCls}>Day paid</span>
                      <input type="date" className={inputCls} max={today} value={entry.paidOn} aria-label={`Day paid: ${line.label}`}
                        onChange={(e) => edit(line.key, { paidOn: e.target.value })} />
                    </label>
                    <label>
                      <span className={labelCls}>Reference</span>
                      <input className={inputCls} value={entry.reference} maxLength={120} aria-label={`Reference: ${line.label}`}
                        onChange={(e) => edit(line.key, { reference: e.target.value })} />
                    </label>
                  </>
                )}
              </div>
            )
          })}
          {r.count > r.items.length && <p className="text-xs text-muted">The scan lists {r.items.length} of {r.count}. Scan again after this batch for the rest.</p>}
        </fieldset>
      ))}
      {legacy && (
        <fieldset className="space-y-2">
          <legend className={labelCls}>RB-10, {legacy.title}. Enter only what a statement or cash count shows.</legend>
          <p className="text-sm text-muted">
            Legacy cash holds {money(legacy.amount ?? '0')}. Apply RB-1 to RB-8 first, because they also post to it.
          </p>
          {accounts.isSuccess && active.length === 0 && <p className="text-sm text-body">Register a payment account before moving legacy cash.</p>}
          {moves.map((move, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2">
              <label className="flex-1 min-w-48">
                <span className={labelCls}>Payment account</span>
                <select className={inputCls} value={move.financialAccountId} aria-label={`Payment account, line ${index + 1}`}
                  onChange={(e) => editMove(index, { financialAccountId: e.target.value })}>
                  <option value="">Choose an account</option>
                  {active.map((a) => (
                    <option key={a.id} value={a.id}>{[a.displayName, a.accountNumberMasked].filter(Boolean).join(' · ')}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className={labelCls}>Amount (MWK)</span>
                <input type="number" min="0.01" step="0.01" inputMode="decimal" className={inputCls} value={move.amount}
                  aria-label={`Amount, line ${index + 1}`} onChange={(e) => editMove(index, { amount: e.target.value })} />
              </label>
              <label>
                <span className={labelCls}>Held on</span>
                <input type="date" className={inputCls} max={today} value={move.asOfDate} aria-label={`Held on, line ${index + 1}`}
                  onChange={(e) => editMove(index, { asOfDate: e.target.value })} />
              </label>
              <label>
                <span className={labelCls}>Statement or count reference</span>
                <input className={inputCls} value={move.reference} maxLength={120} aria-label={`Reference, line ${index + 1}`}
                  onChange={(e) => editMove(index, { reference: e.target.value })} />
              </label>
              {moves.length > 1 && (
                <button type="button" className={btnQuiet} aria-label={`Remove line ${index + 1}`}
                  onClick={() => setMoves((now) => now.filter((_, i) => i !== index))}>Remove</button>
              )}
            </div>
          ))}
          <button type="button" className={btnQuiet} onClick={() => setMoves((now) => [...now, NO_MOVE])}>Add another account</button>
        </fieldset>
      )}
      {attestations.length > 0 && (
        <label className="block">
          <span className={labelCls}>Evidence for what you attest (statement, voucher or cash count)</span>
          <input type="file" className={inputCls} accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
      )}
      <button type="submit" className={btnPrimary} disabled={ruleIds.length === 0 || unfinished || needsFile || prepare.isPending}>
        {prepare.isPending && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        Prepare class B batch
      </button>
      <ErrorNote error={prepare.error} fallback="Could not prepare the batch." />
      {done && (
        <p role="status" className="text-sm text-body">
          {done.batchId
            ? `Batch prepared with ${done.itemCount === 1 ? '1 change' : `${done.itemCount} changes`}.`
            : 'Nothing new to change: these records are fixed or already in a waiting batch.'}
          {done.reviewCount > 0 && ` ${done.reviewCount === 1 ? '1 record was' : `${done.reviewCount} records were`} left for manual review.`}
        </p>
      )}
    </form>
  )
}
