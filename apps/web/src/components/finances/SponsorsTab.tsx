/**
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-08 (sponsor-funded awards, sponsor receivable AR.SPONSOR, sponsor advance LIAB.SPONSOR_ADVANCE).
 * [PURPOSE]: The Sponsors screen. A list of sponsors with what each owes and what each sent ahead of time; open one to see the
 *   charges raised on invoices and the payments received, record a payment, and spend an advance on open charges.
 *   Only with finance.v2.receivables on; before that it says so and does nothing.
 */
'use client'

import { useState } from 'react'
import { formatMWK, PAYMENT_METHOD_LABELS, SPONSOR_TYPES, SPONSOR_TYPE_LABELS } from '@shared/constants/malawi'
import { REFUND_METHODS } from '@shared/schemas/finance'
import type { ApiSponsor, ApiSponsorCharge, ApiSponsorPayment } from '@shared/types/api'
import { useFinanceAccess } from '@/hooks/usePermissions'
import { useReceivablesV2 } from '@/hooks/useReceivables'
import { useAllocateSponsorPayment, useRecordSponsorPayment, useSaveSponsor, useSponsors, useSponsorStatement } from '@/hooks/useFinances'
import { useSelectableAccounts } from '@/hooks/useFinancialAccounts'
import { StatusText } from '@/components/shared/StatusText'
import { advanceLeft, RequestSponsorRefundForm, SponsorRefundList } from './SponsorRefundsPanel' // [P3-F3]

const label = (m: string) => (PAYMENT_METHOD_LABELS as Record<string, string>)[m] ?? m
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const field = 'mt-1 w-full border border-base rounded-lg px-2.5 py-1.5 bg-surface text-body'
const CHARGE_WORD: Record<ApiSponsorCharge['status'], string> = { OPEN: 'Not paid', PARTIAL: 'Part paid', PAID: 'Paid', VOID: 'Cancelled' }

function AddSponsorForm({ onDone }: { onDone: () => void }) {
  const save = useSaveSponsor()
  const [name, setName] = useState('')
  const [type, setType] = useState<string>('NGO')
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const data = {
    name: name.trim(), type,
    ...(contactName.trim() ? { contactName: contactName.trim() } : {}),
    ...(contactPhone.trim() ? { contactPhone: contactPhone.trim() } : {}),
    ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}),
  }
  return (
    <div className="rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="sponsor-form">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block"><span className="text-muted">Sponsor name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={150} className={field} /></label>
        <label className="block"><span className="text-muted">Kind of sponsor</span>
          <select value={type} onChange={(e) => setType(e.target.value)} className={field}>
            {SPONSOR_TYPES.map((t) => <option key={t} value={t}>{SPONSOR_TYPE_LABELS[t]}</option>)}
          </select></label>
        <label className="block"><span className="text-muted">Contact person (optional)</span>
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} maxLength={150} className={field} /></label>
        <label className="block"><span className="text-muted">Phone (optional)</span>
          <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} maxLength={40} className={field} /></label>
        <label className="block sm:col-span-2"><span className="text-muted">Email (optional)</span>
          <input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} maxLength={150} type="email" className={field} /></label>
      </div>
      <div className="flex gap-3">
        <button type="button" className="app-action" disabled={!name.trim() || save.isPending}
          onClick={() => save.mutate({ data }, { onSuccess: onDone })}>Save sponsor</button>
        <button type="button" className="text-muted app-action" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

