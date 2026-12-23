/**
 * apps/web/src/server/services/depreciationMath.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05.
 *
 * Pure arithmetic for fixed assets: no database, no clock. Everything is in Decimal and rounded half-up to 2 dp by
 * `round2`, the one rounding rule of lib/money.
 *
 * Rules (decisions I-715 to I-719):
 *  - Depreciation for a month is charged for every month from `depreciateFrom` (the month the asset was capitalised, or a
 *    later one) to the end of its life: a full month in the month of capitalisation, none in the month of disposal that
 *    has not yet had its run.
 *  - Straight line charges (cost - residual - opening accumulated) / life per month. The charge is the difference between
 *    two cumulative targets, so rounding never drifts and the last month lands exactly on the depreciable amount.
 *  - Reducing balance charges carrying amount x yearly rate / 12, never taking the carrying amount below the residual value.
 *  - Nothing is ever charged past cost - residual.
 */
import { Decimal } from '@prisma/client/runtime/library'
import { ZERO, round2, sub, lt, gt, type MoneyLike } from '@/lib/money'
import type { DepreciationMethod, DepreciationRule } from '@shared/types/finance-assets'

export interface DepreciableRecord {
  method: DepreciationMethod
  usefulLifeMonths: number
  annualRatePercent: MoneyLike | null
  cost: MoneyLike
  residualValue: MoneyLike
  openingAccumulated: MoneyLike
  accumulatedDepreciation: MoneyLike
  /** First day of the first month that is charged. */
  depreciateFrom: Date
}

/** Whole months from the month of `from` to the month of `to` (UTC), negative if `to` is earlier. */
export function monthsBetween(from: Date, to: Date): number {
  return (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
}

/** The first day of the month that holds `date`, at UTC midnight. */
export function firstOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
}

/** What one asset is charged for the month that starts on `periodStart`. Zero when nothing is due. */
export function monthlyDepreciation(record: DepreciableRecord, periodStart: Date): Decimal {
  const index = monthsBetween(record.depreciateFrom, periodStart)
  if (index < 0) return ZERO

  const depreciableTotal = sub(record.cost, record.residualValue)
  const taken = sub(record.accumulatedDepreciation, record.openingAccumulated) // charged by runs so far
  const remaining = sub(sub(depreciableTotal, record.openingAccumulated), taken)
  if (!gt(remaining, ZERO)) return ZERO

  let amount: Decimal
  if (record.method === 'STRAIGHT_LINE') {
    const base = sub(depreciableTotal, record.openingAccumulated)
    const months = Math.min(index + 1, record.usefulLifeMonths)
    const target = round2(base.times(months).div(record.usefulLifeMonths))
    amount = sub(target, taken)
  } else {
    if (record.annualRatePercent === null || record.annualRatePercent === undefined) return ZERO
    const carrying = sub(record.cost, record.accumulatedDepreciation)
    amount = round2(carrying.times(new Decimal(record.annualRatePercent as MoneyLike)).div(1200))
  }

  if (!gt(amount, ZERO)) return ZERO
  return lt(amount, remaining) ? amount : remaining
}

/** True once nothing more can be charged: the asset has reached cost less residual value. */
export function isFullyDepreciated(record: Pick<DepreciableRecord, 'cost' | 'residualValue' | 'accumulatedDepreciation'>): boolean {
  return !gt(sub(sub(record.cost, record.residualValue), record.accumulatedDepreciation), ZERO)
}

/** The rule's residual value for a cost: cost x residual percent, rounded to 2 dp. */
export function residualFor(cost: MoneyLike, rule: Pick<DepreciationRule, 'residualPercent'>): Decimal {
  return round2(new Decimal(cost as MoneyLike).times(rule.residualPercent).div(100))
}

export interface DisposalOutcome {
  /** cost - accumulated depreciation */
  carryingAmount: Decimal
  /** proceeds - carrying amount: positive is a gain, negative a loss */
  gainLoss: Decimal
}

export function disposalOutcome(cost: MoneyLike, accumulated: MoneyLike, proceeds: MoneyLike): DisposalOutcome {
  const carryingAmount = sub(cost, accumulated)
  return { carryingAmount, gainLoss: sub(proceeds, carryingAmount) }
}

export interface PostingLine { key: string; debit?: Decimal; credit?: Decimal }

/**
 * The lines of a disposal, by role. A line is left out when its amount is zero.
 *   Dr accumulated depreciation, Dr proceeds account, Dr loss  |  Cr cost, Cr gain
 */
export function disposalLines(cost: MoneyLike, accumulated: MoneyLike, proceeds: MoneyLike): PostingLine[] {
  const { gainLoss } = disposalOutcome(cost, accumulated, proceeds)
  const lines: PostingLine[] = []
  if (gt(accumulated, ZERO)) lines.push({ key: 'ACCUMULATED', debit: round2(accumulated) })
  if (gt(proceeds, ZERO)) lines.push({ key: 'PROCEEDS', debit: round2(proceeds) })
  if (lt(gainLoss, ZERO)) lines.push({ key: 'LOSS', debit: round2(gainLoss.negated()) })
  lines.push({ key: 'COST', credit: round2(cost) })
  if (gt(gainLoss, ZERO)) lines.push({ key: 'GAIN', credit: round2(gainLoss) })
  return lines
}
