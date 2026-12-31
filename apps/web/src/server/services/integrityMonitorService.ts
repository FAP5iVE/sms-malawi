/**
 * apps/web/src/server/services/integrityMonitorService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P1-13 (Part 4 §13.1; spec Part 3 §18).
 *
 * The nightly integrity checker, version 1. Each rule is ONE read-only query that returns the records breaking an
 * invariant today. What it finds goes into the queue of posting exceptions:
 *
 *   INV-01  every posted journal entry balances exactly (and has lines);
 *   INV-02  invoice balance = total − paid, and the lines add up to the total, the paid amount and the balance;
 *   INV-06  every posted money event has exactly one posted entry, every entry since the register began has its
 *           register row, and nothing is posted twice, left as a draft, or posted for a record that did not happen;
 *   INV-07  an entry is reversed at most once, and a reversal is the exact opposite of the entry it reverses;
 *   INV-08  each account's stored balance equals the sum of its posted lines.
 *
 * Money records with NO entry at all are listed by the posting-recovery job (P1-07), not here.
 * INV-05 (budget spent = its allocations) was added by P4-01 and INV-21 (expense payments) by P4-03.
 * INV-03 and INV-09 onwards were added by later phases; INV-04, 13, 22, 23 and 25 by P9-06. INV-15, 16, 17, 18 and 30 are
 * held by database constraints and the write path rather than by a nightly query (DECISIONS-FINAL.md).
 * [P5] INV-10 (payroll run totals), INV-20 (salary payments), INV-26 (remittance rows) and INV-11 (staff loan balances) are
 *   the last five rules in the list.
 *
 * The checker REPORTS. It changes no financial record and decides no correct figure: repairs are plan P9.
 * One unresolved item per problem (the fingerprint); an item a person ACCEPTED is not listed again; an item whose
 * problem is gone is closed, but only when that rule was read completely.
 */
import 'server-only'
import { Prisma, type PostingExceptionKind, type PostingExceptionSeverity } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { runJobOnce } from '@/server/lib/financialUnitOfWork'
import { canonicalJson } from '@/server/services/auditService'
import { SCAN_LIMIT, closeBySystem } from '@/server/services/postingRecoveryService'

export const INTEGRITY_JOB = 'integrity-monitor'
/** The actor recorded when the scheduled check, not a person, closes an item. */
export const INTEGRITY_ACTOR = 'system:integrity-monitor'

export interface IntegrityRule {
  /** Part of the fingerprint: renaming a rule lists its open problems a second time. */
  id: string
  kind: PostingExceptionKind
  severity: PostingExceptionSeverity
  sourceType: string
  /** What is wrong, for the person who reads the item. */
  description: string
  /** Read-only. Returns `sourceId` and `detail` (JSON; amounts as text), at most SCAN_LIMIT + 1 rows. */
  query?: (now: Date) => Prisma.Sql
  /** [P8-04] For a check that is not one query (a report, the audit chain). Same result, at most SCAN_LIMIT + 1 rows. */
  run?: (now: Date) => Promise<IntegrityFinding[]>
}

export interface IntegrityFinding {
  sourceId: string
  detail: Prisma.JsonObject
}

export const integrityFingerprint = (ruleId: string, sourceId: string) => `INV:${ruleId}:${sourceId}`

/** A draft older than this was left behind: create and post happen in one transaction. */
const DRAFT_GRACE_MS = 60 * 60 * 1000
const ROWS = SCAN_LIMIT + 1

// Entries and their reversals per reference. Reversals carry `VOID-<reference>`, including those written before a
// reversal was linked to its original, so this is the only count that covers old records (as in P0-02).
const netByReference = () => Prisma.sql`
  SELECT x."ref", COUNT(*) FILTER (WHERE NOT x."isReversal") AS "originals",
         COUNT(*) FILTER (WHERE x."isReversal") AS "reversals"
  FROM (
    SELECT CASE WHEN "reference" LIKE 'VOID-%' THEN substr("reference", 6) ELSE "reference" END AS "ref",
           "reference" LIKE 'VOID-%' AS "isReversal"
    FROM "journal_entries" WHERE "isPosted" = true
  ) x
  GROUP BY x."ref"`

/** One rule's findings, whichever way it is written. */
export async function executeRule(rule: IntegrityRule, now: Date): Promise<IntegrityFinding[]> {
  if (rule.run) return rule.run(now)
  if (!rule.query) return []
  return prisma.$queryRaw<IntegrityFinding[]>(rule.query(now))
}

