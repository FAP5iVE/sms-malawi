/**
 * apps/web/src/server/services/inventoryValuationService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-06 (inventory valuation).
 *
 * Gives stock a value and puts it in the ledger:
 *   goods receipt of valued stock   Dr Stores inventory (1210) / Cr Goods received not invoiced (2400)   at the order price
 *   issue                           Dr Inventory consumed (5310) / Cr Stores inventory                    at the costing method
 *   write-off, stock-take loss      Dr Inventory losses (5930)   / Cr Stores inventory                    at the costing method
 *   opening valuation               Dr Stores inventory          / Cr Opening balance equity (3100)       at a unit cost Finance states
 * The supplier invoice later clears 2400 against Accounts payable (procurementPostingService).
 *
 * Quantities do not move here: they stay derived from InventoryTransaction. This service writes the valuation entries that sit
 * beside each movement, in the SAME database transaction as the movement, so a stock movement and its value never disagree.
 *
 * Decisions I-729 to I-737:
 *  - Valuation runs only while finance.v2.expenses is ON, because goods received not invoiced is cleared by the supplier-invoice
 *    flow of that module. With it off, nothing here posts and stock behaves as before.
 *  - Stock with no value (on hand before valuation began) is never given a made-up cost. An issue is costed only for the valued
 *    part; the report shows the unvalued quantity until an opening valuation is posted.
 *  - The costing method and the categories it covers are the active policy (Finance proposes, High Rank approves). A change
 *    applies to later movements only; entries already written are never recosted.
 *  - An opening valuation moves money into equity, so it is posted by High Rank from a list Finance prepares.
 */
import 'server-only'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/prisma'
import { MONEY_MAX, ZERO, add, gt, money, round2, sub, toNumber } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { createMappingResolver } from '@/server/services/accountMappingService'
import * as auditService from '@/server/services/auditService'
import * as register from '@/server/services/financialRegisterService'
import { balanceFromTransactions } from '@/server/services/inventoryBalance'
import { costIssue, isInScope, receiptUnitCost, replayValuation } from '@/server/services/inventoryCosting'
import { isFinanceV2 } from '@/server/services/settingsService'
import {
  COSTING_METHODS, COSTING_SCOPES,
  type CostingMethod, type CostingScope, type GrniSummary, type InventoryPolicyView, type StockValueReport, type StockValueRow,
} from '@shared/types/finance-assets'

const amountText = (value: Prisma.Decimal | Decimal | string | number): string => money(value).toFixed(2)
const qtyText = (value: Prisma.Decimal | Decimal | string | number): string => new Decimal(value as string).toFixed(2)

function changed(count: number): void {
  if (count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This was changed by someone else. Refresh and try again.')
}
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002'
}

// ─────────────────────────────────────────────────────────────────────────────
// POLICY
// ─────────────────────────────────────────────────────────────────────────────

export interface ActiveInventoryPolicy { revision: number; method: CostingMethod; scope: CostingScope; categories: string[] }

type PolicyDb = Pick<Prisma.TransactionClient, 'inventoryPolicy'>

export async function getActivePolicy(db: PolicyDb = prisma): Promise<ActiveInventoryPolicy | null> {
  const row = await db.inventoryPolicy.findFirst({ where: { status: 'ACTIVE' } })
  if (!row) return null
  return { revision: row.revision, method: row.method as CostingMethod, scope: row.scope as CostingScope, categories: row.categories as string[] }
}

const policyView = (p: Prisma.InventoryPolicyGetPayload<object>): InventoryPolicyView => ({
  id: p.id, revision: p.revision, label: p.label, status: p.status as InventoryPolicyView['status'], method: p.method as CostingMethod,
  scope: p.scope as CostingScope, categories: p.categories as string[], reason: p.reason, proposedByUid: p.proposedByUid,
  proposedAt: p.proposedAt.toISOString(), decidedByUid: p.decidedByUid, decidedAt: p.decidedAt?.toISOString() ?? null, decisionNote: p.decisionNote,
})

