/*
 * apps/web/src/server/services/expensePaymentService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-03 (A1-F9, CT-04/05; PR-12; UQ-24; INV-21; SoD-04).
 * [PURPOSE]: Paying an approved expense with a payment voucher, instead of `PATCH /expenses/:id/mark-paid`.
 *
 *   recordExpensePayment    prepare a voucher: amount (at most what is still owed), the payment account the money leaves from
 *                           (a registry account allowed for PAY_EXPENSES, or PAY_SUPPLIERS for a supplier expense), method,
 *                           reference, date and the evidence file. Above `finance.expensePayment.approvalThreshold` the voucher
 *                           is PENDING_APPROVAL and holds that amount; at or below it the voucher is booked at once. With the
 *                           default of 0 every payment needs one approver (the owner's answer to OQ-05, D-18).
 *   approveExpensePayment   High Rank books a waiting voucher; never the person who prepared it (SoD-04).
 *   rejectExpensePayment    release what it holds, with a reason.
 *
 * Booking is PR-12: Dr Accounts Payable / Cr the payment account's ledger account, through the register, in the same
 * transaction that moves `expenses.paidTotal`. Two simultaneous payments of the same expense race for one claim on the expense
 * row (it is locked, and the claim also checks the totals it read); the second finds nothing left. The database refuses an
 * overpayment too (`expenses_payment_totals`).
 *
 * Only while finance.v2.expenses AND finance.v2.accountsRegistry are on. Cheques wait for P7.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { Expense, ExpensePayment, PaymentMethod, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, uploadFile } from '@/lib/storage'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { assertRegistryOn, createMappingResolver } from '@/server/services/accountMappingService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { get as getSetting, isFinanceV2 } from '@/server/services/settingsService'
import { add, gt, lt, money, sub, toNumber, ZERO } from '@/lib/money'
import { SETTING_KEYS } from '@shared/types/settings'
import type { RecordExpensePaymentInput } from '@shared/schemas/finance'

/** The `sequence_counters` key of voucher numbers (EPV-2026-000001); scope is the year of the payment date. */
export const VOUCHER_COUNTER_KEY = 'EPV'
/** The owner type written on `financial_evidence` rows of a voucher. */
export const PAYMENT_EVIDENCE_OWNER = 'EXPENSE_PAYMENT'

export interface PaymentUpload {
  buffer: Buffer
  originalname: string
  mimetype: string
}

export interface PaymentOptions {
  idempotency?: IdempotencyContext
}

/** A reference compared without case, spaces or punctuation, so "TT 123-45" and "tt12345" are the same transfer slip (UQ-24). */
export function normalizeReference(reference: string | undefined | null): string | null {
  const text = (reference ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return text === '' ? null : text
}

export function formatVoucherNumber(year: number, sequence: number): string {
  return `EPV-${year}-${String(sequence).padStart(6, '0')}`
}

async function assertSwitchedOn(): Promise<void> {
  await assertRegistryOn()
  if (!(await isFinanceV2('expenses'))) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Payment vouchers are not switched on yet. Ask the owner to turn on "Expenses" under Settings → Finance → Rollout.',
    )
  }
}

