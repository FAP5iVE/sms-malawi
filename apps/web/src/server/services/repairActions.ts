/**
 * apps/web/src/server/services/repairActions.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-02..P9-05 (Part 6 §5.1: every change is an adjusting entry or an explicit link,
 *   nothing is edited in place without a record, nothing is deleted, and a batch is reversible as a whole).
 * [PURPOSE]: The few kinds of change a repair item can be made of, each with its way forward and its way back.
 *
 *   - A change states what it expects to find. If the record moved on since the dry run, the item is refused, not forced.
 *   - What a change did (ids, the values it replaced) is returned and kept on the item; reversing uses only that.
 *   - Money is only ever moved by a register row and a journal entry; a correction is undone by its mirror.
 *   - Numbers given to old payments (RA-4) are never taken back: a number once issued is not reused.
 *   - [P9-04] The accrual cutover converts invoices in sets (a school has many settled ones), each row still claimed by
 *     its version and figures.
 */
import 'server-only'
import { randomUUID } from 'node:crypto'
import type { FinancialDirection, FinancialSourceType, FinancialTransactionType, JournalEntryKind, PartyType } from '@prisma/client'
import { add, gt, sum, toNumber, ZERO } from '@/lib/money'
import { formatReceiptNumber, RECEIPT_COUNTER_KEY } from '@/lib/receiptNumber'
import { FinancialError, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { LegacyCashRefused, movableLegacyCash } from '@/server/services/legacyCashService'
import { formatPaymentNumber, PAYMENT_COUNTER_KEY } from '@/server/services/paymentV2Service'
import type { RebuiltRepayment } from '@/server/services/repairReplay'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { todayInSchool } from '@shared/utils/assignment'

export type Scalar = string | number | boolean | null

export type RepairModel =
  | 'payment' | 'paymentAllocation' | 'studentCredit' | 'invoice' | 'invoiceLineItem' | 'journalEntry' | 'libraryFine'
  | 'assetAdvance' | 'expense' | 'payrollRun' | 'staffLoan'

export interface EntryLine {
  accountCode: string
  debit?: string
  credit?: string
  partyType?: PartyType
  partyId?: string
  financialAccountId?: string
  description: string
}

export interface EntrySpec {
  type: FinancialTransactionType
  /** The record the entry belongs to; left out, it belongs to the repair item itself (HISTORICAL_REPAIR). */
  sourceType?: FinancialSourceType
  sourceId?: string
  eventKey?: string
  direction: FinancialDirection
  amount: string
  /** ISO instant: the business date of the entry. */
  date: string
  entryKind: JournalEntryKind
  reference: string
  description: string
  lines: EntryLine[]
  partyType?: PartyType
  partyId?: string
  financialAccountId?: string
  /** An asset advance that gains this posting's register row (RB-8). */
  linkAdvanceId?: string
}

/** One invoice line as the accrual cutover leaves it, and as it was. */
export interface AccrueLine {
  id: string
  version: number
  grossAmount: string
  recognisedAmount: string
  recognitionDate: string
  before: { grossAmount: string | null; recognisedAmount: string; recognitionDate: string | null }
}

export interface AccrueInvoice {
  id: string
  version: number
  total: string
  balance: string
  status: 'POSTED' | 'DEFERRED'
  recognitionDate: string
  recognitionDateBefore: string | null
  lines: AccrueLine[]
}

export type RepairAction =
  /** Change nothing; refuse the item unless the record still holds these values. */
  | { op: 'expect'; model: RepairModel; id: string; values: Record<string, Scalar> }
  | { op: 'update'; model: RepairModel; id: string; before: Record<string, Scalar>; after: Record<string, Scalar> }
  /** Refuse the item if the register already holds a row for this event. */
  | { op: 'expect-unrecorded'; sourceType: FinancialSourceType; sourceId: string; type?: FinancialTransactionType }
  | { op: 'number-payment'; paymentId: string; receipt: boolean }
  | { op: 'rebuild-repayments'; loanId: string; replaces: string | null; rows: RebuiltRepayment[] }
  | { op: 'allocate-budget'; expenseId: string; budgetId: string; amount: string }
  | { op: 'post'; entry: EntrySpec }
  /** [P9-05] Refuse the item unless that much legacy cash may still be moved to that account. */
  | { op: 'expect-movable-cash'; financialAccountId: string; asOfDate: string; amount: string }
  /** [P9-04] Turn invoices from before accrual into posted ones. */
  | { op: 'accrue-invoices'; invoices: AccrueInvoice[] }
  /** Reverse one old entry (an extra or surplus one). */
  | { op: 'reverse-entry'; journalEntryId: string; amount: string; reference: string }

/** What an applied action left behind. Kept on the item; reversal reads nothing else. */
export type ActionResult = Record<string, unknown>

export interface ActionContext {
  batchId: string
  batchNumber: number
  itemId: string
  /** Position of the action inside its item; keeps register event keys apart. */
  index: number
  actorUid: string
  actorRole?: string
  approvedByUid: string | null
  now: Date
}

/** The record is not as the dry run found it. */
export class StaleRepair extends FinancialError {
  constructor(message: string) {
    super('STATE_CONFLICT', 409, message)
  }
}

/** A value as it is stored in a plan and compared: decimals with two places, instants as ISO text. */
export function normalise(value: unknown): Scalar {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object' && typeof (value as { toFixed?: unknown }).toFixed === 'function') {
    return (value as { toFixed: (places: number) => string }).toFixed(2)
  }
  return value as Scalar
}

