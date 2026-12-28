/**
 * [CHANGE TYPE]: NEW FILE (extracted from malawi.ts)
 * [FILE]: packages/shared/constants/malawi/currency.ts
 * [R-PHASE]: R16 — Constants Centralization (Phase 10B Plan)
 * [PURPOSE]: Malawian Kwacha currency formatting. formatMWK is retained
 *   verbatim from malawi.ts (its ~18 consumers reach it unchanged through the
 *   preserved @shared/constants/malawi barrel); adds the CURRENCY_CODE /
 *   CURRENCY_SYMBOL constants so no consumer re-hardcodes 'MWK'.
 * [DEPENDS ON]: none
 */

/*
 * ABOUT TO CHANGE "MWK" TO "MW"? PLEASE DON'T. Read apps/web/docs/currency.md first.
 *   MWK is the ISO 4217 code of the Malawian kwacha. MW is the country (Malawi, ISO 3166), as in the locale en-MW.
 *   "MW" is not a currency: Intl.NumberFormat throws a RangeError on it.
 * The owner's rule (2026-12-28): money is written "MWK" everywhere, never "MK" or "K".
 */
export const CURRENCY_CODE = 'MWK' as const
export const CURRENCY_SYMBOL = 'MWK' as const

// ─── MWK CURRENCY FORMATTER ──────────────────────────────
export function formatMWK(amount: number): string {
  return new Intl.NumberFormat('en-MW', {
    style: 'currency',
    currency: CURRENCY_CODE,
    currencyDisplay: 'code', // "MWK 1,234.00"; the default for en-MW prints "MK"
    minimumFractionDigits: 2,
  }).format(amount)
}
