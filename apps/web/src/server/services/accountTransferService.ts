/**
 * apps/web/src/server/services/accountTransferService.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Finance Hardening Plan P7-01 (Part 3 §13; SM-16; PR-26, PR-34; CHK-16, INV-19; Part 4 §11.1; SoD-10; OQ-05, OQ-13).
 * [PURPOSE]: Money moving between two of the school's own payment accounts: a mobile-money settlement to the bank, a
 *   cash deposit, a withdrawal, funding a wallet, clearing a cheque. A wallet receipt is never treated as a bank
 *   deposit; only a transfer moves it.
 *
 *   create    Finance says from where, to where, how much and the fee expected. Above
 *             `finance.transfer.approvalThreshold` (0 = always) it waits for High Rank.
 *   approve   High Rank, never the person who started it. No money moves yet.
 *   send      Finance records that the money left, with the reference. A transfer that arrives at once is posted and
 *             completed here (PR-26 direct). One that takes time goes to "in transit" (Dr in transit / Cr source).
 *   receive   Finance records what arrived. The difference is the provider's fee (Dr destination, Dr charges / Cr in
 *             transit), so sent = received + fee always (INV-19).
 *   cancel    Finance withdraws it before any money moved.
 *   reverse   High Rank undoes a sent or completed transfer: every register entry is reversed once.
 *
 * Every change is a claim on the expected status inside one transaction; the financial audit row is written last.
 */
import 'server-only'
import type { AccountTransfer, FinancialAccountCategory, Prisma } from '@prisma/client'
import { paidAtInstant } from '@/lib/businessDay'
import { add, gt, lt, money, percentOf, round2, sub, toNumber, ZERO, type MoneyLike } from '@/lib/money'
import { prisma } from '@/lib/prisma'
import {
  FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext,
} from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import { assertRegistryOn, createMappingResolver } from '@/server/services/accountMappingService'
import * as auditService from '@/server/services/auditService'
import { assertDateOpen } from '@/server/services/financialPeriodService'
import * as register from '@/server/services/financialRegisterService'
import type { PostingPlan } from '@/server/services/financialRegisterService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { normaliseReference } from '@/server/services/paymentV2Service'
import * as settingsService from '@/server/services/settingsService'
import { lookupNames } from '@/server/services/approvals/helpers'
import { maskAccountNumber } from '@/server/lib/fieldCrypto'
import { SETTING_KEYS } from '@shared/types/settings'
import { schoolDayOf } from '@shared/utils/assignment'
import type {
  AccountTransferKind, AccountTransferStatus, CreateAccountTransferInput, ReceiveAccountTransferInput,
  SendAccountTransferInput,
} from '@shared/schemas/finance'

export const TRANSFER_COUNTER_KEY = 'TRF'
/** A transfer that still has money to move. An account with one of these cannot be archived. */
export const OPEN_TRANSFER_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT'] as const
const DEAD_STATUSES = ['REJECTED', 'CANCELLED', 'REVERSED'] as const

export function formatTransferNumber(year: number, sequence: number): string {
  return `TRF-${year}-${String(sequence).padStart(5, '0')}`
}

/** Cash control (transfers, statements, reconciliation, cash counts) waits for both switches. */
export async function assertCashControlOn(): Promise<void> {
  await assertRegistryOn()
  if (!(await settingsService.isFinanceV2('reconciliation'))) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Cash control is not switched on yet. Ask the owner to turn on "Cash control" under Settings → Finance → Rollout.',
    )
  }
}

// ─── PURE RULES ──────────────────────────────────────────────────────────────

export interface KindAccount {
  category: FinancialAccountCategory | string
  supportedMethods: readonly string[]
}

/** What the movement is, read from the two accounts so a screen cannot mislabel it. */
export function transferKindFor(from: KindAccount, to: KindAccount): AccountTransferKind {
  if (from.category === 'CLEARING') return from.supportedMethods.includes('CHEQUE') ? 'CHEQUE_CLEARING' : 'SETTLEMENT'
  if (from.category === 'MOBILE_MONEY' && to.category === 'BANK') return 'SETTLEMENT'
  if (from.category === 'CASH' && to.category !== 'CASH') return 'CASH_DEPOSIT'
  if (to.category === 'CASH' && from.category !== 'CASH') return 'CASH_WITHDRAWAL'
  return 'FUNDING'
}

