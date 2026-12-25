/**
 * packages/shared/types/finance-assets.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P8-05 (fixed assets) and P8-06 (inventory valuation).
 *
 * The shapes the server returns and the screens show, and the one rule both sides apply to a policy before it is
 * proposed: a fixed-asset policy (capitalisation threshold plus a method, life and residual value per asset category) and
 * an inventory costing policy (weighted average or first in, first out). Both policies are DATA that Finance proposes and
 * High Rank approves; the defaults in the migrations are implementer defaults, not accounting decisions of the school.
 *
 * Money crosses the API as a string with two decimal places ("1250.00"), never as a float.
 */

// ─────────────────────────────────────────────────────────
//  Shared vocabulary
// ─────────────────────────────────────────────────────────

export const POLICY_STATUSES = ['PROPOSED', 'ACTIVE', 'SUPERSEDED', 'REJECTED'] as const
export type PolicyStatus = (typeof POLICY_STATUSES)[number]

// ─────────────────────────────────────────────────────────
//  Fixed assets
// ─────────────────────────────────────────────────────────

export const DEPRECIATION_METHODS = ['STRAIGHT_LINE', 'REDUCING_BALANCE'] as const
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number]

/** The asset categories of the custody register (enum AssetCategory). A policy has a rule for each. */
export const FIXED_ASSET_CATEGORIES = [
  'FURNITURE', 'IT_EQUIPMENT', 'LAB_EQUIPMENT', 'SPORTS_EQUIPMENT', 'KITCHEN_EQUIPMENT', 'VEHICLE', 'MAINTENANCE_TOOL', 'OTHER',
] as const
export type FixedAssetCategory = (typeof FIXED_ASSET_CATEGORIES)[number]

export interface DepreciationRule {
  method: DepreciationMethod
  /** Whole months, 1 to 1200. For reducing balance it is only the life shown on the register. */
  usefulLifeMonths: number
  /** Required for REDUCING_BALANCE: the yearly rate on the carrying amount, over 0 and up to 100. */
  annualRatePercent?: number
  /** Share of cost expected back at the end of the life, 0 to 100 (not including 100). */
  residualPercent: number
}

export type DepreciationRules = Record<FixedAssetCategory, DepreciationRule>

export const MAX_USEFUL_LIFE_MONTHS = 1200

/** Everything wrong with a set of rules, in words for the person who proposed them. Empty when it is fine. */
export function depreciationRulesProblems(rules: unknown): string[] {
  const problems: string[] = []
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return ['The rules must be an object with one rule per asset category.']
  const given = rules as Record<string, unknown>
  for (const key of Object.keys(given)) {
    if (!(FIXED_ASSET_CATEGORIES as readonly string[]).includes(key)) problems.push(`"${key}" is not an asset category.`)
  }
  for (const category of FIXED_ASSET_CATEGORIES) {
    const raw = given[category]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(`${category}: a rule is required.`); continue }
    const rule = raw as Record<string, unknown>
    const method = rule.method
    if (!(DEPRECIATION_METHODS as readonly unknown[]).includes(method)) problems.push(`${category}: the method must be STRAIGHT_LINE or REDUCING_BALANCE.`)
    const life = rule.usefulLifeMonths
    if (typeof life !== 'number' || !Number.isInteger(life) || life < 1 || life > MAX_USEFUL_LIFE_MONTHS) {
      problems.push(`${category}: the useful life must be a whole number of months from 1 to ${MAX_USEFUL_LIFE_MONTHS}.`)
    }
    const residual = rule.residualPercent
    if (typeof residual !== 'number' || !Number.isFinite(residual) || residual < 0 || residual >= 100) {
      problems.push(`${category}: the residual value must be from 0 up to (not including) 100 percent of cost.`)
    }
    if (method === 'REDUCING_BALANCE') {
      const rate = rule.annualRatePercent
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate > 100) {
        problems.push(`${category}: reducing balance needs a yearly rate over 0 and up to 100 percent.`)
      }
    }
  }
  return problems
}

export const FIXED_ASSET_RECORD_STATUSES = ['PENDING', 'ACTIVE', 'FULLY_DEPRECIATED', 'DISPOSED', 'REJECTED'] as const
export type FixedAssetRecordStatus = (typeof FIXED_ASSET_RECORD_STATUSES)[number]

/** How the asset reached the books: through a supplier invoice, as an opening balance, or as a donation. */
export const CAPITALISATION_KINDS = ['PROCUREMENT', 'OPENING', 'DONATION'] as const
export type CapitalisationKind = (typeof CAPITALISATION_KINDS)[number]

