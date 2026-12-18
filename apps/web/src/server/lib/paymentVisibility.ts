/**
 * apps/web/src/server/lib/paymentVisibility.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P7-05.
 * [PURPOSE]: What a student or parent may see of a payment. Whether a payment was matched to a statement, and above all
 *   that it is disputed and why, is for staff. Kept apart from the verification service so the balance route can use it
 *   without loading the ledger code.
 */

const STAFF_ONLY = ['verificationStatus', 'disputeReason', 'disputedAt', 'disputedByUid'] as const

export function withoutVerification<T extends Record<string, unknown>>(payment: T): Omit<T, (typeof STAFF_ONLY)[number]> {
  const copy: Record<string, unknown> = { ...payment }
  for (const field of STAFF_ONLY) delete copy[field]
  return copy as Omit<T, (typeof STAFF_ONLY)[number]>
}
