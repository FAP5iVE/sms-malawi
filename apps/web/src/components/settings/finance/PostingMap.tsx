'use client'

/**
 * apps/web/src/components/settings/finance/PostingMap.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P2-02 (Part 5 §4.2: Settings → Finance → Posting Map; SoD-13).
 * [PURPOSE]: Shows where each kind of posting goes ("tuition fee revenue" → account 4000). Finance proposes a different
 *   account with a reason; High Rank approves or rejects it, and never the person who proposed it. An approved change
 *   applies to postings made from then on; entries already posted are not touched. The screen lists only accounts the
 *   server will accept for the key, and shows the server's own message when it refuses.
 * [API]: GET /finance-ledger/mappings, GET /finance-ledger/mappings/:key/(candidates|history),
 *        POST /finance-ledger/mappings/proposals, POST /finance-ledger/mappings/proposals/:id/decision
 */

import { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { StatusText } from '@/components/shared/StatusText'
import { useFinanceAccess } from '@/hooks/usePermissions'
import {
  useDecideMapping, useMappingCandidates, useMappingHistory, usePostingMap, useProposeMapping,
  type PostingMapRow,
} from '@/hooks/useFinanceLedger'

const inputCls = 'w-full min-h-[44px] border border-base rounded-xl px-3 py-2.5 text-sm bg-page text-body focus:outline-none focus:ring-2 focus:ring-brand-teal/25'
const btnPrimary = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold bg-brand-deep text-white hover:brightness-110 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'
const btnQuiet = 'min-h-[44px] px-4 rounded-xl text-sm font-heading font-semibold border border-base text-body hover:bg-page transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2'

const GROUP_LABEL: Record<string, string> = {
  REVENUE: 'Revenue', CONTRA: 'Discounts and waivers', AR: 'Receivables', ASSET: 'Other assets',
  LIAB: 'Liabilities', EQUITY: 'Equity', EXPENSE: 'Expenses',
}
const GROUP_ORDER = ['REVENUE', 'CONTRA', 'AR', 'ASSET', 'LIAB', 'EQUITY', 'EXPENSE']

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback)

