/**
 * apps/web/src/components/finances/SupplierInvoicesTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-06 / P4-07 (A1-F7, A2-MC-08; INV-22).
 * [PURPOSE]: Spending, Supplier invoices. Orders whose goods have arrived and that no invoice covers yet ("awaiting invoice"),
 *   the invoices recorded against them with their match result, and the steps: check against the order and goods received, dispute,
 *   void, approve. Approving an invoice creates the expense for it; an invoice outside the match tolerance can only be approved with
 *   a reason. The person who recorded an invoice cannot approve it (the server enforces this).
 */
'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Modal, MODAL_BTN_PRIMARY, MODAL_BTN_SECONDARY } from '@/components/shared/Modal'
import { usePurchaseOrders } from '@/hooks/useProcurement'
import {
  useInvoiceStep, useOrdersAwaitingInvoice, useRecordSupplierInvoice, useSupplierInvoices,
  type AwaitingOrder, type SupplierInvoiceRow,
} from '@/hooks/useSupplierInvoices'
import { SupplierPaymentDetailsDialog } from '@/components/finances/SupplierPaymentDetails'
import { usePermissions } from '@/hooks/usePermissions'
import { formatMWK } from '@shared/constants/malawi'
import { useReasonDialog } from '@/components/shared/ReasonDialog' // [I-207]

const STATUS_LABEL: Record<SupplierInvoiceRow['status'], string> = {
  RECEIVED: 'Received', MATCHED: 'Matched', DISPUTED: 'Outside tolerance', APPROVED: 'Approved', PAID: 'Paid', VOID: 'Void',
}

interface DraftLine { purchaseOrderLineId: string; description: string; quantity: string; unitPrice: string }

