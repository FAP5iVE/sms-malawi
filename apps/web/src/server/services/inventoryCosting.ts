/**
 * apps/web/src/server/services/inventoryCosting.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-06.
 *
 * Pure costing of stock: no database. The valuation of an item is rebuilt by replaying its entries in order, so the
 * entries never need to store layers.
 *
 *  - WEIGHTED_AVERAGE: an issue is costed at (value on hand / quantity on hand) at that moment.
 *  - FIFO: an issue consumes the oldest receipts first, at the cost of each.
 *  - Stock with no value (quantity that was on hand before valuation began) costs nothing when issued, and the report
 *    flags it: it is never given a made-up cost.
 *  - An issue larger than the valued quantity is costed only for the valued part.
 *
 * Quantities are Decimal(12,2) and values Decimal(14,2) in the database; here both are Decimal and a cost is rounded to 2 dp
 * (half-up) only when it becomes an amount of money.
 */
import { Decimal } from '@prisma/client/runtime/library'
import { ZERO, round2, gt, lt, type MoneyLike } from '@/lib/money'
import type { CostingMethod } from '@shared/types/finance-assets'

export interface ValuationEntryLike {
  /** A ValuationKind: kept as text because it comes straight from the database. */
  kind: string
  /** Signed: receipts and openings are positive, issues and write-offs negative. */
  quantity: MoneyLike
  /** Signed like quantity. */
  valueChange: MoneyLike
}

export interface Layer { quantity: Decimal; unitCost: Decimal }

export interface ItemValuation {
  quantity: Decimal
  value: Decimal
  /** value / quantity, 0 when nothing is on hand. */
  unitCost: Decimal
  layers: Layer[]
}

const d = (x: MoneyLike): Decimal => new Decimal(x as string | number | Decimal)

function unitCostOf(quantity: Decimal, value: Decimal): Decimal {
  return gt(quantity, ZERO) ? value.div(quantity) : ZERO
}

/** Replay entries (oldest first) into what is on hand. Weighted average ignores layers but keeps them for a later switch to FIFO. */
export function replayValuation(entries: readonly ValuationEntryLike[], method: CostingMethod): ItemValuation {
  let layers: Layer[] = []
  let quantity = ZERO
  let value = ZERO

  for (const entry of entries) {
    const q = d(entry.quantity)
    const v = d(entry.valueChange)
    if (entry.kind === 'REVALUATION') {
      value = value.plus(v)
      // A revaluation changes what the stock is worth, not how much there is: spread it over the layers by quantity.
      const total = layers.reduce((s, l) => s.plus(l.quantity), ZERO)
      if (gt(total, ZERO)) layers = layers.map((l) => ({ ...l, unitCost: l.unitCost.plus(v.div(total)) }))
      continue
    }
    if (gt(q, ZERO)) {
      layers.push({ quantity: q, unitCost: v.div(q) })
      quantity = quantity.plus(q)
      value = value.plus(v)
    } else if (lt(q, ZERO)) {
      const out = q.negated()
      const taken = takeFromLayers(layers, out, method, quantity, value)
      layers = taken.layers
      quantity = quantity.minus(taken.quantityTaken)
      value = value.minus(taken.valueTaken)
    }
  }
  return { quantity, value, unitCost: unitCostOf(quantity, value), layers }
}

interface Taken { layers: Layer[]; quantityTaken: Decimal; valueTaken: Decimal }

function takeFromLayers(layers: Layer[], out: Decimal, method: CostingMethod, onHandQty: Decimal, onHandValue: Decimal): Taken {
  const have = layers.reduce((s, l) => s.plus(l.quantity), ZERO)
  const takeQty = out.greaterThan(have) ? have : out
  if (!gt(takeQty, ZERO)) return { layers, quantityTaken: ZERO, valueTaken: ZERO }

  if (method === 'WEIGHTED_AVERAGE') {
    const valueTaken = unitCostOf(onHandQty, onHandValue).times(takeQty)
    // Every layer keeps its share: scale each by what is left of the total.
    const keep = have.minus(takeQty).div(have)
    return {
      layers: layers.map((l) => ({ ...l, quantity: l.quantity.times(keep) })).filter((l) => gt(l.quantity, ZERO)),
      quantityTaken: takeQty,
      valueTaken,
    }
  }

  let left = takeQty
  let valueTaken = ZERO
  const rest: Layer[] = []
  for (const layer of layers) {
    if (!gt(left, ZERO)) { rest.push(layer); continue }
    const use = layer.quantity.greaterThan(left) ? left : layer.quantity
    valueTaken = valueTaken.plus(use.times(layer.unitCost))
    left = left.minus(use)
    const remaining = layer.quantity.minus(use)
    if (gt(remaining, ZERO)) rest.push({ quantity: remaining, unitCost: layer.unitCost })
  }
  return { layers: rest, quantityTaken: takeQty, valueTaken }
}

export interface IssueCost {
  /** Quantity that could be costed (at most what is valued on hand). */
  costedQuantity: Decimal
  /** Quantity asked for that had no value to draw on. */
  uncostedQuantity: Decimal
  /** Cost of the costed quantity, rounded to 2 dp. */
  value: Decimal
  /** value / costedQuantity at 4 dp, 0 when nothing was costed. */
  unitCost: Decimal
}

/** What issuing `quantity` would cost, given the entries so far. Does not change anything. */
export function costIssue(entries: readonly ValuationEntryLike[], method: CostingMethod, quantity: MoneyLike): IssueCost {
  const before = replayValuation(entries, method)
  const out = d(quantity)
  const taken = takeFromLayers(before.layers, out, method, before.quantity, before.value)
  const value = round2(taken.valueTaken)
  const costed = taken.quantityTaken
  return {
    costedQuantity: costed,
    uncostedQuantity: out.minus(costed),
    value,
    unitCost: gt(costed, ZERO) ? value.div(costed).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : ZERO,
  }
}

/** The unit cost of a receipt: amount / quantity, 4 dp. */
export function receiptUnitCost(value: MoneyLike, quantity: MoneyLike): Decimal {
  const q = d(quantity)
  return gt(q, ZERO) ? d(value).div(q).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : ZERO
}

/** True when `categories` says an item of this category is valued: scope ALL, or the category is listed. */
export function isInScope(scope: 'ALL' | 'CATEGORIES', categories: readonly string[], itemCategory: string | null): boolean {
  if (scope === 'ALL') return true
  if (itemCategory === null) return false
  const wanted = itemCategory.trim().toLowerCase()
  return categories.some((c) => c.trim().toLowerCase() === wanted)
}
