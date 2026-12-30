'use client'

/**
 * apps/web/src/components/finances/GoLivePanel.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-06 (Part 6 §7 go-live gate).
 * [PURPOSE]: Accounting, Control centre, Go-live. What still blocks go-live, read on request, and the UAT sign-off by
 *   Finance and then High Rank.
 * [API]: see hooks/useFinanceControl.ts
 */

import { useState, type FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { StatusText } from '@/components/shared/StatusText'
import { useGoLive, useSignGoLive, useWithdrawGoLive } from '@/hooks/useFinanceControl'
import { useAuthStore } from '@/store/authStore'
import { uatScriptsFor, type GoLiveCheck, type GoLiveRole, type GoLiveSignoffView, type GoLiveStatus } from '@shared/types/finance-control'
import { ErrorNote, btnQuiet, inputCls, labelCls } from '@/components/settings/finance/PaymentAccountsShared'

const ROLE_WORD: Record<GoLiveRole, string> = { finance: 'Finance', high_rank: 'High Rank' }
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

function CheckRow({ check }: { check: GoLiveCheck }) {
  return (
    <li className="border-t border-base py-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <StatusText tone={check.ok ? 'success' : check.level === 'blocker' ? 'danger' : 'warning'}>
        {check.ok ? 'Passed' : check.level === 'blocker' ? 'Blocks' : 'Check'}
      </StatusText>
      <span className="text-sm text-body font-heading font-semibold">{check.label}</span>
      <span className="text-sm text-muted w-full sm:w-auto sm:flex-1 break-words">{check.detail}</span>
    </li>
  )
}

function WithdrawDialog({ signoff, onClose }: { signoff: GoLiveSignoffView; onClose: () => void }) {
  const withdraw = useWithdrawGoLive()
  const [reason, setReason] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    withdraw.mutate({ id: signoff.id, reason: reason.trim() }, { onSuccess: onClose })
  }
  return (
    <Modal
      title={`Withdraw the ${ROLE_WORD[signoff.role]} sign-off`}
      description={signoff.role === 'finance' ? 'A High Rank sign-off given after it is withdrawn too.' : 'This is kept on the audit trail.'}
      onClose={onClose} size="md" busy={withdraw.isPending} onSubmit={submit} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose} disabled={withdraw.isPending}>Cancel</button>
          <button type="submit" className={MODAL_BTN_PRIMARY} disabled={reason.trim().length < 5 || withdraw.isPending}>
            {withdraw.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Withdraw
          </button>
        </>
      }
    >
      <div>
        <label htmlFor="golive-reason" className={labelCls}>Why it is withdrawn</label>
        <textarea id="golive-reason" className={inputCls} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      </div>
      <ErrorNote error={withdraw.error} fallback="Could not withdraw the sign-off." />
    </Modal>
  )
}

function SignForm({ role, ready }: { role: GoLiveRole; ready: boolean }) {
  const sign = useSignGoLive()
  const scripts = uatScriptsFor(role)
  const [passed, setPassed] = useState<string[]>([])
  const [backup, setBackup] = useState('')
  const [note, setNote] = useState('')
  const complete = scripts.every((s) => passed.includes(s.id)) && backup.trim().length >= 3
  const submit = (e: FormEvent) => {
    e.preventDefault()
    sign.mutate({ scripts: passed, backupReference: backup.trim(), ...(note.trim() ? { note: note.trim() } : {}) })
  }
  return (
    <form onSubmit={submit} className="space-y-3 border border-base rounded-2xl p-4">
      <fieldset className="space-y-1">
        <legend className={labelCls}>Test scripts you ran and passed</legend>
        {scripts.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm text-body min-h-11">
            <input type="checkbox" checked={passed.includes(s.id)}
              onChange={(e) => setPassed((now) => (e.target.checked ? [...now, s.id] : now.filter((x) => x !== s.id)))} />
            {s.title}
          </label>
        ))}
      </fieldset>
      <div>
        <label htmlFor="golive-backup" className={labelCls}>Where the backup is (database branch name or export file)</label>
        <input id="golive-backup" className={inputCls} value={backup} onChange={(e) => setBackup(e.target.value)} maxLength={200} />
      </div>
      <div>
        <label htmlFor="golive-note" className={labelCls}>Note (optional)</label>
        <textarea id="golive-note" className={inputCls} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </div>
      <button type="submit" className={btnQuiet} disabled={!ready || !complete || sign.isPending}>
        {sign.isPending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Sign off for {ROLE_WORD[role]}
      </button>
      {!ready && <p className="text-sm text-muted">Sign-off opens when nothing above blocks go-live.</p>}
      <ErrorNote error={sign.error} fallback="Could not sign off." />
    </form>
  )
}

function Signoffs({ data }: { data: GoLiveStatus }) {
  const role = useAuthStore((s) => s.role)
  const [withdrawing, setWithdrawing] = useState<GoLiveSignoffView | null>(null)
  const signer: GoLiveRole | null = role === 'finance' || role === 'high_rank' ? role : null
  const signed = (r: GoLiveRole) => data.signoffs.some((s) => s.role === r)
  return (
    <div className="space-y-3">
      {(['finance', 'high_rank'] as const).map((r) => {
        const s = data.signoffs.find((x) => x.role === r)
        return (
          <div key={r} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-heading font-semibold text-brand-navy">{ROLE_WORD[r]}</span>
            {s ? (
              <span className="text-body">Signed by {s.signedByName ?? 'a former staff member'} on {day(s.signedAt)}. Backup: {s.backupReference}</span>
            ) : (
              <span className="text-muted">{r === 'high_rank' && !signed('finance') ? 'Waits for Finance to sign first.' : 'Not signed yet.'}</span>
            )}
            {s && signer && <button type="button" className={btnQuiet} onClick={() => setWithdrawing(s)}>Withdraw</button>}
          </div>
        )
      })}
      {signer && !signed(signer) && (signer === 'finance' || signed('finance')) && <SignForm role={signer} ready={data.ready} />}
      {withdrawing && <WithdrawDialog signoff={withdrawing} onClose={() => setWithdrawing(null)} />}
    </div>
  )
}

export function GoLivePanel() {
  const [asked, setAsked] = useState(false)
  const status = useGoLive(asked)
  const data = status.data
  return (
    <section aria-labelledby="cc-golive" className="space-y-3">
      <h3 id="cc-golive" className="font-heading font-semibold text-base text-brand-navy">Go-live</h3>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btnQuiet} disabled={status.isFetching} onClick={() => (asked ? void status.refetch() : setAsked(true))}>
          {status.isFetching && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}Check go-live readiness
        </button>
        {data && (
          <StatusText tone={data.live ? 'success' : data.ready ? 'info' : 'danger'} size="md">
            {data.live ? 'Signed off' : data.ready ? 'Ready to sign off' : 'Not ready'}
          </StatusText>
        )}
      </div>
      <ErrorNote error={status.error} fallback="Could not check readiness." />
      {data && (
        <>
          <ul aria-label="Readiness checks">{data.checks.map((c) => <CheckRow key={c.id} check={c} />)}</ul>
          <Signoffs data={data} />
        </>
      )}
    </section>
  )
}
