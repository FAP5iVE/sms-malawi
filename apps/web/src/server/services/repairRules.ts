/**
 * apps/web/src/server/services/repairRules.ts
 *
 * [CHANGE TYPE]: NEW FILE (kept apart from repairService.ts so the rules can be read and reviewed on their own)
 * [PLAN]: Finance Hardening Plan P9-01 (Part 6 §5.3: classes A, B and C).
 * [PURPOSE]: The historical-repair rules as read-only queries. A rule says which records a later repair step would touch
 *   and why; it never writes. Each SQL rule returns one row per record in the shape the report needs, and `paged` adds the
 *   exact total and the amount total, so a count is never the size of the sample.
 *
 * What is NOT here, on purpose (decided at apply time, P9-02 onward, because they need a replay or a sign-off):
 *   - RA-1's replay check (sum applied per line = line paid amount). The scan lists the payments whose allocations lack an
 *     applied amount; the replay decides which of them the rule can fix and sends the rest to Class C.
 *   - RA-5's "exactly one record matches" test. The scan lists the entries the rule would try to link.
 *   - RB-9 (cutover, P9-04). RB-10 appears as the balance of legacy account 1000 only.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { defaultCodeFor } from '@shared/constants/chartOfAccounts'
import type { ProposedRepairEntry, RepairClass, RepairOwner, RepairRuleId } from '@shared/types/finance-repair'
import type { MissingRow, MissingSource } from '@/server/services/postingRecoveryService'

/** Rises whenever a rule is added, removed or changed, so two reports are never compared as if they used the same rules. */
export const REPAIR_RULES_VERSION = 3
/** Records listed per rule. The count is exact whatever this is. */
export const ITEM_LIMIT = 50

/** What every SQL rule returns, before `paged` shapes it. `amount` is numeric (or null); `evidence` is jsonb. */
export interface RuleRow {
  sourceType: string
  sourceId: string
  amount: string | null
  occurredAt: Date | null
  evidence: Record<string, unknown>
  total: number
  totalAmount: string | null
}

/** A wrapped query back to the rule's own, for the steps that need every record rather than a page. */
export const innerOf = new WeakMap<Prisma.Sql, Prisma.Sql>()

/** Wraps a rule's own query: orders it, keeps the first ITEM_LIMIT rows and adds the exact total and the amount total. */
export const paged = (inner: Prisma.Sql): Prisma.Sql => {
  const wrapped = Prisma.sql`
  WITH q ("sourceType", "sourceId", "amount", "occurredAt", "evidence") AS (${inner})
  SELECT q."sourceType", q."sourceId", q."amount"::text AS "amount", q."occurredAt", q."evidence",
         (COUNT(*) OVER ())::int AS "total", (SUM(q."amount") OVER ())::text AS "totalAmount"
  FROM q
  ORDER BY q."occurredAt" NULLS LAST, q."sourceId"
  LIMIT ${ITEM_LIMIT}`
  innerOf.set(wrapped, inner)
  return wrapped
}

/** The references the old code built (Part 1 §3.3). Fee payments share one reference per invoice, so they are not here. */
const LEGACY_SOURCE_REF = '^(EXP|LIB|EXP-PAY)-[0-9A-Z]{8}$|^PAY-[0-9]{4}-[0-9]{2}$'
const LEGACY_ANY_REF = '^(PAY|EXP|LIB|EXP-PAY)-[0-9A-Z]{8}$|^PAY-[0-9]{4}-[0-9]{2}$'

interface RuleBase {
  id: RepairRuleId
  class: RepairClass
  title: string
  /** What the rule does when it is applied. A scan never does it. */
  action: string
  owner: RepairOwner
}
export interface SqlRule extends RuleBase { kind: 'sql'; query: Prisma.Sql }
export interface CustomRule extends RuleBase { kind: 'custom'; sources: MissingSource[] }
export type RepairRule = SqlRule | CustomRule

