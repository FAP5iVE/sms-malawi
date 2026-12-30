/**
 * apps/web/src/server/services/payrollDisbursementService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-04 (A1-F12; X-39; PR-18; INV-20; SM-10).
 * [PURPOSE]: Paying out the net pay of a LOCKED payroll run, per batch and per paying account (OQ-17), and confirming
 *   what was actually paid.
 *
 *   createDisbursement   a batch: which payslips, from which registry account (open for PAY_PAYROLL), by which method,
 *                        with a reference and a bank or mobile-money file as evidence. Nothing is posted yet.
 *   [I-320] The person who created a batch cannot confirm it.
 *   confirmDisbursement  per payslip: PAID or FAILED. The salaries that were PAID are posted in one entry (PR-18):
 *                        Dr 2100 Salaries payable, Cr the paying account. A batch is DISBURSED when every payment is
 *                        PAID, PARTIAL while some are paid and some are not, and FAILED when none can be.
 *   returnPayment        a PAID payment that came back: the posting is reversed with its own entry (Dr the account,
 *                        Cr 2100) and the payslip is free for another batch.
 *   runPayoutSummary     INV-20: what was owed, paid, waiting and still to pay for a run.
 *
 * A payslip has at most one live (PENDING or PAID) payment; the database refuses a second (partial unique index).
 * Lock order: run row, disbursement row, then accounts inside the posting, audit last.
 */
import 'server-only'
import type { PaymentMethod } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { add, gt, isZero, sub, sum, toNumber, ZERO } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import {
  assertPayrollV2, attachEvidence, COUNTER_KEY, evidenceKindFor, EVIDENCE_OWNER, resolvePayingAccount, storeEvidence,
  type EvidenceUpload,
} from '@/server/services/payrollSupport'
import type { UserRole } from '@shared/types/roles'

export interface CreateDisbursementInput {
  financialAccountId: string
  method: PaymentMethod
  reference: string
  note?: string
  /** Left out: every payslip of the run that still has net pay to pay. */
  payslipIds?: string[]
}

export interface ConfirmItem {
  paymentId: string
  status: 'PAID' | 'FAILED'
  reference?: string
}

async function lockRow(tx: FinancialTx, table: 'payroll_runs' | 'payroll_disbursements', id: string): Promise<void> {
  if (table === 'payroll_runs') await tx.$queryRaw`SELECT "id" FROM "payroll_runs" WHERE "id" = ${id} FOR UPDATE`
  else await tx.$queryRaw`SELECT "id" FROM "payroll_disbursements" WHERE "id" = ${id} FOR UPDATE`
}

/** What each payslip of a run still has to be paid: net pay less its live payments. */
export async function outstandingByPayslip(
  db: Pick<FinancialTx, 'payslip'>, runId: string,
): Promise<Array<{ id: string; staffUid: string; staffName: string; netSalary: import('@prisma/client').Prisma.Decimal; outstanding: import('@prisma/client').Prisma.Decimal }>> {
  const payslips = await db.payslip.findMany({
    where: { payrollRunId: runId }, orderBy: { staffName: 'asc' },
    select: { id: true, staffUid: true, staffName: true, netSalary: true, payments: { where: { status: { in: ['PENDING', 'PAID'] } }, select: { amount: true } } },
  })
  return payslips.map((p) => ({
    id: p.id, staffUid: p.staffUid, staffName: p.staffName, netSalary: p.netSalary,
    outstanding: sub(p.netSalary, sum(p.payments.map((x) => x.amount))),
  }))
}