/** The fee the source account's own rule expects for this amount (a percentage, a flat charge, or both). */
export function expectedFeeOf(rule: unknown, amount: MoneyLike) {
  const r = (rule ?? {}) as { percent?: number; flatAmount?: number }
  const percentage = typeof r.percent === 'number' ? percentOf(amount, r.percent) : ZERO
  return round2(add(percentage, typeof r.flatAmount === 'number' ? r.flatAmount : ZERO))
}

interface Leg {
  reference: string
  description: string
  fromCode: string
  toCode: string
  transitCode: string
  chargesCode: string
  fromAccountId: string
  toAccountId: string
  amountSent: MoneyLike
  amountReceived?: MoneyLike
}

/** PR-26, money that arrives at once: Dr destination (received) + Dr charges (fee) / Cr source (sent). */
export function directTransferPlan(leg: Leg): PostingPlan {
  const sent = round2(leg.amountSent)
  const received = round2(leg.amountReceived ?? sent)
  const fee = sub(sent, received)
  return {
    reference: leg.reference,
    description: leg.description,
    lines: [
      { accountCode: leg.toCode, debit: toNumber(received), financialAccountId: leg.toAccountId, memo: leg.description },
      ...(gt(fee, ZERO) ? [{ accountCode: leg.chargesCode, debit: toNumber(fee), memo: `Charge on ${leg.reference}` }] : []),
      { accountCode: leg.fromCode, credit: toNumber(sent), financialAccountId: leg.fromAccountId, memo: leg.description },
    ],
  }
}

/** PR-26 in transit, first leg: Dr transfers in transit / Cr source. */
export function sendTransferPlan(leg: Leg): PostingPlan {
  const sent = toNumber(round2(leg.amountSent))
  return {
    reference: leg.reference,
    description: `${leg.description} (sent)`,
    lines: [
      { accountCode: leg.transitCode, debit: sent, memo: leg.description },
      { accountCode: leg.fromCode, credit: sent, financialAccountId: leg.fromAccountId, memo: leg.description },
    ],
  }
}

/** PR-26 in transit, second leg: Dr destination + Dr charges / Cr transfers in transit. */
export function receiveTransferPlan(leg: Leg): PostingPlan {
  const sent = round2(leg.amountSent)
  const received = round2(leg.amountReceived ?? sent)
  const fee = sub(sent, received)
  return {
    reference: leg.reference,
    description: `${leg.description} (received)`,
    lines: [
      { accountCode: leg.toCode, debit: toNumber(received), financialAccountId: leg.toAccountId, memo: leg.description },
      ...(gt(fee, ZERO) ? [{ accountCode: leg.chargesCode, debit: toNumber(fee), memo: `Charge on ${leg.reference}` }] : []),
      { accountCode: leg.transitCode, credit: toNumber(sent), memo: leg.description },
    ],
  }
}

// ─── LOADING AND CHECKS ──────────────────────────────────────────────────────

const ACCOUNT_FIELDS = {
  id: true, displayName: true, category: true, status: true, currency: true, allowedUses: true, supportedMethods: true,
  expectedFeeRule: true, ledgerAccount: { select: { code: true } },
} satisfies Prisma.FinancialAccountSelect

type TransferAccount = Prisma.FinancialAccountGetPayload<{ select: typeof ACCOUNT_FIELDS }>

async function lockTransfer(tx: FinancialTx, id: string): Promise<AccountTransfer> {
  await tx.$queryRaw`SELECT "id" FROM "account_transfers" WHERE "id" = ${id} FOR UPDATE`
  const row = await tx.accountTransfer.findUnique({ where: { id } })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That transfer does not exist.')
  return row
}

/**
 * Both accounts, held against change (a shared row lock) until the transfer is written, so neither can be switched off
 * under it. Shared, so postings and other transfers on the same accounts are not made to wait.
 */
