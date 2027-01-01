/*
 * apps/web/src/server/services/assetAdvanceService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P4-08 (A1-EV-B, OP-16/17; X-43; PR-14, PR-15; INV-18; SM-14; SoD-08).
 * [PURPOSE]: Asset advances v2, used while finance.v2.expenses and finance.v2.accountsRegistry are on. (Version 1, in assetService,
 *   only tracked an advance: no ledger entry, no proof, closed in one click.)
 *
 *   recordAdvanceV2          the supplier (a real record), the amount, the payment account and method it left from, the reference and the
 *                            proof of payment (mandatory). Advances against one purchase order add up to at most
 *                            `assets.advance.maxPercentOfRequest` percent of the order. Booked at once: PR-14, Dr Advances (1160) /
 *                            Cr the payment account.
 *   reconcileAdvanceItems    one itemised step: spent (optionally against an approved expense, which it then pays), returned to a payment
 *                            account, or written off (High Rank, with a reason, alone in its step: PR-15). The advance becomes
 *                            PARTIALLY_RECONCILED, and RECONCILED when everything is accounted for, or WRITTEN_OFF when the write-off
 *                            closes it (INV-18: amount = spent + returned + written off + still outstanding). Never by the person who
 *                            recorded the advance (SoD-08).
 */
import 'server-only'
import crypto from 'node:crypto'
import type { AssetAdvance, AssetAdvanceReconciliation, PaymentMethod } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { FILE_PREFIX, assertUploadAllowed, uploadFile } from '@/lib/storage'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { assertRegistryOn, createMappingResolver } from '@/server/services/accountMappingService'
import { claimTotals, normalizeReference } from '@/server/services/expensePaymentService'
import { get as getSetting, isFinanceV2 } from '@/server/services/settingsService'
import { add, gt, money, mul, sub, toNumber, ZERO } from '@/lib/money'
import { hasAnyPermission } from '@shared/types/permissions'
import type { UserRole } from '@shared/types/roles'
import { SETTING_KEYS } from '@shared/types/settings'
import type { ReconcileAdvanceItemsInput, RecordAdvanceV2Input } from '@shared/schemas/finance'

export const ADVANCE_EVIDENCE_OWNER = 'ASSET_ADVANCE'

export interface AdvanceUpload { buffer: Buffer; originalname: string; mimetype: string }
export interface AdvanceOptions { idempotency?: IdempotencyContext }

async function assertSwitchedOn(): Promise<void> {
  await assertRegistryOn()
  if (!(await isFinanceV2('expenses'))) {
    throw new FinancialError(
      'NOT_CONFIGURED', 409,
      'Advances with payment accounts and proof are not switched on yet. Ask the owner to turn on "Expenses" under Settings, Finance, Rollout.',
    )
  }
}

const outstandingOf = (a: Pick<AssetAdvance, 'amount' | 'expendedTotal' | 'returnedTotal' | 'writtenOffTotal'>) =>
  sub(sub(sub(a.amount, a.expendedTotal), a.returnedTotal), a.writtenOffTotal)