function RecordPaymentForm({ sponsor, onDone }: { sponsor: ApiSponsor; onDone: () => void }) {
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<string>('BANK_TRANSFER')
  const [accountId, setAccountId] = useState('')
  const [reference, setReference] = useState('')
  const [paidAt, setPaidAt] = useState('')
  const accounts = useSelectableAccounts('RECEIVE_SPONSOR_FUNDS', method)
  const record = useRecordSponsorPayment()
  const options = accounts.data ?? []
  const chosen = options.find((a) => a.id === accountId)?.id ?? options[0]?.id ?? ''
  const value = Number(amount)
  const needsReference = method !== 'CASH'
  const valid = Number.isFinite(value) && value > 0 && !!chosen && (!needsReference || reference.trim().length > 0)
  return (
    <div className="rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="sponsor-payment-form">
      <p className="font-semibold text-body">Money received from {sponsor.name}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block"><span className="text-muted">Amount (MWK)</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={field} /></label>
        <label className="block"><span className="text-muted">Paid by</span>
          <select value={method} onChange={(e) => { setMethod(e.target.value); setAccountId('') }} className={field}>
            {REFUND_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}
          </select></label>
        <label className="block"><span className="text-muted">Received into</span>
          <select value={chosen} onChange={(e) => setAccountId(e.target.value)} className={field}>
            {options.length === 0 && <option value="">No account is set up for sponsor money</option>}
            {options.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select></label>
        <label className="block"><span className="text-muted">{needsReference ? 'Bank / mobile money / cheque reference' : 'Reference (optional)'}</span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} className={field} /></label>
        <label className="block"><span className="text-muted">Date received (leave empty for today)</span>
          <input value={paidAt} onChange={(e) => setPaidAt(e.target.value)} type="date" className={field} /></label>
      </div>
      <p className="text-muted">The oldest charges are settled first. Anything left over is kept as an advance you can allocate later.</p>
      <div className="flex gap-3">
        <button type="button" className="app-action" disabled={!valid || record.isPending}
          onClick={() => record.mutate(
            { sponsorId: sponsor.id, amount: value, method, financialAccountId: chosen, ...(reference.trim() ? { reference: reference.trim() } : {}), ...(paidAt ? { paidAt } : {}) },
            { onSuccess: onDone },
          )}>Record payment</button>
        <button type="button" className="text-muted app-action" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

function AllocateForm({ payment, charges, onDone }: { payment: ApiSponsorPayment; charges: ApiSponsorCharge[]; onDone: () => void }) {
  const left = advanceLeft(payment) // [P3-F3] less any of it being given back
  const open = charges.filter((c) => c.status === 'OPEN' || c.status === 'PARTIAL')
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const allocate = useAllocateSponsorPayment()
  const chosen = open
    .map((c) => ({ chargeId: c.id, amount: Number(amounts[c.id] ?? 0), owed: c.amount - c.paidAmount }))
    .filter((a) => Number.isFinite(a.amount) && a.amount > 0)
  const total = chosen.reduce((sum, a) => sum + a.amount, 0)
  const tooMuch = total > left + 0.005 || chosen.some((a) => a.amount > a.owed + 0.005)
  return (
    <div className="mt-2 rounded-lg border border-base app-tint p-3 space-y-2 text-xs" data-testid="sponsor-allocate-form">
      <p className="font-semibold text-body">Use {formatMWK(left)} of {payment.paymentNumber} on open charges</p>
      {open.length === 0 ? <p className="text-muted">There are no open charges for this sponsor.</p> : (
        <ul className="space-y-1">
          {open.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2">
              <span>{c.invoiceNumber} · {c.studentName} · owes {formatMWK(c.amount - c.paidAmount)}</span>
              <input
                aria-label={`Amount for ${c.invoiceNumber}`} inputMode="decimal" value={amounts[c.id] ?? ''}
                onChange={(e) => setAmounts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                className="w-28 border border-base rounded-lg px-2 py-1 bg-surface text-body text-right"
              />
            </li>
          ))}
        </ul>
      )}
      {tooMuch && <p className="text-tone-coral">That is more than the payment has left, or more than a charge owes.</p>}
      <div className="flex gap-3">
        <button type="button" className="app-action" disabled={chosen.length === 0 || tooMuch || allocate.isPending}
          onClick={() => allocate.mutate({ paymentId: payment.id, allocations: chosen.map(({ chargeId, amount }) => ({ chargeId, amount })) }, { onSuccess: onDone })}>
          Allocate {total > 0 ? formatMWK(total) : ''}
        </button>
        <button type="button" className="text-muted app-action" onClick={onDone}>Cancel</button>
      </div>
    </div>
  )
}

function SponsorDetail({ sponsor, canPay, canRefund }: { sponsor: ApiSponsor; canPay: boolean; canRefund: boolean }) {
  const { data, isLoading } = useSponsorStatement(sponsor.id)
  const [recording, setRecording] = useState(false)
  const [allocating, setAllocating] = useState<string | null>(null)
  const [refunding, setRefunding] = useState<string | null>(null) // [P3-F3]
  if (isLoading || !data) return <p className="text-sm text-muted p-3">Loading…</p>
  return (
    <div className="space-y-4 rounded-lg border border-base p-3" data-testid="sponsor-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-heading font-semibold text-sm text-brand-navy">{data.sponsor.name}</h4>
          <p className="text-xs text-muted">
            Owes {formatMWK(data.outstanding)}{data.heldInAdvance > 0 ? ` · Sent ahead ${formatMWK(data.heldInAdvance)}` : ''}
          </p>
        </div>
        {canPay && !recording && <button type="button" className="app-action text-xs" onClick={() => setRecording(true)}>Record a payment</button>}
      </div>
      {recording && <RecordPaymentForm sponsor={sponsor} onDone={() => setRecording(false)} />}

      <div className="table-scroll">
        <table className="w-full text-xs min-w-120">
          <caption className="text-left font-semibold text-body pb-1">Charges on invoices</caption>
          <thead><tr className="border-b border-base text-muted">
            <th className="text-left py-1.5 pr-2">Invoice</th><th className="text-left py-1.5 pr-2">Student</th>
            <th className="text-right py-1.5 pr-2">Charged</th><th className="text-right py-1.5 pr-2">Paid</th><th className="text-left py-1.5">Status</th>
          </tr></thead>
          <tbody>
            {data.charges.length === 0 ? <tr><td colSpan={5} className="py-4 text-center text-muted">No charges yet.</td></tr> : data.charges.map((c) => (
              <tr key={c.id} className="border-b border-base">
                <td className="py-1.5 pr-2">{c.invoiceNumber}</td>
                <td className="py-1.5 pr-2">{c.studentName} <span className="text-muted">({c.registrationNo})</span></td>
                <td className="py-1.5 pr-2 text-right tabular">{formatMWK(c.amount)}</td>
                <td className="py-1.5 pr-2 text-right tabular">{formatMWK(c.paidAmount)}</td>
                <td className="py-1.5"><StatusText tone={c.status === 'PAID' ? 'success' : c.status === 'VOID' ? 'neutral' : 'warning'}>{CHARGE_WORD[c.status]}</StatusText></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="table-scroll">
        <table className="w-full text-xs min-w-120">
          <caption className="text-left font-semibold text-body pb-1">Payments received</caption>
          <thead><tr className="border-b border-base text-muted">
            <th className="text-left py-1.5 pr-2">Payment</th><th className="text-left py-1.5 pr-2">Date</th><th className="text-left py-1.5 pr-2">Into</th>
            <th className="text-right py-1.5 pr-2">Amount</th><th className="text-right py-1.5 pr-2">Allocated</th><th />
          </tr></thead>
          <tbody>
            {data.payments.length === 0 ? <tr><td colSpan={6} className="py-4 text-center text-muted">No payments yet.</td></tr> : data.payments.map((p) => {
              const left = advanceLeft(p)
              return (
                <tr key={p.id} className="border-b border-base align-top">
                  <td className="py-1.5 pr-2">{p.paymentNumber}<span className="block text-muted">{label(p.method)}{p.reference ? ` · ${p.reference}` : ''}</span></td>
                  <td className="py-1.5 pr-2">{day(p.paidAt)}</td>
                  <td className="py-1.5 pr-2">{p.accountName}</td>
                  <td className="py-1.5 pr-2 text-right tabular">{formatMWK(p.amount)}</td>
                  <td className="py-1.5 pr-2 text-right tabular">
                    {formatMWK(p.allocatedAmount)}
                    {p.refundedAmount > 0 && <span className="block text-muted">{formatMWK(p.refundedAmount)} given back</span>}
                  </td>
                  <td className="py-1.5">
                    {canPay && left > 0.005 && allocating !== p.id && (
                      <button type="button" className="app-action text-xs" onClick={() => setAllocating(p.id)}>Use {formatMWK(left)}</button>
                    )}
                    {allocating === p.id && <AllocateForm payment={p} charges={data.charges} onDone={() => setAllocating(null)} />}
                    {canRefund && left > 0.005 && refunding !== p.id && (
                      <button type="button" className="app-action text-xs text-muted ml-3" onClick={() => setRefunding(p.id)}>Give back</button>
                    )}
                    {refunding === p.id && <RequestSponsorRefundForm payment={p} onDone={() => setRefunding(null)} />}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <SponsorRefundList sponsorId={sponsor.id} />
    </div>
  )
}

export function SponsorsTab() {
  const v2 = useReceivablesV2()
  const finance = useFinanceAccess()
  const canManage = finance.offers('sponsor.manage', true)
  const canPay = finance.offers('sponsor.payment', true)
  const canRefund = finance.offers('sponsorRefund.request', false) // [P3-F3]
  const { data: sponsors = [], isLoading } = useSponsors(v2 === true)
  const save = useSaveSponsor()
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)

  if (v2 === undefined) return <div className="p-6 text-center text-muted text-sm">Loading…</div>
  if (!v2) {
    return (
      <p className="p-6 text-sm text-muted" data-testid="sponsors-off">
        Sponsors are available once the new receivables rules are switched on in Settings.
      </p>
    )
  }
  const open = sponsors.find((s) => s.id === openId)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-heading font-semibold text-sm text-brand-navy">Sponsors</h3>
        {canManage && !adding && <button type="button" className="app-action text-sm" onClick={() => setAdding(true)}>Add sponsor</button>}
      </div>
      {adding && <AddSponsorForm onDone={() => setAdding(false)} />}
      <div className="table-scroll">
        <table className="w-full text-sm min-w-140">
          <thead><tr className="border-b border-base bg-page">
            <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">Sponsor</th>
            <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">Kind</th>
            <th className="text-right px-4 py-3 font-heading text-xs text-muted font-semibold">Owes the school</th>
            <th className="text-right px-4 py-3 font-heading text-xs text-muted font-semibold">Sent ahead</th>
            <th className="text-left px-4 py-3 font-heading text-xs text-muted font-semibold">Status</th>
            <th />
          </tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={6} className="px-4 py-6 text-center text-muted">Loading…</td></tr>
              : sponsors.length === 0 ? <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-muted">No sponsors yet.</td></tr>
              : sponsors.map((s) => (
                <tr key={s.id} className="border-b border-base hover:bg-page">
                  <td className="px-4 py-3 font-medium">{s.name}</td>
                  <td className="px-4 py-3 text-xs">{SPONSOR_TYPE_LABELS[s.type]}</td>
                  <td className="px-4 py-3 text-right tabular">{formatMWK(s.outstanding)}</td>
                  <td className="px-4 py-3 text-right tabular">{formatMWK(s.heldInAdvance)}</td>
                  <td className="px-4 py-3">
                    <StatusText tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Active' : 'Not used any more'}</StatusText>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <button type="button" className="app-action text-xs" onClick={() => setOpenId(openId === s.id ? null : s.id)}>
                      {openId === s.id ? 'Close' : 'Open'}
                    </button>
                    {canManage && (
                      <button type="button" className="app-action text-xs text-muted ml-3" disabled={save.isPending}
                        onClick={() => save.mutate({ id: s.id, data: { isActive: !s.isActive } })}>
                        {s.isActive ? 'Stop using' : 'Use again'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {open && <SponsorDetail sponsor={open} canPay={canPay} canRefund={canRefund} />}
    </div>
  )
}
