/**
 * apps/web/src/server/services/financeCorrectionService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P9-07: expense reversal (PR-13), payment voucher reversal, and manual journals with
 *   approval and reversal (03 API catalogue; 05 permissions; DECISIONS-FINAL.md §5).
 * [PURPOSE]: The books are corrected by new entries, never by editing old ones. One person asks, another decides
 *   (SoD-01); the decision and the posting are one transaction.
 *
 *   Expense reversal   mirrors the recognition entry (and the old direct-payment entry, if it was paid that way), marks
 *                      the expense REVERSED, gives its budget lines back and voids its supplier invoice so that a
 *                      corrected one can be recorded. Refused while a voucher is live, or when the invoice added fixed
 *                      assets or cleared goods received: those have their own records to correct first.
 *   Voucher reversal   mirrors the payment, so the expense is owed again.
 *   Manual journal     for what no module records (donations, other income, loans, month-end adjustments). Control
 *                      accounts are refused: their balances must come from the records behind them.
 *   Journal reversal   only of an approved manual journal; every other entry is reversed where it was made.
 */
import 'server-only'
import type { Expense, FinanceCorrection, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FinancialError, runFinancialTransaction, type FinancialTx } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createJournalEntry, postEntry, type JournalLineInput } from '@/server/services/accountingService'
import { assertRegistryOn, createMappingResolver } from '@/server/services/accountMappingService'
import { authorisePeriodOverride } from '@/server/services/financialPeriodService'
import { claimTotals } from '@/server/services/expensePaymentService'
import { CONTROL_TIES } from '@/server/services/controlAccountService'
import { todayInSchool } from '@shared/utils/assignment'
import { eq, gt, money, round2, sum, toNumber, ZERO } from '@/lib/money'
import type { ManualJournalInput } from '@shared/schemas/finance'
import type { CorrectionKind, CorrectionStatus, CorrectionView, JournalAccountChoice } from '@shared/types/finance-control'
import type { UserRole } from '@shared/types/roles'

export interface CorrectionActor {
  uid: string
  role: UserRole
  superUser?: boolean
}

type Db = FinancialTx

const conflict = (message: string) => new FinancialError('STATE_CONFLICT', 409, message)
const invalid = (message: string) => new FinancialError('VALIDATION_ERROR', 400, message)

const ACCOUNT_SELECT = {
  code: true, name: true, type: true, isActive: true, isPostable: true,
  financialAccount: { select: { id: true, status: true, category: true, displayName: true } },
} satisfies Prisma.ChartOfAccountSelect

// ─── What each correction acts on ────────────────────────

interface Booked {
  transactionId?: string
  journalEntryId: string
  direction: 'IN' | 'OUT' | 'INTERNAL' | 'NONE'
}

/** The posted entry of a money event: from the register, or (older entries) by its reference. */
async function findBooked(
  tx: Db, sourceType: 'EXPENSE' | 'EXPENSE_PAYMENT', sourceId: string, eventKey: string, reference: string,
): Promise<Booked | null> {
  const row = await tx.financialTransaction.findUnique({
    where: { sourceType_sourceId_eventKey: { sourceType, sourceId, eventKey } },
    select: { id: true, journalEntryId: true, status: true, direction: true },
  })
  if (row) {
    if (row.status !== 'POSTED' || !row.journalEntryId) {
      throw conflict('Its ledger entry is not in a state that can be reversed. See posting exceptions.')
    }
    return { transactionId: row.id, journalEntryId: row.journalEntryId, direction: row.direction }
  }
  const older = await tx.journalEntry.findMany({
    where: { reference, status: 'POSTED', reversalOfId: null }, select: { id: true }, take: 2,
  })
  if (older.length > 1) throw conflict(`More than one ledger entry has the reference ${reference}. Correct it with a manual journal.`)
  return older[0] ? { journalEntryId: older[0].id, direction: 'NONE' } : null
}

