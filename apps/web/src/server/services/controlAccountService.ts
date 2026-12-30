/**
 * apps/web/src/server/services/controlAccountService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 / P8-04 (Part 3 §18 INV-09; Part 5 §4.13 "reconciles to sub-ledger" indicator).
 * [PURPOSE]: Each control account in the ledger set against the sub-ledger that explains it: receivables against open
 *   invoices, accounts payable against unpaid approved expenses, student credit against open credits, and so on.
 *   Read only and as at today (a sub-ledger holds its current balance, not its history).
 *
 *   A tie the system cannot work out from stored fields is reported NOT_CHECKED with the reason, never guessed:
 *     2100 salaries      net pay less payments needs the payroll run state; the payroll reconciliation covers it.
 *   [P9-04] 1150 is tied on principal (the loan less the principal of its repayments) and 2210 on what is left to
 *   recognise on the lines of posted invoices.
 *
 *   Before the accrual cutover the ledger does not yet carry the sub-ledger balances, so a difference is expected and is
 *   shown with that note. After it, a difference is an exception (the integrity monitor raises it, INV-09).
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { money } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { todayInSchool } from '@shared/utils/assignment'
import type { ControlAccountReport, ControlTie } from '@shared/types/finance-statements'

interface TieDef { code: string; subLedger: string; natural: 1 | -1; key: string | null; note?: string }

/** `natural` 1 = a debit-balance account (an asset), -1 = a credit-balance account (a liability). */
export const CONTROL_TIES: readonly TieDef[] = [
  { code: '1100', subLedger: 'Open student invoices', natural: 1, key: 'invoices' },
  { code: '1110', subLedger: 'Unpaid library fines', natural: 1, key: 'libraryFines' },
  { code: '1120', subLedger: 'Open sponsor charges', natural: 1, key: 'sponsorCharges' },
  { code: '1150', subLedger: 'Staff loan principal still owed', natural: 1, key: 'loanPrincipal' },
  { code: '1160', subLedger: 'Asset advances outstanding', natural: 1, key: 'advances' },
  { code: '2000', subLedger: 'Approved expenses not fully paid', natural: -1, key: 'expenses' },
  { code: '2100', subLedger: 'Payroll runs', natural: -1, key: null, note: 'Covered by the payroll reconciliation, which needs each run\'s state.' },
  { code: '2110', subLedger: 'PAYE still to pay over', natural: -1, key: 'paye' },
  { code: '2120', subLedger: 'Employee pension still to pay over', natural: -1, key: 'pensionEmployee' },
  { code: '2121', subLedger: 'Employer pension still to pay over', natural: -1, key: 'pensionEmployer' },
  { code: '2130', subLedger: 'Other statutory amounts still to pay over', natural: -1, key: 'otherStatutory' },
  { code: '2200', subLedger: 'Open student credits', natural: -1, key: 'studentCredits' },
  { code: '2210', subLedger: 'Deferred fee schedule', natural: -1, key: 'deferredFees' },
  { code: '2250', subLedger: 'Approved refunds not yet paid', natural: -1, key: 'refunds' },
  { code: '1400', subLedger: 'Fixed-asset register, cost', natural: 1, key: 'fixedCost' },
  { code: '1410', subLedger: 'Fixed-asset register, accumulated depreciation', natural: -1, key: 'accumulatedDepreciation' },
  { code: '1210', subLedger: 'Stock valuation entries', natural: 1, key: 'stockValue' },
  { code: '2400', subLedger: 'Goods received not yet invoiced', natural: -1, key: 'grni' },
] as const

export const CUTOVER_NOTE = 'The accrual cutover has not been applied yet, so the ledger does not carry this balance and a difference is expected.'

type Totals = Record<string, Prisma.Decimal | string | null>