export async function createDisbursement(
  runId: string,
  input: CreateDisbursementInput,
  file: EvidenceUpload,
  actorUid: string,
  actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  await assertPayrollV2()
  const evidence = await storeEvidence(file)
  const created = await runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    await lockRow(tx, 'payroll_runs', runId)
    const run = await tx.payrollRun.findUnique({ where: { id: runId } })
    if (!run) throw new FinancialError('NOT_FOUND', 404, 'Payroll run not found.')
    if (run.status !== 'LOCKED') {
      throw new FinancialError('STATE_CONFLICT', 409, `Salaries can be paid only for a locked run (this one is ${run.status}).`)
    }
    // [P9-03] A run whose salaries Finance attested as already paid (RB-6) must not be paid a second time.
    const repaired = await tx.repairBatchItem.findFirst({
      where: { ruleId: 'RB-6', sourceType: 'PAYROLL_NET', sourceId: runId, status: 'APPLIED' },
      select: { batch: { select: { batchNumber: true } } },
    })
    if (repaired) {
      throw new FinancialError(
        'STATE_CONFLICT', 409, `The salaries of this run are recorded as already paid (repair batch ${repaired.batch.batchNumber}).`,
      )
    }
    const account = await resolvePayingAccount(tx, input.financialAccountId, 'PAY_PAYROLL', input.method)

    const owed = (await outstandingByPayslip(tx, runId)).filter((p) => gt(p.outstanding, ZERO))
    const chosen = input.payslipIds
      ? owed.filter((p) => input.payslipIds!.includes(p.id))
      : owed
    if (input.payslipIds && chosen.length !== new Set(input.payslipIds).size) {
      throw new FinancialError('VALIDATION_ERROR', 400, 'One of the chosen payslips is not part of this run, or has already been paid.')
    }
    if (chosen.length === 0) throw new FinancialError('STATE_CONFLICT', 409, 'There is no net pay left to pay for this run.')
    const total = sum(chosen.map((p) => p.outstanding))

    const n = await nextNumber(tx, COUNTER_KEY.PAYROLL_DISBURSEMENT, new Date().getUTCFullYear())
    const row = await tx.payrollDisbursement.create({
      data: {
        disbursementNumber: `PD-${new Date().getUTCFullYear()}-${String(n).padStart(6, '0')}`,
        payrollRunId: runId, financialAccountId: account.id, method: input.method, reference: input.reference.trim(),
        totalAmount: total, note: input.note?.trim() || null, createdByUid: actorUid,
        payments: { create: chosen.map((p) => ({ payslipId: p.id, amount: p.outstanding })) },
      },
      include: { payments: true },
    })
    await attachEvidence(tx, { type: EVIDENCE_OWNER.PAYROLL_DISBURSEMENT, id: row.id }, evidenceKindFor(input.method), evidence, actorUid)
    await auditService.recordFinancial(tx, {
      action: 'payroll.disbursement_created', entityType: 'PayrollDisbursement', entityId: row.id, actorUid, actorRole,
      after: {
        disbursementNumber: row.disbursementNumber, payrollRunId: runId, financialAccountId: account.id,
        method: input.method, reference: row.reference, totalAmount: total, payments: row.payments.length,
      },
    })
    return row
  })
  logger.info({ event: 'payroll.disbursement_created', disbursementId: created.id, runId, actorUid })
  return created
}

