/**
 * apps/web/src/server/services/statutoryRemittanceService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-05 (A1-F13; X-41; PR-19; INV-26; SM-11).
 * [PURPOSE]: Paying PAYE and pension contributions to the bodies they are owed to. The due rows are made when a
 *   payroll run is locked (payrollLockService); this service lists them, records each payment from a registry account
 *   (open for PAY_STATUTORY) with a reference and evidence, and posts it (PR-19): Dr the liability the money was
 *   held in, Cr the paying account. A due row can be paid in parts; it is PAID once the whole amount is.
 *   `markOverdue` moves due rows that are past their date to OVERDUE (run daily).
 */
import 'server-only'
import type { PaymentMethod, StatutoryRemittanceKind, StatutoryRemittanceStatus } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { add, gt, sub, sum, toNumber, ZERO } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import type { AccountMappingKey } from '@shared/constants/chartOfAccounts'
import {
  assertPayrollV2, attachEvidence, evidenceKindFor, EVIDENCE_OWNER, resolvePayingAccount, storeEvidence, type EvidenceUpload,
} from '@/server/services/payrollSupport'
import type { UserRole } from '@shared/types/roles'

/** The liability each kind of remittance clears. */
export function liabilityKeyFor(kind: StatutoryRemittanceKind): AccountMappingKey {
  switch (kind) {
    case 'PAYE': return 'LIAB.PAYE'
    case 'PENSION_EMPLOYEE': return 'LIAB.PENSION_EE'
    case 'PENSION_EMPLOYER': return 'LIAB.PENSION_ER'
    case 'OTHER': return 'LIAB.STATUTORY_OTHER'
    default: throw new Error(`Unknown statutory remittance kind: ${String(kind)}`)
  }
}

export interface PayRemittanceInput {
  amount: string
  financialAccountId: string
  method: PaymentMethod
  reference: string
  paidAt?: Date
}

export async function list(filter: { status?: StatutoryRemittanceStatus; kind?: StatutoryRemittanceKind; year?: number } = {}) {
  return prisma.statutoryRemittance.findMany({
    where: { status: filter.status, kind: filter.kind, periodYear: filter.year },
    orderBy: [{ dueDate: 'asc' }, { remittanceNumber: 'asc' }],
    include: { payments: { orderBy: { paidAt: 'desc' } } },
  })
}

export async function pay(
  remittanceId: string,
  input: PayRemittanceInput,
  file: EvidenceUpload,
  actorUid: string,
  actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  await assertPayrollV2()
  const evidence = await storeEvidence(file)
  const result = await runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "statutory_remittances" WHERE "id" = ${remittanceId} FOR UPDATE`
    const rem = await tx.statutoryRemittance.findUnique({ where: { id: remittanceId } })
    if (!rem) throw new FinancialError('NOT_FOUND', 404, 'Remittance not found.')
    if (rem.status === 'CANCELLED' || rem.status === 'PAID') {
      throw new FinancialError('STATE_CONFLICT', 409, `This remittance is ${rem.status.toLowerCase()} and cannot take a payment.`)
    }
    const left = sub(rem.amountDue, rem.amountPaid)
    const amount = sum([input.amount])
    if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, 'The amount must be more than zero.')
    if (gt(amount, left)) {
      throw new FinancialError('VALIDATION_ERROR', 400, `Only ${left.toFixed(2)} is still due on this remittance.`)
    }
    const account = await resolvePayingAccount(tx, input.financialAccountId, 'PAY_STATUTORY', input.method)
    const accounts = createMappingResolver(tx)
    const paidAt = input.paidAt ?? new Date()
    const earlier = await tx.statutoryRemittancePayment.count({ where: { remittanceId } })
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'STATUTORY_REMITTANCE', sourceType: 'PAYROLL_RUN', sourceId: rem.payrollRunId,
        eventKey: `REMITTANCE:${remittanceId}:${earlier + 1}`, direction: 'OUT', amount, occurredAt: paidAt,
        actorUid, actorRole, financialAccountId: account.id, idempotency,
      },
      {
        reference: rem.remittanceNumber,
        description: `${rem.payeeName} — ${rem.periodMonth}/${rem.periodYear}`,
        lines: [
          { accountCode: await accounts.code(liabilityKeyFor(rem.kind)), debit: toNumber(amount), description: rem.payeeName },
          { accountCode: account.ledgerCode, credit: toNumber(amount), financialAccountId: account.id, description: input.reference },
        ],
      },
    )
    const payment = await tx.statutoryRemittancePayment.create({
      data: {
        remittanceId, amount, financialAccountId: account.id, method: input.method, reference: input.reference.trim(),
        paidAt, paidByUid: actorUid, financialTransactionId: registered.transactionId,
      },
    })
    await attachEvidence(tx, { type: EVIDENCE_OWNER.STATUTORY_REMITTANCE_PAYMENT, id: payment.id }, evidenceKindFor(input.method), evidence, actorUid)

    const paidTotal = add(rem.amountPaid, amount)
    const full = !gt(sub(rem.amountDue, paidTotal), ZERO)
    const pastDue = rem.dueDate.getTime() < Date.now()
    const status: StatutoryRemittanceStatus = full ? 'PAID' : pastDue ? 'OVERDUE' : 'PARTIAL'
    const claim = await tx.statutoryRemittance.updateMany({
      where: { id: remittanceId, version: rem.version },
      data: {
        amountPaid: paidTotal, status, version: { increment: 1 }, financialAccountId: account.id,
        reference: input.reference.trim(), paidAt,
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This remittance was changed by someone else just now. Reload and try again.')
    await auditService.recordFinancial(tx, {
      action: 'payroll.remittance_paid', entityType: 'StatutoryRemittance', entityId: remittanceId, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: { status: rem.status, amountPaid: rem.amountPaid },
      after: { status, amountPaid: paidTotal, payment: amount, reference: input.reference.trim() },
    })
    return tx.statutoryRemittance.findUniqueOrThrow({ where: { id: remittanceId }, include: { payments: true } })
  })
  logger.info({ event: 'payroll.remittance_paid', remittanceId, actorUid })
  return result
}

/** Due rows past their date become OVERDUE. Safe to run any number of times. */
export async function markOverdue(today: Date = new Date()): Promise<number> {
  const startOfToday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
  const moved = await prisma.statutoryRemittance.updateMany({
    where: { status: { in: ['DUE', 'PARTIAL'] }, dueDate: { lt: startOfToday } },
    data: { status: 'OVERDUE', version: { increment: 1 } },
  })
  if (moved.count > 0) logger.warn({ event: 'payroll.remittances_overdue', count: moved.count })
  return moved.count
}
