/**
 * apps/web/src/server/services/procurementPostingService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 and P8-06.
 *
 * Splits the debit side of an approved supplier invoice, so that what the school bought lands where it belongs:
 *
 *   Dr Fixed assets at cost (1400)     the bought units at or over the capitalisation threshold   (P8-05)
 *   Dr Goods received not invoiced     what valued stock receipts accrued, now invoiced           (P8-06)
 *   Dr the expense account             everything else: services, items below the threshold, stock that is not valued,
 *                                      tax and any difference from the order price
 *   Cr Accounts payable                the whole invoice, unchanged
 *
 * The invoice total, the budget charge and the credit side do not change, so an invoice with nothing to split posts exactly
 * as before. This replaces the refusal of decision I-239 ("the accounting policy has not been decided").
 *
 * Decisions I-723 to I-728:
 *  - An asset is capitalised at what the supplier invoice charged for it (the line total shared over its units), when the
 *    invoice is approved: that is when the cost is known. Delivery without an invoice capitalises nothing.
 *  - Tax and freight on the invoice stay in the expense account; they are not added to asset or stock cost.
 *  - Only units that goods receipts created as assets are capitalised, and each unit once.
 */
import 'server-only'
import type { Expense } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { ZERO, allocate, gt, lt, min, money, round2, sub, toNumber, add } from '@/lib/money'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { createProcurementRecord, getActivePolicy, type ActivePolicy } from '@/server/services/fixedAssetService'
import type { JournalLineInput } from '@/server/services/accountingService'

export interface InvoiceSplit {
  /** The debit lines that replace the single expense debit. Their total equals the expense amount. */
  debits: JournalLineInput[]
  capitalisedCount: number
  capitalised: Decimal
  grniCleared: Decimal
  /** Records what the posting did (asset records, cleared accruals). Call it once the register row exists. */
  commit: (transactionId: string, actorUid: string) => Promise<void>
}

interface AssetPlan { assetId: string; category: string; cost: Decimal }
interface GrniPlan { id: string; take: Decimal; accrued: Decimal; cleared: Decimal }

export async function planInvoiceSplit(
  tx: FinancialTx,
  expense: Pick<Expense, 'id' | 'amount' | 'description' | 'supplierInvoiceId'>,
  expenseAccountCode: string,
  now: Date,
): Promise<InvoiceSplit | null> {
  if (!expense.supplierInvoiceId) return null
  const lines = await tx.supplierInvoiceLine.findMany({
    where: { supplierInvoiceId: expense.supplierInvoiceId, purchaseOrderLineId: { not: null } },
    include: { purchaseOrderLine: { select: { id: true, classification: true, assetCategory: true, purchaseOrderId: true } } },
    orderBy: { id: 'asc' },
  })
  const special = lines.filter((l) => l.purchaseOrderLine && ['FIXED_ASSET', 'INVENTORY', 'CONSUMABLE'].includes(l.purchaseOrderLine.classification))
  if (special.length === 0) return null

  const assets: AssetPlan[] = []
  const accruals: GrniPlan[] = []
  let policy: ActivePolicy | null = null
  let grniCleared = ZERO
  let capitalised = ZERO

  for (const line of special) {
    const poLine = line.purchaseOrderLine!
    const lineTotal = round2(money(line.lineTotal))
    if (!gt(lineTotal, ZERO)) continue

    if (poLine.classification === 'FIXED_ASSET') {
      policy ??= await getActivePolicy(tx)
      const units = Math.floor(Number(line.quantity))
      if (units < 1) continue
      const candidates = await tx.asset.findMany({
        where: {
          purchaseOrderId: poLine.purchaseOrderId, classification: 'FIXED_ASSET', sourceType: 'PROCUREMENT',
          fixedAssetRecord: null, goodsReceiptLine: { purchaseOrderLineId: poLine.id },
          status: { notIn: ['DISPOSED', 'LOST'] },
        },
        orderBy: { createdAt: 'asc' }, take: units, select: { id: true, category: true },
      })
      const shares = allocate(lineTotal, Array.from({ length: units }, () => 1))
      candidates.forEach((asset, i) => {
        const cost = shares[i]!
        if (lt(cost, policy!.capitalisationThreshold) || !gt(cost, ZERO)) return // below the threshold: stays an expense
        assets.push({ assetId: asset.id, category: asset.category, cost })
        capitalised = add(capitalised, cost)
      })
    } else {
      const receiptLines = await tx.goodsReceiptLine.findMany({ where: { purchaseOrderLineId: poLine.id }, select: { id: true } })
      if (receiptLines.length === 0) continue
      const open = await tx.inventoryGrniLine.findMany({
        where: { goodsReceiptLineId: { in: receiptLines.map((r) => r.id) }, clearedAt: null }, orderBy: { createdAt: 'asc' },
      })
      let left = lineTotal
      for (const g of open) {
        if (!gt(left, ZERO)) break
        const take = min(left, sub(g.accruedAmount, g.clearedAmount))
        if (!gt(take, ZERO)) continue
        accruals.push({ id: g.id, take, accrued: money(g.accruedAmount), cleared: money(g.clearedAmount) })
        grniCleared = add(grniCleared, take)
        left = sub(left, take)
      }
    }
  }

  if (assets.length === 0 && accruals.length === 0) return null

  const total = money(expense.amount)
  const rest = sub(sub(total, capitalised), grniCleared)
  if (lt(rest, ZERO)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'The invoice lines add up to more than the invoice total, so it cannot be split between assets, stock and expense.')
  }
  const accounts = createMappingResolver(tx)
  const debits: JournalLineInput[] = []
  if (gt(capitalised, ZERO)) {
    debits.push({ accountCode: await accounts.code('ASSET.FIXED_COST'), debit: toNumber(capitalised), description: `Fixed assets capitalised (${assets.length})` })
  }
  if (gt(grniCleared, ZERO)) {
    debits.push({ accountCode: await accounts.code('LIAB.GRNI'), debit: toNumber(grniCleared), description: 'Goods received, now invoiced' })
  }
  if (gt(rest, ZERO)) debits.push({ accountCode: expenseAccountCode, debit: toNumber(rest), description: expense.description })

  const invoiceId = expense.supplierInvoiceId
  return {
    debits, capitalisedCount: assets.length, capitalised, grniCleared,
    async commit(transactionId: string, actorUid: string): Promise<void> {
      for (const a of assets) {
        await createProcurementRecord(tx, {
          assetId: a.assetId, category: a.category, cost: a.cost, capitalisedAt: now, supplierInvoiceId: invoiceId,
          transactionId, actorUid, policy: policy!,
        })
        // Keep the custody register's cost in step with what was actually charged.
        await tx.asset.update({ where: { id: a.assetId }, data: { acquisitionCost: a.cost } })
      }
      for (const g of accruals) {
        const cleared = add(g.cleared, g.take)
        const claim = await tx.inventoryGrniLine.updateMany({
          where: { id: g.id, clearedAmount: g.cleared },
          data: { clearedAmount: cleared, supplierInvoiceId: invoiceId, ...(!lt(cleared, g.accrued) ? { clearedAt: now } : {}) },
        })
        if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'Goods received not invoiced changed while the invoice was posted. Try again.')
      }
    },
  }
}