async function inspectExpense(tx: Db, expenseId: string) {
  await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${expenseId} FOR UPDATE`
  const expense = await tx.expense.findUnique({ where: { id: expenseId } })
  if (!expense) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
  if (expense.status !== 'APPROVED') throw conflict('Only an approved expense can be reversed.')

  const vouchers = await tx.expensePayment.findMany({
    where: { status: { in: ['PENDING_APPROVAL', 'RECORDED'] }, allocations: { some: { expenseId } } },
    select: { voucherNumber: true },
  })
  if (vouchers.length > 0) {
    throw conflict(`Reverse or reject the payment voucher first: ${vouchers.map((v) => v.voucherNumber).join(', ')}.`)
  }
  if (await tx.assetAdvanceReconciliation.count({ where: { expenseId } })) {
    throw conflict('This expense settles an asset advance, so it cannot be reversed here.')
  }
  if (expense.supplierInvoiceId) {
    const [assets, stock] = await Promise.all([
      tx.fixedAssetRecord.count({ where: { supplierInvoiceId: expense.supplierInvoiceId } }),
      tx.inventoryGrniLine.count({ where: { supplierInvoiceId: expense.supplierInvoiceId } }),
    ])
    if (assets > 0 || stock > 0) {
      throw conflict('Its invoice added fixed assets or cleared goods received. Correct those records with a manual journal.')
    }
  }

  const short = expenseId.slice(-8).toUpperCase()
  const recognition = await findBooked(tx, 'EXPENSE', expenseId, 'RECOGNITION', `EXP-${short}`)
  if (!recognition && gt(expense.amount, ZERO)) {
    throw conflict('This expense has no ledger entry, so there is nothing to reverse. Correct it with a manual journal.')
  }
  const directPayment = await findBooked(tx, 'EXPENSE_PAYMENT', expenseId, 'PAYMENT', `EXP-PAY-${short}`)
  return { expense, recognition, directPayment }
}

async function inspectVoucher(tx: Db, paymentId: string) {
  await tx.$queryRaw`SELECT "id" FROM "expense_payments" WHERE "id" = ${paymentId} FOR UPDATE`
  const payment = await tx.expensePayment.findUnique({ where: { id: paymentId }, include: { allocations: true } })
  if (!payment) throw new FinancialError('NOT_FOUND', 404, 'Payment voucher not found.')
  if (payment.status !== 'RECORDED') throw conflict('Only a recorded payment can be reversed.')
  const register = payment.financialTransactionId
    ? await tx.financialTransaction.findUnique({
      where: { id: payment.financialTransactionId }, select: { id: true, journalEntryId: true, status: true },
    })
    : null
  if (!register?.journalEntryId || register.status !== 'POSTED') {
    throw conflict('Its ledger entry is not in a state that can be reversed. See posting exceptions.')
  }
  const allocation = payment.allocations[0]
  if (!allocation) throw conflict('This voucher pays no expense.')
  return { payment, expenseId: allocation.expenseId, transactionId: register.id, journalEntryId: register.journalEntryId }
}

const middayOf = (day: string) => new Date(`${day}T12:00:00+02:00`)

/** The rules a manual journal must pass, both when it is asked for and when it is posted. */
async function inspectJournal(tx: Db, journal: Omit<ManualJournalInput, 'reason'>, now: Date) {
  if (journal.entryDate > todayInSchool(now)) throw invalid('A journal cannot be dated in the future.')
  const debits = journal.lines.map((l) => round2(l.debit))
  const credits = journal.lines.map((l) => round2(l.credit))
  journal.lines.forEach((_, i) => {
    if (gt(debits[i]!, ZERO) === gt(credits[i]!, ZERO)) throw invalid(`Line ${i + 1} needs an amount on exactly one side.`)
  })
  const total = sum(debits)
  if (!eq(total, sum(credits))) throw invalid(`The journal does not balance: debits ${total.toFixed(2)}, credits ${sum(credits).toFixed(2)}.`)

  const accounts = await tx.chartOfAccount.findMany({
    where: { code: { in: journal.lines.map((l) => l.accountCode) } }, select: ACCOUNT_SELECT,
  })
  const byCode = new Map(accounts.map((a) => [a.code, a]))
  const closed = await closedToJournals(tx)
  for (const line of journal.lines) {
    const account = byCode.get(line.accountCode)
    if (!account) throw invalid(`There is no account ${line.accountCode}.`)
    if (!account.isActive || !account.isPostable) throw invalid(`Account ${account.code} ${account.name} takes no postings.`)
    if (closed.has(account.code)) {
      throw invalid(`${account.code} ${account.name} is kept by its own records and takes no manual entries.`)
    }
    const cash = account.financialAccount
    if (!cash) continue
    if (cash.status !== 'ACTIVE' || cash.category === 'CLEARING') {
      throw invalid(`${cash.displayName} cannot take a manual entry.`)
    }
    const signed = await tx.reconciliation.findFirst({
      where: {
        financialAccountId: cash.id, status: { in: ['APPROVED', 'LOCKED'] },
        periodEnd: { gte: new Date(`${journal.entryDate}T00:00:00.000Z`) },
      },
      select: { reconciliationNumber: true },
    })
    if (signed) {
      throw conflict(`${cash.displayName} is signed off past that date (${signed.reconciliationNumber}). Use a later date.`)
    }
  }
  return { total, byCode }
}

async function closedToJournals(tx: Db): Promise<Set<string>> {
  return new Set([...CONTROL_TIES.map((t) => t.code), await createMappingResolver(tx).code('ASSET.LEGACY_CASH')])
}

// ─── Asking ──────────────────────────────────────────────

async function create(
  tx: Db, actor: CorrectionActor,
  data: { kind: CorrectionKind; targetId?: string; title: string; amount: Prisma.Decimal; reason: string; payload?: Prisma.InputJsonValue },
): Promise<string> {
  const row = await tx.financeCorrection.create({
    data: {
      kind: data.kind, targetId: data.targetId ?? null, title: data.title.slice(0, 200), amount: data.amount,
      reason: data.reason, requestedByUid: actor.uid, ...(data.payload === undefined ? {} : { payload: data.payload }),
    },
  })
  await auditService.recordFinancial(tx, {
    action: 'finance.correction_requested', entityType: 'FinanceCorrection', entityId: row.id,
    actorUid: actor.uid, actorRole: actor.role, reason: data.reason,
    after: { kind: data.kind, targetId: data.targetId ?? null, amount: toNumber(data.amount), payload: data.payload ?? null },
  })
  return row.id
}

async function ask(actor: CorrectionActor, work: (tx: Db) => Promise<string>): Promise<{ id: string }> {
  try {
    return { id: await runFinancialTransaction({ actorUid: actor.uid }, work) }
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') throw conflict('A request for this is already open or done.')
    throw err
  }
}

export const requestExpenseReversal = (expenseId: string, reason: string, actor: CorrectionActor) =>
  ask(actor, async (tx) => {
    const { expense } = await inspectExpense(tx, expenseId)
    return create(tx, actor, {
      kind: 'EXPENSE_REVERSAL', targetId: expenseId, amount: expense.amount, reason, title: `Reverse expense: ${expense.description}`,
    })
  })

export const requestVoucherReversal = (paymentId: string, reason: string, actor: CorrectionActor) =>
  ask(actor, async (tx) => {
    const { payment } = await inspectVoucher(tx, paymentId)
    return create(tx, actor, {
      kind: 'VOUCHER_REVERSAL', targetId: paymentId, amount: payment.amount, reason,
      title: `Reverse voucher ${payment.voucherNumber} to ${payment.payeeName}`,
    })
  })

export async function requestManualJournal(input: ManualJournalInput, actor: CorrectionActor, now: Date = new Date()) {
  await assertRegistryOn()
  return ask(actor, async (tx) => {
    const { total } = await inspectJournal(tx, input, now)
    return create(tx, actor, {
      kind: 'MANUAL_JOURNAL', amount: total, reason: input.reason, title: input.description,
      payload: { entryDate: input.entryDate, description: input.description, lines: input.lines } as unknown as Prisma.InputJsonValue,
    })
  })
}

export const requestJournalReversal = (journalId: string, reason: string, actor: CorrectionActor) =>
  ask(actor, async (tx) => {
    const journal = await tx.financeCorrection.findUnique({ where: { id: journalId } })
    if (!journal || journal.kind !== 'MANUAL_JOURNAL') throw new FinancialError('NOT_FOUND', 404, 'Manual journal not found.')
    if (journal.status !== 'APPROVED') throw conflict('Only a posted journal can be reversed.')
    return create(tx, actor, {
      kind: 'JOURNAL_REVERSAL', targetId: journalId, amount: journal.amount, reason, title: `Reverse journal: ${journal.title}`,
    })
  })

// ─── Deciding ────────────────────────────────────────────

async function applyExpenseReversal(tx: Db, request: FinanceCorrection, actor: CorrectionActor, now: Date): Promise<string | null> {
  const { expense, recognition, directPayment } = await inspectExpense(tx, request.targetId!)
  const event = (sourceType: 'EXPENSE' | 'EXPENSE_PAYMENT', booked: Booked) => ({
    type: 'EXPENSE_REVERSAL' as const, sourceType, sourceId: expense.id, eventKey: 'REVERSAL',
    direction: booked.direction === 'OUT' || sourceType === 'EXPENSE_PAYMENT' ? 'IN' as const : 'NONE' as const,
    amount: expense.amount, occurredAt: now, actorUid: actor.uid, actorRole: actor.role, approvedByUid: actor.uid,
  })
  let transactionId: string | null = null
  if (directPayment) {
    await financialRegister.reverseAndPost(tx, {
      originalTransactionId: directPayment.transactionId, journalEntryId: directPayment.journalEntryId,
      reason: request.reason, event: event('EXPENSE_PAYMENT', directPayment),
    })
  }
  if (recognition) {
    const reversed = await financialRegister.reverseAndPost(tx, {
      originalTransactionId: recognition.transactionId, journalEntryId: recognition.journalEntryId,
      reason: request.reason, event: event('EXPENSE', recognition),
    })
    transactionId = reversed.transactionId
  }
  await releaseExpense(tx, expense, request.reason)
  return transactionId
}

/** Mark the expense REVERSED, give its budget lines back and void its supplier invoice. */
async function releaseExpense(tx: Db, expense: Expense, reason: string): Promise<void> {
  const claim = await tx.expense.updateMany({
    where: { id: expense.id, status: 'APPROVED', version: expense.version },
    data: {
      status: 'REVERSED', paidTotal: 0, heldTotal: 0, paymentStatus: 'UNPAID', paidAt: null, paidByUid: null,
      version: { increment: 1 },
    },
  })
  if (claim.count !== 1) throw conflict('This expense was changed by someone else. Refresh and try again.')
  const allocations = await tx.expenseBudgetAllocation.findMany({ where: { expenseId: expense.id }, orderBy: { budgetId: 'asc' } })
  for (const a of allocations) {
    await tx.budget.update({ where: { id: a.budgetId }, data: { spent: { decrement: a.amount } } })
  }
  if (expense.supplierInvoiceId) {
    await tx.supplierInvoice.updateMany({
      where: { id: expense.supplierInvoiceId, status: { in: ['APPROVED', 'PAID'] } },
      data: { status: 'VOID', disputeReason: reason, version: { increment: 1 } },
    })
  }
}

async function applyVoucherReversal(tx: Db, request: FinanceCorrection, actor: CorrectionActor, now: Date): Promise<string> {
  const found = await inspectVoucher(tx, request.targetId!)
  const { payment } = found
  const reversed = await financialRegister.reverseAndPost(tx, {
    originalTransactionId: found.transactionId, journalEntryId: found.journalEntryId, reason: request.reason,
    event: {
      type: 'EXPENSE_REVERSAL', sourceType: 'EXPENSE_PAYMENT', sourceId: payment.id, eventKey: 'REVERSAL', direction: 'IN',
      amount: payment.amount, occurredAt: now, actorUid: actor.uid, actorRole: actor.role, approvedByUid: actor.uid,
      financialAccountId: payment.financialAccountId,
      ...(payment.supplierId ? { partyType: 'SUPPLIER' as const, partyId: payment.supplierId } : {}),
    },
  })
  const claim = await tx.expensePayment.updateMany({
    where: { id: payment.id, status: 'RECORDED' },
    data: { status: 'REVERSED', reversedAt: now, reversedByUid: actor.uid, reversalReason: request.reason },
  })
  if (claim.count !== 1) throw conflict('This voucher was changed by someone else. Refresh and try again.')
  await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${found.expenseId} FOR UPDATE`
  const expense = await tx.expense.findUniqueOrThrow({ where: { id: found.expenseId } })
  await claimTotals(tx, expense, { paidDelta: money(payment.amount).negated() })
  await tx.supplierInvoice.updateMany({
    where: { status: 'PAID', expense: { is: { id: expense.id } } }, data: { status: 'APPROVED' },
  })
  return reversed.transactionId
}