interface Delegate {
  findUnique: (args: { where: { id: string }; select: Record<string, true> }) => Promise<Record<string, unknown> | null>
  updateMany: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<{ count: number }>
}

const delegateOf = (tx: FinancialTx, model: RepairModel): Delegate => (tx as unknown as Record<RepairModel, Delegate>)[model]

const LABEL: Record<RepairModel, string> = {
  payment: 'payment', paymentAllocation: 'payment allocation', studentCredit: 'student credit', invoice: 'invoice',
  invoiceLineItem: 'invoice line', journalEntry: 'journal entry', libraryFine: 'library fine', assetAdvance: 'asset advance',
  expense: 'expense', payrollRun: 'payroll run', staffLoan: 'staff loan',
}

async function assertHolds(tx: FinancialTx, model: RepairModel, id: string, values: Record<string, Scalar>): Promise<void> {
  const select = Object.fromEntries(Object.keys(values).map((k) => [k, true as const]))
  const row = await delegateOf(tx, model).findUnique({ where: { id }, select: { ...select, id: true } })
  if (!row) throw new StaleRepair(`The ${LABEL[model]} ${id} no longer exists.`)
  for (const [key, expected] of Object.entries(values)) {
    if (normalise(row[key]) !== expected) {
      throw new StaleRepair(`The ${LABEL[model]} ${id} has changed since the dry run (${key}).`)
    }
  }
}

async function change(tx: FinancialTx, model: RepairModel, id: string, data: Record<string, Scalar>): Promise<void> {
  const done = await delegateOf(tx, model).updateMany({ where: { id }, data })
  if (done.count !== 1) throw new StaleRepair(`The ${LABEL[model]} ${id} could not be changed.`)
}

const OPPOSITE: Record<FinancialDirection, FinancialDirection> = { IN: 'OUT', OUT: 'IN', NONE: 'NONE', INTERNAL: 'INTERNAL' }

/** Approved expenses that were never given an allocation row still count towards the line they name. */
async function spentOn(tx: FinancialTx, budgetId: string): Promise<string> {
  const [allocated, unallocated] = await Promise.all([
    tx.expenseBudgetAllocation.findMany({ where: { budgetId, expense: { status: { not: 'REVERSED' } } }, select: { amount: true } }),
    tx.expense.findMany({ where: { budgetId, status: 'APPROVED', budgetAllocations: { none: {} } }, select: { amount: true } }),
  ])
  return add(sum(allocated.map((a) => a.amount)), sum(unallocated.map((e) => e.amount))).toFixed(2)
}

