/**
 * apps/web/src/server/services/ageingService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; Part 5 §4.13; API catalogue §14.6 receivables-ageing, payables-ageing).
 * [PURPOSE]: Who owes the school, and whom the school owes, grouped by how late. Read from the sub-ledgers (invoices,
 *   approved expenses), which the control-account report (controlAccountService) ties back to the ledger. As at today only:
 *   a sub-ledger holds its current balance, not its history, so a past-date ageing would be a guess and is refused.
 *   Receivables age from the due date (an invoice not yet due is current); payables from the day the bill was recorded,
 *   because no payment terms are stored.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { money, sum } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { bucketForDaysOverdue } from '@/server/services/analytics/financeAging'
import { daysBetween } from '@/server/services/reporting/kpi'
import { AGING_BUCKETS } from '@/server/services/reporting/thresholds'
import { todayInSchool } from '@shared/utils/assignment'
import type { AgeingBucketKey, AgeingReport, AgeingRow } from '@shared/types/finance-statements'

/** The report lists the largest this many rows; the buckets and the total always cover every open item. */
export const AGEING_MAX_ROWS = 300

interface OpenItem { id: string; name: string; reference: string | null; due: Date; outstanding: Prisma.Decimal | string }

function build(kind: AgeingReport['kind'], agedFrom: AgeingReport['agedFrom'], asAt: string, items: OpenItem[]): AgeingReport {
  const today = new Date(`${asAt}T00:00:00.000Z`)
  const rows: AgeingRow[] = items.map((item) => {
    const daysPastDue = daysBetween(item.due, today)
    return {
      id: item.id, name: item.name, reference: item.reference,
      dueDate: agedFrom === 'DUE_DATE' ? item.due.toISOString().slice(0, 10) : null,
      outstanding: money(item.outstanding).toFixed(2),
      bucket: bucketForDaysOverdue(daysPastDue), daysPastDue,
    }
  })
  const buckets = AGING_BUCKETS.map((b) => {
    const inBucket = rows.filter((r) => r.bucket === (b.key as AgeingBucketKey))
    return { key: b.key as AgeingBucketKey, label: b.label, amount: sum(inBucket.map((r) => r.outstanding)).toFixed(2), count: inBucket.length }
  })
  const largest = [...rows].sort((a, b) => money(b.outstanding).comparedTo(money(a.outstanding)) || a.name.localeCompare(b.name))
  return {
    kind, asAt, agedFrom, buckets, total: sum(rows.map((r) => r.outstanding)).toFixed(2),
    rows: largest.slice(0, AGEING_MAX_ROWS), truncated: largest.length > AGEING_MAX_ROWS,
  }
}

/** Unpaid student invoices (not void) with something still owing. */
export async function receivablesAgeing(now: Date = new Date()): Promise<AgeingReport> {
  const asAt = todayInSchool(now)
  const invoices = await prisma.$queryRaw<Array<{ id: string; invoiceNumber: string; firstName: string; lastName: string; dueDate: Date; balance: Prisma.Decimal }>>`
    SELECT i."id", i."invoiceNumber", s."firstName", s."lastName", i."dueDate", i."balance"
    FROM "invoices" i JOIN "students" s ON s."id" = i."studentId"
    WHERE i."status" <> 'VOID' AND i."balance" > 0`
  return build('RECEIVABLES', 'DUE_DATE', asAt, invoices.map((i) => ({
    id: i.id, name: `${i.firstName} ${i.lastName}`.trim(), reference: i.invoiceNumber, due: i.dueDate, outstanding: i.balance,
  })))
}

/** Approved expenses not yet fully paid. */
export async function payablesAgeing(now: Date = new Date()): Promise<AgeingReport> {
  const asAt = todayInSchool(now)
  const expenses = await prisma.$queryRaw<Array<{ id: string; description: string; payeeName: string | null; supplierInvoiceNumber: string | null; incurredAt: Date; outstanding: Prisma.Decimal }>>`
    SELECT e."id", e."description", e."payeeName", e."supplierInvoiceNumber", e."incurredAt", (e."amount" - e."paidTotal") AS "outstanding"
    FROM "expenses" e
    WHERE e."status" = 'APPROVED' AND e."amount" - e."paidTotal" > 0`
  return build('PAYABLES', 'RECORDED_DATE', asAt, expenses.map((e) => ({
    id: e.id, name: e.payeeName ?? e.description, reference: e.supplierInvoiceNumber, due: e.incurredAt, outstanding: e.outstanding,
  })))
}