export async function confirmDisbursement(
  disbursementId: string,
  items: ConfirmItem[],
  actorUid: string,
  actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  await assertPayrollV2()
  if (items.length === 0) throw new FinancialError('VALIDATION_ERROR', 400, 'Say which payments were paid or failed.')
  if (new Set(items.map((i) => i.paymentId)).size !== items.length) {
    throw new FinancialError('VALIDATION_ERROR', 400, 'A payment is listed twice.')
  }
  const result = await runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const found = await tx.payrollDisbursement.findUnique({ where: { id: disbursementId }, select: { payrollRunId: true } })
    if (!found) throw new FinancialError('NOT_FOUND', 404, 'Disbursement not found.')
    await lockRow(tx, 'payroll_runs', found.payrollRunId)
    await lockRow(tx, 'payroll_disbursements', disbursementId)
    const disbursement = await tx.payrollDisbursement.findUniqueOrThrow({
      where: { id: disbursementId }, include: { payments: true },
    })
    // [I-320] Maker and checker: whoever prepared the batch does not say the money arrived.
    if (disbursement.createdByUid === actorUid) {
      throw new FinancialError('SEGREGATION_VIOLATION', 403, 'You prepared this salary batch, so someone else must confirm it.')
    }
    const byId = new Map(disbursement.payments.map((p) => [p.id, p]))
    for (const item of items) {
      const payment = byId.get(item.paymentId)
      if (!payment) throw new FinancialError('VALIDATION_ERROR', 400, 'A payment does not belong to this disbursement.')
      if (payment.status !== 'PENDING') {
        throw new FinancialError('STATE_CONFLICT', 409, 'A payment you confirmed was already confirmed. Reload and check the batch.')
      }
    }

    const now = new Date()
    let paidTotal = ZERO
    for (const item of items) {
      const payment = byId.get(item.paymentId)!
      const claim = await tx.payslipPayment.updateMany({
        where: { id: payment.id, status: 'PENDING' },
        data: { status: item.status, reference: item.reference?.trim() || null, confirmedByUid: actorUid, ...(item.status === 'PAID' ? { paidAt: now } : {}) },
      })
      if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'A payment was confirmed by someone else just now. Reload and check the batch.')
      if (item.status === 'PAID') paidTotal = add(paidTotal, payment.amount)
    }

    let registerId: string | undefined
    if (gt(paidTotal, ZERO)) {
      const account = await tx.financialAccount.findUniqueOrThrow({
        where: { id: disbursement.financialAccountId }, select: { id: true, ledgerAccount: { select: { code: true } } },
      })
      const accounts = createMappingResolver(tx)
      const earlier = await tx.financialTransaction.count({
        where: { sourceType: 'PAYROLL_RUN', sourceId: disbursement.payrollRunId, type: 'PAYROLL_DISBURSEMENT', eventKey: { startsWith: `DISBURSEMENT:${disbursementId}:` } },
      })
      const registered = await financialRegister.recordAndPost(
        tx,
        {
          type: 'PAYROLL_DISBURSEMENT', sourceType: 'PAYROLL_RUN', sourceId: disbursement.payrollRunId,
          eventKey: `DISBURSEMENT:${disbursementId}:${earlier + 1}`, direction: 'OUT', amount: paidTotal, occurredAt: now,
          actorUid, actorRole, financialAccountId: account.id, partyType: 'STAFF', idempotency,
        },
        {
          reference: `${disbursement.disbursementNumber}`,
          description: `Salary payment ${disbursement.disbursementNumber}`,
          lines: [
            { accountCode: await accounts.code('LIAB.SALARIES'), debit: toNumber(paidTotal), description: 'Net salaries paid' },
            { accountCode: account.ledgerAccount.code, credit: toNumber(paidTotal), financialAccountId: account.id, description: disbursement.reference },
          ],
        },
      )
      registerId = registered.transactionId
      await tx.payslipPayment.updateMany({
        where: { id: { in: items.filter((i) => i.status === 'PAID').map((i) => i.paymentId) } },
        data: { financialTransactionId: registered.transactionId },
      })
    }

    const after = await tx.payslipPayment.findMany({ where: { disbursementId }, select: { status: true } })
    const paid = after.filter((p) => p.status === 'PAID').length
    const pending = after.filter((p) => p.status === 'PENDING').length
    const status = paid === after.length ? 'DISBURSED' : paid === 0 && pending === 0 ? 'FAILED' : paid > 0 ? 'PARTIAL' : 'PENDING'
    const claim = await tx.payrollDisbursement.updateMany({
      where: { id: disbursementId, version: disbursement.version },
      data: { status, version: { increment: 1 }, confirmedByUid: actorUid, ...(status === 'DISBURSED' ? { disbursedAt: now } : {}) },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This disbursement was changed by someone else just now. Reload and check it.')
    await auditService.recordFinancial(tx, {
      action: 'payroll.disbursement_confirmed', entityType: 'PayrollDisbursement', entityId: disbursementId, actorUid, actorRole,
      financialTransactionId: registerId,
      before: { status: disbursement.status },
      after: { status, paidNow: paidTotal, items: items.map((i) => ({ paymentId: i.paymentId, status: i.status })) },
    })
    return tx.payrollDisbursement.findUniqueOrThrow({ where: { id: disbursementId }, include: { payments: true } })
  })
  logger.info({ event: 'payroll.disbursement_confirmed', disbursementId, actorUid })
  return result
}