async function applyManualJournal(
  tx: Db, request: FinanceCorrection, actor: CorrectionActor, overrideReason: string | undefined, now: Date,
): Promise<string> {
  const journal = request.payload as unknown as Omit<ManualJournalInput, 'reason'>
  const { total, byCode } = await inspectJournal(tx, journal, now)
  const lines: JournalLineInput[] = journal.lines.map((l) => ({
    accountCode: l.accountCode, debit: l.debit, credit: l.credit, description: l.memo || journal.description, memo: l.memo,
    financialAccountId: byCode.get(l.accountCode)?.financialAccount?.id,
  }))
  const cashLines = lines.filter((l) => l.financialAccountId)
  const net = sum(cashLines.map((l) => money(l.debit ?? 0).minus(money(l.credit ?? 0))))
  const moneyIds = [...new Set(cashLines.map((l) => l.financialAccountId!))]
  const direction = gt(net, ZERO) ? 'IN' as const : gt(ZERO, net) ? 'OUT' as const : cashLines.length > 0 ? 'INTERNAL' as const : 'NONE' as const
  const entryDate = middayOf(journal.entryDate)
  const row = await financialRegister.record(tx, {
    type: 'MANUAL_JOURNAL', sourceType: 'MANUAL_JOURNAL', sourceId: request.id, eventKey: 'POSTING', direction,
    amount: total, occurredAt: entryDate, actorUid: request.requestedByUid, approvedByUid: actor.uid,
    ...(moneyIds.length === 1 ? { financialAccountId: moneyIds[0] } : {}),
  })
  const entryId = await createJournalEntry({
    reference: `MJ-${request.id.slice(-8).toUpperCase()}`, description: journal.description, entryDate, lines,
    actorUid: request.requestedByUid, entryKind: 'MANUAL', sourceType: 'MANUAL_JOURNAL', sourceId: request.id,
    financialTransactionId: row.id,
  }, tx)
  const periodOverride = overrideReason ? authorisePeriodOverride(actor, overrideReason) : undefined
  await postEntry(entryId, actor.uid, tx, periodOverride ? { periodOverride } : undefined)
  await financialRegister.markPosted(tx, row.id, entryId)
  return row.id
}

