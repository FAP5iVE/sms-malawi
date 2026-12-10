/**
 * apps/web/src/lib/invoiceStatus.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-05 (X-21; Part 4 §2.4).
 * [PURPOSE]: With finance.v2.receivables ON an invoice's stored status is UNPAID, PARTIAL, PAID or VOID, and "overdue" is
 *            worked out where it is shown: unpaid or part-paid, a balance left, and the due date has passed. A payment can
 *            therefore never erase "overdue" by rewriting a stored status. An OVERDUE value stored by the older job is
 *            shown as it is. Pure and shared, so the screen and the server read the same rule.
 */
import { gt, ZERO, type MoneyLike } from '@/lib/money'

export function derivedInvoiceStatus(
  invoice: { status: string; balance: MoneyLike; dueDate: Date | string | null | undefined },
  now: Date = new Date(),
): string {
  if (invoice.status !== 'UNPAID' && invoice.status !== 'PARTIAL') return invoice.status
  if (!invoice.dueDate || !gt(invoice.balance, ZERO)) return invoice.status
  return new Date(invoice.dueDate).getTime() < now.getTime() ? 'OVERDUE' : invoice.status
}