async function subLedgerTotals(): Promise<Totals> {
  const rows = await prisma.$queryRaw<Totals[]>`
    SELECT
      (SELECT COALESCE(SUM("balance"), 0) FROM "invoices" WHERE "status" <> 'VOID') AS "invoices",
      (SELECT COALESCE(SUM("amount" - "amountPaid"), 0) FROM "library_fines" WHERE "status" IN ('PENDING', 'PARTIALLY_PAID')) AS "libraryFines",
      (SELECT COALESCE(SUM("amount" - "paidAmount"), 0) FROM "sponsor_charges" WHERE "status" IN ('OPEN', 'PARTIAL')) AS "sponsorCharges",
      (SELECT COALESCE(SUM(l."amount" - COALESCE((SELECT SUM(r."principalPortion") FROM "staff_loan_repayments" r
          WHERE r."loanId" = l."id" AND r."reversedAt" IS NULL), 0)), 0)
        FROM "staff_loans" l WHERE l."status" IN ('DISBURSED', 'REPAYING')) AS "loanPrincipal",
      (SELECT COALESCE(SUM(li."amount" + li."sponsorFundedShare" - li."recognisedAmount"), 0)
        FROM "invoice_line_items" li JOIN "invoices" i ON i."id" = li."invoiceId"
        WHERE i."status" <> 'VOID' AND i."recognitionStatus" <> 'NOT_POSTED'
          AND li."grossAmount" IS NOT NULL AND li."recognitionDate" IS NOT NULL) AS "deferredFees",
      (SELECT COALESCE(SUM("amount" - "expendedTotal" - "returnedTotal" - "writtenOffTotal"), 0) FROM "asset_advances") AS "advances",
      (SELECT COALESCE(SUM("amount" - "paidTotal"), 0) FROM "expenses" WHERE "status" = 'APPROVED') AS "expenses",
      (SELECT COALESCE(SUM("amountDue" - "amountPaid"), 0) FROM "statutory_remittances" WHERE "kind" = 'PAYE' AND "status" <> 'CANCELLED') AS "paye",
      (SELECT COALESCE(SUM("amountDue" - "amountPaid"), 0) FROM "statutory_remittances" WHERE "kind" = 'PENSION_EMPLOYEE' AND "status" <> 'CANCELLED') AS "pensionEmployee",
      (SELECT COALESCE(SUM("amountDue" - "amountPaid"), 0) FROM "statutory_remittances" WHERE "kind" = 'PENSION_EMPLOYER' AND "status" <> 'CANCELLED') AS "pensionEmployer",
      (SELECT COALESCE(SUM("amountDue" - "amountPaid"), 0) FROM "statutory_remittances" WHERE "kind" = 'OTHER' AND "status" <> 'CANCELLED') AS "otherStatutory",
      (SELECT COALESCE(SUM("amount"), 0) FROM "student_credits" WHERE "status" = 'OPEN') AS "studentCredits",
      (SELECT COALESCE(SUM("amount"), 0) FROM "refunds" WHERE "status" = 'APPROVED') AS "refunds",
      (SELECT COALESCE(SUM("cost"), 0) FROM "fixed_asset_records" WHERE "status" IN ('ACTIVE', 'FULLY_DEPRECIATED')) AS "fixedCost",
      (SELECT COALESCE(SUM("accumulatedDepreciation"), 0) FROM "fixed_asset_records" WHERE "status" IN ('ACTIVE', 'FULLY_DEPRECIATED')) AS "accumulatedDepreciation",
      (SELECT COALESCE(SUM("valueChange"), 0) FROM "inventory_valuation_entries") AS "stockValue",
      (SELECT COALESCE(SUM("accruedAmount" - "clearedAmount"), 0) FROM "inventory_grni_lines") AS "grni"`
  return rows[0] ?? {}
}

export async function controlAccountReport(now: Date = new Date()): Promise<ControlAccountReport> {
  const [ledgerRows, totals, cutover] = await Promise.all([
    prisma.$queryRaw<Array<{ code: string; name: string; balance: Prisma.Decimal | string }>>`
      SELECT a."code", a."name", COALESCE(SUM(jl."debit" - jl."credit"), 0) AS "balance"
      FROM "chart_of_accounts" a
      LEFT JOIN "journal_lines" jl ON jl."accountId" = a."id"
        AND EXISTS (SELECT 1 FROM "journal_entries" je WHERE je."id" = jl."journalEntryId" AND je."status" IN ('POSTED', 'REVERSED'))
      WHERE a."code" IN ('1100','1110','1120','1150','1160','2000','2100','2110','2120','2121','2130','2200','2210','2250','1400','1410','1210','2400')
      GROUP BY a."code", a."name"`,
    subLedgerTotals(),
    prisma.$queryRaw<Array<{ applied: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM "repair_batches" WHERE "repairClass" = 'CUTOVER' AND "status" = 'APPLIED') AS "applied"`,
  ])
  const cutoverApplied = cutover[0]?.applied === true
  const byCode = new Map(ledgerRows.map((r) => [r.code, r]))

  const ties: ControlTie[] = CONTROL_TIES.map((def) => {
    const row = byCode.get(def.code)
    const ledger = money(row?.balance ?? 0).times(def.natural)
    const base = { accountCode: def.code, accountName: row?.name ?? def.code, subLedger: def.subLedger, ledger: ledger.toFixed(2) }
    if (def.key === null) return { ...base, subLedgerTotal: null, difference: null, status: 'NOT_CHECKED' as const, note: def.note ?? null }
    const subTotal = money(totals[def.key] ?? 0)
    const difference = ledger.minus(subTotal)
    const agrees = difference.isZero()
    return {
      ...base, subLedgerTotal: subTotal.toFixed(2), difference: difference.toFixed(2),
      status: agrees ? ('AGREES' as const) : ('DIFFERS' as const),
      note: agrees || cutoverApplied ? null : CUTOVER_NOTE,
    }
  })
  return {
    asAt: todayInSchool(now), ties, cutoverApplied,
    // Before the cutover a difference is expected, so the report only claims agreement where every checked tie agrees.
    agrees: ties.every((t) => t.status !== 'DIFFERS'),
  }
}
