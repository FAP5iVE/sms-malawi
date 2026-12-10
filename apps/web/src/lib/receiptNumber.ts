/**
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-10 (X-25).
 * [PURPOSE]: The sequential receipt number, RCT-YYYY-000000 (counter key 'RCT', scope = year). Kept apart so payment
 *   recording and the receipt generator can both use it without importing each other.
 */

export const RECEIPT_COUNTER_KEY = 'RCT'

export function formatReceiptNumber(year: number, value: number): string {
  return `RCT-${year}-${String(value).padStart(6, '0')}`
}

/** What a receipt printed before the new numbering shows: the school's prefix and the first eight characters of the payment id. */
export function legacyReceiptNumber(prefix: string, paymentId: string): string {
  return `${prefix}-${paymentId.slice(0, 8).toUpperCase()}`
}

/** "Standard Bank ••••1234", or the name alone when the account has no number on file. */
export function receiptAccountLabel(name: string | null | undefined, last4: string | null | undefined): string | null {
  const n = (name ?? '').trim()
  if (!n) return null
  const tail = (last4 ?? '').trim()
  return tail ? `${n} ••••${tail}` : n
}