async function applyJournalReversal(tx: Db, request: FinanceCorrection, actor: CorrectionActor, now: Date): Promise<string> {
  const journal = await tx.financeCorrection.findUniqueOrThrow({ where: { id: request.targetId! } })
  const original = journal.transactionId
    ? await tx.financialTransaction.findUnique({ where: { id: journal.transactionId } })
    : null
  if (!original?.journalEntryId) throw conflict('That journal has no ledger entry to reverse.')
  const reversed = await financialRegister.reverseAndPost(tx, {
    originalTransactionId: original.id, journalEntryId: original.journalEntryId, reason: request.reason,
    event: {
      type: 'MANUAL_JOURNAL', sourceType: 'MANUAL_JOURNAL', sourceId: journal.id, eventKey: 'REVERSAL',
      direction: original.direction === 'IN' ? 'OUT' : original.direction === 'OUT' ? 'IN' : original.direction,
      amount: original.amount, occurredAt: now, actorUid: actor.uid, actorRole: actor.role, approvedByUid: actor.uid,
      ...(original.financialAccountId ? { financialAccountId: original.financialAccountId } : {}),
    },
  })
  return reversed.transactionId
}

async function lockRequest(tx: Db, id: string): Promise<FinanceCorrection> {
  await tx.$queryRaw`SELECT "id" FROM "finance_corrections" WHERE "id" = ${id} FOR UPDATE`
  const request = await tx.financeCorrection.findUnique({ where: { id } })
  if (!request) throw new FinancialError('NOT_FOUND', 404, 'That request does not exist.')
  if (request.status !== 'REQUESTED') throw conflict(`This request is already ${request.status.toLowerCase()}.`)
  return request
}