async function lockRow(tx: FinancialTx, table: 'expenses' | 'expense_payments', id: string): Promise<void> {
  if (table === 'expenses') await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${id} FOR UPDATE`
  else await tx.$queryRaw`SELECT "id" FROM "expense_payments" WHERE "id" = ${id} FOR UPDATE`
}

const outstandingOf = (expense: Pick<Expense, 'amount' | 'paidTotal' | 'heldTotal'>) =>
  sub(sub(expense.amount, expense.paidTotal), expense.heldTotal)

/**
 * Move an expense's totals, checking the totals it still has: the claim of a payment. Under the row lock it cannot fail
 * unless the code is wrong; it is the second line of defence after the lock.
 * `paidAt` is set when the last kwacha is paid and cleared when a reversal makes the expense owed again, so the debts
 * list and the reports that read the payment date agree with the totals.
 */
export async function claimTotals(
  tx: FinancialTx,
  expense: Pick<Expense, 'id' | 'amount' | 'paidTotal' | 'heldTotal'>,
  change: { heldDelta?: Prisma.Decimal; paidDelta?: Prisma.Decimal },
  settled?: { at: Date; byUid: string },
): Promise<void> {
  const held = add(expense.heldTotal, change.heldDelta ?? ZERO)
  const paid = add(expense.paidTotal, change.paidDelta ?? ZERO)
  const paymentStatus = paid.isZero() ? 'UNPAID' : paid.comparedTo(expense.amount) === 0 ? 'PAID' : 'PARTIALLY_PAID'
  const claim = await tx.expense.updateMany({
    where: { id: expense.id, status: 'APPROVED', paidTotal: expense.paidTotal, heldTotal: expense.heldTotal },
    data: {
      heldTotal: held, paidTotal: paid, paymentStatus, version: { increment: 1 },
      ...(paymentStatus !== 'PAID' ? { paidAt: null, paidByUid: null } : settled ? { paidAt: settled.at, paidByUid: settled.byUid } : {}),
    },
  })
  if (claim.count !== 1) {
    throw new FinancialError('STATE_CONFLICT', 409, 'This expense was changed by someone else while you were paying it. Refresh and try again.')
  }
  // [P4-06] The supplier invoice this expense came from is PAID once the expense is (SM-07).
  if (paymentStatus === 'PAID') {
    await tx.supplierInvoice.updateMany({ where: { status: 'APPROVED', expense: { is: { id: expense.id } } }, data: { status: 'PAID' } })
  }
}

/** Book a voucher (PR-12). The payment account's own ledger account is credited; the payable is cleared. */
async function bookVoucher(
  tx: FinancialTx,
  payment: ExpensePayment,
  expense: Expense,
  actor: { uid: string; role: string },
  approvedByUid: string | null,
  idempotency: IdempotencyContext | undefined,
): Promise<string> {
  const account = await tx.financialAccount.findUnique({
    where: { id: payment.financialAccountId },
    select: { displayName: true, ledgerAccount: { select: { code: true } } },
  })
  if (!account) throw new FinancialError('VALIDATION_ERROR', 400, 'That payment account does not exist.')
  const accounts = createMappingResolver(tx)
  const amount = toNumber(payment.amount)
  const registered = await financialRegister.recordAndPost(
    tx,
    {
      type: 'EXPENSE_PAYMENT',
      sourceType: 'EXPENSE_PAYMENT',
      sourceId: payment.id,
      eventKey: 'PAYMENT',
      direction: 'OUT',
      amount: payment.amount,
      occurredAt: payment.paidAt,
      actorUid: actor.uid,
      actorRole: actor.role,
      approvedByUid,
      financialAccountId: payment.financialAccountId,
      ...(payment.supplierId
        ? { partyType: 'SUPPLIER' as const, partyId: payment.supplierId }
        : expense.supplierId ? { partyType: 'SUPPLIER' as const, partyId: expense.supplierId } : {}),
      idempotency,
    },
    {
      reference: payment.voucherNumber,
      description: `Payment ${payment.voucherNumber}, ${expense.description}`,
      lines: [
        { accountCode: await accounts.code('LIAB.AP'), debit: amount, description: 'Clear payable' },
        { accountCode: account.ledgerAccount.code, credit: amount, description: `Paid from ${account.displayName}` },
      ],
    },
  )
  return registered.transactionId
}

// ─────────────────────────────────────────────────────────────────────────────
// RECORD
// ─────────────────────────────────────────────────────────────────────────────

export async function recordExpensePayment(
  expenseId: string,
  input: RecordExpensePaymentInput,
  file: PaymentUpload,
  actorUid: string,
  actorRole: string,
  options: PaymentOptions = {},
): Promise<ExpensePayment> {
  await assertSwitchedOn()
  const paidAt = new Date(input.paidAt)
  if (Number.isNaN(paidAt.getTime())) throw new FinancialError('VALIDATION_ERROR', 400, 'Enter the date of the payment.')
  if (paidAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'A payment cannot be dated in the future.')
  }
  const reference = input.reference?.trim() || undefined
  if (input.method !== 'CASH' && !reference) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Give the reference of the transfer, wallet message or card slip.')
  }
  const amount = money(input.amount)

  // Look before uploading, so a file is not stored for a payment that cannot happen.
  const before = await prisma.expense.findUnique({ where: { id: expenseId }, select: { status: true } })
  if (!before) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
  if (before.status !== 'APPROVED') {
    throw new FinancialError('STATE_CONFLICT', 409, 'Only an approved expense can be paid.')
  }
  assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')
  const threshold = await getSetting(SETTING_KEYS.FINANCE_EXPENSE_PAYMENT_APPROVAL_THRESHOLD)
  const needsApproval = gt(amount, threshold)
  const paymentId = crypto.randomUUID()

  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    await lockRow(tx, 'expenses', expenseId)
    const expense = await tx.expense.findUnique({ where: { id: expenseId } })
    if (!expense) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
    if (expense.status !== 'APPROVED') throw new FinancialError('STATE_CONFLICT', 409, 'Only an approved expense can be paid.')

    const outstanding = outstandingOf(expense)
    if (gt(amount, outstanding)) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        outstanding.isZero()
          ? 'This expense is already paid, or fully covered by vouchers waiting for approval.'
          : `Only MWK ${toNumber(outstanding).toFixed(2)} of this expense is still unpaid; the payment is ${toNumber(amount).toFixed(2)}.`,
        { outstanding: toNumber(outstanding), amount: toNumber(amount) },
      )
    }

    // The payment account: active, allowed for this kind of payment and this method, in the school's currency.
    const use = expense.supplierId ? 'PAY_SUPPLIERS' : 'PAY_EXPENSES'
    const account = await tx.financialAccount.findUnique({
      where: { id: input.financialAccountId },
      select: { status: true, currency: true, allowedUses: true, supportedMethods: true },
    })
    if (!account || account.status !== 'ACTIVE') {
      throw new FinancialError('VALIDATION_ERROR', 400, 'Choose an active payment account.')
    }
    if (!account.allowedUses.includes(use) && !account.allowedUses.includes('PAY_EXPENSES')) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'That payment account is not allowed to pay expenses.')
    }
    if (!account.supportedMethods.includes(input.method as PaymentMethod)) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'That payment account does not take this payment method.')
    }
    if (account.currency !== 'MWK') {
      throw new FinancialError('VALIDATION_ERROR', 400, 'Only payment accounts in Malawi Kwacha can pay expenses.')
    }

    const referenceNormalized = normalizeReference(reference)
    if (referenceNormalized) {
      const used = await tx.expensePayment.findFirst({
        where: {
          financialAccountId: input.financialAccountId, referenceNormalized,
          status: { in: ['PENDING_APPROVAL', 'RECORDED'] },
        },
        select: { voucherNumber: true },
      })
      if (used) {
        throw new FinancialError(
          'DUPLICATE', 409,
          `That reference is already used by voucher ${used.voucherNumber} on this payment account.`,
          { voucherNumber: used.voucherNumber },
        )
      }
    }

    const supplier = expense.supplierId
      ? await tx.supplier.findUnique({ where: { id: expense.supplierId }, select: { name: true } })
      : null
    const payeeName = input.payeeName ?? supplier?.name ?? expense.payeeName
    if (!payeeName) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'Say who is being paid (the expense has no supplier or payee name).')
    }

    const evidence = await tx.financialEvidence.create({
      data: {
        ownerType: PAYMENT_EVIDENCE_OWNER, ownerId: paymentId, kind: input.evidenceKind,
        fileKey: stored.fileId, fileName: file.originalname, mimeType: file.mimetype,
        sizeBytes: file.buffer.length, sha256, uploadedByUid: actorUid,
      },
    })
    const voucherNumber = formatVoucherNumber(paidAt.getUTCFullYear(), await nextNumber(tx, VOUCHER_COUNTER_KEY, paidAt.getUTCFullYear()))
    let payment = await tx.expensePayment.create({
      data: {
        id: paymentId, voucherNumber, supplierId: expense.supplierId, payeeName, amount,
        method: input.method as PaymentMethod, financialAccountId: input.financialAccountId,
        reference: reference ?? null, referenceNormalized, paidAt, status: 'PENDING_APPROVAL',
        preparedByUid: actorUid, evidenceId: evidence.id,
      },
    })
    await tx.expensePaymentAllocation.create({ data: { expensePaymentId: payment.id, expenseId, amount } })

    let registerId: string | undefined
    if (needsApproval) {
      await claimTotals(tx, expense, { heldDelta: amount })
    } else {
      // At or below the limit: no approver is needed (the default limit of 0 means this branch is never taken).
      registerId = await bookVoucher(tx, payment, expense, { uid: actorUid, role: actorRole }, null, options.idempotency)
      await claimTotals(tx, expense, { paidDelta: amount }, { at: paidAt, byUid: actorUid })
      payment = await tx.expensePayment.update({
        where: { id: payment.id }, data: { status: 'RECORDED', financialTransactionId: registerId },
      })
    }
    await auditService.recordFinancial(tx, {
      action: needsApproval ? 'finance.expense_payment_prepared' : 'finance.expense_payment_recorded',
      entityType: 'ExpensePayment', entityId: payment.id, actorUid, actorRole,
      ...(registerId ? { financialTransactionId: registerId } : {}),
      after: {
        voucherNumber, expenseId, amount: toNumber(amount), method: input.method, financialAccountId: input.financialAccountId,
        status: payment.status, evidenceId: evidence.id, sha256,
      },
    })
    return payment
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVE / REJECT
// ─────────────────────────────────────────────────────────────────────────────

async function loadWaiting(tx: FinancialTx, paymentId: string): Promise<{ payment: ExpensePayment; expense: Expense }> {
  await lockRow(tx, 'expense_payments', paymentId)
  const payment = await tx.expensePayment.findUnique({ where: { id: paymentId }, include: { allocations: true } })
  if (!payment) throw new FinancialError('NOT_FOUND', 404, 'Payment voucher not found.')
  if (payment.status !== 'PENDING_APPROVAL') {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      payment.status === 'RECORDED' ? 'This voucher has already been approved.' : `This voucher is ${payment.status.toLowerCase().replace('_', ' ')}.`,
      { status: payment.status },
    )
  }
  const allocation = payment.allocations[0]
  if (!allocation) throw new FinancialError('STATE_CONFLICT', 409, 'This voucher pays no expense.')
  await lockRow(tx, 'expenses', allocation.expenseId)
  const expense = await tx.expense.findUnique({ where: { id: allocation.expenseId } })
  if (!expense) throw new FinancialError('NOT_FOUND', 404, 'Expense not found.')
  return { payment, expense }
}

export async function approveExpensePayment(
  paymentId: string, actorUid: string, actorRole: string, options: PaymentOptions = {},
): Promise<ExpensePayment> {
  await assertSwitchedOn()
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const { payment, expense } = await loadWaiting(tx, paymentId)
    assertSegregation(
      'SoD-04', await resolvePerson(tx, actorUid), await resolvePerson(tx, payment.preparedByUid),
      'You prepared this payment, so another approver must approve it.',
    )
    // [P9-07] Claim first, so a second approval stops before it books anything. The status moves only together with the
    // register row, because the database refuses a RECORDED voucher without one (expense_payments_recorded_has_register).
    const claim = await tx.expensePayment.updateMany({
      where: { id: paymentId, status: 'PENDING_APPROVAL', approvedByUid: null },
      data: { approvedByUid: actorUid, approvedAt: new Date() },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This voucher has already been decided.')
    const registerId = await bookVoucher(tx, payment, expense, { uid: actorUid, role: actorRole }, actorUid, options.idempotency)
    const saved = await tx.expensePayment.update({ where: { id: paymentId }, data: { status: 'RECORDED', financialTransactionId: registerId } })
    await claimTotals(
      tx, expense, { heldDelta: payment.amount.negated(), paidDelta: payment.amount }, { at: payment.paidAt, byUid: actorUid },
    )
    await auditService.recordFinancial(tx, {
      action: 'finance.expense_payment_approved', entityType: 'ExpensePayment', entityId: paymentId, actorUid, actorRole,
      financialTransactionId: registerId,
      before: { status: 'PENDING_APPROVAL' }, after: { status: 'RECORDED', amount: toNumber(payment.amount), expenseId: expense.id },
    })
    return saved
  })
}

export async function rejectExpensePayment(
  paymentId: string, reason: string, actorUid: string, actorRole: string, options: PaymentOptions = {},
): Promise<ExpensePayment> {
  const why = reason.trim()
  if (!why) throw new FinancialError('VALIDATION_ERROR', 400, 'Give a reason for rejecting this voucher.')
  await assertSwitchedOn()
  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const { payment, expense } = await loadWaiting(tx, paymentId)
    const claim = await tx.expensePayment.updateMany({
      where: { id: paymentId, status: 'PENDING_APPROVAL' },
      data: { status: 'REJECTED', decisionReason: why },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This voucher has already been decided.')
    await claimTotals(tx, expense, { heldDelta: payment.amount.negated() })
    const saved = await tx.expensePayment.findUniqueOrThrow({ where: { id: paymentId } })
    await auditService.recordFinancial(tx, {
      action: 'finance.expense_payment_rejected', entityType: 'ExpensePayment', entityId: paymentId, actorUid, actorRole, reason: why,
      before: { status: 'PENDING_APPROVAL' }, after: { status: 'REJECTED', amount: toNumber(payment.amount), expenseId: expense.id },
    })
    return saved
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

const VIEW = {
  id: true, voucherNumber: true, payeeName: true, amount: true, method: true, financialAccountId: true, reference: true,
  paidAt: true, status: true, preparedByUid: true, approvedByUid: true, approvedAt: true, decisionReason: true,
  evidenceId: true, financialTransactionId: true, createdAt: true,
  allocations: { select: { expenseId: true, amount: true } },
} as const

export async function listExpensePayments(expenseId: string) {
  return prisma.expensePayment.findMany({
    where: { allocations: { some: { expenseId } } }, orderBy: { createdAt: 'desc' }, select: VIEW,
  })
}

export async function listPaymentsByStatus(status: 'PENDING_APPROVAL' | 'RECORDED' | 'REJECTED' | 'REVERSED') {
  return prisma.expensePayment.findMany({ where: { status }, orderBy: { createdAt: 'desc' }, take: 200, select: VIEW })
}

/** What an expense still owes: its amount less recorded payments and vouchers waiting for approval. */
export function outstandingAmount(expense: Pick<Expense, 'amount' | 'paidTotal' | 'heldTotal'>): number {
  const left = outstandingOf(expense)
  return lt(left, ZERO) ? 0 : toNumber(left)
}