export const DISPOSAL_KINDS = ['SALE', 'WRITE_OFF', 'LOST'] as const
export type DisposalKind = (typeof DISPOSAL_KINDS)[number]

export const DISPOSAL_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED'] as const
export type DisposalStatus = (typeof DISPOSAL_STATUSES)[number]

export const DEPRECIATION_RUN_STATUSES = ['POSTED', 'REVERSED'] as const
export type DepreciationRunStatus = (typeof DEPRECIATION_RUN_STATUSES)[number]

export interface FixedAssetPolicyView {
  id: string
  revision: number
  label: string
  status: PolicyStatus
  capitalisationThreshold: string
  rules: DepreciationRules
  reason: string | null
  proposedByUid: string
  proposedAt: string
  decidedByUid: string | null
  decidedAt: string | null
  decisionNote: string | null
}

export interface FixedAssetRecordView {
  id: string
  assetId: string
  assetTag: string | null
  assetName: string
  category: FixedAssetCategory | string
  kind: CapitalisationKind
  status: FixedAssetRecordStatus
  method: DepreciationMethod
  usefulLifeMonths: number
  annualRatePercent: string | null
  cost: string
  residualValue: string
  accumulatedDepreciation: string
  /** cost minus accumulated depreciation */
  carryingAmount: string
  capitalisedAt: string
  depreciateFrom: string
  policyRevision: number
  requestedByUid: string
  decidedByUid: string | null
  disposal: FixedAssetDisposalView | null
}

export interface FixedAssetDisposalView {
  id: string
  recordId: string
  kind: DisposalKind
  status: DisposalStatus
  disposalDate: string
  proceeds: string
  financialAccountId: string | null
  reason: string
  carryingAmount: string | null
  gainLoss: string | null
  requestedByUid: string
  requestedAt: string
  decidedByUid: string | null
  decidedAt: string | null
  decisionNote: string | null
}

export interface DepreciationRunView {
  id: string
  runNumber: number
  periodId: string
  periodEnd: string
  status: DepreciationRunStatus
  assetCount: number
  totalAmount: string
  policyRevision: number
  postedByUid: string
  postedAt: string
  reversedAt: string | null
  reversalReason: string | null
}

/** What a run would post, shown before it is posted. Nothing has been written. */
export interface DepreciationPreview {
  periodId: string
  periodEnd: string
  assetCount: number
  totalAmount: string
  policyRevision: number
  lines: Array<{ recordId: string; assetName: string; assetTag: string | null; amount: string; accumulatedAfter: string; carryingAfter: string }>
}

export interface FixedAssetRegisterSummary {
  count: number
  cost: string
  accumulatedDepreciation: string
  carryingAmount: string
}

// ─────────────────────────────────────────────────────────
//  Inventory valuation
// ─────────────────────────────────────────────────────────

export const COSTING_METHODS = ['WEIGHTED_AVERAGE', 'FIFO'] as const
export type CostingMethod = (typeof COSTING_METHODS)[number]

export const COSTING_SCOPES = ['ALL', 'CATEGORIES'] as const
export type CostingScope = (typeof COSTING_SCOPES)[number]

export const VALUATION_KINDS = ['OPENING', 'RECEIPT', 'ISSUE', 'ADJUSTMENT', 'WRITE_OFF', 'REVALUATION'] as const
export type ValuationKind = (typeof VALUATION_KINDS)[number]

export interface InventoryPolicyView {
  id: string
  revision: number
  label: string
  status: PolicyStatus
  method: CostingMethod
  scope: CostingScope
  categories: string[]
  reason: string | null
  proposedByUid: string
  proposedAt: string
  decidedByUid: string | null
  decidedAt: string | null
  decisionNote: string | null
}

export interface StockValueRow {
  itemId: string
  itemCode: string
  name: string
  category: string | null
  unitOfMeasure: string
  /** Quantity from the movement record (the same number the stock screens show). */
  quantity: string
  /** Quantity that has a value in the valuation record. It can be less than `quantity` for stock that was never valued. */
  valuedQuantity: string
  unitCost: string
  value: string
  /** True when `quantity` and `valuedQuantity` differ: some stock has no value yet, so the value is understated. */
  unvalued: boolean
}

export interface StockValueReport {
  asOf: string
  method: CostingMethod
  policyRevision: number
  rows: StockValueRow[]
  totalValue: string
  unvaluedItems: number
  /** What the ledger says account 1210 holds, to compare with `totalValue`. */
  ledgerBalance: string
  difference: string
}

export interface GrniSummary {
  open: Array<{ goodsReceiptLineId: string; itemName: string; accruedAmount: string; clearedAmount: string; createdAt: string }>
  totalOpen: string
}