async function close(
  tx: Db, request: FinanceCorrection, actor: CorrectionActor, status: Exclude<CorrectionStatus, 'REQUESTED'>,
  notes: string | null, transactionId: string | null, now: Date,
): Promise<void> {
  await tx.financeCorrection.update({
    where: { id: request.id },
    data: { status, decidedByUid: actor.uid, decidedAt: now, decisionNotes: notes, transactionId },
  })
  await auditService.recordFinancial(tx, {
    action: `finance.correction_${status.toLowerCase()}`, entityType: 'FinanceCorrection', entityId: request.id,
    actorUid: actor.uid, actorRole: actor.role, reason: notes,
    ...(transactionId ? { financialTransactionId: transactionId } : {}),
    before: { status: 'REQUESTED' }, after: { status, kind: request.kind, amount: toNumber(request.amount) },
  })
}

export async function approveCorrection(
  id: string, actor: CorrectionActor, input: { notes?: string; periodOverrideReason?: string } = {}, now: Date = new Date(),
): Promise<void> {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const request = await lockRequest(tx, id)
    assertSegregation(
      'SoD-01', await resolvePerson(tx, actor.uid), await resolvePerson(tx, request.requestedByUid),
      'You asked for this correction, so someone else must approve it.',
    )
    const transactionId =
      request.kind === 'EXPENSE_REVERSAL' ? await applyExpenseReversal(tx, request, actor, now)
        : request.kind === 'VOUCHER_REVERSAL' ? await applyVoucherReversal(tx, request, actor, now)
          : request.kind === 'MANUAL_JOURNAL' ? await applyManualJournal(tx, request, actor, input.periodOverrideReason?.trim() || undefined, now)
            : await applyJournalReversal(tx, request, actor, now)
    await close(tx, request, actor, 'APPROVED', input.notes?.trim() || null, transactionId, now)
  })
}

