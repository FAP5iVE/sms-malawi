/**
 * apps/web/src/server/lib/chequeClearing.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-01 (OQ-13; PR-34).
 * [PURPOSE]: One rule for the places that take money in. While cash control is on, a cheque is received into a clearing
 *   account and moved to the bank with a transfer once it clears; a cheque that bounces is a reversal of the payment.
 *   With cash control off, cheques go straight into a bank account as before.
 * [WHY NEW]: student, library fine and sponsor receipts all need it, and none of them should load the account registry
 *   service to get it.
 */
import 'server-only'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { isFinanceV2 } from '@/server/services/settingsService'

/** [P7-01] Uses that bring money in from outside, where a cheque can arrive. */
export const CHEQUE_RECEIVING_USES = ['RECEIVE_STUDENT_PAYMENTS', 'RECEIVE_FINES', 'RECEIVE_SPONSOR_FUNDS'] as const

/** True when this payment is a cheque and cash control is on, so it must go into a clearing account. */
export async function chequeNeedsClearing(method: string): Promise<boolean> {
  if (method !== 'CHEQUE') return false
  const [registry, cashControl] = await Promise.all([isFinanceV2('accountsRegistry'), isFinanceV2('reconciliation')])
  return registry && cashControl
}

export function assertChequeAccount(needsClearing: boolean, account: { category: string; displayName: string }): void {
  if (needsClearing && account.category !== 'CLEARING') {
    throw new FinancialError(
      'ACCOUNT_INCOMPATIBLE', 422,
      `A cheque is received into the cheque clearing account, not ${account.displayName}. Move it to the bank with a transfer once it clears.`,
    )
  }
}