/** A paid salary that came back (wrong account, bounced transfer). The payslip can be paid again in another batch. */
export async function returnPayment(
  paymentId: string,
  reason: string,
  actorUid: string,
  actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  await assertPayrollV2()
  return runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const found = await tx.payslipPayment.findUnique({ where: { id: paymentId }, include: { disbursement: true } })
    if (!found) throw new FinancialError('NOT_FOUND', 404, 'Payment not found.')
    await lockRow(tx, 'payroll_runs', found.disbursement.payrollRunId)
    await lockRow(tx, 'payroll_disbursements', found.disbursementId)
    const claim = await tx.payslipPayment.updateMany({ where: { id: paymentId, status: 'PAID' }, data: { status: 'RETURNED' } })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'Only a paid salary can be marked as returned.')
    const account = await tx.financialAccount.findUniqueOrThrow({
      where: { id: found.disbursement.financialAccountId }, select: { id: true, ledgerAccount: { select: { code: true } } },
    })
    const accounts = createMappingResolver(tx)
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'PAYROLL_DISBURSEMENT', sourceType: 'PAYROLL_RUN', sourceId: found.disbursement.payrollRunId,
        eventKey: `RETURN:${paymentId}`, direction: 'IN', amount: found.amount, occurredAt: new Date(),
        actorUid, actorRole, financialAccountId: account.id, partyType: 'STAFF', idempotency,
      },
      {
        reference: `${found.disbursement.disbursementNumber}-R`,
        description: `Salary returned ${found.disbursement.disbursementNumber}`,
        lines: [
          { accountCode: account.ledgerAccount.code, debit: toNumber(found.amount), financialAccountId: account.id, description: reason },
          { accountCode: await accounts.code('LIAB.SALARIES'), credit: toNumber(found.amount), description: 'Returned salary payable again' },
        ],
      },
    )
    // The batch is no longer fully paid.
    const rest = await tx.payslipPayment.findMany({ where: { disbursementId: found.disbursementId }, select: { status: true } })
    const paid = rest.filter((p) => p.status === 'PAID').length
    await tx.payrollDisbursement.updateMany({
      where: { id: found.disbursementId },
      data: { status: paid === 0 ? 'FAILED' : 'PARTIAL', disbursedAt: null, version: { increment: 1 } },
    })
    await auditService.recordFinancial(tx, {
      action: 'payroll.payment_returned', entityType: 'PayslipPayment', entityId: paymentId, actorUid, actorRole, reason,
      financialTransactionId: registered.transactionId, before: { status: 'PAID' }, after: { status: 'RETURNED' },
    })
    return tx.payslipPayment.findUniqueOrThrow({ where: { id: paymentId } })
  })
}

export async function listForRun(runId: string) {
  return prisma.payrollDisbursement.findMany({
    where: { payrollRunId: runId }, orderBy: { createdAt: 'desc' },
    include: { payments: { include: { payslip: { select: { staffName: true, staffUid: true, netSalary: true } } } } },
  })
}

export interface RunPayoutSummary {
  netPay: string
  paid: string
  waiting: string
  toPay: string
}

/** INV-20 for one run: net pay = paid + waiting + still to pay. */
export async function runPayoutSummary(runId: string): Promise<RunPayoutSummary> {
  const payslips = await prisma.payslip.findMany({
    where: { payrollRunId: runId },
    select: { netSalary: true, payments: { select: { amount: true, status: true } } },
  })
  const netPay = sum(payslips.map((p) => p.netSalary))
  const live = payslips.flatMap((p) => p.payments)
  const paid = sum(live.filter((p) => p.status === 'PAID').map((p) => p.amount))
  const waiting = sum(live.filter((p) => p.status === 'PENDING').map((p) => p.amount))
  const toPay = sub(sub(netPay, paid), waiting)
  return { netPay: netPay.toFixed(2), paid: paid.toFixed(2), waiting: waiting.toFixed(2), toPay: (isZero(toPay) ? ZERO : toPay).toFixed(2) }
}