// An approved expense with no budget, and how many budgets fit it: year, category and the term (or a whole-year budget).
export const EXPENSE_BUDGET_CANDIDATES = Prisma.sql`
  SELECT x."id", x."amount", x."incurredAt", x."academicYear", x."term", x."category"::text AS category,
         COUNT(b."id")::int AS n, MIN(b."id") AS "budgetId"
  FROM "expenses" x
  LEFT JOIN "budgets" b ON b."academicYear" = x."academicYear" AND b."category" = x."category"
        AND (b."term" IS NULL OR b."term" = x."term") AND b."approvalStatus" = 'APPROVED'
  WHERE x."status" = 'APPROVED' AND x."budgetId" IS NULL
  GROUP BY x."id"`

/** True when no live mirror reverses the entry `je`. An entry reversed the current way stays stored beside its mirror. */
export const NOT_MIRRORED = Prisma.sql`
  NOT EXISTS (SELECT 1 FROM "journal_entries" m WHERE m."reversalOfId" = je."id" AND m."status" <> 'REVERSED')`

/** Entries the old code posted under a per-record reference, and their old-style "VOID-" reversals (RB-2, RB-3). */
export const LEGACY_SOURCE_ENTRIES = Prisma.sql`
  SELECT je."id", je."entryDate", je."createdAt", je."reference", regexp_replace(je."reference", '^VOID-', '') AS ref,
         je."status"::text AS status, je."sourceId",
         (SELECT COALESCE(SUM(jl."debit"), 0) FROM "journal_lines" jl WHERE jl."journalEntryId" = je."id") AS amt,
         (SELECT string_agg(a."code" || ':' || jl."debit"::text || ':' || jl."credit"::text, ',' ORDER BY a."code", jl."debit", jl."credit")
            FROM "journal_lines" jl JOIN "chart_of_accounts" a ON a."id" = jl."accountId" WHERE jl."journalEntryId" = je."id") AS lines
  FROM "journal_entries" je
  WHERE je."isPosted" = true AND je."financialTransactionId" IS NULL AND je."reversalOfId" IS NULL AND ${NOT_MIRRORED}
    AND regexp_replace(je."reference", '^VOID-', '') ~ ${LEGACY_SOURCE_REF}`

// A run booked by the detailed calculation has its remittance rows from the moment it is locked; an old one has none.
export const OLD_FORM_RUN = Prisma.sql`
  NOT EXISTS (SELECT 1 FROM "statutory_remittances" sr WHERE sr."payrollRunId" = r."id")`

// Legacy reference for a run: PAY-YYYY-MM.
const RUN_REFERENCE = Prisma.sql`SELECT 'PAY-' || r."year"::text || '-' || lpad(r."month"::text, 2, '0') AS ref`