// ─── [P9-04] Invoices into accrual, and back ──────────────────────────────────────────────────────────────────────

/** Forward: from NOT_POSTED, at the version the preview read. Back: only if nothing has touched the row since. */
async function accrueInvoices(tx: FinancialTx, invoices: AccrueInvoice[], way: 'apply' | 'reverse', now: Date): Promise<void> {
  const back = way === 'reverse'
  const heads = JSON.stringify(invoices.map((i) => ({
    id: i.id, version: back ? i.version + 1 : i.version, total: i.total, balance: i.balance,
    expect: back ? i.status : 'NOT_POSTED', status: back ? 'NOT_POSTED' : i.status,
    day: back ? i.recognitionDateBefore : i.recognitionDate,
  })))
  const lines = invoices.flatMap((i) => i.lines.map((l) => ({
    id: l.id, version: back ? l.version + 1 : l.version, ...(back ? l.before : l),
    // Forward, what is recognised now does not matter; back, it must still be what the cutover set.
    held: back ? l.recognisedAmount : l.before.recognisedAmount,
  })))
  const changedSince = () => new StaleRepair(
    back
      ? 'An invoice has been paid, changed or had fee income recognised since the cutover.'
      : 'An invoice has changed since the preview.',
  )

  const invoiceCount = await tx.$executeRaw`
    UPDATE "invoices" AS i
    SET "recognitionStatus" = x."status"::"RecognitionStatus", "recognitionDate" = x."day", "version" = i."version" + 1, "updatedAt" = ${now}
    FROM jsonb_to_recordset(${heads}::jsonb)
      AS x("id" text, "version" int, "total" numeric, "balance" numeric, "expect" text, "status" text, "day" timestamp(3))
    WHERE i."id" = x."id" AND i."version" = x."version" AND i."recognitionStatus" = x."expect"::"RecognitionStatus"
      AND i."totalAmount" = x."total" AND i."balance" = x."balance" AND i."status" <> 'VOID'`
  if (invoiceCount !== invoices.length) throw changedSince()
  if (lines.length === 0) return

  const lineCount = await tx.$executeRaw`
    UPDATE "invoice_line_items" AS l
    SET "grossAmount" = x."grossAmount", "recognisedAmount" = x."recognisedAmount", "recognitionDate" = x."recognitionDate",
        "version" = l."version" + 1, "updatedAt" = ${now}
    FROM jsonb_to_recordset(${JSON.stringify(lines)}::jsonb)
      AS x("id" text, "version" int, "grossAmount" numeric, "recognisedAmount" numeric, "recognitionDate" timestamp(3), "held" numeric)
    WHERE l."id" = x."id" AND l."version" = x."version" AND l."recognisedAmount" = x."held"`
  if (lineCount !== lines.length) throw changedSince()
}