export async function listPolicies(): Promise<InventoryPolicyView[]> {
  const rows = await prisma.inventoryPolicy.findMany({ orderBy: { revision: 'desc' }, take: 50 })
  return rows.map(policyView)
}

export interface ProposeInventoryPolicyInput { label: string; method: CostingMethod; scope: CostingScope; categories?: string[]; reason?: string }

export async function proposePolicy(input: ProposeInventoryPolicyInput, actorUid: string, actorRole: string): Promise<InventoryPolicyView> {
  const label = input.label?.trim()
  if (!label) throw new FinancialError('VALIDATION_ERROR', 400, 'Give the policy a short label.')
  if (!(COSTING_METHODS as readonly string[]).includes(input.method)) throw new FinancialError('VALIDATION_ERROR', 400, 'The costing method must be weighted average or first in, first out.')
  if (!(COSTING_SCOPES as readonly string[]).includes(input.scope)) throw new FinancialError('VALIDATION_ERROR', 400, 'The scope must be all items or chosen categories.')
  const categories = [...new Set((input.categories ?? []).map((c) => c.trim()).filter(Boolean))]
  if (input.scope === 'CATEGORIES' && categories.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Choose at least one category, or value all items.')
  if (input.scope === 'ALL' && categories.length > 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Categories only apply when the scope is chosen categories.')

  return runFinancialTransaction({ actorUid }, async (tx) => {
    let created
    try {
      created = await tx.inventoryPolicy.create({
        data: { label, status: 'PROPOSED', method: input.method, scope: input.scope, categories, reason: input.reason?.trim() || null, proposedByUid: actorUid },
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw new FinancialError('STATE_CONFLICT', 409, 'A policy is already waiting for approval. Decide it first.')
      throw err
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.inventory_policy_proposed', entityType: 'InventoryPolicy', entityId: created.id, actorUid, actorRole,
      after: { revision: created.revision, label, method: input.method, scope: input.scope, categories }, reason: input.reason?.trim() || undefined,
    })
    return policyView(created)
  })
}

export async function decidePolicy(
  id: string, decision: 'APPROVE' | 'REJECT', note: string | undefined, actorUid: string, actorRole: string,
): Promise<InventoryPolicyView> {
  if (decision === 'REJECT' && !note?.trim()) throw new FinancialError('REASON_REQUIRED', 400, 'Say why the policy is rejected.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    const policy = await tx.inventoryPolicy.findUnique({ where: { id } })
    if (!policy) throw new FinancialError('NOT_FOUND', 404, 'Policy not found.')
    if (policy.status !== 'PROPOSED') throw new FinancialError('STATE_CONFLICT', 409, `This policy is already ${policy.status.toLowerCase()}.`)
    assertSegregation('SoD-01', await resolvePerson(tx, actorUid), await resolvePerson(tx, policy.proposedByUid),
      'You proposed this policy, so another approver must decide it.')
    if (decision === 'APPROVE') await tx.inventoryPolicy.updateMany({ where: { status: 'ACTIVE' }, data: { status: 'SUPERSEDED' } })
    const claim = await tx.inventoryPolicy.updateMany({
      where: { id, status: 'PROPOSED' },
      data: { status: decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', decidedByUid: actorUid, decidedAt: new Date(), decisionNote: note?.trim() || null },
    })
    changed(claim.count)
    await auditService.recordFinancial(tx, {
      action: decision === 'APPROVE' ? 'finance.inventory_policy_approved' : 'finance.inventory_policy_rejected',
      entityType: 'InventoryPolicy', entityId: id, actorUid, actorRole,
      before: { status: 'PROPOSED' }, after: { status: decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', revision: policy.revision }, reason: note?.trim() || undefined,
    })
    return policyView(await tx.inventoryPolicy.findUniqueOrThrow({ where: { id } }))
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// VALUING MOVEMENTS (called inside the transaction that records the movement)
// ─────────────────────────────────────────────────────────────────────────────

interface MovementContext { actorUid: string; actorRole?: string; occurredAt?: Date }

/** True when valuation is switched on for this school: the expenses module of finance v2 is ON. */
export async function isValuationOn(): Promise<boolean> {
  return isFinanceV2('expenses')
}

async function inScope(tx: FinancialTx, policy: ActiveInventoryPolicy, itemId: string): Promise<boolean> {
  const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: { category: true } })
  return item !== null && isInScope(policy.scope, policy.categories, item.category)
}

async function entriesOf(tx: FinancialTx, itemId: string) {
  return tx.inventoryValuationEntry.findMany({ where: { itemId }, orderBy: { seq: 'asc' }, select: { kind: true, quantity: true, valueChange: true } })
}

/** A lock per item: two movements of the same item are valued one after the other, never from the same snapshot. */
async function lockItem(tx: FinancialTx, itemId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "inventory_items" WHERE "id" = ${itemId} FOR UPDATE`
}

export interface ValueReceiptArgs extends MovementContext {
  itemId: string
  quantity: Prisma.Decimal | Decimal | number | string
  unitPrice: Prisma.Decimal | Decimal | number | string
  inventoryTransactionId: string
  goodsReceiptLineId: string
}

/** A goods receipt of stock: Dr stores inventory, Cr goods received not invoiced, at the order price. Null when the stock is not valued. */
export async function valueReceipt(tx: FinancialTx, args: ValueReceiptArgs): Promise<{ transactionId: string } | null> {
  if (!(await isValuationOn())) return null
  const policy = await getActivePolicy(tx)
  if (!policy || !(await inScope(tx, policy, args.itemId))) return null
  const quantity = money(args.quantity)
  const value = round2(quantity.times(money(args.unitPrice)))
  if (!gt(quantity, ZERO) || !gt(value, ZERO)) return null
  await lockItem(tx, args.itemId)

  const accounts = createMappingResolver(tx)
  const description = `Stock received, ${quantity.toFixed(2)} at ${money(args.unitPrice).toFixed(2)}`
  const posted = await register.recordAndPost(
    tx,
    {
      type: 'INVENTORY_ADJUSTMENT', sourceType: 'STOCK_MOVEMENT', sourceId: args.inventoryTransactionId, eventKey: 'RECEIPT', direction: 'NONE',
      amount: value, occurredAt: args.occurredAt ?? new Date(), actorUid: args.actorUid, actorRole: args.actorRole,
    },
    {
      reference: `STK-${args.inventoryTransactionId.slice(-8).toUpperCase()}`, description,
      lines: [
        { accountCode: await accounts.code('ASSET.INVENTORY'), debit: toNumber(value), description },
        { accountCode: await accounts.code('LIAB.GRNI'), credit: toNumber(value), description: 'Goods received not invoiced' },
      ],
    },
  )
  const entry = await tx.inventoryValuationEntry.create({
    data: {
      itemId: args.itemId, kind: 'RECEIPT', quantity, valueChange: value, unitCost: receiptUnitCost(value, quantity),
      method: policy.method, policyRevision: policy.revision, inventoryTransactionId: args.inventoryTransactionId,
      goodsReceiptLineId: args.goodsReceiptLineId, financialTransactionId: posted.transactionId, createdByUid: args.actorUid,
      occurredAt: args.occurredAt ?? new Date(),
    },
  })
  await tx.inventoryGrniLine.create({ data: { goodsReceiptLineId: args.goodsReceiptLineId, valuationEntryId: entry.id, accruedAmount: value } })
  return { transactionId: posted.transactionId }
}

export interface ValueOutflowArgs extends MovementContext {
  itemId: string
  quantity: Prisma.Decimal | Decimal | number | string
  inventoryTransactionId: string
  reason?: string
}

async function valueOutflow(
  tx: FinancialTx, args: ValueOutflowArgs, kind: 'ISSUE' | 'WRITE_OFF',
): Promise<{ transactionId: string; value: Decimal; uncosted: Decimal } | null> {
  if (!(await isValuationOn())) return null
  const policy = await getActivePolicy(tx)
  if (!policy) return null
  await lockItem(tx, args.itemId)
  const entries = await entriesOf(tx, args.itemId)
  if (entries.length === 0) return null // never valued: nothing to take out at cost
  const cost = costIssue(entries, policy.method, args.quantity)
  if (!gt(cost.value, ZERO)) return null

  const accounts = createMappingResolver(tx)
  const expenseKey = kind === 'ISSUE' ? 'EXPENSE.INVENTORY_CONSUMED' : 'EXPENSE.INVENTORY_LOSS'
  const description = kind === 'ISSUE' ? 'Stock issued at cost' : `Stock written off at cost${args.reason ? `: ${args.reason}` : ''}`.slice(0, 300)
  const posted = await register.recordAndPost(
    tx,
    {
      type: 'INVENTORY_ADJUSTMENT', sourceType: 'STOCK_MOVEMENT', sourceId: args.inventoryTransactionId, eventKey: kind, direction: 'NONE',
      amount: cost.value, occurredAt: args.occurredAt ?? new Date(), actorUid: args.actorUid, actorRole: args.actorRole,
    },
    {
      reference: `STK-${args.inventoryTransactionId.slice(-8).toUpperCase()}`, description,
      lines: [
        { accountCode: await accounts.code(expenseKey), debit: toNumber(cost.value), description },
        { accountCode: await accounts.code('ASSET.INVENTORY'), credit: toNumber(cost.value), description },
      ],
    },
  )
  await tx.inventoryValuationEntry.create({
    data: {
      itemId: args.itemId, kind, quantity: cost.costedQuantity.negated(), valueChange: cost.value.negated(), unitCost: cost.unitCost,
      method: policy.method, policyRevision: policy.revision, inventoryTransactionId: args.inventoryTransactionId,
      financialTransactionId: posted.transactionId, note: args.reason?.slice(0, 300) ?? null, createdByUid: args.actorUid,
      occurredAt: args.occurredAt ?? new Date(),
    },
  })
  return { transactionId: posted.transactionId, value: cost.value, uncosted: cost.uncostedQuantity }
}

/** An issue of stock: Dr inventory consumed, Cr stores inventory, at cost. Null when the item is not valued. */
export const valueIssue = (tx: FinancialTx, args: ValueOutflowArgs) => valueOutflow(tx, args, 'ISSUE')

/** A loss, damage or stock-take write-off: Dr inventory losses, Cr stores inventory, at cost. */
export const valueWriteOff = (tx: FinancialTx, args: ValueOutflowArgs) => valueOutflow(tx, args, 'WRITE_OFF')

// ─────────────────────────────────────────────────────────────────────────────
// OPENING VALUATION: value the stock that was on hand before valuation began
// ─────────────────────────────────────────────────────────────────────────────

async function unvaluedQuantities(db: FinancialTx | typeof prisma, policy: ActiveInventoryPolicy | null) {
  const items = await db.inventoryItem.findMany({
    where: { isActive: true }, select: { id: true, itemCode: true, name: true, category: true, unitOfMeasure: true },
    orderBy: { name: 'asc' },
  })
  const result: Array<{ itemId: string; itemCode: string; name: string; category: string | null; unitOfMeasure: string; quantity: Decimal; valued: Decimal; unvalued: Decimal }> = []
  for (const item of items) {
    if (policy && !isInScope(policy.scope, policy.categories, item.category)) continue
    const [txns, entries] = await Promise.all([
      db.inventoryTransaction.findMany({ where: { inventoryItemId: item.id }, select: { transactionType: true, quantity: true, sourceRoomId: true, destinationRoomId: true } }),
      db.inventoryValuationEntry.findMany({ where: { itemId: item.id }, orderBy: { seq: 'asc' }, select: { kind: true, quantity: true, valueChange: true } }),
    ])
    const quantity = new Decimal(balanceFromTransactions(txns).total)
    const valued = replayValuation(entries, 'WEIGHTED_AVERAGE').quantity
    const unvalued = quantity.minus(valued)
    if (gt(unvalued, ZERO)) result.push({ itemId: item.id, itemCode: item.itemCode, name: item.name, category: item.category, unitOfMeasure: item.unitOfMeasure, quantity, valued, unvalued })
  }
  return result
}

export async function listUnvalued() {
  const policy = await getActivePolicy()
  const rows = await unvaluedQuantities(prisma, policy)
  return rows.map((r) => ({
    itemId: r.itemId, itemCode: r.itemCode, name: r.name, category: r.category, unitOfMeasure: r.unitOfMeasure,
    quantity: qtyText(r.quantity), valuedQuantity: qtyText(r.valued), unvaluedQuantity: qtyText(r.unvalued),
  }))
}

export interface OpeningLineInput { itemId: string; unitCost: string | number }

/** Posts the opening valuation. Each line values ALL the item's unvalued quantity at the unit cost given. */
export async function postOpeningValuation(lines: OpeningLineInput[], actorUid: string, actorRole: string): Promise<{ transactionId: string; items: number; total: string }> {
  if (!Array.isArray(lines) || lines.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Choose at least one item to value.')
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new FinancialError('DUPLICATE_LINE', 400, 'An item can only appear once.')
  return runFinancialTransaction({ actorUid }, async (tx) => {
    if (!(await isValuationOn())) {
      throw new FinancialError('NOT_CONFIGURED', 409, 'Stock valuation runs with the new expenses process (finance.v2.expenses). Switch that on first.')
    }
    const policy = await getActivePolicy(tx)
    if (!policy) throw new FinancialError('NOT_CONFIGURED', 409, 'There is no active costing policy. Finance proposes one and High Rank approves it.')
    for (const l of lines) await lockItem(tx, l.itemId)
    const unvalued = await unvaluedQuantities(tx, policy)

    const planned: Array<{ itemId: string; quantity: Decimal; unitCost: Decimal; value: Decimal }> = []
    let total = ZERO
    for (const l of lines) {
      const row = unvalued.find((u) => u.itemId === l.itemId)
      if (!row) throw new FinancialError('VALIDATION_ERROR', 400, 'One of the items has no unvalued stock, or is outside the costing policy.')
      const unitCost = round2(money(l.unitCost))
      if (!gt(unitCost, ZERO) || gt(unitCost, MONEY_MAX)) throw new FinancialError('VALIDATION_ERROR', 400, `Give a unit cost for ${row.name}.`)
      const value = round2(row.unvalued.times(unitCost))
      if (!gt(value, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, `${row.name} is worth nothing at that cost.`)
      planned.push({ itemId: l.itemId, quantity: row.unvalued, unitCost, value })
      total = add(total, value)
    }
    const batchId = randomUUID()
    const accounts = createMappingResolver(tx)
    const description = `Opening stock valuation (${planned.length} item${planned.length === 1 ? '' : 's'})`
    const posted = await register.recordAndPost(
      tx,
      {
        type: 'INVENTORY_ADJUSTMENT', sourceType: 'STOCK_MOVEMENT', sourceId: batchId, eventKey: 'OPENING', direction: 'NONE',
        amount: total, occurredAt: new Date(), actorUid, actorRole, approvedByUid: actorUid,
      },
      {
        reference: `STK-OPEN-${batchId.slice(0, 8).toUpperCase()}`, description,
        lines: [
          { accountCode: await accounts.code('ASSET.INVENTORY'), debit: toNumber(total), description },
          { accountCode: await accounts.code('EQUITY.OPENING'), credit: toNumber(total), description },
        ],
      },
    )
    for (const p of planned) {
      await tx.inventoryValuationEntry.create({
        data: {
          itemId: p.itemId, kind: 'OPENING', quantity: p.quantity, valueChange: p.value, unitCost: p.unitCost, method: policy.method,
          policyRevision: policy.revision, financialTransactionId: posted.transactionId, createdByUid: actorUid, note: 'Opening valuation',
        },
      })
    }
    await auditService.recordFinancial(tx, {
      action: 'finance.inventory_opening_valued', entityType: 'InventoryValuation', entityId: batchId, actorUid, actorRole,
      financialTransactionId: posted.transactionId, after: { items: planned.length, total: amountText(total), method: policy.method },
    })
    return { transactionId: posted.transactionId, items: planned.length, total: amountText(total) }
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// REPORTS
// ─────────────────────────────────────────────────────────────────────────────

export async function ledgerInventoryBalance(db: FinancialTx | typeof prisma): Promise<Decimal> {
  const code = await createMappingResolver(db).code('ASSET.INVENTORY')
  const rows = await db.$queryRaw<Array<{ balance: Prisma.Decimal | null }>>`
    SELECT SUM(jl."debit" - jl."credit") AS "balance"
    FROM "journal_lines" jl
    JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
    JOIN "chart_of_accounts" c ON c."id" = jl."accountId"
    WHERE c."code" = ${code} AND je."status" IN ('POSTED', 'REVERSED')`
  return money(rows[0]?.balance ?? 0)
}

export async function getStockValueReport(): Promise<StockValueReport> {
  const policy = (await getActivePolicy()) ?? { revision: 0, method: 'WEIGHTED_AVERAGE' as CostingMethod, scope: 'ALL' as CostingScope, categories: [] }
  const items = await prisma.inventoryItem.findMany({
    where: { isActive: true }, select: { id: true, itemCode: true, name: true, category: true, unitOfMeasure: true }, orderBy: { name: 'asc' },
  })
  const rows: StockValueRow[] = []
  let total = ZERO
  let unvaluedItems = 0
  for (const item of items) {
    if (!isInScope(policy.scope, policy.categories, item.category)) continue
    const [txns, entries] = await Promise.all([
      prisma.inventoryTransaction.findMany({ where: { inventoryItemId: item.id }, select: { transactionType: true, quantity: true, sourceRoomId: true, destinationRoomId: true } }),
      prisma.inventoryValuationEntry.findMany({ where: { itemId: item.id }, orderBy: { seq: 'asc' }, select: { kind: true, quantity: true, valueChange: true } }),
    ])
    const quantity = new Decimal(balanceFromTransactions(txns).total)
    const valuation = replayValuation(entries, policy.method)
    if (!gt(quantity, ZERO) && entries.length === 0) continue
    const unvalued = !valuation.quantity.equals(quantity)
    if (unvalued) unvaluedItems += 1
    const value = round2(valuation.value)
    total = add(total, value)
    rows.push({
      itemId: item.id, itemCode: item.itemCode, name: item.name, category: item.category, unitOfMeasure: item.unitOfMeasure,
      quantity: qtyText(quantity), valuedQuantity: qtyText(valuation.quantity), unitCost: valuation.unitCost.toDecimalPlaces(4).toFixed(4),
      value: amountText(value), unvalued,
    })
  }
  const ledger = await ledgerInventoryBalance(prisma)
  return {
    asOf: new Date().toISOString(), method: policy.method, policyRevision: policy.revision, rows, totalValue: amountText(total),
    unvaluedItems, ledgerBalance: amountText(ledger), difference: amountText(sub(total, ledger)),
  }
}

export async function getGrniSummary(): Promise<GrniSummary> {
  const open = await prisma.inventoryGrniLine.findMany({ where: { clearedAt: null }, orderBy: { createdAt: 'asc' }, take: 500, include: { entry: { select: { item: { select: { name: true } } } } } })
  let totalOpen = ZERO
  const rows = open.map((g) => {
    totalOpen = add(totalOpen, sub(g.accruedAmount, g.clearedAmount))
    return {
      goodsReceiptLineId: g.goodsReceiptLineId, itemName: g.entry.item.name, accruedAmount: amountText(g.accruedAmount),
      clearedAmount: amountText(g.clearedAmount), createdAt: g.createdAt.toISOString(),
    }
  })
  return { open: rows, totalOpen: amountText(totalOpen) }
}
