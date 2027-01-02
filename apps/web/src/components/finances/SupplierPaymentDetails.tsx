'use client'

/**
 * apps/web/src/components/finances/SupplierPaymentDetails.tsx
 *
 * Bank and mobile money details of suppliers. Only the last four digits ever reach the screen.
 */
import { useState } from 'react'
import { Modal, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { usePermissions } from '@/hooks/usePermissions'
import { useSuppliers } from '@/hooks/useProcurement'
import {
  useAddSupplierPaymentDetail, useDecideSupplierPaymentDetail, useSupplierPaymentDetails, type NewSupplierPaymentDetail,
} from '@/hooks/useSupplierPaymentDetails'
import { useAuthStore } from '@/store/authStore'
import { PAYMENT_METHOD_LABELS } from '@shared/constants/malawi'

const METHODS = ['BANK_TRANSFER', 'AIRTEL_MONEY', 'TNM_MPAMBA'] as const
const EMPTY: NewSupplierPaymentDetail = { supplierId: '', method: 'BANK_TRANSFER', providerName: '', accountName: '', accountNumber: '' }
const label = 'block text-sm font-medium mb-1.5'
const methodName = (method: string) => PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS] ?? method

function AddForm({ onDone }: { onDone: () => void }) {
  const { data: suppliers = [] } = useSuppliers()
  const add = useAddSupplierPaymentDetail()
  const [form, setForm] = useState(EMPTY)
  const set = (patch: Partial<NewSupplierPaymentDetail>) => setForm((now) => ({ ...now, ...patch }))
  const complete = !!form.supplierId && !!form.providerName.trim() && !!form.accountName.trim() && form.accountNumber.trim().length >= 5

  return (
    <form
      className="grid gap-3 sm:grid-cols-2 rounded-xl border border-base p-3"
      onSubmit={(e) => { e.preventDefault(); if (complete) add.mutate(form, { onSuccess: onDone }) }}
    >
      <div>
        <label className={label} htmlFor="spd-supplier">Supplier</label>
        <select id="spd-supplier" className="input w-full" value={form.supplierId} onChange={(e) => set({ supplierId: e.target.value })}>
          <option value="">Choose a supplier</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      <div>
        <label className={label} htmlFor="spd-method">Paid by</label>
        <select id="spd-method" className="input w-full" value={form.method}
          onChange={(e) => set({ method: e.target.value as NewSupplierPaymentDetail['method'] })}>
          {METHODS.map((m) => <option key={m} value={m}>{methodName(m)}</option>)}
        </select>
      </div>
      <div>
        <label className={label} htmlFor="spd-provider">Bank or provider</label>
        <input id="spd-provider" className="input w-full" maxLength={100} value={form.providerName} onChange={(e) => set({ providerName: e.target.value })} />
      </div>
      <div>
        <label className={label} htmlFor="spd-name">Account name</label>
        <input id="spd-name" className="input w-full" maxLength={200} value={form.accountName} onChange={(e) => set({ accountName: e.target.value })} />
      </div>
      <div>
        <label className={label} htmlFor="spd-number">Account or phone number</label>
        <input id="spd-number" className="input w-full" maxLength={40} autoComplete="off" value={form.accountNumber}
          onChange={(e) => set({ accountNumber: e.target.value })} />
      </div>
      <div className="flex items-end">
        <button type="submit" disabled={!complete || add.isPending} className="min-h-11 w-full rounded-lg bg-brand-deep text-white text-sm font-semibold disabled:opacity-60">
          {add.isPending ? 'Saving…' : 'Add'}
        </button>
      </div>
    </form>
  )
}

export function SupplierPaymentDetailsDialog({ onClose }: { onClose: () => void }) {
  const { can } = usePermissions()
  const { user } = useAuthStore()
  const canManage = can('finance.manageSupplierInvoices')
  const canApprove = can('finance.approveSupplierInvoices')
  const list = useSupplierPaymentDetails()
  const decide = useDecideSupplierPaymentDetail()
  // Retiring is asked twice: the first press turns the button into the confirmation.
  const [retiring, setRetiring] = useState('')
  const [adding, setAdding] = useState(false)

  return (
    <Modal
      title="Supplier payment details"
      size="m"
      onClose={onClose}
      bodyClassName="space-y-3"
      footer={<button type="button" className={MODAL_BTN_SECONDARY} onClick={onClose}>Close</button>}
    >
      {canManage && (adding
        ? <AddForm onDone={() => setAdding(false)} />
        : <button type="button" onClick={() => setAdding(true)} className="rounded-lg border border-base px-3 text-sm font-semibold min-h-11">Add payment details</button>)}
      {list.isError ? (
        <p role="alert" className="text-sm text-status-danger">
          Could not load the payment details. <button type="button" className="app-action min-h-11" onClick={() => void list.refetch()}>Try again</button>
        </p>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted">No supplier has payment details yet.</p>
      ) : (
        <ul className="divide-y divide-base">
          {list.data.map((d) => (
            <li key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-body break-words">{d.supplierName}</p>
                <p className="text-xs text-muted break-words">
                  {methodName(d.method)} · {d.providerName} · {d.accountName} · {d.accountNumberMasked}
                </p>
                <p className={`text-xs ${d.status === 'ACTIVE' ? 'text-muted' : 'text-status-warning'}`}>
                  {d.status === 'ACTIVE' ? 'Approved' : `Waiting for approval${d.createdByName ? `, added by ${d.createdByName}` : ''}`}
                </p>
              </div>
              <div className="flex gap-2">
                {/* Whoever added them cannot approve them; the server refuses it too. */}
                {canApprove && d.status === 'PENDING_APPROVAL' && d.createdByUid !== user?.uid && (
                  <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ id: d.id, step: 'approve' })}
                    className="rounded-lg bg-brand-deep text-white px-3 text-xs font-semibold min-h-11 disabled:opacity-60"
                    aria-label={`Approve details of ${d.supplierName} ${d.accountNumberMasked}`}>
                    Approve
                  </button>
                )}
                {canManage && (
                  <button type="button" disabled={decide.isPending}
                    onClick={() => {
                      if (retiring !== d.id) return setRetiring(d.id)
                      decide.mutate({ id: d.id, step: 'retire' })
                      setRetiring('')
                    }}
                    className={`rounded-lg border border-base px-3 text-xs font-semibold min-h-11 disabled:opacity-60 ${retiring === d.id ? 'text-tone-coral' : ''}`}
                    aria-label={`${retiring === d.id ? 'Confirm: stop' : 'Stop'} using details of ${d.supplierName} ${d.accountNumberMasked}`}>
                    {retiring === d.id ? 'Confirm stop' : 'Stop using'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