export function PostingMap() {
  const finance = useFinanceAccess()
  const canPropose = finance.can('mapping.propose')
  const canDecide = finance.can('mapping.decide')

  const { data, isLoading, error, refetch } = usePostingMap()
  const propose = useProposeMapping()
  const decide = useDecideMapping()

  const [proposing, setProposing] = useState<{ row: PostingMapRow; accountId: string; reason: string } | null>(null)
  const [deciding, setDeciding] = useState<{ row: PostingMapRow; decision: 'APPROVE' | 'REJECT'; note: string } | null>(null)
  const [historyKey, setHistoryKey] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null)

  const candidates = useMappingCandidates(proposing?.row.key ?? null)
  const history = useMappingHistory(historyKey)

  const groups = useMemo(() => {
    const rows = data?.mappings ?? []
    return GROUP_ORDER
      .map((g) => ({ group: g, rows: rows.filter((r) => r.group === g) }))
      .filter((g) => g.rows.length > 0)
  }, [data])

  function submitPropose(e: React.FormEvent) {
    e.preventDefault()
    if (!proposing) return
    setMessage(null)
    propose.mutate(
      { key: proposing.row.key, accountId: proposing.accountId, reason: proposing.reason.trim() },
      {
        onSuccess: () => { setProposing(null); setMessage({ tone: 'success', text: 'Change proposed. High Rank can now approve it.' }) },
        onError: (err) => setMessage({ tone: 'error', text: messageOf(err, 'Could not propose the change.') }),
      },
    )
  }

  function submitDecision(e: React.FormEvent) {
    e.preventDefault()
    if (!deciding?.row.pending) return
    setMessage(null)
    decide.mutate(
      { id: deciding.row.pending.mappingId, decision: deciding.decision, note: deciding.note.trim() },
      {
        onSuccess: () => {
          setMessage({ tone: 'success', text: deciding.decision === 'APPROVE' ? 'Change approved. New postings use the new account.' : 'Change rejected.' })
          setDeciding(null)
        },
        onError: (err) => setMessage({ tone: 'error', text: messageOf(err, 'Could not record the decision.') }),
      },
    )
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-heading font-bold text-lg text-brand-navy">Posting map</h2>
        <p className="text-sm text-muted mt-0.5 max-w-2xl">
          Where each kind of posting goes. Finance proposes a different account and High Rank approves it; the person who
          proposed a change cannot approve it. A change applies to postings made from then on. Entries already posted stay as they are.
        </p>
      </div>

      {message && (
        <p className={`text-sm ${message.tone === 'error' ? 'text-tone-coral' : 'text-body'}`} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {isLoading && <div className="flex items-center gap-2 text-muted text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>}
      {error && (
        <div className="space-y-3">
          <p className="text-sm text-tone-coral">{messageOf(error, 'Could not load the posting map.')}</p>
          <button type="button" className={btnQuiet} onClick={() => void refetch()}>Try again</button>
        </div>
      )}

      {groups.map((g) => (
        <section key={g.group} aria-label={GROUP_LABEL[g.group] ?? g.group} className="space-y-2">
          <h3 className="font-heading font-semibold text-sm text-body">{GROUP_LABEL[g.group] ?? g.group}</h3>
          <div className="overflow-x-auto border border-base rounded-xl">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Posting</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Goes to account</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold">Waiting for approval</th>
                  <th scope="col" className="px-3 py-2 font-heading font-semibold"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-base,theme(colors.gray.200))]">
                {g.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="px-3 py-2 text-body">{r.label}</td>
                    <td className="px-3 py-2">
                      {r.current ? (
                        <span className="text-body"><span className="font-mono">{r.current.code}</span> {r.current.name}</span>
                      ) : (
                        <StatusText tone="danger">Not set</StatusText>
                      )}
                      {r.currentProblem && r.current && <span className="block text-xs text-tone-coral">{r.currentProblem}</span>}
                    </td>
                    <td className="px-3 py-2">
                      {r.pending ? (
                        <span className="text-body">
                          <span className="font-mono">{r.pending.code}</span> {r.pending.name}
                          <span className="block text-xs text-muted">
                            Proposed by {r.pending.proposedByName ?? 'a team member'} on {when(r.pending.proposedAt)}
                            {r.pending.reason ? `: ${r.pending.reason}` : ''}
                          </span>
                        </span>
                      ) : <span className="text-muted">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-2 justify-end">
                        {canPropose && !r.pending && (
                          <button type="button" className={btnQuiet} onClick={() => { setProposing({ row: r, accountId: '', reason: '' }); setDeciding(null); setMessage(null) }}>
                            Propose change
                          </button>
                        )}
                        {canDecide && r.pending && (
                          <button type="button" className={btnQuiet} onClick={() => { setDeciding({ row: r, decision: 'APPROVE', note: '' }); setProposing(null); setMessage(null) }}>
                            Review
                          </button>
                        )}
                        <button type="button" className={btnQuiet} onClick={() => setHistoryKey(historyKey === r.key ? null : r.key)}>
                          {historyKey === r.key ? 'Hide history' : 'History'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {historyKey && (
        <section className="border border-base rounded-xl p-4 space-y-2" aria-label="Change history">
          <h3 className="font-heading font-semibold text-sm text-body">History</h3>
          {history.isLoading && <p className="text-sm text-muted">Loading…</p>}
          {history.error && <p className="text-sm text-tone-coral">{messageOf(history.error, 'Could not load the history.')}</p>}
          <ul className="space-y-1.5 text-sm">
            {(history.data?.history ?? []).map((h) => (
              <li key={h.id} className="text-body">
                <span className="font-mono">{h.code}</span> {h.name}
                <span className="text-muted"> · {h.status.toLowerCase()} · proposed {when(h.proposedAt)}{h.decidedAt ? `, decided ${when(h.decidedAt)}` : ''}</span>
                {h.decisionNote && <span className="block text-xs text-muted">{h.decisionNote}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {canPropose && proposing && (
        <form onSubmit={submitPropose} className="border border-base rounded-xl p-4 space-y-3 max-w-xl" aria-label={`Propose a change for ${proposing.row.label}`}>
          <p className="text-sm text-body">New account for <strong>{proposing.row.label}</strong></p>
          <div>
            <label htmlFor="pm-account" className="block text-xs font-heading font-semibold text-muted mb-1.5">Account</label>
            <select
              id="pm-account" className={inputCls} required value={proposing.accountId}
              onChange={(e) => setProposing({ ...proposing, accountId: e.target.value })}
            >
              <option value="">Choose an account</option>
              {(candidates.data?.accounts ?? [])
                .filter((a) => a.id !== proposing.row.current?.accountId)
                .map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
            {candidates.isLoading && <p className="text-xs text-muted mt-1">Loading accounts…</p>}
          </div>
          <div>
            <label htmlFor="pm-reason" className="block text-xs font-heading font-semibold text-muted mb-1.5">Why change it?</label>
            <textarea id="pm-reason" className={inputCls} rows={2} maxLength={500} required value={proposing.reason} onChange={(e) => setProposing({ ...proposing, reason: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={propose.isPending || !proposing.accountId || proposing.reason.trim() === ''}>
              {propose.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Sending…</> : 'Send for approval'}
            </button>
            <button type="button" className={btnQuiet} disabled={propose.isPending} onClick={() => setProposing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {canDecide && deciding?.row.pending && (
        <form onSubmit={submitDecision} className="border border-base rounded-xl p-4 space-y-3 max-w-xl" aria-label={`Review the change for ${deciding.row.label}`}>
          <p className="text-sm text-body">
            <strong>{deciding.row.label}</strong>: from{' '}
            <span className="font-mono">{deciding.row.current?.code ?? 'no account'}</span> to{' '}
            <span className="font-mono">{deciding.row.pending.code}</span> {deciding.row.pending.name}.
          </p>
          <fieldset className="flex gap-4">
            <legend className="sr-only">Decision</legend>
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pm-decision" checked={deciding.decision === 'APPROVE'} onChange={() => setDeciding({ ...deciding, decision: 'APPROVE' })} /> Approve
            </label>
            <label className="flex items-center gap-2 text-sm min-h-[44px]">
              <input type="radio" name="pm-decision" checked={deciding.decision === 'REJECT'} onChange={() => setDeciding({ ...deciding, decision: 'REJECT' })} /> Reject
            </label>
          </fieldset>
          <div>
            <label htmlFor="pm-note" className="block text-xs font-heading font-semibold text-muted mb-1.5">
              {deciding.decision === 'REJECT' ? 'Why is it rejected?' : 'Note (optional)'}
            </label>
            <textarea id="pm-note" className={inputCls} rows={2} maxLength={500} required={deciding.decision === 'REJECT'} value={deciding.note} onChange={(e) => setDeciding({ ...deciding, note: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btnPrimary} disabled={decide.isPending || (deciding.decision === 'REJECT' && deciding.note.trim() === '')}>
              {decide.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : deciding.decision === 'APPROVE' ? 'Approve change' : 'Reject change'}
            </button>
            <button type="button" className={btnQuiet} disabled={decide.isPending} onClick={() => setDeciding(null)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}