export const REPAIR_RULES: RepairRule[] = [
  // ─── CLASS A: mechanical and verifiable ───────────────────────────────────────────────────────────────────────────
  {
    kind: 'sql', id: 'RA-1', class: 'A', owner: 'Finance',
    title: 'Payments whose allocations have no applied amount',
    action: 'Replay payments in date order per invoice line to fill applied and excess amounts, then set the payment credit amount; any line that does not tie out goes to Class C.',
    query: paged(Prisma.sql`
      SELECT 'PAYMENT' AS "sourceType", p."id" AS "sourceId", p."amount" AS "amount", p."paidAt" AS "occurredAt",
             jsonb_build_object('allocationsWithoutApplied', COUNT(*)::int) AS "evidence"
      FROM "payments" p JOIN "payment_allocations" pa ON pa."paymentId" = p."id"
      WHERE pa."appliedAmount" IS NULL AND p."status" <> 'REVERSED'
      GROUP BY p."id"`),
  },
  {
    kind: 'sql', id: 'RA-2', class: 'A', owner: 'Finance',
    title: 'Student credits not linked to the payment that made them',
    action: 'Set the credit’s payment link from its stored source payment id, where that payment exists.',
    query: paged(Prisma.sql`
      SELECT 'STUDENT_CREDIT', c."id", c."originalAmount", c."createdAt", jsonb_build_object('sourcePaymentId', c."sourcePaymentId")
      FROM "student_credits" c
      WHERE c."paymentId" IS NULL AND c."sourcePaymentId" IS NOT NULL
        AND EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = c."sourcePaymentId")`),
  },
  {
    kind: 'sql', id: 'RA-3', class: 'A', owner: 'Finance',
    title: 'Invoice lines with no fee category or revenue account snapshot',
    action: 'Fill both from the fee structure’s category; penalty lines by name; a line that cannot be placed becomes OTHER and is flagged.',
    query: paged(Prisma.sql`
      SELECT 'INVOICE', i."id", SUM(l."amount"), i."createdAt",
             jsonb_build_object('invoiceNumber', i."invoiceNumber", 'lines', COUNT(*)::int)
      FROM "invoices" i JOIN "invoice_line_items" l ON l."invoiceId" = i."id"
      WHERE l."revenueMappingKey" IS NULL OR l."feeCategory" IS NULL
      GROUP BY i."id"`),
  },
  {
    kind: 'sql', id: 'RA-4', class: 'A', owner: 'Finance',
    title: 'Payments with no payment number',
    action: 'Number them in date order and start the counter after the last number.',
    query: paged(Prisma.sql`
      SELECT 'PAYMENT', p."id", p."amount", p."paidAt", '{}'::jsonb
      FROM "payments" p WHERE p."paymentNumber" IS NULL`),
  },
  {
    kind: 'sql', id: 'RA-5', class: 'A', owner: 'Finance',
    title: 'Journal entries not linked to their source record',
    action: 'Link an entry to its expense, settlement, fine, payroll run or payment where reference, amount and date match exactly one record; the rest go to Class C.',
    query: paged(Prisma.sql`
      SELECT 'JOURNAL_ENTRY', je."id",
             (SELECT COALESCE(SUM(jl."debit"), 0) FROM "journal_lines" jl WHERE jl."journalEntryId" = je."id"),
             je."entryDate", jsonb_build_object('reference', je."reference", 'entryNumber', je."entryNumber")
      FROM "journal_entries" je
      WHERE je."isPosted" = true AND je."financialTransactionId" IS NULL AND je."sourceId" IS NULL AND je."reversalOfId" IS NULL
        AND je."reference" ~ ${LEGACY_ANY_REF}`),
  },
  {
    kind: 'sql', id: 'RA-6', class: 'A', owner: 'HR',
    title: 'Loan deductions on locked payslips with no loan repayment record',
    action: 'Rebuild the repayment rows from the payslips in date order; the total must equal the loan’s repaid total, otherwise the loan goes to Class C.',
    query: paged(Prisma.sql`
      SELECT 'PAYSLIP', s."id", s."loanDeduction", make_date(r."year", r."month", 1),
             jsonb_build_object('staffUid', s."staffUid", 'run', r."year"::text || '-' || lpad(r."month"::text, 2, '0'))
      FROM "payslips" s JOIN "payroll_runs" r ON r."id" = s."payrollRunId"
      WHERE r."status" = 'LOCKED' AND s."loanDeduction" > 0 AND s."loanRepaymentId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "staff_loan_repayments" x WHERE x."payslipId" = s."id" AND x."reversedAt" IS NULL)`),
  },
  {
    kind: 'sql', id: 'RA-7', class: 'A', owner: 'Finance',
    title: 'Approved expenses with no budget, where exactly one budget fits',
    action: 'Link the expense to that budget and recompute the budget’s spent amount from its approved expenses.',
    query: paged(Prisma.sql`
      SELECT 'EXPENSE', c."id", c."amount", c."incurredAt",
             jsonb_build_object('budgetId', c."budgetId", 'academicYear', c."academicYear", 'term', c."term", 'category', c.category)
      FROM (${EXPENSE_BUDGET_CANDIDATES}) c WHERE c.n = 1`),
  },

  // ─── CLASS B: needs approval, creates adjusting entries ───────────────────────────────────────────────────────────
  {
    kind: 'custom', id: 'RB-1', class: 'B', owner: 'Finance',
    sources: ['PAYMENT', 'EXPENSE', 'EXPENSE_PAYMENT', 'PAYROLL_RUN'],
    title: 'Money records with no journal entry',
    action: 'Post the missing entry in the old cash-basis form, dated the day the record happened, kind BACKFILL, after High Rank approves the batch.',
  },
  {
    kind: 'sql', id: 'RB-2', class: 'B', owner: 'High Rank',
    title: 'Old entries posted more than once for the same source',
    action: 'Reverse each extra entry (a mirror of the entry reversed), after approval.',
    query: paged(Prisma.sql`
      WITH e AS (${LEGACY_SOURCE_ENTRIES}
      ), f AS (
        SELECT ref, MAX(amt) AS amt, MIN("entryDate") AS first,
               (COUNT(*) FILTER (WHERE reference NOT LIKE 'VOID-%'))::int AS posted,
               (COUNT(*) FILTER (WHERE reference LIKE 'VOID-%'))::int AS voided
        FROM e GROUP BY ref
      )
      SELECT 'JOURNAL_REFERENCE', f.ref, f.amt * (f.posted - f.voided - 1), f.first,
             jsonb_build_object('reference', f.ref, 'posted', f.posted, 'reversed', f.voided, 'extraEntries', f.posted - f.voided - 1)
      FROM f WHERE f.posted - f.voided > 1`),
  },
  {
    kind: 'sql', id: 'RB-3', class: 'B', owner: 'High Rank',
    title: 'Old entries reversed more times than they were posted',
    action: 'Reverse each surplus reversal, after approval.',
    query: paged(Prisma.sql`
      WITH e AS (${LEGACY_SOURCE_ENTRIES}
      ), f AS (
        SELECT ref, MAX(amt) AS amt, MIN("entryDate") AS first,
               (COUNT(*) FILTER (WHERE reference NOT LIKE 'VOID-%'))::int AS posted,
               (COUNT(*) FILTER (WHERE reference LIKE 'VOID-%'))::int AS voided
        FROM e GROUP BY ref
      )
      SELECT 'JOURNAL_REFERENCE', f.ref, f.amt * (f.voided - f.posted), f.first,
             jsonb_build_object('reference', f.ref, 'posted', f.posted, 'reversed', f.voided, 'surplusReversals', f.voided - f.posted)
      FROM f WHERE f.voided > f.posted`),
  },
  {
    kind: 'sql', id: 'RB-4', class: 'B', owner: 'Finance',
    title: 'Fee revenue the old code credited to account 4000, by month',
    action: 'Reclassify each month’s amount by fee category, using the payment replay from RA-1.',
    query: paged(Prisma.sql`
      SELECT 'MONTH', to_char(m.month, 'YYYY-MM'), m.net, m.month, jsonb_build_object('entries', m.entries)
      FROM (
        SELECT date_trunc('month', je."entryDate") AS month, COUNT(DISTINCT je."id")::int AS entries,
               SUM(jl."credit") - SUM(jl."debit") AS net
        FROM "journal_entries" je
        JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
        JOIN "chart_of_accounts" a ON a."id" = jl."accountId"
        WHERE je."isPosted" = true AND (je."financialTransactionId" IS NULL OR je."entryKind" = 'BACKFILL')
          AND je."reversalOfId" IS NULL AND ${NOT_MIRRORED} AND a."code" = '4000'
          AND NOT EXISTS (SELECT 1 FROM "repair_items" i CROSS JOIN LATERAL jsonb_array_elements(i."change" -> 'actions') AS x(act)
                          WHERE i."ruleId" = 'RB-4' AND i."status" = 'APPLIED' AND je."sourceType" = 'PAYMENT'
                            AND x.act ->> 'model' = 'payment' AND x.act ->> 'id' = je."sourceId")
        GROUP BY 1 HAVING SUM(jl."credit") - SUM(jl."debit") <> 0
      ) m`),
  },
  {
    kind: 'sql', id: 'RB-5', class: 'B', owner: 'Finance',
    title: 'Locked payroll runs whose deductions the old code credited to account 2000',
    action: 'Reclassify the deductions to the PAYE, pension and loan accounts by payslip component.',
    query: paged(Prisma.sql`
      SELECT 'PAYROLL_RUN', r."id", SUM(jl."credit"), make_date(r."year", r."month", 1), jsonb_build_object('reference', k.ref)
      FROM "payroll_runs" r
      CROSS JOIN LATERAL (${RUN_REFERENCE}) k
      JOIN "journal_entries" je ON je."reference" = k.ref AND je."isPosted" = true AND je."reversalOfId" IS NULL AND ${NOT_MIRRORED}
      JOIN "journal_lines" jl ON jl."journalEntryId" = je."id" AND jl."credit" > 0
      JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '2000'
      WHERE r."status" = 'LOCKED' AND ${OLD_FORM_RUN}
        AND EXISTS (SELECT 1 FROM "payslips" s WHERE s."payrollRunId" = r."id"
                    AND s."paye" + s."pension" + s."loanDeduction" + s."fineDeduction" > 0)
        AND NOT EXISTS (SELECT 1 FROM "repair_items" i WHERE i."ruleId" = 'RB-5' AND i."sourceId" = r."id" AND i."status" = 'APPLIED')
      GROUP BY r."id", r."year", r."month", k.ref`),
  },
  {
    kind: 'sql', id: 'RB-6', class: 'B', owner: 'Finance',
    title: 'Locked payroll runs with no record that anyone was paid',
    action: 'Finance attests each batch (dates, account, evidence); each attested batch posts the disbursement and remittance entries. Unattested runs stay open liabilities.',
    query: paged(Prisma.sql`
      SELECT 'PAYROLL_RUN', r."id", r."totalNet", make_date(r."year", r."month", 1),
             jsonb_build_object('reference', k.ref, 'net', r."totalNet"::text, 'paye', t.paye::text, 'pension', t.pension::text,
                                'attested', d.done)
      FROM "payroll_runs" r
      CROSS JOIN LATERAL (${RUN_REFERENCE}) k
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(s."paye"), 0) AS paye, COALESCE(SUM(s."pension"), 0) AS pension
                          FROM "payslips" s WHERE s."payrollRunId" = r."id") t
      CROSS JOIN LATERAL (SELECT COALESCE(array_agg(i."sourceType"), '{}') AS done FROM "repair_items" i
                          WHERE i."ruleId" = 'RB-6' AND i."sourceId" = r."id" AND i."status" = 'APPLIED') d
      WHERE r."status" = 'LOCKED' AND NOT (r."totalGross" = 0 AND r."totalNet" = 0) AND ${OLD_FORM_RUN}
        AND NOT EXISTS (SELECT 1 FROM "payslips" s JOIN "payslip_payments" pp ON pp."payslipId" = s."id"
                        WHERE s."payrollRunId" = r."id")
        AND ((r."totalNet" > 0 AND NOT ('PAYROLL_NET' = ANY (d.done)))
          OR (t.paye > 0 AND NOT ('PAYROLL_PAYE' = ANY (d.done)))
          OR (t.pension > 0 AND NOT ('PAYROLL_PENSION' = ANY (d.done))))`),
  },
  {
    kind: 'sql', id: 'RB-7', class: 'B', owner: 'HR',
    title: 'Staff loans paid out with no disbursement record',
    action: 'Finance attests the disbursement; the entry debits staff loans and credits legacy cash.',
    query: paged(Prisma.sql`
      SELECT 'STAFF_LOAN', l."id", l."amount", l."disbursedAt", jsonb_build_object('status', l."status"::text)
      FROM "staff_loans" l
      WHERE l."status" IN ('DISBURSED', 'REPAYING', 'SETTLED') AND l."disbursedAt" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "staff_loan_disbursements" d WHERE d."loanId" = l."id")
        AND NOT EXISTS (SELECT 1 FROM "repair_items" i WHERE i."ruleId" = 'RB-7' AND i."sourceId" = l."id" AND i."status" = 'APPLIED')`),
  },
  {
    kind: 'sql', id: 'RB-8', class: 'B', owner: 'Finance',
    title: 'Asset advances with no register entry',
    action: 'Finance attests the advance; the entry debits advances and credits legacy cash.',
    query: paged(Prisma.sql`
      SELECT 'ASSET_ADVANCE', a."id", a."amount", a."advancedAt", jsonb_build_object('status', a."status"::text)
      FROM "asset_advances" a
      WHERE a."financialTransactionId" IS NULL AND a."amount" > 0`),
  },
  {
    kind: 'sql', id: 'RB-10', class: 'B', owner: 'Finance',
    title: 'Balance still held in legacy cash account 1000',
    action: 'Move it to the registered payment accounts one account at a time, as bank and wallet statements arrive (P9-05).',
    query: paged(Prisma.sql`
      SELECT 'ACCOUNT', a."code", SUM(jl."debit") - SUM(jl."credit"), NULL::timestamp, jsonb_build_object('lines', COUNT(*)::int)
      FROM "journal_lines" jl
      JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted" = true
      JOIN "chart_of_accounts" a ON a."id" = jl."accountId" AND a."code" = '1000'
      GROUP BY a."code" HAVING SUM(jl."debit") - SUM(jl."credit") <> 0`),
  },

  // ─── CLASS C: manual review, never corrected by rule ──────────────────────────────────────────────────────────────
  {
    kind: 'sql', id: 'RC-1', class: 'C', owner: 'Finance',
    title: 'The same bank or wallet reference used on more than one invoice',
    action: 'Finance checks each reference against the statement and corrects or reverses the wrong payment by hand.',
    query: paged(Prisma.sql`
      SELECT 'PAYMENT_REFERENCE', k.ref, k.amt, k.first,
             jsonb_build_object('invoices', k.invoices, 'payments', k.payments)
      FROM (
        SELECT x.ref, SUM(x."amount") AS amt, MIN(x."paidAt") AS first,
               COUNT(DISTINCT x."invoiceId")::int AS invoices, COUNT(*)::int AS payments
        FROM (
          SELECT upper(regexp_replace(p."reference", '[^A-Za-z0-9]', '', 'g')) AS ref, p."amount", p."paidAt", p."invoiceId"
          FROM "payments" p
          WHERE p."reference" IS NOT NULL AND p."reversedAt" IS NULL AND p."method" <> 'CASH'
        ) x
        WHERE x.ref <> ''
        GROUP BY x.ref HAVING COUNT(DISTINCT x."invoiceId") > 1
      ) k`),
  },
  {
    kind: 'sql', id: 'RC-2', class: 'C', owner: 'Finance',
    title: 'Negative balances (invoice, student credit, staff loan)',
    action: 'Find how the balance went below zero and correct it by an approved entry.',
    query: paged(Prisma.sql`
      SELECT 'INVOICE' AS "sourceType", i."id" AS "sourceId", i."balance" AS "amount", i."createdAt" AS "occurredAt",
             jsonb_build_object('invoiceNumber', i."invoiceNumber") AS "evidence"
      FROM "invoices" i WHERE i."balance" < 0 AND i."status" <> 'VOID'
      UNION ALL
      SELECT 'STUDENT_CREDIT', c."id", c."amount", c."createdAt", '{}'::jsonb FROM "student_credits" c WHERE c."amount" < 0
      UNION ALL
      SELECT 'STAFF_LOAN', l."id", l."balance", l."createdAt", '{}'::jsonb FROM "staff_loans" l WHERE l."balance" < 0`),
  },
  {
    kind: 'custom', id: 'RC-3', class: 'C', owner: 'Finance',
    sources: ['LIBRARY_FINE'],
    title: 'Library fines marked paid with no cash receipt or journal entry',
    action: 'Finance confirms the cash was received, then the entry is posted; otherwise the fine is reopened.',
  },
  {
    kind: 'sql', id: 'RC-4', class: 'C', owner: 'HR',
    title: 'Staff loans whose repaid total does not match their repayments or payslips',
    action: 'HR and Finance work out which deductions belong to the loan; nothing is rebuilt until the total ties out.',
    query: paged(Prisma.sql`
      WITH rep AS (
        SELECT "loanId", SUM("amount") AS total, COUNT(*)::int AS n
        FROM "staff_loan_repayments" WHERE "reversedAt" IS NULL GROUP BY "loanId"
      ), ded AS (
        SELECT sp."id" AS "staffId", SUM(s."loanDeduction") AS total
        FROM "payslips" s
        JOIN "payroll_runs" r ON r."id" = s."payrollRunId" AND r."status" = 'LOCKED'
        JOIN "staff_profiles" sp ON sp."uid" = s."staffUid"
        GROUP BY sp."id"
      ), loans AS (
        SELECT l.*, (SELECT COUNT(*) FROM "staff_loans" o WHERE o."staffId" = l."staffId" AND o."totalRepaid" > 0)::int AS "loansOfStaff"
        FROM "staff_loans" l
        WHERE l."status" IN ('DISBURSED', 'REPAYING', 'SETTLED')
      )
      SELECT 'STAFF_LOAN', l."id", l."totalRepaid" - COALESCE(rep.total, ded.total, 0), l."createdAt",
             jsonb_build_object('totalRepaid', l."totalRepaid"::text, 'repaymentRows', rep.n, 'repaymentsTotal', rep.total::text,
                                'payslipDeductions', ded.total::text, 'loanAmount', l."amount"::text, 'loansOfStaffWithRepayments', l."loansOfStaff")
      FROM loans l
      LEFT JOIN rep ON rep."loanId" = l."id"
      LEFT JOIN ded ON ded."staffId" = l."staffId"
      WHERE (rep."loanId" IS NOT NULL AND (l."totalRepaid" <> rep.total OR rep.total > l."amount" + l."interestAmount"))
         OR (rep."loanId" IS NULL AND l."totalRepaid" > 0 AND (COALESCE(ded.total, 0) <> l."totalRepaid" OR l."loansOfStaff" > 1))`),
  },
  {
    kind: 'sql', id: 'RC-5', class: 'C', owner: 'Finance',
    title: 'Approved expenses with no budget, where none or several budgets fit',
    action: 'Finance chooses the budget, or records that none applies.',
    query: paged(Prisma.sql`
      SELECT 'EXPENSE', c."id", c."amount", c."incurredAt",
             jsonb_build_object('candidates', c.n, 'academicYear', c."academicYear", 'term', c."term", 'category', c.category)
      FROM (${EXPENSE_BUDGET_CANDIDATES}) c WHERE c.n <> 1`),
  },
  {
    kind: 'sql', id: 'RC-6', class: 'C', owner: 'Procurement',
    title: 'More than one purchase order for one requisition',
    action: 'Procurement keeps one purchase order and cancels or explains the others.',
    query: paged(Prisma.sql`
      SELECT 'PURCHASE_REQUISITION', po."purchaseRequisitionId", SUM(po."total"), MIN(po."createdAt"),
             jsonb_build_object('purchaseOrders', COUNT(*)::int, 'numbers', jsonb_agg(po."poNumber" ORDER BY po."poNumber"))
      FROM "purchase_orders" po
      GROUP BY po."purchaseRequisitionId" HAVING COUNT(*) > 1`),
  },
  {
    kind: 'sql', id: 'RC-7', class: 'C', owner: 'Finance',
    title: 'Student credits that name a payment that does not exist',
    action: 'Finance finds where the credit came from; it is not linked until then.',
    query: paged(Prisma.sql`
      SELECT 'STUDENT_CREDIT', c."id", c."originalAmount", c."createdAt", jsonb_build_object('sourcePaymentId', c."sourcePaymentId")
      FROM "student_credits" c
      WHERE c."sourcePaymentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = c."sourcePaymentId")`),
  },
]

// ─── The entries a Class B repair would post, shown for review. Nothing here posts. ─────────────────────────────────

const cash = () => defaultCodeFor('ASSET.LEGACY_CASH')
const revenue = () => defaultCodeFor('REVENUE.FEE.TUITION')

/** The entry RB-1 would post for a missing record, in the old cash-basis form; null where the account is decided at apply time. */
export function proposedBackfill(source: MissingSource, row: Pick<MissingRow, 'amount' | 'happenedAt'>): ProposedRepairEntry | null {
  const entryDate = row.happenedAt ? row.happenedAt.toISOString().slice(0, 10) : null
  if (source === 'PAYMENT') {
    return { entryKind: 'BACKFILL', entryDate, lines: [
      { accountCode: cash(), debit: row.amount, description: 'Cash received' },
      { accountCode: revenue(), credit: row.amount, description: 'Tuition fee revenue' },
    ] }
  }
  if (source === 'EXPENSE_PAYMENT') {
    return { entryKind: 'BACKFILL', entryDate, lines: [
      { accountCode: '2000', debit: row.amount, description: 'Payable settled' },
      { accountCode: cash(), credit: row.amount, description: 'Cash paid' },
    ] }
  }
  return null
}
