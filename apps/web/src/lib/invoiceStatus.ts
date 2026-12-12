/**
 * apps/web/src/lib/invoiceStatus.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P3-05 (X-21; Part 4 §2.4).
 * [PURPOSE]: With finance.v2.receivables ON an invoice's stored status is UNPAID, PARTIAL, PAID or VOID, and "overdue" is
 *            worked out where it is shown: unpaid or part-paid, a balance left, and the due date has passed. A payment can
 *            therefore never erase "overdue" by rewriting a stored status. An OVERDUE value stored by the older job is
 *            shown as it is. Pure and shared, so the screen and the server read the same rule.
 * [CLIENT SAFE]: This file is imported by the invoice screen (a client component). It must not import '@/lib/money' at
 *            run time: money.ts loads Decimal from '@prisma/client/runtime/library', which pulls the Prisma runtime
 *            (and node:module) into the browser bundle and breaks the Next.js build of /finances. Only the type is
 *            imported, and the type import is erased at build time.
 */
import type { MoneyLike } from '@/lib/money'

/**
 * True when the balance is greater than zero. Same answer as `gt(balance, ZERO)` from money.ts for every finite
 * amount: a Decimal, a string or a number is read through its decimal text, and the sign of a non-zero amount with
 * at most two decimal places is never lost by the conversion. A value that is not a finite number is treated as no
 * balance (money.ts would throw), so a bad value cannot turn an invoice overdue.
 */
function hasBalance(balance: MoneyLike): boolean {
  const n = typeof balance === 'number' ? balance : Number(String(balance))
  return Number.isFinite(n) && n > 0
}

export function derivedInvoiceStatus(
  invoice: { status: string; balance: MoneyLike; dueDate: Date | string | null | undefined },
  now: Date = new Date(),
): string {
  if (invoice.status !== 'UNPAID' && invoice.status !== 'PARTIAL') return invoice.status
  if (!invoice.dueDate || !hasBalance(invoice.balance)) return invoice.status
  return new Date(invoice.dueDate).getTime() < now.getTime() ? 'OVERDUE' : invoice.status
}