function RecordInvoiceDialog({ order, onClose }: { order: AwaitingOrder; onClose: () => void }) {
  const { data: orders = [] } = usePurchaseOrders()
  const full = orders.find((o) => o.id === order.id)
  const { mutate: record, isPending } = useRecordSupplierInvoice()
  const [number, setNumber] = useState('')
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [due, setDue] = useState('')
  const [tax, setTax] = useState('0')
  const [file, setFile] = useState<File | null>(null)
  const [edited, setEdited] = useState<Record<string, Partial<DraftLine>>>({})

  // One line per order line, with what is still to be received and invoiced as the starting quantity.
  const lines: DraftLine[] = (full?.lines ?? []).map((l) => ({
    purchaseOrderLineId: l.id, description: l.description,
    quantity: edited[l.id]?.quantity ?? String(l.quantityReceived),
    unitPrice: edited[l.id]?.unitPrice ?? String(l.unitPrice),
  }))
  const usable = lines.filter((l) => Number(l.quantity) > 0)
  const ready = number.trim() !== '' && usable.length > 0 && full !== undefined && !!full.supplierId

  function submit() {
    if (!ready || !full) return
    record(
      {
        supplierId: full.supplierId, invoiceNumber: number.trim(), invoiceDate: date, ...(due ? { dueDate: due } : {}),
        purchaseOrderId: full.id, tax: Number(tax) || 0,
        lines: usable.map((l) => ({ purchaseOrderLineId: l.purchaseOrderLineId, description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice) })),
        evidence: file,
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Modal
      title={`Record invoice for ${order.poNumber}`} size="lg" onClose={onClose} busy={isPending}
      onSubmit={(e) => { e.preventDefault(); submit() }} bodyClassName="space-y-4"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={isPending} className={MODAL_BTN_SECONDARY}>Cancel</button>
          <button type="submit" disabled={!ready || isPending} className={MODAL_BTN_PRIMARY}>
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Record invoice
          </button>
        </>
      }
    >
      <p className="text-sm text-muted">{order.supplier?.name}. The lines start with what was received; change them to what the supplier billed.</p>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="si-number" className="block text-sm font-medium mb-1.5">Supplier invoice number</label>
          <input id="si-number" value={number} onChange={(e) => setNumber(e.target.value)} className="input w-full" maxLength={100} />
        </div>
        <div>
          <label htmlFor="si-date" className="block text-sm font-medium mb-1.5">Invoice date</label>
          <input id="si-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input w-full" />
        </div>
        <div>
          <label htmlFor="si-due" className="block text-sm font-medium mb-1.5">Due date (optional)</label>
          <input id="si-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} className="input w-full" />
        </div>
        <div>
          <label htmlFor="si-tax" className="block text-sm font-medium mb-1.5">Tax billed (MWK)</label>
          <input id="si-tax" type="number" min={0} step="0.01" value={tax} onChange={(e) => setTax(e.target.value)} className="input w-full" />
        </div>
      </div>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted"><th className="py-1">Line</th><th className="py-1">Quantity</th><th className="py-1">Unit price</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.purchaseOrderLineId}>
              <td className="py-1 pr-2">{l.description}</td>
              <td className="py-1 pr-2">
                <input aria-label={`Quantity for ${l.description}`} type="number" min={0} step="0.01" value={l.quantity} className="input w-24"
                  onChange={(e) => setEdited((p) => ({ ...p, [l.purchaseOrderLineId]: { ...p[l.purchaseOrderLineId], quantity: e.target.value } }))} />
              </td>
              <td className="py-1">
                <input aria-label={`Unit price for ${l.description}`} type="number" min={0} step="0.01" value={l.unitPrice} className="input w-28"
                  onChange={(e) => setEdited((p) => ({ ...p, [l.purchaseOrderLineId]: { ...p[l.purchaseOrderLineId], unitPrice: e.target.value } }))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <label className="block text-sm font-medium mb-1.5">The supplier&apos;s invoice (PDF or photo)</label>
        <input type="file" accept="application/pdf,image/*" aria-label="Supplier invoice file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="input w-full" />
      </div>
    </Modal>
  )
}

export function SupplierInvoicesTab() {
  const { data: invoices = [] } = useSupplierInvoices()
  const { data: awaiting = [] } = useOrdersAwaitingInvoice()
  const { can } = usePermissions()
  const canManage = can('finance.manageSupplierInvoices')
  const canApprove = can('finance.approveSupplierInvoices')
  const match = useInvoiceStep('match')
  const dispute = useInvoiceStep('dispute')
  const voidStep = useInvoiceStep('void')
  const approve = useInvoiceStep('approve')
  const [recording, setRecording] = useState<AwaitingOrder | null>(null)

  const { ask, dialog } = useReasonDialog()
  const [showDetails, setShowDetails] = useState(false)

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <button type="button" onClick={() => setShowDetails(true)} className="rounded-lg border border-base px-3 text-sm font-medium min-h-11">
          Supplier payment details
        </button>
      </div>
      {showDetails && <SupplierPaymentDetailsDialog onClose={() => setShowDetails(false)} />}
      <section className="surface-card p-4 space-y-3" aria-label="Orders awaiting an invoice">
        <h3 className="font-heading font-semibold text-sm">Awaiting invoice</h3>
        {awaiting.length === 0 ? (
          <p className="text-sm text-muted">No received order is waiting for an invoice.</p>
        ) : (
          <ul className="divide-y divide-base">
            {awaiting.map((o) => (
              <li key={o.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{o.poNumber}, {o.supplier?.name ?? ''}, {formatMWK(Number(o.total))}</span>
                {canManage && (
                  <button type="button" onClick={() => setRecording(o)} className="text-xs font-medium app-action min-h-[44px]" aria-label={`Record invoice for ${o.poNumber}`}>
                    Record invoice
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="surface-card p-4 space-y-3" aria-label="Supplier invoices">
        <h3 className="font-heading font-semibold text-sm">Supplier invoices</h3>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted">No supplier invoices yet.</p>
        ) : (
          <ul className="divide-y divide-base">
            {invoices.map((inv) => {
              const exceptions = (inv.matchResult?.lines ?? []).filter((l) => l.status !== 'OK')
              return (
                <li key={inv.id} className="py-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      <span className="font-medium">{inv.invoiceNumber}</span>, {inv.supplier?.name ?? ''} ({inv.purchaseOrder?.poNumber ?? 'no order'}), {formatMWK(Number(inv.total))}
                    </span>
                    <span className="text-xs font-semibold">{STATUS_LABEL[inv.status]}{inv.expense ? `, expense ${inv.expense.status.toLowerCase()}` : ''}</span>
                  </div>
                  {exceptions.length > 0 && (
                    <ul className="text-xs text-muted list-disc pl-5">
                      {exceptions.map((l, i) => (
                        <li key={i}>
                          {l.description}: {l.status === 'NO_ORDER_LINE' ? 'not on the order'
                            : `${l.quantityVariancePercent > 0 ? `quantity ${l.quantityVariancePercent}% over what was received. ` : ''}${l.priceVariancePercent > 0 ? `price ${l.priceVariancePercent}% different from the order.` : ''}`}
                        </li>
                      ))}
                    </ul>
                  )}
                  {inv.disputeReason && inv.status === 'DISPUTED' && <p className="text-xs text-muted">{inv.disputeReason}</p>}
                  <div className="flex flex-wrap gap-2">
                    {canManage && ['RECEIVED', 'MATCHED', 'DISPUTED'].includes(inv.status) && (
                      <button type="button" disabled={match.isPending} onClick={() => match.mutate({ id: inv.id })}
                        className="text-xs app-action min-h-[44px]" aria-label={`Check invoice ${inv.invoiceNumber}`}>Check against order</button>
                    )}
                    {canManage && ['RECEIVED', 'MATCHED'].includes(inv.status) && (
                      <button type="button" disabled={dispute.isPending}
                        onClick={async () => { const reason = await ask('Why is this invoice disputed?'); if (reason) dispute.mutate({ id: inv.id, reason }) }}
                        className="text-xs app-action min-h-[44px]" aria-label={`Dispute invoice ${inv.invoiceNumber}`}>Dispute</button>
                    )}
                    {canManage && ['RECEIVED', 'MATCHED', 'DISPUTED'].includes(inv.status) && (
                      <button type="button" disabled={voidStep.isPending}
                        onClick={async () => { const reason = await ask('Why is this invoice voided?'); if (reason) voidStep.mutate({ id: inv.id, reason }) }}
                        className="text-xs app-action min-h-[44px]" aria-label={`Void invoice ${inv.invoiceNumber}`}>Void</button>
                    )}
                    {canApprove && inv.status === 'MATCHED' && (
                      <button type="button" disabled={approve.isPending} onClick={() => approve.mutate({ id: inv.id })}
                        className="text-xs text-emerald-700 app-action font-medium min-h-[44px]" aria-label={`Approve invoice ${inv.invoiceNumber}`}>Approve and create expense</button>
                    )}
                    {canApprove && inv.status === 'DISPUTED' && (
                      <button type="button" disabled={approve.isPending}
                        onClick={async () => { const reason = await ask('Why is this invoice accepted although it is outside the tolerance?'); if (reason) approve.mutate({ id: inv.id, reason }) }}
                        className="text-xs text-tone-amber app-action font-medium min-h-[44px]" aria-label={`Accept invoice ${inv.invoiceNumber} with a reason`}>Accept with a reason</button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {recording && <RecordInvoiceDialog order={recording} onClose={() => setRecording(null)} />}
      {dialog}
    </div>
  )
}
