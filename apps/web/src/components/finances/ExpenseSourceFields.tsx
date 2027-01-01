'use client'

/**
 * apps/web/src/components/finances/ExpenseSourceFields.tsx
 *
 * Who an expense is owed to and which purchase it came from: supplier (or payee), purchase order, goods receipt.
 */
import { useGoodsReceipts, usePurchaseOrders, useSuppliers } from '@/hooks/useProcurement'

export interface ExpenseSource {
  supplierId: string
  payeeName: string
  supplierInvoiceNumber: string
  purchaseOrderId: string
  goodsReceiptId: string
  emergency: boolean
  emergencyReason: string
}

export const NO_SOURCE: ExpenseSource = {
  supplierId: '', payeeName: '', supplierInvoiceNumber: '', purchaseOrderId: '', goodsReceiptId: '',
  emergency: false, emergencyReason: '',
}

/** Is everything the server insists on filled in? An expense on an order needs its goods receipt or an emergency reason. */
export const sourceComplete = (s: ExpenseSource, orderRulesOn: boolean): boolean =>
  !orderRulesOn || !s.purchaseOrderId || !!s.goodsReceiptId || (s.emergency && !!s.emergencyReason.trim())

/** Only the filled-in fields, ready to send. */
export function sourceFields(s: ExpenseSource) {
  const supplierInvoiceNumber = s.supplierInvoiceNumber.trim()
  const payeeName = s.payeeName.trim()
  return {
    ...(s.supplierId ? { supplierId: s.supplierId } : {}),
    ...(!s.supplierId && payeeName ? { payeeName } : {}),
    ...(s.supplierId && supplierInvoiceNumber ? { supplierInvoiceNumber } : {}),
    ...(s.purchaseOrderId ? { purchaseOrderId: s.purchaseOrderId } : {}),
    ...(s.goodsReceiptId ? { goodsReceiptId: s.goodsReceiptId } : {}),
    ...(s.emergency ? { emergency: true, emergencyReason: s.emergencyReason.trim() } : {}),
  }
}

const label = 'block text-sm font-medium mb-1.5'

function ReceiptSelect({ orderId, value, onChange }: { orderId: string; value: string; onChange: (id: string) => void }) {
  const { data: receipts = [] } = useGoodsReceipts(orderId)
  return (
    <div>
      <label htmlFor="expense-receipt-note" className={label}>Goods receipt</label>
      <select id="expense-receipt-note" className="input w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">None</option>
        {receipts.filter((r) => r.status !== 'DRAFT' && r.status !== 'REJECTED').map((r) => (
          <option key={r.id} value={r.id}>{r.receiptNumber}</option>
        ))}
      </select>
    </div>
  )
}

export function ExpenseSourceFields({
  value, onChange, canPickSupplier, canPickOrder, canPickReceipt,
}: {
  value: ExpenseSource
  onChange: (next: ExpenseSource) => void
  canPickSupplier: boolean
  canPickOrder: boolean
  canPickReceipt: boolean
}) {
  return (
    <>
      {canPickSupplier && <SupplierFields value={value} onChange={onChange} />}
      {canPickOrder && <OrderFields value={value} onChange={onChange} canPickReceipt={canPickReceipt} />}
    </>
  )
}

type FieldProps = { value: ExpenseSource; onChange: (next: ExpenseSource) => void }

function SupplierFields({ value, onChange }: FieldProps) {
  const { data: suppliers = [] } = useSuppliers()
  return (
    <>
      <div>
        <label htmlFor="expense-supplier" className={label}>Supplier</label>
        <select
          id="expense-supplier"
          className="input w-full"
          value={value.supplierId}
          // Another supplier's order no longer applies.
          onChange={(e) => onChange({ ...value, supplierId: e.target.value, purchaseOrderId: '', goodsReceiptId: '', emergency: false, emergencyReason: '' })}
        >
          <option value="">Not a registered supplier</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      {value.supplierId ? (
        <div>
          <label htmlFor="expense-supplier-invoice" className={label}>Supplier invoice number (optional)</label>
          <input
            id="expense-supplier-invoice"
            className="input w-full"
            maxLength={100}
            value={value.supplierInvoiceNumber}
            onChange={(e) => onChange({ ...value, supplierInvoiceNumber: e.target.value })}
          />
        </div>
      ) : (
        <div>
          <label htmlFor="expense-payee" className={label}>Paid to (optional)</label>
          <input
            id="expense-payee"
            className="input w-full"
            maxLength={200}
            value={value.payeeName}
            onChange={(e) => onChange({ ...value, payeeName: e.target.value })}
          />
        </div>
      )}
    </>
  )
}

function OrderFields({ value, onChange, canPickReceipt }: FieldProps & { canPickReceipt: boolean }) {
  const { data: orders = [] } = usePurchaseOrders()
  const choices = orders.filter(
    (o) => o.status !== 'DRAFT' && o.status !== 'CANCELLED' && (!value.supplierId || o.supplierId === value.supplierId),
  )
  return (
    <>
      <div>
        <label htmlFor="expense-order" className={label}>Purchase order (optional)</label>
        <select
          id="expense-order"
          className="input w-full"
          value={value.purchaseOrderId}
          onChange={(e) => {
            const order = orders.find((o) => o.id === e.target.value)
            onChange({
              ...value, purchaseOrderId: e.target.value, supplierId: order?.supplierId ?? value.supplierId,
              goodsReceiptId: '', emergency: false, emergencyReason: '',
            })
          }}
        >
          <option value="">No purchase order</option>
          {choices.map((o) => (
            <option key={o.id} value={o.id}>{o.poNumber}{o.supplier?.name ? `, ${o.supplier.name}` : ''}</option>
          ))}
        </select>
      </div>
      {value.purchaseOrderId && (
        <>
          {canPickReceipt && (
            <ReceiptSelect
              orderId={value.purchaseOrderId}
              value={value.goodsReceiptId}
              onChange={(goodsReceiptId) => onChange({ ...value, goodsReceiptId })}
            />
          )}
          {!value.goodsReceiptId && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm min-h-11">
                <input
                  type="checkbox"
                  checked={value.emergency}
                  onChange={(e) => onChange({ ...value, emergency: e.target.checked })}
                />
                Emergency purchase, no goods receipt
              </label>
              {value.emergency && (
                <textarea
                  className="input w-full"
                  rows={2}
                  maxLength={500}
                  aria-label="Why was this an emergency purchase?"
                  placeholder="Why was this an emergency?"
                  value={value.emergencyReason}
                  onChange={(e) => onChange({ ...value, emergencyReason: e.target.value })}
                />
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}