/** The sub-ledger identity of INV-18: what the advance was, what has been accounted for, what is still out. */
export function advanceBalance(a: Pick<AssetAdvance, 'amount' | 'expendedTotal' | 'returnedTotal' | 'writtenOffTotal'>) {
  return {
    amount: toNumber(a.amount), spent: toNumber(a.expendedTotal), returned: toNumber(a.returnedTotal),
    writtenOff: toNumber(a.writtenOffTotal), outstanding: toNumber(outstandingOf(a)),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RECORD (PR-14)
// ─────────────────────────────────────────────────────────────────────────────

export async function recordAdvanceV2(
  assetRequestId: string, input: RecordAdvanceV2Input, file: AdvanceUpload | undefined,
  actorUid: string, actorRole: string, options: AdvanceOptions = {},
): Promise<AssetAdvance> {
  await assertSwitchedOn()
  if (!file) throw new FinancialError('EVIDENCE_MISSING', 422, 'Attach the proof of payment (transfer slip, wallet message or signed cash voucher).')
  const reference = input.paymentReference?.trim() || undefined
  if (input.method !== 'CASH' && !reference) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Give the reference of the transfer, wallet message or card slip.')
  }
  const amount = money(input.amount)
  const percentCap = await getSetting(SETTING_KEYS.ASSETS_ADVANCE_MAX_PERCENT_OF_ORDER)

  const request = await prisma.assetRequest.findUnique({ where: { id: assetRequestId }, select: { id: true, status: true } })
  if (!request) throw new FinancialError('NOT_FOUND', 404, 'Request not found.')
  if (request.status === 'PENDING' || request.status === 'REJECTED') {
    throw new FinancialError('STATE_CONFLICT', 409, 'This request has not been approved yet. Approve it before recording an advance against it.')
  }
  assertUploadAllowed(FILE_PREFIX.FINANCE_EVIDENCE, { name: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length })
  const stored = await uploadFile(FILE_PREFIX.FINANCE_EVIDENCE, file.buffer, file.originalname, file.mimetype)
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex')
  const advanceId = crypto.randomUUID()

  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, name: true, isActive: true } })
    if (!supplier) throw new FinancialError('VALIDATION_ERROR', 400, 'That supplier does not exist.')
    if (!supplier.isActive) throw new FinancialError('STATE_CONFLICT', 409, 'That supplier is inactive.')

    if (input.purchaseOrderId) {
      await tx.$queryRaw`SELECT "id" FROM "purchase_orders" WHERE "id" = ${input.purchaseOrderId} FOR UPDATE`
      const order = await tx.purchaseOrder.findUnique({ where: { id: input.purchaseOrderId }, select: { supplierId: true, total: true, status: true } })
      if (!order) throw new FinancialError('VALIDATION_ERROR', 400, 'That purchase order does not exist.')
      if (order.supplierId !== input.supplierId) throw new FinancialError('VALIDATION_ERROR', 400, 'That purchase order belongs to a different supplier.')
      if (['DRAFT', 'PENDING_APPROVAL', 'CANCELLED'].includes(order.status)) {
        throw new FinancialError('STATE_CONFLICT', 409, 'An advance cannot be paid against an order that is not approved or was cancelled.')
      }
      const cap = mul(order.total, money(percentCap).div(100))
      const already = await tx.assetAdvance.aggregate({ where: { purchaseOrderId: input.purchaseOrderId }, _sum: { amount: true } })
      const room = sub(cap, already._sum.amount ?? ZERO)
      if (gt(amount, room)) {
        throw new FinancialError(
          'STATE_CONFLICT', 409,
          `Advances on this order may add up to MWK ${toNumber(cap).toFixed(2)} (${percentCap}% of its value); only MWK ${toNumber(room.isNegative() ? ZERO : room).toFixed(2)} is left.`,
          { cap: toNumber(cap), alreadyAdvanced: toNumber(already._sum.amount ?? ZERO) },
        )
      }
    }

    const account = await tx.financialAccount.findUnique({
      where: { id: input.financialAccountId },
      select: { status: true, currency: true, allowedUses: true, supportedMethods: true, displayName: true, ledgerAccount: { select: { code: true } } },
    })
    if (!account || account.status !== 'ACTIVE') throw new FinancialError('VALIDATION_ERROR', 400, 'Choose an active payment account.')
    if (!account.allowedUses.includes('PAY_SUPPLIERS') && !account.allowedUses.includes('PAY_EXPENSES')) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'That payment account is not allowed to pay suppliers.')
    }
    if (!account.supportedMethods.includes(input.method as PaymentMethod)) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'That payment account does not take this payment method.')
    }
    if (account.currency !== 'MWK') throw new FinancialError('VALIDATION_ERROR', 400, 'Only payment accounts in Malawi Kwacha can pay advances.')

    const referenceNormalized = normalizeReference(reference)
    if (referenceNormalized) {
      const used = await tx.assetAdvance.findFirst({
        where: { financialAccountId: input.financialAccountId, referenceNormalized }, select: { id: true },
      })
      if (used) throw new FinancialError('DUPLICATE', 409, 'That reference is already used by another advance on this payment account.')
    }

    const evidence = await tx.financialEvidence.create({
      data: {
        ownerType: ADVANCE_EVIDENCE_OWNER, ownerId: advanceId, kind: input.evidenceKind, fileKey: stored.fileId,
        fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.buffer.length, sha256, uploadedByUid: actorUid,
      },
    })
    const created = await tx.assetAdvance.create({
      data: {
        id: advanceId, assetRequestId, supplier: supplier.name, supplierId: supplier.id, amount, advancedByUid: actorUid,
        notes: input.notes ?? null, financialAccountId: input.financialAccountId, method: input.method as PaymentMethod,
        paymentReference: reference ?? null, referenceNormalized, evidenceId: evidence.id, purchaseOrderId: input.purchaseOrderId ?? null,
      },
    })

    const accounts = createMappingResolver(tx)
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'ADVANCE_PAYMENT', sourceType: 'ASSET_ADVANCE', sourceId: created.id, eventKey: 'PAID', direction: 'OUT', amount,
        occurredAt: new Date(), actorUid, actorRole, approvedByUid: null, financialAccountId: input.financialAccountId,
        partyType: 'SUPPLIER', partyId: supplier.id, idempotency: options.idempotency,
      },
      {
        reference: `ADV-${created.id.slice(0, 8)}`,
        description: `Advance to ${supplier.name}`,
        lines: [
          { accountCode: await accounts.code('ASSET.ADVANCES'), debit: toNumber(amount), description: 'Advance paid' },
          { accountCode: account.ledgerAccount.code, credit: toNumber(amount), description: `Paid from ${account.displayName}` },
        ],
      },
    )
    const saved = await tx.assetAdvance.update({ where: { id: created.id }, data: { financialTransactionId: registered.transactionId } })
    await auditService.recordFinancial(tx, {
      action: 'assetAdvance.record', entityType: 'AssetAdvance', entityId: created.id, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      after: {
        assetRequestId, supplierId: supplier.id, amount: toNumber(amount), financialAccountId: input.financialAccountId,
        method: input.method, evidenceId: evidence.id, sha256, purchaseOrderId: input.purchaseOrderId ?? null, status: 'PENDING',
      },
    })
    return saved
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// RECONCILE (PR-15)
// ─────────────────────────────────────────────────────────────────────────────