export async function rejectCorrection(id: string, notes: string | undefined, actor: CorrectionActor, now: Date = new Date()): Promise<void> {
  const why = notes?.trim()
  if (!why) throw invalid('Give a reason for rejecting this request.')
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    await close(tx, await lockRequest(tx, id), actor, 'REJECTED', why, null, now)
  })
}

export async function cancelCorrection(id: string, actor: CorrectionActor, now: Date = new Date()): Promise<void> {
  await runFinancialTransaction({ actorUid: actor.uid }, async (tx) => {
    const request = await lockRequest(tx, id)
    if (request.requestedByUid !== actor.uid) {
      throw new FinancialError('FORBIDDEN', 403, 'Only the person who asked can cancel this request.')
    }
    await close(tx, request, actor, 'CANCELLED', null, null, now)
  })
}

// ─── Reading ─────────────────────────────────────────────

export async function toViews(rows: FinanceCorrection[]): Promise<CorrectionView[]> {
  const uids = [...new Set(rows.flatMap((r) => [r.requestedByUid, r.decidedByUid]).filter((u): u is string => Boolean(u)))]
  const journals = rows.filter((r) => r.kind === 'MANUAL_JOURNAL')
  const codes = [...new Set(journals.flatMap((r) => (r.payload as unknown as ManualJournalInput).lines.map((l) => l.accountCode)))]
  const [staff, accounts, reversals] = await Promise.all([
    uids.length ? prisma.staffProfile.findMany({ where: { uid: { in: uids } }, select: { uid: true, firstName: true, lastName: true } }) : [],
    codes.length ? prisma.chartOfAccount.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } }) : [],
    journals.length
      ? prisma.financeCorrection.findMany({
        where: { kind: 'JOURNAL_REVERSAL', targetId: { in: journals.map((r) => r.id) }, status: { in: ['REQUESTED', 'APPROVED'] } },
        select: { targetId: true },
      })
      : [],
  ])
  const names = new Map(staff.map((s) => [s.uid, `${s.firstName} ${s.lastName}`.trim()]))
  const accountNames = new Map(accounts.map((a) => [a.code, a.name]))
  const reversing = new Set(reversals.map((r) => r.targetId))
  return rows.map((r) => {
    const journal = r.kind === 'MANUAL_JOURNAL' ? (r.payload as unknown as ManualJournalInput) : null
    return {
      id: r.id, kind: r.kind as CorrectionKind, status: r.status as CorrectionStatus, title: r.title, amount: toNumber(r.amount),
      reason: r.reason, requestedByUid: r.requestedByUid, requestedByName: names.get(r.requestedByUid) ?? null,
      requestedAt: r.requestedAt.toISOString(),
      decidedByName: r.decidedByUid ? names.get(r.decidedByUid) ?? null : null,
      decidedAt: r.decidedAt?.toISOString() ?? null, decisionNotes: r.decisionNotes,
      entryDate: journal?.entryDate ?? null,
      lines: (journal?.lines ?? []).map((l) => ({
        accountCode: l.accountCode, accountName: accountNames.get(l.accountCode) ?? '', debit: l.debit, credit: l.credit, memo: l.memo ?? null,
      })),
      canRequestReversal: r.kind === 'MANUAL_JOURNAL' && r.status === 'APPROVED' && !reversing.has(r.id),
    }
  })
}

/** Open requests first, then the newest decided ones. */
export async function listCorrections(): Promise<CorrectionView[]> {
  const [open, done] = await Promise.all([
    prisma.financeCorrection.findMany({ where: { status: 'REQUESTED' }, orderBy: { requestedAt: 'asc' }, take: 100 }),
    prisma.financeCorrection.findMany({ where: { status: { not: 'REQUESTED' } }, orderBy: { requestedAt: 'desc' }, take: 50 }),
  ])
  return toViews([...open, ...done])
}

/** The accounts a manual journal may use. */
export async function journalAccounts(): Promise<JournalAccountChoice[]> {
  const closed = new Set<string>(CONTROL_TIES.map((t) => t.code))
  closed.add(await createMappingResolver().code('ASSET.LEGACY_CASH'))
  const accounts = await prisma.chartOfAccount.findMany({
    where: { isActive: true, isPostable: true }, select: ACCOUNT_SELECT, orderBy: { code: 'asc' },
  })
  return accounts
    .filter((a) => !closed.has(a.code))
    .filter((a) => !a.financialAccount || (a.financialAccount.status === 'ACTIVE' && a.financialAccount.category !== 'CLEARING'))
    .map((a) => ({ code: a.code, name: a.name, type: a.type }))
}
