/**
 * apps/web/src/server/services/cashFlowService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P8-01 (Part 4 §12.1; Part 5 §4.13 Cash flow; API catalogue §14.6 cash-flow).
 * [PURPOSE]: Money received and money paid over a period, by what it was for, read from the transaction register
 *   (the direct method: every payment account's cash in and out). The opening and closing cash come from the ledger
 *   accounts behind the payment accounts, and the statement says whether the register's movement explains the ledger's:
 *   the same question the cashbook and the reconciliation answer, asked of the whole school at once.
 *   A transfer between two of the school's own accounts is shown on its own line; it nets to nothing unless money is
 *   still in transit.
 */
import 'server-only'
import { Prisma } from '@prisma/client'
import { money, sub, sum } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import { FinancialError } from '@/server/lib/financialUnitOfWork'
import { endOfSchoolDay, startOfSchoolDay } from '@/server/services/cashbookService'
import type { CashFlowLine, CashFlowStatement } from '@shared/types/finance-statements'

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** What each kind of register entry is called on the statement. Anything not listed shows under its own name. */
export const CASH_FLOW_LABELS: Readonly<Record<string, string>> = {
  STUDENT_PAYMENT: 'Fees received from students',
  STUDENT_PAYMENT_REVERSAL: 'Student payments reversed',
  STUDENT_REFUND: 'Refunds to students',
  SPONSOR_PAYMENT: 'Received from sponsors',
  LIBRARY_FINE_PAYMENT: 'Library fines received',
  LIBRARY_FINE_PAYMENT_REVERSAL: 'Library fine payments reversed',
  EXPENSE_PAYMENT: 'Paid to suppliers and for expenses',
  ADVANCE_PAYMENT: 'Advances paid out',
  ADVANCE_RETURN: 'Advances returned',
  PAYROLL_DISBURSEMENT: 'Salaries paid',
  STATUTORY_REMITTANCE: 'Tax and pension paid over',
  LOAN_DISBURSEMENT: 'Staff loans paid out',
  LOAN_REPAYMENT: 'Staff loan repayments received',
  ACCOUNT_TRANSFER: 'Transfers between school accounts',
  OPENING_BALANCE: 'Opening balances entered',
  RECONCILIATION_ADJUSTMENT: 'Bank reconciliation adjustments',
  MANUAL_JOURNAL: 'Manual journals',
}
const labelOf = (type: string): string => CASH_FLOW_LABELS[type] ?? type.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

interface MovementRow { type: string; direction: 'IN' | 'OUT'; total: Prisma.Decimal | string }
interface LedgerCashRow { opening: Prisma.Decimal | string | null; closing: Prisma.Decimal | string | null }

export async function cashFlow(input: { from: string; to: string; periodId?: string | null }): Promise<CashFlowStatement> {
  if (!DAY.test(input.from) || !DAY.test(input.to)) throw new FinancialError('VALIDATION_ERROR', 400, 'Dates must be written YYYY-MM-DD.')
  if (input.to < input.from) throw new FinancialError('VALIDATION_ERROR', 400, 'The end date is before the start date.')
  const from = startOfSchoolDay(input.from)
  const to = endOfSchoolDay(input.to)

  const [movements, ledger] = await Promise.all([
    prisma.$queryRaw<MovementRow[]>`
      SELECT t."type"::text AS "type", t."direction"::text AS "direction", SUM(t."amount") AS "total"
      FROM "financial_transactions" t
      JOIN "financial_accounts" fa ON fa."id" = t."financialAccountId"
      WHERE t."status" IN ('POSTED', 'REVERSED') AND t."direction" IN ('IN', 'OUT')
        AND fa."status" IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')
        AND t."occurredAt" >= ${from} AND t."occurredAt" < ${to}
      GROUP BY t."type", t."direction"
      ORDER BY t."type"`,
    prisma.$queryRaw<LedgerCashRow[]>`
      SELECT COALESCE(SUM(CASE WHEN je."entryDate" < ${from} THEN jl."debit" - jl."credit" END), 0) AS "opening",
             COALESCE(SUM(jl."debit" - jl."credit"), 0) AS "closing"
      FROM "journal_lines" jl
      JOIN "journal_entries" je ON je."id" = jl."journalEntryId"
      WHERE je."status" IN ('POSTED', 'REVERSED') AND je."entryDate" < ${to}
        AND jl."accountId" IN (SELECT "ledgerAccountId" FROM "financial_accounts" WHERE "status" IN ('ACTIVE', 'INACTIVE', 'ARCHIVED'))`,
  ])

  const lines = (direction: 'IN' | 'OUT'): CashFlowLine[] => movements
    .filter((m) => m.direction === direction)
    .map((m) => ({ label: labelOf(m.type), amount: money(m.total).toFixed(2) }))
  const received = lines('IN')
  const paid = lines('OUT')
  const totalReceived = sum(received.map((l) => l.amount))
  const totalPaid = sum(paid.map((l) => l.amount))
  const net = sub(totalReceived, totalPaid)
  const openingCash = money(ledger[0]?.opening ?? 0)
  const closingCash = openingCash.plus(net)
  const ledgerClosing = money(ledger[0]?.closing ?? 0)
  const difference = sub(closingCash, ledgerClosing)

  return {
    basis: { mode: 'PERIOD', from: input.from, to: input.to, periodId: input.periodId ?? null },
    openingCash: openingCash.toFixed(2),
    received, paid,
    totalReceived: totalReceived.toFixed(2), totalPaid: totalPaid.toFixed(2),
    netMovement: net.toFixed(2),
    closingCash: closingCash.toFixed(2),
    ledgerClosingCash: ledgerClosing.toFixed(2),
    reconciles: difference.isZero(),
    difference: difference.abs().toFixed(2),
  }
}