export async function reconcileAdvanceItems(
  advanceId: string, input: ReconcileAdvanceItemsInput, actorUid: string, actorRole: UserRole, options: AdvanceOptions = {},
): Promise<{ advance: AssetAdvance; reconciliation: AssetAdvanceReconciliation }> {
  await assertSwitchedOn()
  const spent = money(input.actualExpenditure ?? 0)
  const returned = money(input.returnedAmount ?? 0)
  const writtenOff = money(input.writtenOffAmount ?? 0)
  const total = add(add(spent, returned), writtenOff)
  if (!gt(total, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, 'Enter an amount spent, returned or written off.')
  if (gt(writtenOff, ZERO)) {
    if (gt(spent, ZERO) || gt(returned, ZERO)) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'A write-off is its own step. Record what was spent or returned separately.')
    }
    if (!input.writeOffReason?.trim()) throw new FinancialError('VALIDATION_ERROR', 400, 'Give the reason for the write-off.')
    if (!hasAnyPermission(actorRole, ['finance.approveAdvanceWriteOff'])) {
      throw new FinancialError('FORBIDDEN', 403, 'Only High Rank can write off an advance.')
    }
  }
  if (!gt(writtenOff, ZERO) && !hasAnyPermission(actorRole, ['assets.manageAdvances'])) {
    throw new FinancialError('FORBIDDEN', 403, 'You may not record what was spent or returned on an advance.')
  }
  if (gt(returned, ZERO) && !input.returnAccountId) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'Choose the payment account the returned money was paid into.')
  }
  if (input.expenseId && !gt(spent, ZERO)) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'An expense can be linked only when an amount was spent.')
  }

  return runFinancialTransaction({ actorUid, idempotency: options.idempotency }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "asset_advances" WHERE "id" = ${advanceId} FOR UPDATE`
    const advance = await tx.assetAdvance.findUnique({ where: { id: advanceId } })
    if (!advance) throw new FinancialError('NOT_FOUND', 404, 'Advance not found.')
    if (advance.status !== 'PENDING' && advance.status !== 'PARTIALLY_RECONCILED') {
      throw new FinancialError('STATE_CONFLICT', 409, 'This advance has already been closed.', { status: advance.status })
    }
    if (!advance.financialAccountId) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        'This advance was recorded before payment accounts were used, so it has no ledger entry. Close it with the older reconcile or write-off.',
      )
    }
    // SoD-08: whoever paid the advance out does not also account for it or write it off.
    assertSegregation(
      'SoD-08', await resolvePerson(tx, actorUid), await resolvePerson(tx, advance.advancedByUid),
      'You recorded this advance, so another authorised user must reconcile or write it off.',
    )
    const outstanding = outstandingOf(advance)
    if (gt(total, outstanding)) {
      throw new FinancialError(
        'STATE_CONFLICT', 409,
        `Only MWK ${toNumber(outstanding).toFixed(2)} of this advance is still unaccounted for; the entry is ${toNumber(total).toFixed(2)}.`,
        { outstanding: toNumber(outstanding), entered: toNumber(total) },
      )
    }

    const accounts = createMappingResolver(tx)
    const advancesCode = await accounts.code('ASSET.ADVANCES')
    const lines: Array<{ accountCode: string; debit?: number; credit?: number; description: string }> = []
    let type: 'ADVANCE_RECONCILIATION' | 'ADVANCE_RETURN' | 'ADVANCE_WRITE_OFF' = 'ADVANCE_RECONCILIATION'

    if (gt(spent, ZERO)) {
      if (input.expenseId) {
        // Spent on an approved expense: the advance settles what the school owes for it.
        await tx.$queryRaw`SELECT "id" FROM "expenses" WHERE "id" = ${input.expenseId} FOR UPDATE`
        const expense = await tx.expense.findUnique({ where: { id: input.expenseId } })
        if (!expense || expense.status !== 'APPROVED') throw new FinancialError('STATE_CONFLICT', 409, 'Only an approved expense can be settled with an advance.')
        if (advance.supplierId && expense.supplierId && advance.supplierId !== expense.supplierId) {
          throw new FinancialError('VALIDATION_ERROR', 400, 'That expense is for a different supplier than the advance.')
        }
        const owed = sub(sub(expense.amount, expense.paidTotal), expense.heldTotal)
        if (gt(spent, owed)) {
          throw new FinancialError('STATE_CONFLICT', 409, `Only MWK ${toNumber(owed).toFixed(2)} of that expense is still unpaid.`, { outstanding: toNumber(owed) })
        }
        await claimTotals(tx, expense, { paidDelta: spent }, { at: new Date(), byUid: actorUid })
        lines.push({ accountCode: await accounts.code('LIAB.AP'), debit: toNumber(spent), description: 'Clear payable with the advance' })
      } else {
        lines.push({ accountCode: await accounts.code('EXPENSE.CATEGORY.PROCUREMENT'), debit: toNumber(spent), description: 'Spent from the advance' })
      }
      lines.push({ accountCode: advancesCode, credit: toNumber(spent), description: 'Advance used' })
    }
    if (gt(returned, ZERO)) {
      type = 'ADVANCE_RETURN'
      const back = await tx.financialAccount.findUnique({
        where: { id: input.returnAccountId ?? '' }, select: { status: true, currency: true, displayName: true, ledgerAccount: { select: { code: true } } },
      })
      if (!back || back.status !== 'ACTIVE' || back.currency !== 'MWK') {
        throw new FinancialError('VALIDATION_ERROR', 400, 'Choose an active payment account in Malawi Kwacha for the returned money.')
      }
      lines.push({ accountCode: back.ledgerAccount.code, debit: toNumber(returned), description: `Returned into ${back.displayName}` })
      lines.push({ accountCode: advancesCode, credit: toNumber(returned), description: 'Advance returned' })
    }
    if (gt(writtenOff, ZERO)) {
      type = 'ADVANCE_WRITE_OFF'
      lines.push({ accountCode: await accounts.code('EXPENSE.ADVANCE_WRITEOFF'), debit: toNumber(writtenOff), description: 'Advance written off' })
      lines.push({ accountCode: advancesCode, credit: toNumber(writtenOff), description: 'Advance written off' })
    }

    const reconciliationId = crypto.randomUUID()
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type, sourceType: 'ASSET_ADVANCE', sourceId: advance.id, eventKey: `RECONCILE:${reconciliationId}`, direction: 'INTERNAL',
        amount: total, occurredAt: new Date(), actorUid, actorRole, approvedByUid: gt(writtenOff, ZERO) ? actorUid : null,
        ...(advance.supplierId ? { partyType: 'SUPPLIER' as const, partyId: advance.supplierId } : {}),
        idempotency: options.idempotency,
      },
      { reference: `ADV-${advance.id.slice(0, 8)}`, description: `Advance to ${advance.supplier}: accounted for`, lines },
    )
    const reconciliation = await tx.assetAdvanceReconciliation.create({
      data: {
        id: reconciliationId, advanceId, actualExpenditure: spent, returnedAmount: returned,
        returnAccountId: input.returnAccountId ?? null, returnReference: input.returnReference ?? null,
        writtenOffAmount: writtenOff, writeOffReason: input.writeOffReason?.trim() || null, expenseId: input.expenseId ?? null,
        notes: input.notes ?? null, preparedByUid: actorUid, approvedByUid: gt(writtenOff, ZERO) ? actorUid : null,
        financialTransactionId: registered.transactionId,
      },
    })

    const expended = add(advance.expendedTotal, spent)
    const returnedTotal = add(advance.returnedTotal, returned)
    const writtenOffTotal = add(advance.writtenOffTotal, writtenOff)
    const left = sub(sub(sub(advance.amount, expended), returnedTotal), writtenOffTotal)
    const status = left.isZero()
      ? (gt(writtenOffTotal, ZERO) && expended.isZero() && returnedTotal.isZero() ? 'WRITTEN_OFF' : 'RECONCILED')
      : 'PARTIALLY_RECONCILED'
    const claim = await tx.assetAdvance.updateMany({
      where: { id: advanceId, status: advance.status, version: advance.version },
      data: {
        expendedTotal: expended, returnedTotal, writtenOffTotal, status, version: { increment: 1 },
        ...(status === 'RECONCILED' || status === 'WRITTEN_OFF' ? { reconciledByUid: actorUid, reconciledAt: new Date() } : {}),
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This advance was changed by someone else. Refresh and try again.')

    await auditService.recordFinancial(tx, {
      action: gt(writtenOff, ZERO) ? 'assetAdvance.writeOff' : 'assetAdvance.reconcile',
      entityType: 'AssetAdvance', entityId: advanceId, actorUid, actorRole, financialTransactionId: registered.transactionId,
      ...(input.writeOffReason?.trim() ? { reason: input.writeOffReason.trim() } : {}),
      before: { status: advance.status, outstanding: toNumber(outstanding) },
      after: {
        status, spent: toNumber(spent), returned: toNumber(returned), writtenOff: toNumber(writtenOff),
        outstanding: toNumber(left), expenseId: input.expenseId ?? null, reconciliationId,
      },
    })
    return { advance: await tx.assetAdvance.findUniqueOrThrow({ where: { id: advanceId } }), reconciliation }
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// READ
// ─────────────────────────────────────────────────────────────────────────────

export async function listAdvanceReconciliations(advanceId: string) {
  return prisma.assetAdvanceReconciliation.findMany({ where: { advanceId }, orderBy: { createdAt: 'asc' } })
}