// ─── Apply ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function applyAction(tx: FinancialTx, action: RepairAction, ctx: ActionContext): Promise<ActionResult> {
  switch (action.op) {
    case 'expect':
      await assertHolds(tx, action.model, action.id, action.values)
      return {}

    case 'update':
      await assertHolds(tx, action.model, action.id, action.before)
      await change(tx, action.model, action.id, action.after)
      return {}

    case 'expect-unrecorded': {
      const row = await tx.financialTransaction.findFirst({
        where: { sourceType: action.sourceType, sourceId: action.sourceId, ...(action.type ? { type: action.type } : {}) },
        select: { transactionNumber: true },
      })
      if (row) throw new StaleRepair(`The register already holds ${row.transactionNumber} for this record.`)
      return {}
    }

    case 'expect-movable-cash': {
      // One move at a time, so two batches cannot both spend the same legacy balance.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('finance.legacy_cash'))`
      const found = await movableLegacyCash(tx, action.financialAccountId, action.asOfDate, ctx.now).catch((err: unknown) => {
        if (err instanceof LegacyCashRefused) throw new StaleRepair(err.message)
        throw err
      })
      if (gt(action.amount, found.movable)) {
        throw new StaleRepair(`Only MWK ${found.movable} of legacy cash can still be moved to ${found.account.displayName}.`)
      }
      return {}
    }

    case 'number-payment': {
      const payment = await tx.payment.findUnique({
        where: { id: action.paymentId }, select: { paymentNumber: true, receiptNumber: true, receiptKey: true, paidAt: true },
      })
      if (!payment) throw new StaleRepair('The payment no longer exists.')
      if (payment.paymentNumber) throw new StaleRepair(`The payment already has the number ${payment.paymentNumber}.`)
      const year = Number(todayInSchool(payment.paidAt).slice(0, 4))
      const paymentNumber = formatPaymentNumber(year, await nextNumber(tx, PAYMENT_COUNTER_KEY, year))
      // A receipt drawn before the new numbering keeps what it printed.
      const receiptNumber = action.receipt && !payment.receiptNumber && !payment.receiptKey
        ? formatReceiptNumber(year, await nextNumber(tx, RECEIPT_COUNTER_KEY, year))
        : null
      await change(tx, 'payment', action.paymentId, { paymentNumber, ...(receiptNumber ? { receiptNumber } : {}) })
      return { paymentNumber, receiptNumber }
    }

    case 'rebuild-repayments': {
      if (action.replaces) {
        const carried = await tx.staffLoanRepayment.findUnique({ where: { id: action.replaces } })
        if (!carried || carried.reversedAt) throw new StaleRepair('The carried-over repayment row has changed since the dry run.')
      }
      const createdIds: string[] = []
      for (const row of action.rows) {
        const slip = await tx.payslip.findUnique({ where: { id: row.payslipId }, select: { loanRepaymentId: true, loanDeduction: true } })
        if (!slip || slip.loanRepaymentId || normalise(slip.loanDeduction) !== row.amount) {
          throw new StaleRepair('A payslip has changed since the dry run.')
        }
        const created = await tx.staffLoanRepayment.create({
          data: {
            loanId: action.loanId, amount: row.amount, principalPortion: row.principal, interestPortion: row.interest,
            source: 'PAYROLL', payslipId: row.payslipId, payrollRunId: row.payrollRunId, recordedByUid: ctx.actorUid,
            repaidAt: new Date(row.repaidAt), balanceAfter: row.balanceAfter,
          },
          select: { id: true },
        })
        createdIds.push(created.id)
        await tx.payslip.update({ where: { id: row.payslipId }, data: { loanRepaymentId: created.id } })
      }
      if (action.replaces) {
        await tx.staffLoanRepayment.update({
          where: { id: action.replaces },
          data: { reversedAt: ctx.now, reversedByUid: ctx.actorUid, reversalReason: `Replaced by the payslip rows of repair batch ${ctx.batchNumber}.` },
        })
      }
      return { createdIds }
    }

    case 'allocate-budget': {
      const expense = await tx.expense.findUnique({
        where: { id: action.expenseId },
        select: { budgetId: true, status: true, amount: true, budgetAllocations: { select: { id: true } } },
      })
      if (!expense || expense.status !== 'APPROVED' || expense.budgetId || expense.budgetAllocations.length > 0
        || normalise(expense.amount) !== action.amount) {
        throw new StaleRepair('The expense has changed since the dry run.')
      }
      const budget = await tx.budget.findUnique({ where: { id: action.budgetId }, select: { spent: true, approvalStatus: true } })
      if (!budget || budget.approvalStatus !== 'APPROVED') throw new StaleRepair('The budget line is no longer approved.')
      await tx.expense.update({ where: { id: action.expenseId }, data: { budgetId: action.budgetId } })
      const allocation = await tx.expenseBudgetAllocation.create({
        data: {
          id: `ebarep_${randomUUID()}`, expenseId: action.expenseId, budgetId: action.budgetId, amount: action.amount,
          createdByUid: ctx.actorUid, repairBatchId: ctx.batchId,
        },
        select: { id: true },
      })
      const spentAfter = await spentOn(tx, action.budgetId)
      await tx.budget.update({ where: { id: action.budgetId }, data: { spent: spentAfter } })
      return { allocationId: allocation.id, spentBefore: normalise(budget.spent), spentAfter }
    }

    case 'post': {
      const { entry } = action
      const when = new Date(entry.date)
      await assertDateOpen(tx, when)
      const sourceType = entry.sourceType ?? 'HISTORICAL_REPAIR'
      const sourceId = entry.sourceId ?? ctx.itemId
      if (entry.linkAdvanceId) await assertHolds(tx, 'assetAdvance', entry.linkAdvanceId, { financialTransactionId: null })
      const posted = await financialRegister.recordAndPost(tx, {
        type: entry.type, sourceType, sourceId, eventKey: entry.eventKey ?? `REPAIR:${ctx.index}`, direction: entry.direction,
        amount: entry.amount, occurredAt: when, actorUid: ctx.actorUid, actorRole: ctx.actorRole,
        approvedByUid: ctx.approvedByUid, partyType: entry.partyType, partyId: entry.partyId,
        financialAccountId: entry.financialAccountId,
      }, {
        reference: entry.reference,
        description: `${entry.description} (repair batch ${ctx.batchNumber})`,
        entryKind: entry.entryKind,
        lines: entry.lines.map((l) => ({
          accountCode: l.accountCode,
          ...(l.debit ? { debit: toNumber(l.debit) } : {}),
          ...(l.credit ? { credit: toNumber(l.credit) } : {}),
          partyType: l.partyType, partyId: l.partyId, financialAccountId: l.financialAccountId, description: l.description,
        })),
      })
      if (entry.linkAdvanceId) await change(tx, 'assetAdvance', entry.linkAdvanceId, { financialTransactionId: posted.transactionId })
      return { transactionId: posted.transactionId, journalEntryId: posted.journalEntryId }
    }

    case 'accrue-invoices':
      await accrueInvoices(tx, action.invoices, 'apply', ctx.now)
      return {}

    case 'reverse-entry': {
      const original = await tx.journalEntry.findUnique({ where: { id: action.journalEntryId }, select: { status: true, financialTransactionId: true } })
      if (!original || original.status !== 'POSTED' || original.financialTransactionId) {
        throw new StaleRepair(`Entry ${action.reference} has changed since the dry run.`)
      }
      const mirror = await financialRegister.reverseAndPost(tx, {
        journalEntryId: action.journalEntryId,
        reason: `Repair batch ${ctx.batchNumber}: this entry was posted more often than its record happened.`,
        event: {
          type: 'HISTORICAL_CORRECTION', sourceType: 'HISTORICAL_REPAIR', sourceId: ctx.itemId, eventKey: `REPAIR:${ctx.index}`,
          direction: 'NONE', amount: action.amount, occurredAt: ctx.now, actorUid: ctx.actorUid, actorRole: ctx.actorRole,
          approvedByUid: ctx.approvedByUid,
        },
      })
      return { transactionId: mirror.transactionId, journalEntryId: mirror.journalEntryId }
    }
  }
}