export const INTEGRITY_RULES: readonly IntegrityRule[] = [
  {
    id: 'INV-01.unbalanced', kind: 'UNBALANCED_ENTRY', severity: 'CRITICAL', sourceType: 'JOURNAL_ENTRY',
    description: 'Posted journal entry that does not balance, or has no lines',
    query: () => Prisma.sql`
      SELECT je."id" AS "sourceId",
             jsonb_build_object('reference', je."reference", 'entryNumber', je."entryNumber", 'lines', COUNT(jl."id"),
               'debit', COALESCE(SUM(jl."debit"), 0)::text, 'credit', COALESCE(SUM(jl."credit"), 0)::text) AS "detail"
      FROM "journal_entries" je LEFT JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
      WHERE je."isPosted" = true
      GROUP BY je."id"
      HAVING COUNT(jl."id") = 0 OR SUM(jl."debit") <> SUM(jl."credit")
      ORDER BY je."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-02.invoice', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'INVOICE',
    description: 'Invoice figures do not agree with each other',
    query: () => Prisma.sql`
      WITH line AS (
        SELECT "invoiceId", SUM("amount") AS "amount", SUM("paidAmount") AS "paid", SUM("balance") AS "balance"
        FROM "invoice_line_items" GROUP BY "invoiceId"
      ), checked AS (
        SELECT i."id", i."invoiceNumber", i."totalAmount", i."paidAmount", i."balance",
               COALESCE(l."amount", 0) AS "lineAmount", COALESCE(l."paid", 0) AS "linePaid",
               COALESCE(l."balance", 0) AS "lineBalance",
               array_remove(ARRAY[
                 CASE WHEN i."balance" <> i."totalAmount" - i."paidAmount" THEN 'BALANCE_IS_NOT_TOTAL_MINUS_PAID' END,
                 CASE WHEN COALESCE(l."amount", 0) <> i."totalAmount" THEN 'LINES_DO_NOT_ADD_UP_TO_TOTAL' END,
                 CASE WHEN COALESCE(l."paid", 0) <> i."paidAmount" THEN 'LINES_DO_NOT_ADD_UP_TO_PAID' END,
                 CASE WHEN COALESCE(l."balance", 0) <> i."balance" THEN 'LINES_DO_NOT_ADD_UP_TO_BALANCE' END
               ]::text[], NULL) AS "problems"
        FROM "invoices" i LEFT JOIN line l ON l."invoiceId" = i."id"
      )
      SELECT "id" AS "sourceId",
             jsonb_build_object('invoiceNumber', "invoiceNumber", 'problems', "problems",
               'total', "totalAmount"::text, 'paid', "paidAmount"::text, 'balance', "balance"::text,
               'linesTotal', "lineAmount"::text, 'linesPaid', "linePaid"::text,
               'linesBalance', "lineBalance"::text) AS "detail"
      FROM checked WHERE cardinality("problems") > 0
      ORDER BY "id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-06.register', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'FINANCIAL_TRANSACTION',
    description: 'Recorded money event whose journal entry is missing or does not match it',
    query: () => Prisma.sql`
      SELECT t."id" AS "sourceId",
             jsonb_build_object('transactionNumber', t."transactionNumber", 'amount', t."amount"::text,
               'registerStatus', t."status"::text, 'journalEntryId', t."journalEntryId",
               'entryStatus', je."status"::text) AS "detail"
      FROM "financial_transactions" t LEFT JOIN "journal_entries" je ON je."id" = t."journalEntryId"
      WHERE t."status" IN ('POSTED', 'REVERSED')
        AND (je."id" IS NULL OR je."status"::text <> t."status"::text
             OR je."financialTransactionId" IS DISTINCT FROM t."id")
      ORDER BY t."id" LIMIT ${ROWS}`,
  },
  {
    // Entries older than the register are history (P9); every later one must have its row. The register came in
    // two steps: student payments first (P1-06, references PAY- and 8 characters; payroll's PAY-2026-11 is not one), every other kind of money event later
    // (P1-08). So a payment entry is held to the first register row, and any other entry to the first register row
    // of another kind: expense, fine and payroll entries posted between the two deployments are history too.
    id: 'INV-06.entry', kind: 'ORPHAN_SOURCE', severity: 'ERROR', sourceType: 'JOURNAL_ENTRY',
    description: 'Posted journal entry with no matching record of the money event',
    query: () => Prisma.sql`
      SELECT je."id" AS "sourceId",
             jsonb_build_object('reference', je."reference", 'entryNumber', je."entryNumber",
               'registerId', je."financialTransactionId") AS "detail"
      FROM "journal_entries" je
      LEFT JOIN "financial_transactions" t ON t."id" = je."financialTransactionId"
      WHERE je."isPosted" = true
        AND ((je."financialTransactionId" IS NOT NULL AND t."journalEntryId" IS DISTINCT FROM je."id")
          OR (je."financialTransactionId" IS NULL
              AND je."createdAt" > (
                SELECT MIN("recordedAt") FROM "financial_transactions"
                WHERE ("sourceType" = 'PAYMENT') = (je."reference" ~ '^PAY-[^-]{8}$'))))
      ORDER BY je."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-06.draft', kind: 'INVARIANT_VIOLATION', severity: 'WARNING', sourceType: 'JOURNAL_ENTRY',
    description: 'Journal entry that was started and never posted',
    query: (now) => Prisma.sql`
      SELECT je."id" AS "sourceId",
             jsonb_build_object('reference', je."reference", 'entryNumber', je."entryNumber",
               'createdOn', to_char(je."createdAt", 'YYYY-MM-DD'),
               'amount', COALESCE(SUM(jl."debit"), 0)::text) AS "detail"
      FROM "journal_entries" je LEFT JOIN "journal_lines" jl ON jl."journalEntryId" = je."id"
      WHERE je."isPosted" = false AND je."createdAt" < ${new Date(now.getTime() - DRAFT_GRACE_MS)}
      GROUP BY je."id"
      ORDER BY je."id" LIMIT ${ROWS}`,
  },
  {
    // One expense, expense payment, library fine or payroll month has one entry once reversals are taken off.
    id: 'INV-06.posted-twice', kind: 'DUPLICATE_SOURCE', severity: 'ERROR', sourceType: 'JOURNAL_REFERENCE',
    description: 'The same record is posted to the ledger more than once',
    query: () => Prisma.sql`
      WITH net AS (${netByReference()})
      SELECT "ref" AS "sourceId", jsonb_build_object('posted', "originals", 'reversed', "reversals") AS "detail"
      FROM net
      WHERE "ref" ~ '^(EXP-[0-9A-Z]{8}|EXP-PAY-[0-9A-Z]{8}|LIB-[0-9A-Z]{8}|PAY-[0-9]{4}-[0-9]{2})$'
        AND "originals" - "reversals" > 1
      ORDER BY "ref" LIMIT ${ROWS}`,
  },
  {
    // Every payment on one invoice shares one reference, so entries are counted against payments.
    id: 'INV-06.payment-posted-twice', kind: 'DUPLICATE_SOURCE', severity: 'ERROR', sourceType: 'JOURNAL_REFERENCE',
    description: 'More ledger entries for an invoice than it has payments',
    query: () => Prisma.sql`
      WITH net AS (${netByReference()}), pay AS (
        SELECT 'PAY-' || upper(right("invoiceId", 8)) AS "ref", COUNT(*) AS "n" FROM "payments" GROUP BY 1
      )
      SELECT net."ref" AS "sourceId",
             jsonb_build_object('posted', net."originals", 'reversed', net."reversals",
               'payments', COALESCE(pay."n", 0)) AS "detail"
      FROM net LEFT JOIN pay ON pay."ref" = net."ref"
      WHERE net."ref" ~ '^PAY-[0-9A-Z]{8}$' AND net."originals" - net."reversals" > COALESCE(pay."n", 0)
      ORDER BY net."ref" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-06.payroll-not-locked', kind: 'ORPHAN_SOURCE', severity: 'ERROR', sourceType: 'PAYROLL_RUN',
    description: 'Payroll is in the ledger although the run is not locked',
    query: () => Prisma.sql`
      WITH net AS (${netByReference()})
      SELECT r."id" AS "sourceId",
             jsonb_build_object('reference', net."ref", 'runStatus', r."status"::text,
               'gross', r."totalGross"::text) AS "detail"
      FROM "payroll_runs" r
      JOIN net ON net."ref" = 'PAY-' || r."year"::text || '-' || lpad(r."month"::text, 2, '0')
      WHERE r."status" NOT IN ('LOCKED', 'VOIDED', 'FAILED') AND net."originals" - net."reversals" >= 1
      ORDER BY r."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-06.fine-not-paid', kind: 'ORPHAN_SOURCE', severity: 'ERROR', sourceType: 'LIBRARY_FINE',
    description: 'Money for a library fine is in the ledger although the fine is not marked paid',
    query: () => Prisma.sql`
      WITH net AS (${netByReference()})
      SELECT f."id" AS "sourceId",
             jsonb_build_object('reference', net."ref", 'fineStatus', f."status"::text,
               'amount', f."amount"::text) AS "detail"
      FROM "library_fines" f
      JOIN net ON net."ref" = 'LIB-' || upper(right(f."id", 8))
      WHERE f."status" <> 'PAID' AND net."originals" - net."reversals" >= 1
      ORDER BY f."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-07.reversed-too-often', kind: 'DUPLICATE_SOURCE', severity: 'ERROR', sourceType: 'JOURNAL_REFERENCE',
    description: 'Reversed more often than it was posted',
    query: () => Prisma.sql`
      WITH net AS (${netByReference()})
      SELECT "ref" AS "sourceId", jsonb_build_object('posted', "originals", 'reversed', "reversals") AS "detail"
      FROM net
      WHERE "reversals" > "originals" AND "ref" NOT LIKE 'VOID-%'
      ORDER BY "ref" LIMIT ${ROWS}`,
  },
  {
    // "At most once" is a unique index on reversalOfId; this checks the state and the figures. `sourceId` is the
    // ORIGINAL entry. Lines are compared as sets, with every dimension, original debit against reversal credit.
    id: 'INV-07.reversal', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'JOURNAL_ENTRY',
    description: 'A reversal that does not exactly undo its journal entry',
    query: () => Prisma.sql`
      WITH pair AS (
        SELECT "id" AS "reversalId", "reversalOfId" AS "originalId" FROM "journal_entries"
        WHERE "reversalOfId" IS NOT NULL AND "isPosted" = true
      ), side AS (
        SELECT p."originalId", l."accountId", l."financialAccountId", l."partyType", l."partyId", l."budgetId",
               l."departmentId", l."debit" AS "debit", l."credit" AS "credit", 1 AS "n"
        FROM pair p JOIN "journal_lines" l ON l."journalEntryId" = p."originalId"
        UNION ALL
        SELECT p."originalId", l."accountId", l."financialAccountId", l."partyType", l."partyId", l."budgetId",
               l."departmentId", l."credit", l."debit", -1
        FROM pair p JOIN "journal_lines" l ON l."journalEntryId" = p."reversalId"
      ), differs AS (
        SELECT DISTINCT "originalId" FROM side
        GROUP BY "originalId", "accountId", "financialAccountId", "partyType", "partyId", "budgetId",
                 "departmentId", "debit", "credit"
        HAVING SUM("n") <> 0
      ), checked AS (
        SELECT o."id", o."reference", o."entryNumber", o."status"::text AS "status", p."reversalId",
               array_remove(ARRAY[
                 CASE WHEN o."status" = 'REVERSED' AND p."reversalId" IS NULL THEN 'MARKED_REVERSED_WITHOUT_A_REVERSAL' END,
                 CASE WHEN o."status" <> 'REVERSED' AND p."reversalId" IS NOT NULL THEN 'HAS_A_REVERSAL_BUT_IS_NOT_MARKED' END,
                 CASE WHEN d."originalId" IS NOT NULL THEN 'REVERSAL_IS_NOT_THE_EXACT_OPPOSITE' END
               ]::text[], NULL) AS "problems"
        FROM "journal_entries" o
        LEFT JOIN pair p ON p."originalId" = o."id"
        LEFT JOIN differs d ON d."originalId" = o."id"
        WHERE o."status" = 'REVERSED' OR p."reversalId" IS NOT NULL
      )
      SELECT "id" AS "sourceId",
             jsonb_build_object('reference', "reference", 'entryNumber', "entryNumber", 'status', "status",
               'reversalId', "reversalId", 'problems', "problems") AS "detail"
      FROM checked WHERE cardinality("problems") > 0
      ORDER BY "id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-08.balance', kind: 'LEDGER_CACHE_MISMATCH', severity: 'ERROR', sourceType: 'CHART_OF_ACCOUNT',
    description: 'Account balance does not equal the sum of its posted journal lines',
    query: () => Prisma.sql`
      WITH line AS (
        SELECT jl."accountId", SUM(jl."debit" - jl."credit") AS "net"
        FROM "journal_lines" jl
        JOIN "journal_entries" je ON je."id" = jl."journalEntryId" AND je."isPosted" = true
        GROUP BY jl."accountId"
      ), checked AS (
        SELECT a."id", a."code", a."balance",
               CASE WHEN a."type" IN ('ASSET', 'EXPENSE') THEN COALESCE(l."net", 0)
                    ELSE -COALESCE(l."net", 0) END AS "fromLines"
        FROM "chart_of_accounts" a LEFT JOIN line l ON l."accountId" = a."id"
      )
      SELECT "id" AS "sourceId",
             jsonb_build_object('accountCode', "code", 'stored', "balance"::text, 'fromLines', "fromLines"::text,
               'difference', ("balance" - "fromLines")::text) AS "detail"
      FROM checked WHERE "balance" <> "fromLines"
      ORDER BY "id" LIMIT ${ROWS}`,
  },
  // [P4-01] INV-05: a budget line's `spent` is a cache of its expense allocations. Lines whose history was charged before
  // allocations existed (and could not be backfilled with certainty) show here until the P9 repair; a WARNING, not an error.
  {
    id: 'INV-05.budget-spent', kind: 'LEDGER_CACHE_MISMATCH', severity: 'WARNING', sourceType: 'BUDGET',
    description: 'Budget spent does not equal the sum of the expense allocations charged to the line',
    query: () => Prisma.sql`
      WITH alloc AS (
        SELECT al."budgetId", SUM(al."amount") AS "total" FROM "expense_budget_allocations" al
          JOIN "expenses" x ON x."id" = al."expenseId" WHERE x."status"::text <> 'REVERSED' GROUP BY al."budgetId"
      )
      SELECT b."id" AS "sourceId",
             jsonb_build_object('department', b."department", 'category', b."category", 'academicYear', b."academicYear",
               'spent', b."spent"::text, 'allocations', COALESCE(a."total", 0)::text,
               'difference', (b."spent" - COALESCE(a."total", 0))::text) AS "detail"
      FROM "budgets" b LEFT JOIN alloc a ON a."budgetId" = b."id"
      WHERE b."spent" <> COALESCE(a."total", 0)
      ORDER BY b."id" LIMIT ${ROWS}`,
  },
  // [P4-03] INV-21: what the vouchers pay never exceeds the expense, the totals on the expense are the sums of its vouchers
  // (recorded ones are paid, those waiting for approval are held) and PAID means the whole amount. An expense paid in version 1 has
  // no vouchers and is not looked at.
  {
    id: 'INV-21.expense-payments', kind: 'SUBLEDGER_MISMATCH', severity: 'ERROR', sourceType: 'EXPENSE',
    description: 'Expense payment totals do not match the vouchers that pay it',
    query: () => Prisma.sql`
      WITH vouchers AS (
        SELECT al."expenseId",
               SUM(al."amount") AS "live",
               COALESCE(SUM(al."amount") FILTER (WHERE p."status" = 'RECORDED'), 0) AS "recorded"
          FROM "expense_payment_allocations" al
          JOIN "expense_payments" p ON p."id" = al."expensePaymentId"
         WHERE p."status" IN ('PENDING_APPROVAL', 'RECORDED')
         GROUP BY al."expenseId"
      )
      SELECT e."id" AS "sourceId",
             jsonb_build_object('amount', e."amount"::text, 'vouchers', v."live"::text, 'recorded', v."recorded"::text,
               'paidTotal', e."paidTotal"::text, 'heldTotal', e."heldTotal"::text, 'paymentStatus', e."paymentStatus") AS "detail"
        FROM "expenses" e JOIN vouchers v ON v."expenseId" = e."id"
       WHERE v."live" > e."amount"
          OR v."recorded" <> e."paidTotal"
          OR v."live" - v."recorded" <> e."heldTotal"
          OR ((e."paymentStatus" = 'PAID') <> (v."recorded" = e."amount"))
       ORDER BY e."id" LIMIT ${ROWS}`,
  },
  // ── [P5] Payroll, salary payments, statutory remittances and staff loans ─────────────────────────────────────────
  {
    // INV-10: a run made by the P5 calculation says what its payslips say, component by component.
    id: 'INV-10.run-totals', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'PAYROLL_RUN',
    description: 'A payroll run\'s totals are not the sums of its payslips',
    query: () => Prisma.sql`
      WITH sums AS (
        SELECT p."payrollRunId" AS "runId", SUM(p."grossSalary") AS "gross", SUM(p."netSalary") AS "net", SUM(p."paye") AS "paye",
               SUM(p."pension") AS "pension", SUM(p."employerPension") AS "employerPension",
               SUM(p."loanDeduction") AS "loan", SUM(p."leaveDeduction") AS "leave"
        FROM "payslips" p GROUP BY p."payrollRunId" HAVING bool_and(p."calcVersion" >= 2)
      )
      SELECT r."id" AS "sourceId",
             jsonb_build_object('status', r."status"::text,
               'totalGross', r."totalGross"::text, 'payslipGross', s."gross"::text,
               'totalNet', r."totalNet"::text, 'payslipNet', s."net"::text,
               'totalPaye', r."totalPaye"::text, 'payslipPaye', s."paye"::text,
               'totalPensionEmployee', r."totalPensionEmployee"::text, 'payslipPension', s."pension"::text,
               'totalPensionEmployer', r."totalPensionEmployer"::text, 'payslipEmployerPension', s."employerPension"::text,
               'totalLoanDeduction', r."totalLoanDeduction"::text, 'payslipLoan', s."loan"::text) AS "detail"
      FROM "payroll_runs" r JOIN sums s ON s."runId" = r."id"
      WHERE r."status" NOT IN ('VOIDED', 'FAILED')
        AND (r."totalGross" <> s."gross" OR r."totalNet" <> s."net" OR r."totalPaye" <> s."paye"
             OR r."totalPensionEmployee" <> s."pension" OR r."totalPensionEmployer" <> s."employerPension"
             OR r."totalLoanDeduction" <> s."loan" OR r."totalLeaveDeduction" <> s."leave")
      ORDER BY r."id" LIMIT ${ROWS}`,
  },
  {
    // INV-20: salaries are paid at most once. Paid or waiting payments never exceed the net pay, and only a locked run is paid.
    id: 'INV-20.salaries', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'PAYROLL_RUN',
    description: 'Salary payments of a payroll run are more than its net pay, or the run is not locked',
    query: () => Prisma.sql`
      WITH per AS (
        SELECT p."payrollRunId" AS "runId", p."netSalary" AS "net",
               COALESCE((SELECT SUM(pp."amount") FROM "payslip_payments" pp
                         WHERE pp."payslipId" = p."id" AND pp."status" IN ('PENDING', 'PAID')), 0) AS "live"
        FROM "payslips" p
      ), tot AS (
        SELECT "runId", SUM("net") AS "net", SUM("live") AS "live" FROM per GROUP BY "runId"
      )
      SELECT r."id" AS "sourceId",
             jsonb_build_object('status', r."status"::text, 'netPay', t."net"::text, 'paidOrWaiting', t."live"::text) AS "detail"
      FROM "payroll_runs" r JOIN tot t ON t."runId" = r."id"
      WHERE t."live" > t."net" OR (r."status" <> 'LOCKED' AND t."live" > 0)
      ORDER BY r."id" LIMIT ${ROWS}`,
  },
  {
    // INV-26 (rows): a due row's paid amount is the sum of its payments.
    id: 'INV-26.remittance-paid', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'STATUTORY_REMITTANCE',
    description: 'A statutory remittance\'s paid amount is not the sum of its payments',
    query: () => Prisma.sql`
      SELECT r."id" AS "sourceId",
             jsonb_build_object('remittanceNumber', r."remittanceNumber", 'amountPaid', r."amountPaid"::text,
               'payments', COALESCE(x."paid", 0)::text, 'status', r."status"::text) AS "detail"
      FROM "statutory_remittances" r
      LEFT JOIN (SELECT "remittanceId", SUM("amount") AS "paid" FROM "statutory_remittance_payments" GROUP BY 1) x
        ON x."remittanceId" = r."id"
      WHERE r."amountPaid" <> COALESCE(x."paid", 0)
      ORDER BY r."id" LIMIT ${ROWS}`,
  },
  {
    // INV-26 (runs): a locked run has one due row per body for exactly what it withheld and what the employer owes.
    id: 'INV-26.remittance-due', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'PAYROLL_RUN',
    description: 'A locked payroll run\'s statutory amounts due do not match what its payslips withheld',
    query: () => Prisma.sql`
      WITH ok AS (
        SELECT r."id" FROM "payroll_runs" r JOIN "payslips" p ON p."payrollRunId" = r."id"
        WHERE r."status" = 'LOCKED' GROUP BY r."id" HAVING bool_and(p."calcVersion" >= 2)
      ), expected AS (
        SELECT p."payrollRunId" AS "runId", 'PAYE' AS "kind", SUM(p."paye") AS "amount" FROM "payslips" p JOIN ok ON ok."id" = p."payrollRunId" GROUP BY 1
        UNION ALL SELECT p."payrollRunId", 'PENSION_EMPLOYEE', SUM(p."pension") FROM "payslips" p JOIN ok ON ok."id" = p."payrollRunId" GROUP BY 1
        UNION ALL SELECT p."payrollRunId", 'PENSION_EMPLOYER', SUM(p."employerPension") FROM "payslips" p JOIN ok ON ok."id" = p."payrollRunId" GROUP BY 1
        UNION ALL SELECT p."payrollRunId", 'OTHER', SUM(p."employerOther") FROM "payslips" p JOIN ok ON ok."id" = p."payrollRunId" GROUP BY 1
      ), actual AS (
        SELECT "payrollRunId" AS "runId", "kind"::text AS "kind", SUM("amountDue") AS "amount"
        FROM "statutory_remittances" WHERE "status" <> 'CANCELLED' GROUP BY 1, 2
      )
      SELECT e."runId" || ':' || e."kind" AS "sourceId",
             jsonb_build_object('runId', e."runId", 'kind', e."kind", 'expected', e."amount"::text,
               'due', COALESCE(a."amount", 0)::text) AS "detail"
      FROM expected e LEFT JOIN actual a ON a."runId" = e."runId" AND a."kind" = e."kind"
      WHERE e."amount" <> COALESCE(a."amount", 0)
      ORDER BY 1 LIMIT ${ROWS}`,
  },
  {
    // INV-11: a staff loan's balance is what it owes less what live repayments cleared. Only loans that the P5 code
    // has touched (a disbursement record, or a repayment other than the carried-over one) are read.
    id: 'INV-11.loan-balance', kind: 'LEDGER_CACHE_MISMATCH', severity: 'ERROR', sourceType: 'STAFF_LOAN',
    description: 'A staff loan\'s balance is not what its repayments say it should be',
    query: () => Prisma.sql`
      WITH rep AS (
        SELECT "loanId", SUM("principalPortion") AS "principal", SUM("interestPortion") AS "interest"
        FROM "staff_loan_repayments" WHERE "reversedAt" IS NULL GROUP BY 1
      ), checked AS (
        SELECT l."id", l."balance",
               GREATEST(l."amount" - COALESCE(r."principal", 0), 0) + GREATEST(l."interestAmount" - COALESCE(r."interest", 0), 0) AS "expected"
        FROM "staff_loans" l LEFT JOIN rep r ON r."loanId" = l."id"
        WHERE l."status" IN ('DISBURSED', 'REPAYING', 'SETTLED')
          AND (EXISTS (SELECT 1 FROM "staff_loan_disbursements" d WHERE d."loanId" = l."id")
               OR EXISTS (SELECT 1 FROM "staff_loan_repayments" x WHERE x."loanId" = l."id" AND x."source" <> 'SETTLEMENT'))
      )
      SELECT "id" AS "sourceId",
             jsonb_build_object('balance', "balance"::text, 'expected', "expected"::text,
               'difference', ("balance" - "expected")::text) AS "detail"
      FROM checked WHERE "balance" <> "expected"
      ORDER BY "id" LIMIT ${ROWS}`,
  },
  {
    // I-442 (left open by P6): a library fine's `amountPaid` is the sum of its payments that are not reversed. A part-paid fine
    // is always read; a fully paid one only when it has payment records (a fine paid before P6 has none and is left alone).
    id: 'INV-12.fine-paid', kind: 'LEDGER_CACHE_MISMATCH', severity: 'ERROR', sourceType: 'LIBRARY_FINE',
    description: 'A library fine\'s amount paid is not what its recorded payments add up to',
    query: () => Prisma.sql`
      WITH pay AS (
        SELECT "fineId", SUM("amount") FILTER (WHERE "status" = 'RECORDED') AS "recorded", COUNT(*) AS "rows"
        FROM "library_fine_payments" GROUP BY 1
      )
      SELECT f."id" AS "sourceId",
             jsonb_build_object('status', f."status"::text, 'amountPaid', f."amountPaid"::text,
               'recorded', COALESCE(p."recorded", 0)::text,
               'difference', (f."amountPaid" - COALESCE(p."recorded", 0))::text) AS "detail"
      FROM "library_fines" f LEFT JOIN pay p ON p."fineId" = f."id"
      WHERE (f."status" = 'PARTIALLY_PAID' OR (f."status" = 'PAID' AND COALESCE(p."rows", 0) > 0))
        AND f."amountPaid" <> COALESCE(p."recorded", 0)
      ORDER BY f."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-03.payment', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'PAYMENT',
    description: 'A payment is not what its allocations and the credit it left add up to',
    query: () => Prisma.sql`
      WITH alloc AS (
        SELECT "paymentId", SUM("appliedAmount") AS "applied"
        FROM "payment_allocations" WHERE "appliedAmount" IS NOT NULL GROUP BY 1
      )
      SELECT p."id" AS "sourceId",
             jsonb_build_object('amount', p."amount"::text, 'applied', a."applied"::text, 'credit', p."creditAmount"::text,
               'difference', (p."amount" - a."applied" - p."creditAmount")::text) AS "detail"
      FROM "payments" p JOIN alloc a ON a."paymentId" = p."id"
      WHERE p."status" = 'RECORDED' AND p."amount" <> a."applied" + p."creditAmount"
      ORDER BY p."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-14.closed_period', kind: 'INVARIANT_VIOLATION', severity: 'CRITICAL', sourceType: 'JOURNAL_ENTRY',
    description: 'A journal entry was posted into a month after it was closed',
    query: () => Prisma.sql`
      SELECT je."id" AS "sourceId",
             jsonb_build_object('reference', je."reference", 'entryNumber', je."entryNumber",
               'periodStart', fp."startDate"::text, 'closedAt', fp."closedAt"::text, 'postedAt', je."postedAt"::text) AS "detail"
      FROM "journal_entries" je JOIN "financial_periods" fp ON fp."id" = je."periodId"
      WHERE fp."status" = 'CLOSED' AND fp."closedAt" IS NOT NULL AND je."postedAt" > fp."closedAt"
        AND je."status" IN ('POSTED', 'REVERSED')
      ORDER BY je."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-19.transfer', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'ACCOUNT_TRANSFER',
    description: 'A transfer between accounts: amount sent is not amount received plus the fee',
    query: () => Prisma.sql`
      SELECT t."id" AS "sourceId",
             jsonb_build_object('status', t."status"::text, 'sent', t."amountSent"::text, 'received', t."amountReceived"::text,
               'fee', t."feeAmount"::text) AS "detail"
      FROM "account_transfers" t
      WHERE t."status" = 'COMPLETED' AND t."amountReceived" IS NOT NULL AND t."feeAmount" IS NOT NULL
        AND t."amountSent" <> t."amountReceived" + t."feeAmount"
      ORDER BY t."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-24.deferred_release', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'INVOICE_LINE',
    description: 'A fee line has recognised more income than it is worth, or a negative amount',
    query: () => Prisma.sql`
      SELECT l."id" AS "sourceId",
             jsonb_build_object('invoiceId', l."invoiceId", 'amount', l."amount"::text,
               'sponsorFundedShare', l."sponsorFundedShare"::text, 'recognised', l."recognisedAmount"::text) AS "detail"
      FROM "invoice_line_items" l
      WHERE l."grossAmount" IS NOT NULL
        AND (l."recognisedAmount" < 0 OR l."recognisedAmount" > l."amount" + l."sponsorFundedShare")
      ORDER BY l."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-09.control_accounts', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'ACCOUNT',
    description: 'A control account in the ledger does not equal its sub-ledger (checked once the accrual cutover is applied)',
    run: async (now) => {
      const { controlAccountReport } = await import('@/server/services/controlAccountService')
      const report = await controlAccountReport(now)
      // Before the cutover the ledger does not yet carry these balances: a difference is expected there, not a fault.
      if (!report.cutoverApplied) return []
      return report.ties
        .filter((tie) => tie.status === 'DIFFERS')
        .map((tie) => ({ sourceId: tie.accountCode, detail: { account: tie.accountName, subLedger: tie.subLedger, ledger: tie.ledger, subLedgerTotal: tie.subLedgerTotal, difference: tie.difference } }))
    },
  },
  {
    id: 'INV-27.trial_balance', kind: 'UNBALANCED_ENTRY', severity: 'CRITICAL', sourceType: 'LEDGER',
    description: 'The trial balance does not balance: debits and credits differ',
    run: async (now) => {
      const { trialBalance } = await import('@/server/services/ledgerStatementService')
      const tb = await trialBalance({ asAt: new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10) })
      return tb.balanced ? [] : [{ sourceId: 'trial-balance', detail: { difference: tb.difference } }]
    },
  },
  {
    id: 'INV-28.balance_sheet', kind: 'INVARIANT_VIOLATION', severity: 'CRITICAL', sourceType: 'LEDGER',
    description: 'Assets do not equal liabilities plus equity plus the result of the year',
    run: async (now) => {
      const { balanceSheet } = await import('@/server/services/ledgerStatementService')
      const bs = await balanceSheet({ asAt: new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10) })
      return bs.balanced ? [] : [{ sourceId: 'balance-sheet', detail: { difference: bs.difference } }]
    },
  },
  {
    id: 'INV-29.audit_chain', kind: 'INVARIANT_VIOLATION', severity: 'CRITICAL', sourceType: 'AUDIT_LOG',
    description: 'The financial audit trail has been tampered with: a row is missing, out of order or changed',
    run: async () => {
      const { verifyFinancialAuditChain } = await import('@/server/services/auditService')
      const verdict = await verifyFinancialAuditChain()
      return verdict.ok ? [] : [{ sourceId: `seq-${verdict.brokenAt}`, detail: { brokenAt: verdict.brokenAt, reason: verdict.reason, checked: verdict.checked } }]
    },
  },
  {
    id: 'INV-04.credit', kind: 'SUBLEDGER_MISMATCH', severity: 'ERROR', sourceType: 'STUDENT_CREDIT',
    description: 'A student credit shows more money left than what was received, less what was applied and refunded.',
    query: () => Prisma.sql`
      SELECT c."id" AS "sourceId",
             jsonb_build_object('original', c."originalAmount"::text, 'applied', a."applied"::text,
               'refunded', c."refundedAmount"::text, 'remaining', c."amount"::text) AS "detail"
      FROM "student_credits" c
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(x."amount"), 0) AS "applied" FROM "credit_applications" x
        WHERE x."creditId" = c."id" AND x."reversedAt" IS NULL) a
      WHERE c."status" <> 'REVERSED' AND c."amount" > c."originalAmount" - a."applied" - c."refundedAmount"
      ORDER BY c."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-04.unrecorded', kind: 'SUBLEDGER_MISMATCH', severity: 'WARNING', sourceType: 'STUDENT_CREDIT',
    description: 'Part of a student credit was used without a record of where it went.',
    query: () => Prisma.sql`
      SELECT c."id" AS "sourceId",
             jsonb_build_object('original', c."originalAmount"::text, 'applied', a."applied"::text,
               'refunded', c."refundedAmount"::text, 'remaining', c."amount"::text) AS "detail"
      FROM "student_credits" c
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(x."amount"), 0) AS "applied" FROM "credit_applications" x
        WHERE x."creditId" = c."id" AND x."reversedAt" IS NULL) a
      WHERE c."status" <> 'REVERSED' AND c."amount" < c."originalAmount" - a."applied" - c."refundedAmount"
      ORDER BY c."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-06.fine-payments', kind: 'SUBLEDGER_MISMATCH', severity: 'ERROR', sourceType: 'LIBRARY_FINE',
    description: 'What a library fine shows as paid differs from the payments recorded for it (I-425).',
    query: () => Prisma.sql`
      SELECT f."id" AS "sourceId",
             jsonb_build_object('paid', f."amountPaid"::text, 'payments', p."sum"::text) AS "detail"
      FROM "library_fines" f
      CROSS JOIN LATERAL (SELECT COUNT(*) AS "n", COALESCE(SUM(x."amount") FILTER (WHERE x."status" = 'RECORDED'), 0) AS "sum"
        FROM "library_fine_payments" x WHERE x."fineId" = f."id") p
      WHERE p."n" > 0 AND p."sum" <> f."amountPaid"
      ORDER BY f."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-13.reconciliation', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'RECONCILIATION',
    description: 'An approved reconciliation has a difference that was never booked.',
    query: () => Prisma.sql`
      SELECT r."id" AS "sourceId",
             jsonb_build_object('number', r."reconciliationNumber", 'difference', r."adjustedDifference"::text) AS "detail"
      FROM "reconciliations" r
      WHERE r."status" IN ('APPROVED', 'LOCKED') AND r."adjustedDifference" <> 0 AND r."differenceTransactionId" IS NULL
      ORDER BY r."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-22.supplier_match', kind: 'INVARIANT_VIOLATION', severity: 'ERROR', sourceType: 'SUPPLIER_INVOICE',
    description: 'A supplier invoice was approved although it did not match and no reason for the variance was recorded.',
    query: () => Prisma.sql`
      SELECT s."id" AS "sourceId",
             jsonb_build_object('number', s."invoiceNumber", 'total', s."total"::text, 'status', s."status"::text) AS "detail"
      FROM "supplier_invoices" s
      WHERE s."status" IN ('APPROVED', 'PAID') AND COALESCE(s."matchResult"->>'matched', 'false') <> 'true'
        AND length(btrim(COALESCE(s."acceptedVarianceReason", ''))) = 0
      ORDER BY s."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-23.instalment_plan', kind: 'SUBLEDGER_MISMATCH', severity: 'ERROR', sourceType: 'INSTALLMENT_PLAN',
    description: 'The instalments of a plan do not add up to the plan total, or one was paid more than its amount.',
    query: () => Prisma.sql`
      SELECT p."id" AS "sourceId",
             jsonb_build_object('total', p."totalAmount"::text, 'instalments', i."sum"::text, 'overpaid', i."over") AS "detail"
      FROM "installment_plans" p
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(x."amount"), 0) AS "sum",
        COUNT(*) FILTER (WHERE x."paidAmount" > x."amount")::int AS "over"
        FROM "installments" x WHERE x."planId" = p."id") i
      WHERE i."sum" <> p."totalAmount" OR i."over" > 0
      ORDER BY p."id" LIMIT ${ROWS}`,
  },
  {
    id: 'INV-25.sponsor_charge', kind: 'SUBLEDGER_MISMATCH', severity: 'WARNING', sourceType: 'INVOICE',
    description: 'The sponsor is charged a different amount from the sponsor-funded share of the invoice.',
    query: () => Prisma.sql`
      SELECT v."id" AS "sourceId",
             jsonb_build_object('sponsorShare', l."share"::text, 'charged', c."charged"::text) AS "detail"
      FROM "invoices" v
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(x."sponsorFundedShare"), 0) AS "share"
        FROM "invoice_line_items" x WHERE x."invoiceId" = v."id") l
      CROSS JOIN LATERAL (SELECT COALESCE(SUM(y."amount"), 0) AS "charged"
        FROM "sponsor_charges" y WHERE y."invoiceId" = v."id" AND y."voidedAt" IS NULL) c
      WHERE v."status" <> 'VOID' AND l."share" <> c."charged"
      ORDER BY v."id" LIMIT ${ROWS}`,
  },
]

export interface IntegritySummary {
  /** Problems found per rule (rules that found nothing are 0). */
  found: Record<string, number>
  listed: number
  updated: number
  closed: number
  /** Rules with more problems than one run lists: nothing is closed on their word. */
  incomplete: string[]
  /** Rules whose query or queue write failed this time. */
  failed: string[]
}

/** What a read-only look at the rules finds right now (the period close reads this; nothing is written). */
export interface IntegrityPeek {
  /** Rules that found something, accepted problems left out. */
  findings: Array<{ id: string; severity: PostingExceptionSeverity; description: string; found: number; incomplete: boolean }>
  /** Rules whose query failed: the look is not complete. */
  failed: string[]
  rulesChecked: number
}

/**
 * [P8-03] Run every rule without touching the queue. Unlike runIntegrityChecks it lists nothing and closes nothing, so
 * the period close can ask "is the ledger clean right now?" at any time. A problem a person has accepted does not count.
 */
export async function peekIntegrity(now: Date = new Date()): Promise<IntegrityPeek> {
  const accepted = new Set(
    (await prisma.postingException.findMany({
      where: { status: 'ACCEPTED', fingerprint: { startsWith: 'INV:' } },
      select: { fingerprint: true },
    })).map((row) => row.fingerprint),
  )
  const peek: IntegrityPeek = { findings: [], failed: [], rulesChecked: INTEGRITY_RULES.length }
  for (const rule of INTEGRITY_RULES) {
    try {
      const rows = await executeRule(rule, now)
      const incomplete = rows.length > SCAN_LIMIT
      const live = rows.slice(0, SCAN_LIMIT).filter((row) => !accepted.has(integrityFingerprint(rule.id, row.sourceId)))
      if (live.length > 0) {
        peek.findings.push({ id: rule.id, severity: rule.severity, description: rule.description, found: live.length, incomplete })
      }
    } catch (err) {
      peek.failed.push(rule.id)
      logger.error({ event: 'integrity.peek_rule_failed', rule: rule.id, err })
    }
  }
  return peek
}

/** Bring the queue in line with what one rule found. */
async function reconcile(rule: IntegrityRule, findings: IntegrityFinding[], complete: boolean) {
  const known = await prisma.postingException.findMany({
    where: {
      fingerprint: { startsWith: integrityFingerprint(rule.id, '') },
      status: { in: ['OPEN', 'ACKNOWLEDGED', 'ACCEPTED'] },
    },
    select: { fingerprint: true, status: true, detail: true },
  })
  // A person who accepted a problem has said: leave it.
  const accepted = new Set(known.filter((k) => k.status === 'ACCEPTED').map((k) => k.fingerprint))
  const unresolved = new Map(known.filter((k) => k.status !== 'ACCEPTED').map((k) => [k.fingerprint, k.detail]))

  const current = new Map(findings.map((f) => [
    integrityFingerprint(rule.id, f.sourceId),
    {
      sourceId: f.sourceId,
      detail: { ...f.detail, check: rule.id.split('.')[0]!, description: rule.description } as Prisma.InputJsonObject,
    },
  ]))

  const fresh = [...current].filter(([print]) => !accepted.has(print) && !unresolved.has(print))
  let listed = 0
  if (fresh.length > 0) {
    const created = await prisma.postingException.createMany({
      data: fresh.map(([fingerprint, f]) => ({
        kind: rule.kind, severity: rule.severity, sourceType: rule.sourceType, sourceId: f.sourceId,
        fingerprint, detail: f.detail, autoRetry: false,
      })),
      skipDuplicates: true,
    })
    listed = created.count
  }

  let updated = 0
  for (const [fingerprint, f] of current) {
    const stored = unresolved.get(fingerprint)
    if (stored === undefined || canonicalJson(stored) === canonicalJson(f.detail)) continue
    const changed = await prisma.postingException.updateMany({
      where: { fingerprint, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      data: { detail: f.detail },
    })
    updated += changed.count
  }

  const gone = complete ? [...unresolved.keys()].filter((print) => !current.has(print)) : []
  const closed = await closeBySystem(prisma, gone, INTEGRITY_ACTOR, 'The check no longer finds this problem.')
  return { listed, updated, closed }
}

/** Run every rule. A rule that fails does not stop the others; it is named in `failed`. */
export async function runIntegrityChecks(now: Date = new Date()): Promise<IntegritySummary> {
  const summary: IntegritySummary = { found: {}, listed: 0, updated: 0, closed: 0, incomplete: [], failed: [] }
  for (const rule of INTEGRITY_RULES) {
    try {
      const rows = await executeRule(rule, now)
      const complete = rows.length <= SCAN_LIMIT
      if (!complete) summary.incomplete.push(rule.id)
      const findings = rows.slice(0, SCAN_LIMIT)
      summary.found[rule.id] = findings.length
      const changes = await reconcile(rule, findings, complete)
      summary.listed += changes.listed
      summary.updated += changes.updated
      summary.closed += changes.closed
    } catch (err) {
      summary.failed.push(rule.id)
      logger.error({ event: 'integrity.rule_failed', rule: rule.id, err })
    }
  }
  return summary
}

/**
 * One run of the nightly tasks. The window is the hour: a repeated or overlapping call within it does nothing.
 * Throws when any rule could not run, so the task is reported as failed and the hour can be run again.
 */
export async function runIntegrityMonitor(now: Date = new Date()) {
  const outcome = await runJobOnce(INTEGRITY_JOB, now.toISOString().slice(0, 13), async () => {
    const summary = await runIntegrityChecks(now)
    logger.info({ event: 'integrity.run', ...summary })
    if (summary.failed.length > 0) {
      throw new Error(`Integrity checks that could not run: ${summary.failed.join(', ')}.`)
    }
    return summary
  })
  return outcome.ran ? outcome.result : { skipped: 'Another run covers this hour.' }
}