async function lockAccounts(tx: FinancialTx, fromId: string, toId: string): Promise<{ from: TransferAccount; to: TransferAccount }> {
  for (const id of [fromId, toId].sort()) {
    await tx.$queryRaw`SELECT "id" FROM "financial_accounts" WHERE "id" = ${id} FOR SHARE`
  }
  const rows = await tx.financialAccount.findMany({ where: { id: { in: [fromId, toId] } }, select: ACCOUNT_FIELDS })
  const from = rows.find((row) => row.id === fromId)
  const to = rows.find((row) => row.id === toId)
  if (!from || !to) throw new FinancialError('NOT_FOUND', 404, 'That payment account does not exist.')
  return { from, to }
}

function assertUsable(account: TransferAccount): void {
  if (account.status !== 'ACTIVE') {
    throw new FinancialError('ACCOUNT_INACTIVE', 422, `${account.displayName} is not active, so money cannot be moved through it.`)
  }
  if (!account.allowedUses.includes('TRANSFERS')) {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} is not set up for transfers.`)
  }
  if (account.currency !== 'MWK') {
    throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, `${account.displayName} holds ${account.currency}. Transfers are made in MWK.`)
  }
}

async function assertReferenceFree(tx: FinancialTx, fromAccountId: string, normalised: string | null, exceptId: string | null): Promise<void> {
  if (!normalised) return
  const other = await tx.accountTransfer.findFirst({
    where: {
      fromAccountId, sentReferenceNormalized: normalised, status: { notIn: [...DEAD_STATUSES] },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { transferNumber: true },
  })
  if (other) {
    throw new FinancialError(
      'DUPLICATE_REFERENCE', 409,
      `Transfer ${other.transferNumber} already uses that reference on this account.`,
      { transferNumber: other.transferNumber },
    )
  }
}

/** The unique index on a live sent reference is the last word when two requests raced past the check above. */
function referenceRace(err: unknown): never {
  const known = err as { code?: unknown; meta?: { target?: unknown } } | null
  if (known?.code === 'P2002' && String(known.meta?.target ?? '').includes('sent')) {
    throw new FinancialError('DUPLICATE_REFERENCE', 409, 'Another transfer from this account already uses that reference.')
  }
  throw err
}

/** A day typed by a person: not in the future, not before the floor, and in a period that takes postings. */
async function assertMovementDay(tx: FinancialTx, day: string, instant: Date, floor: string | null, now: Date): Promise<void> {
  if (day > schoolDayOf(now)) throw new FinancialError('VALIDATION_ERROR', 422, 'The date cannot be in the future.')
  if (floor && day < floor) throw new FinancialError('VALIDATION_ERROR', 422, 'Money cannot arrive before the day it was sent.')
  await assertDateOpen(tx, instant)
}

function assertReceivedWithinSent(received: MoneyLike, sent: MoneyLike): void {
  if (gt(received, sent)) {
    throw new FinancialError(
      'VALIDATION_ERROR', 422,
      'More cannot arrive than was sent. If the account received extra money, record it on its own.',
    )
  }
}

function claimed(count: number): void {
  if (count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This transfer was changed by someone else. Reload it and try again.')
}

function wrongState(transfer: AccountTransfer, doing: string): FinancialError {
  const now = transfer.status.toLowerCase().replace('_', ' ')
  return new FinancialError('STATE_CONFLICT', 409, `This transfer is ${now}, so it cannot be ${doing}.`)
}

async function ledgerCodes(tx: FinancialTx) {
  const resolver = createMappingResolver(tx)
  const [transitCode, chargesCode] = await Promise.all([resolver.code('ASSET.IN_TRANSIT'), resolver.code('EXPENSE.BANK_CHARGES')])
  return { transitCode, chargesCode }
}

function legOf(transfer: AccountTransfer, from: TransferAccount, to: TransferAccount, codes: { transitCode: string; chargesCode: string }, amountReceived?: MoneyLike): Leg {
  if (!from.ledgerAccount || !to.ledgerAccount) {
    throw new FinancialError('NOT_CONFIGURED', 422, 'Both accounts need a ledger account before money can move between them.')
  }
  return {
    reference: transfer.transferNumber,
    description: `Transfer ${transfer.transferNumber}: ${from.displayName} to ${to.displayName}`,
    fromCode: from.ledgerAccount.code, toCode: to.ledgerAccount.code, ...codes,
    fromAccountId: from.id, toAccountId: to.id, amountSent: transfer.amountSent, amountReceived,
  }
}

// ─── CREATE ──────────────────────────────────────────────────────────────────

export async function createTransfer(
  input: CreateAccountTransferInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const amountSent = round2(input.amountSent)
  if (input.fromAccountId === input.toAccountId) {
    throw new FinancialError('VALIDATION_ERROR', 422, 'Choose two different accounts.')
  }
  const threshold = await settingsService.get(SETTING_KEYS.FINANCE_TRANSFER_APPROVAL_THRESHOLD)
  const needsApproval = gt(amountSent, threshold)
  const reference = input.sentReference?.trim() || null
  const referenceNormalized = normaliseReference(reference)

  const id = await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const { from, to } = await lockAccounts(tx, input.fromAccountId, input.toAccountId)
    assertUsable(from)
    assertUsable(to)
    if (to.category === 'CLEARING') {
      throw new FinancialError('ACCOUNT_INCOMPATIBLE', 422, 'Money reaches a clearing account only when it is received, not by a transfer.')
    }
    const expectedFee = input.expectedFeeAmount === undefined
      ? expectedFeeOf(from.expectedFeeRule, amountSent)
      : round2(input.expectedFeeAmount)
    if (!lt(expectedFee, amountSent)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'The fee must be smaller than the amount sent.')
    }
    await assertReferenceFree(tx, from.id, referenceNormalized, null)

    const year = Number(schoolDayOf(now).slice(0, 4))
    const transferNumber = formatTransferNumber(year, await nextNumber(tx, TRANSFER_COUNTER_KEY, year))
    const transfer = await tx.accountTransfer.create({
      data: {
        transferNumber,
        kind: transferKindFor(from, to),
        fromAccountId: from.id,
        toAccountId: to.id,
        amountSent: amountSent.toFixed(2),
        expectedFeeAmount: expectedFee.toFixed(2),
        inTransit: input.inTransit,
        sentReference: reference,
        sentReferenceNormalized: referenceNormalized,
        note: input.note?.trim() || null,
        status: needsApproval ? 'PENDING_APPROVAL' : 'APPROVED',
        initiatedByUid: actorUid,
        initiatedAt: now,
        ...(needsApproval ? {} : { approvedAt: now }),
      },
    }).catch(referenceRace)
    await auditService.recordFinancial(tx, {
      action: 'finance.transfer_created', entityType: 'AccountTransfer', entityId: transfer.id, actorUid, actorRole,
      after: {
        transferNumber, kind: transfer.kind, fromAccountId: from.id, toAccountId: to.id, amountSent: toNumber(amountSent),
        expectedFeeAmount: toNumber(expectedFee), inTransit: input.inTransit, status: transfer.status,
      },
    })
    return transfer.id
  })
  return getTransfer(id)
}

// ─── APPROVE, REJECT, CANCEL ─────────────────────────────────────────────────

export async function approveTransfer(
  id: string,
  actorUid: string,
  actorRole: string,
  notes?: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const transfer = await lockTransfer(tx, id)
    const [actor, initiator] = await Promise.all([resolvePerson(tx, actorUid), resolvePerson(tx, transfer.initiatedByUid)])
    assertSegregation('SoD-10', actor, initiator, 'You started this transfer, so someone else must approve it.')
    if (transfer.status !== 'PENDING_APPROVAL') throw wrongState(transfer, 'approved')
    const claim = await tx.accountTransfer.updateMany({
      where: { id, status: 'PENDING_APPROVAL' },
      data: { status: 'APPROVED', approvedByUid: actorUid, approvedAt: now, approvalNote: notes?.trim() || null, version: { increment: 1 } },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.transfer_approved', entityType: 'AccountTransfer', entityId: id, actorUid, actorRole,
      after: { transferNumber: transfer.transferNumber, amountSent: toNumber(transfer.amountSent), initiatedByUid: transfer.initiatedByUid },
      reason: notes?.trim() || undefined,
    })
  })
  return getTransfer(id)
}

async function closeTransfer(
  id: string,
  how: 'REJECTED' | 'CANCELLED',
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date },
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  const open: AccountTransferStatus[] = how === 'REJECTED' ? ['PENDING_APPROVAL'] : ['PENDING_APPROVAL', 'APPROVED']
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const transfer = await lockTransfer(tx, id)
    if (how === 'REJECTED' && transfer.initiatedByUid === actorUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You started this transfer. Withdraw it instead of rejecting it.')
    }
    if (!open.includes(transfer.status)) throw wrongState(transfer, how === 'REJECTED' ? 'rejected' : 'withdrawn')
    const claim = await tx.accountTransfer.updateMany({
      where: { id, status: transfer.status },
      data: { status: how, closedByUid: actorUid, closedAt: now, closedReason: why, version: { increment: 1 } },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: `finance.transfer_${how.toLowerCase()}`, entityType: 'AccountTransfer', entityId: id, actorUid, actorRole,
      before: { status: transfer.status }, after: { status: how, transferNumber: transfer.transferNumber }, reason: why,
    })
  })
  return getTransfer(id)
}

export function rejectTransfer(id: string, reason: string, actorUid: string, actorRole: string, opts: { idempotency?: IdempotencyContext; now?: Date } = {}) {
  return closeTransfer(id, 'REJECTED', reason, actorUid, actorRole, opts)
}

export function cancelTransfer(id: string, reason: string, actorUid: string, actorRole: string, opts: { idempotency?: IdempotencyContext; now?: Date } = {}) {
  return closeTransfer(id, 'CANCELLED', reason, actorUid, actorRole, opts)
}

// ─── SEND ────────────────────────────────────────────────────────────────────

export async function sendTransfer(
  id: string,
  input: SendAccountTransferInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const sentAtInstant = paidAtInstant(input.sentDate, now)
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const transfer = await lockTransfer(tx, id)
    if (transfer.status !== 'APPROVED') throw wrongState(transfer, 'sent')
    if (transfer.inTransit && (input.amountReceived !== undefined || input.receivedReference)) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'This transfer takes time to arrive. Record what arrived when it gets there.')
    }
    const { from, to } = await lockAccounts(tx, transfer.fromAccountId, transfer.toAccountId)
    assertUsable(from)
    assertUsable(to)
    await assertMovementDay(tx, input.sentDate, sentAtInstant, null, now)

    const sentReference = input.sentReference?.trim() || transfer.sentReference
    const receivedReference = input.receivedReference?.trim() || null
    const bothCash = from.category === 'CASH' && to.category === 'CASH'
    // Money in transit needs the reference it left with; cash taken to the bank gets its slip number on arrival.
    const missing = transfer.inTransit
      ? from.category !== 'CASH' && !sentReference
      : !bothCash && !sentReference && !receivedReference
    if (missing) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Enter the bank, mobile money or deposit slip reference of this transfer.')
    }
    const sentReferenceNormalized = normaliseReference(sentReference)
    await assertReferenceFree(tx, from.id, sentReferenceNormalized, id)

    const codes = await ledgerCodes(tx)
    const event = {
      type: 'ACCOUNT_TRANSFER' as const, sourceType: 'ACCOUNT_TRANSFER' as const, sourceId: id, direction: 'INTERNAL' as const,
      amount: transfer.amountSent, occurredAt: sentAtInstant, actorUid, actorRole,
      approvedByUid: transfer.approvedByUid, financialAccountId: from.id, idempotency: opts.idempotency,
    }
    const sent = { sentReference, sentReferenceNormalized, valueDate: sentAtInstant, sentByUid: actorUid, sentAt: now }

    let transactionId: string
    let data: Prisma.AccountTransferUncheckedUpdateManyInput
    if (transfer.inTransit) {
      const posted = await register.recordAndPost(tx, { ...event, eventKey: 'SEND' }, sendTransferPlan(legOf(transfer, from, to, codes)))
      transactionId = posted.transactionId
      data = { ...sent, status: 'IN_TRANSIT', sendTransactionId: transactionId }
    } else {
      const received = input.amountReceived === undefined
        ? sub(transfer.amountSent, transfer.expectedFeeAmount)
        : round2(input.amountReceived)
      assertReceivedWithinSent(received, transfer.amountSent)
      const posted = await register.recordAndPost(tx, { ...event, eventKey: 'TRANSFER' }, directTransferPlan(legOf(transfer, from, to, codes, received)))
      transactionId = posted.transactionId
      data = {
        ...sent,
        status: 'COMPLETED',
        sendTransactionId: transactionId,
        amountReceived: received.toFixed(2),
        feeAmount: sub(transfer.amountSent, received).toFixed(2),
        receivedReference,
        receivedReferenceNormalized: normaliseReference(receivedReference),
        receivedDate: sentAtInstant,
        completedByUid: actorUid,
        completedAt: now,
      }
    }
    const claim = await tx.accountTransfer
      .updateMany({ where: { id, status: 'APPROVED' }, data: { ...data, version: { increment: 1 } } })
      .catch(referenceRace)
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: transfer.inTransit ? 'finance.transfer_sent' : 'finance.transfer_completed',
      entityType: 'AccountTransfer', entityId: id, actorUid, actorRole, financialTransactionId: transactionId,
      before: { status: 'APPROVED' },
      after: {
        status: data.status, transferNumber: transfer.transferNumber, amountSent: toNumber(transfer.amountSent),
        ...(transfer.inTransit ? {} : { amountReceived: String(data.amountReceived), feeAmount: String(data.feeAmount) }),
        sentReference, sentDate: input.sentDate,
      },
    })
  })
  return getTransfer(id)
}

// ─── RECEIVE ─────────────────────────────────────────────────────────────────

export async function receiveTransfer(
  id: string,
  input: ReceiveAccountTransferInput,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const receivedAt = paidAtInstant(input.receivedDate, now)
  const received = round2(input.amountReceived)
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const transfer = await lockTransfer(tx, id)
    if (transfer.status !== 'IN_TRANSIT') throw wrongState(transfer, 'received')
    // The destination may have been switched off since: the money has still arrived there.
    const { from, to } = await lockAccounts(tx, transfer.fromAccountId, transfer.toAccountId)
    await assertMovementDay(tx, input.receivedDate, receivedAt, transfer.valueDate ? schoolDayOf(transfer.valueDate) : null, now)
    assertReceivedWithinSent(received, transfer.amountSent)
    const receivedReference = input.receivedReference?.trim() || null
    const bothCash = from.category === 'CASH' && to.category === 'CASH'
    if (!bothCash && !receivedReference && !transfer.sentReference) {
      throw new FinancialError('VALIDATION_ERROR', 422, 'Enter the bank, mobile money or deposit slip reference of this transfer.')
    }

    const codes = await ledgerCodes(tx)
    const posted = await register.recordAndPost(tx, {
      type: 'ACCOUNT_TRANSFER', sourceType: 'ACCOUNT_TRANSFER', sourceId: id, eventKey: 'RECEIVE', direction: 'INTERNAL',
      amount: transfer.amountSent, occurredAt: receivedAt, actorUid, actorRole, approvedByUid: transfer.approvedByUid,
      financialAccountId: to.id, idempotency: opts.idempotency,
    }, receiveTransferPlan(legOf(transfer, from, to, codes, received)))

    const fee = sub(transfer.amountSent, received)
    const claim = await tx.accountTransfer.updateMany({
      where: { id, status: 'IN_TRANSIT' },
      data: {
        status: 'COMPLETED', receiveTransactionId: posted.transactionId,
        amountReceived: received.toFixed(2), feeAmount: fee.toFixed(2),
        receivedReference, receivedReferenceNormalized: normaliseReference(receivedReference), receivedDate: receivedAt,
        completedByUid: actorUid, completedAt: now, version: { increment: 1 },
      },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.transfer_received', entityType: 'AccountTransfer', entityId: id, actorUid, actorRole,
      financialTransactionId: posted.transactionId, before: { status: 'IN_TRANSIT' },
      after: {
        status: 'COMPLETED', transferNumber: transfer.transferNumber, amountReceived: toNumber(received),
        feeAmount: toNumber(fee), receivedDate: input.receivedDate, receivedReference,
      },
    })
  })
  return getTransfer(id)
}

// ─── REVERSE ─────────────────────────────────────────────────────────────────

export async function reverseTransfer(
  id: string,
  reason: string,
  actorUid: string,
  actorRole: string,
  opts: { idempotency?: IdempotencyContext; now?: Date } = {},
): Promise<AccountTransferView> {
  await assertCashControlOn()
  const now = opts.now ?? new Date()
  const why = reason.trim()
  if (why.length < 3) throw new FinancialError('VALIDATION_ERROR', 422, 'Give a reason of at least 3 characters.')
  await runFinancialTransaction({ actorUid, idempotency: opts.idempotency }, async (tx) => {
    const transfer = await lockTransfer(tx, id)
    const [actor, initiator] = await Promise.all([resolvePerson(tx, actorUid), resolvePerson(tx, transfer.initiatedByUid)])
    assertSegregation('SoD-10', actor, initiator, 'You started this transfer, so someone else must reverse it.')
    if (transfer.status !== 'IN_TRANSIT' && transfer.status !== 'COMPLETED') throw wrongState(transfer, 'reversed')

    // Arrival first, then departure: the money goes back the way it came.
    const originals = [transfer.receiveTransactionId, transfer.sendTransactionId].filter((x): x is string => Boolean(x))
    let firstReversal: string | undefined
    for (const originalId of originals) {
      const original = await tx.financialTransaction.findUniqueOrThrow({
        where: { id: originalId }, select: { eventKey: true, journalEntryId: true, financialAccountId: true },
      })
      if (!original.journalEntryId) {
        throw new FinancialError('STATE_CONFLICT', 409, 'This transfer has not reached the ledger yet. Try again once it is posted.')
      }
      const reversal = await register.reverseAndPost(tx, {
        originalTransactionId: originalId,
        journalEntryId: original.journalEntryId,
        reason: why,
        event: {
          type: 'ACCOUNT_TRANSFER', sourceType: 'ACCOUNT_TRANSFER', sourceId: id, eventKey: `REVERSAL:${original.eventKey}`,
          direction: 'INTERNAL', amount: transfer.amountSent, occurredAt: now, actorUid, actorRole, approvedByUid: actorUid,
          ...(original.financialAccountId ? { financialAccountId: original.financialAccountId } : {}),
        },
      })
      firstReversal ??= reversal.transactionId
    }
    const claim = await tx.accountTransfer.updateMany({
      where: { id, status: transfer.status },
      data: { status: 'REVERSED', reversedByUid: actorUid, reversedAt: now, reversalReason: why, version: { increment: 1 } },
    })
    claimed(claim.count)
    await auditService.recordFinancial(tx, {
      action: 'finance.transfer_reversed', entityType: 'AccountTransfer', entityId: id, actorUid, actorRole,
      ...(firstReversal ? { financialTransactionId: firstReversal } : {}),
      before: { status: transfer.status }, after: { status: 'REVERSED', transferNumber: transfer.transferNumber }, reason: why,
    })
  })
  return getTransfer(id)
}

// ─── READ ────────────────────────────────────────────────────────────────────

export interface TransferAccountRef {
  id: string
  displayName: string
  category: FinancialAccountCategory
  accountNumberMasked: string | null
}

export interface AccountTransferView {
  id: string
  transferNumber: string
  kind: AccountTransferKind
  status: AccountTransferStatus
  from: TransferAccountRef
  to: TransferAccountRef
  /** Amounts are text with two decimals. */
  amountSent: string
  expectedFeeAmount: string
  feeAmount: string | null
  amountReceived: string | null
  inTransit: boolean
  sentReference: string | null
  receivedReference: string | null
  /** YYYY-MM-DD, school time. */
  sentDate: string | null
  receivedDate: string | null
  note: string | null
  initiatedByUid: string
  initiatedByName: string | null
  initiatedAt: Date
  approvedByName: string | null
  approvedAt: Date | null
  closedByName: string | null
  closedAt: Date | null
  closedReason: string | null
  reversedByName: string | null
  reversedAt: Date | null
  reversalReason: string | null
}

const REF_FIELDS = { id: true, displayName: true, category: true, accountNumberLast4: true } satisfies Prisma.FinancialAccountSelect
const WITH_ACCOUNTS = { fromAccount: { select: REF_FIELDS }, toAccount: { select: REF_FIELDS } } satisfies Prisma.AccountTransferInclude

type TransferRow = Prisma.AccountTransferGetPayload<{ include: typeof WITH_ACCOUNTS }>

async function toViews(rows: TransferRow[]): Promise<AccountTransferView[]> {
  const names = await lookupNames(rows.flatMap((r) => [r.initiatedByUid, r.approvedByUid, r.closedByUid, r.reversedByUid]))
  const nameOf = (uid: string | null) => (uid ? names.get(uid) || null : null)
  const ref = (a: TransferRow['fromAccount']): TransferAccountRef => ({
    id: a.id, displayName: a.displayName, category: a.category, accountNumberMasked: maskAccountNumber(a.accountNumberLast4),
  })
  return rows.map((r) => ({
    id: r.id,
    transferNumber: r.transferNumber,
    kind: r.kind,
    status: r.status,
    from: ref(r.fromAccount),
    to: ref(r.toAccount),
    amountSent: money(r.amountSent).toFixed(2),
    expectedFeeAmount: money(r.expectedFeeAmount).toFixed(2),
    feeAmount: r.feeAmount === null ? null : money(r.feeAmount).toFixed(2),
    amountReceived: r.amountReceived === null ? null : money(r.amountReceived).toFixed(2),
    inTransit: r.inTransit,
    sentReference: r.sentReference,
    receivedReference: r.receivedReference,
    sentDate: r.valueDate ? schoolDayOf(r.valueDate) : null,
    receivedDate: r.receivedDate ? schoolDayOf(r.receivedDate) : null,
    note: r.note,
    initiatedByUid: r.initiatedByUid,
    initiatedByName: nameOf(r.initiatedByUid),
    initiatedAt: r.initiatedAt,
    approvedByName: nameOf(r.approvedByUid),
    approvedAt: r.approvedAt,
    closedByName: nameOf(r.closedByUid),
    closedAt: r.closedAt,
    closedReason: r.closedReason,
    reversedByName: nameOf(r.reversedByUid),
    reversedAt: r.reversedAt,
    reversalReason: r.reversalReason,
  }))
}

export async function getTransfer(id: string): Promise<AccountTransferView> {
  const row = await prisma.accountTransfer.findUnique({ where: { id }, include: WITH_ACCOUNTS })
  if (!row) throw new FinancialError('NOT_FOUND', 404, 'That transfer does not exist.')
  return (await toViews([row]))[0]!
}

export async function listTransfers(query: {
  status?: AccountTransferStatus; accountId?: string; page: number; pageSize: number
}): Promise<{ rows: AccountTransferView[]; total: number; page: number; pageSize: number }> {
  const where: Prisma.AccountTransferWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.accountId ? { OR: [{ fromAccountId: query.accountId }, { toAccountId: query.accountId }] } : {}),
  }
  const [rows, total] = await Promise.all([
    prisma.accountTransfer.findMany({
      where, include: WITH_ACCOUNTS, orderBy: [{ initiatedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.accountTransfer.count({ where }),
  ])
  return { rows: await toViews(rows), total, page: query.page, pageSize: query.pageSize }
}

export interface TransferAccountOption extends TransferAccountRef {
  ledgerBalance: string
  settlementAccountId: string | null
  settlementDelayDays: number | null
  expectedFeeRule: unknown
  supportedMethods: string[]
}

/** The accounts a transfer may use, with what the form needs: balance, where each one settles, and its fee rule. */
export async function transferOptions(): Promise<TransferAccountOption[]> {
  const rows = await prisma.financialAccount.findMany({
    where: { status: 'ACTIVE', currency: 'MWK', allowedUses: { has: 'TRANSFERS' } },
    select: {
      ...REF_FIELDS, settlementAccountId: true, settlementDelayDays: true, expectedFeeRule: true, supportedMethods: true,
      ledgerAccount: { select: { balance: true } },
    },
    orderBy: { accountCode: 'asc' },
  })
  return rows.map((a) => ({
    id: a.id, displayName: a.displayName, category: a.category, accountNumberMasked: maskAccountNumber(a.accountNumberLast4),
    ledgerBalance: money(a.ledgerAccount?.balance ?? 0).toFixed(2),
    settlementAccountId: a.settlementAccountId, settlementDelayDays: a.settlementDelayDays,
    expectedFeeRule: a.expectedFeeRule, supportedMethods: a.supportedMethods,
  }))
}