// ─── Reverse ──────────────────────────────────────────────────────────────────────────────────────────────────────

export async function reverseAction(
  tx: FinancialTx, action: RepairAction, result: ActionResult, ctx: ActionContext, reason: string,
): Promise<void> {
  const why = `Repair batch ${ctx.batchNumber} reversed: ${reason}`.slice(0, 480)
  switch (action.op) {
    case 'expect':
    case 'expect-unrecorded':
    case 'expect-movable-cash':
    case 'number-payment':
      return

    case 'accrue-invoices':
      await accrueInvoices(tx, action.invoices, 'reverse', ctx.now)
      return

    case 'update':
      await assertHolds(tx, action.model, action.id, action.after)
      await change(tx, action.model, action.id, action.before)
      return

    case 'rebuild-repayments': {
      for (const [i, id] of (result.createdIds as string[]).entries()) {
        const slipId = action.rows[i]!.payslipId
        await assertPayslipLink(tx, slipId, id)
        await tx.payslip.update({ where: { id: slipId }, data: { loanRepaymentId: null } })
        await tx.staffLoanRepayment.update({ where: { id }, data: { reversedAt: ctx.now, reversedByUid: ctx.actorUid, reversalReason: why } })
      }
      if (action.replaces) {
        // A reversed row stays reversed; the carried-over amount comes back as a new row with the same figures.
        const old = await tx.staffLoanRepayment.findUniqueOrThrow({ where: { id: action.replaces } })
        await tx.staffLoanRepayment.create({
          data: {
            loanId: old.loanId, amount: old.amount, principalPortion: old.principalPortion, interestPortion: old.interestPortion,
            source: 'SETTLEMENT', recordedByUid: 'system:migration', repaidAt: old.repaidAt, balanceAfter: old.balanceAfter,
          },
        })
      }
      return
    }

    case 'allocate-budget': {
      const budget = await tx.budget.findUniqueOrThrow({ where: { id: action.budgetId }, select: { spent: true } })
      if (normalise(budget.spent) !== result.spentAfter) {
        throw new StaleRepair('Money has been charged to the budget line since this batch; take that into account by hand.')
      }
      await assertHolds(tx, 'expense', action.expenseId, { budgetId: action.budgetId })
      await tx.expenseBudgetAllocation.delete({ where: { id: result.allocationId as string } })
      await change(tx, 'expense', action.expenseId, { budgetId: null })
      await tx.budget.update({ where: { id: action.budgetId }, data: { spent: result.spentBefore as string } })
      return
    }

    case 'post':
    case 'reverse-entry': {
      const transactionId = result.transactionId as string
      const journalEntryId = result.journalEntryId as string
      const amount = action.op === 'post' ? action.entry.amount : action.amount
      if (action.op === 'post' && action.entry.linkAdvanceId) {
        await assertHolds(tx, 'assetAdvance', action.entry.linkAdvanceId, { financialTransactionId: transactionId })
        await change(tx, 'assetAdvance', action.entry.linkAdvanceId, { financialTransactionId: null })
      }
      await financialRegister.reverseAndPost(tx, {
        originalTransactionId: transactionId,
        journalEntryId,
        reason: why,
        event: {
          type: 'HISTORICAL_CORRECTION', sourceType: 'HISTORICAL_REPAIR', sourceId: ctx.itemId, eventKey: `REVERSAL:${ctx.index}`,
          direction: action.op === 'post' ? OPPOSITE[action.entry.direction] : 'NONE',
          amount: amount ?? ZERO.toFixed(2), occurredAt: ctx.now, actorUid: ctx.actorUid, actorRole: ctx.actorRole,
          approvedByUid: ctx.approvedByUid,
          financialAccountId: action.op === 'post' ? action.entry.financialAccountId : undefined,
        },
      })
      return
    }
  }
}

async function assertPayslipLink(tx: FinancialTx, payslipId: string, repaymentId: string): Promise<void> {
  const slip = await tx.payslip.findUnique({ where: { id: payslipId }, select: { loanRepaymentId: true } })
  if (slip?.loanRepaymentId !== repaymentId) throw new StaleRepair('A payslip has changed since this batch.')
}

/** The entries a change would post, for the preview the approver reads. */
export function postingsOf(actions: RepairAction[]): Array<{ date: string; reference: string; description: string; lines: Array<{ accountCode: string; debit?: string; credit?: string; description: string }> }> {
  return actions.flatMap((a) => (a.op === 'post' ? [{
    date: todayInSchool(new Date(a.entry.date)), reference: a.entry.reference, description: a.entry.description,
    lines: a.entry.lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit, credit: l.credit, description: l.description })),
  }] : []))
}
