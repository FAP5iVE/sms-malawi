/**
 * apps/web/src/server/services/staffLoanService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-06 and P5-07 (A1-F12, OP-18, EV-C; X-35 to X-38; OQ-09;
 *   PR-20, PR-21, PR-22; UQ-17; INV-11).
 * [PURPOSE]: Staff loans with real money records, used when finance.v2.loans (with payroll and the accounts registry)
 *   is on. The older functions in hrService keep serving the screens while it is off.
 *
 *   disburse         an APPROVED loan is paid out from a registry account (open for DISBURSE_LOANS) with a method, a
 *                    reference and evidence. Posts Dr Staff loan receivable (the PRINCIPAL only, OQ-09), Cr the
 *                    account. One disbursement per loan.
 *   recordRepayment  a repayment made by hand (cash or transfer): never more than is owed; split between principal
 *                    and interest in proportion; posts Dr the account, Cr receivable (principal), Cr loan interest
 *                    income (interest, recognised now that it is collected). Evidence required.
 *   writeOff         High Rank only, with a reason: the unpaid principal moves to bad debt (Dr bad debt, Cr
 *                    receivable); the unpaid interest, never booked, is simply dropped. The loan is SETTLED.
 *   statement        the loan with its disbursement and every repayment (INV-11 reads these).
 *   findDrift        loans whose cached balance is not what their repayments say (INV-11).
 *
 * A repayment taken from payroll is made when the run is locked (payrollLockService), not here.
 * Lock order: loan row, then accounts inside the posting, audit last.
 */
import 'server-only'
import crypto from 'node:crypto'
import type { PaymentMethod } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { gt, isZero, sub, sum, toNumber, ZERO } from '@/lib/money'
import { FinancialError, runFinancialTransaction, type FinancialTx, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import { assertSegregation, resolvePerson } from '@/server/lib/selfReview'
import * as auditService from '@/server/services/auditService'
import * as financialRegister from '@/server/services/financialRegisterService'
import * as settingsService from '@/server/services/settingsService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import {
  assertLoansV2, attachEvidence, evidenceKindFor, EVIDENCE_OWNER, resolvePayingAccount, storeEvidence, type EvidenceUpload,
} from '@/server/services/payrollSupport'
import { assertChequeAccount, chequeNeedsClearing, CHEQUE_RECEIVING_USES } from '@/server/lib/chequeClearing' // [I-509]
import { balanceAgrees, outstandingOf, splitRepayment } from '@/server/services/staffLoanMath'
import type { UserRole } from '@shared/types/roles'

export interface LoanMoneyInput {
  financialAccountId: string
  method: PaymentMethod
  reference: string
  paidAt?: Date
}

async function lockLoan(tx: FinancialTx, loanId: string) {
  await tx.$queryRaw`SELECT "id" FROM "staff_loans" WHERE "id" = ${loanId} FOR UPDATE`
  const loan = await tx.staffLoan.findUnique({ where: { id: loanId }, include: { staff: { select: { uid: true, firstName: true, lastName: true } } } })
  if (!loan) throw new FinancialError('NOT_FOUND', 404, 'Loan not found.')
  return loan
}

async function repaidSoFar(db: Pick<FinancialTx, 'staffLoanRepayment'>, loanId: string) {
  const row = await db.staffLoanRepayment.aggregate({
    where: { loanId, reversedAt: null }, _sum: { principalPortion: true, interestPortion: true },
  })
  return { principal: row._sum.principalPortion ?? ZERO, interest: row._sum.interestPortion ?? ZERO }
}

export async function disburse(
  loanId: string, input: LoanMoneyInput, file: EvidenceUpload, actorUid: string, actorRole: UserRole, idempotency?: IdempotencyContext,
) {
  await assertLoansV2()
  const segregate = await settingsService.isFinanceV2('permissions')
  const evidence = await storeEvidence(file)
  const loan = await runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const current = await lockLoan(tx, loanId)
    if (current.status !== 'APPROVED') {
      throw new FinancialError('STATE_CONFLICT', 409, `Only an approved loan can be disbursed (this one is ${current.status}).`)
    }
    if (segregate) {
      const actor = await resolvePerson(tx, actorUid)
      assertSegregation('SoD-14', actor, { uid: current.staff.uid, staffId: current.staffId }, 'You cannot disburse your own loan. Ask another authorised user.')
      if (current.approvedByUid) {
        assertSegregation('SoD-05', actor, await resolvePerson(tx, current.approvedByUid), 'You approved this loan, so another authorised user must disburse it.')
      }
    }
    const account = await resolvePayingAccount(tx, input.financialAccountId, 'DISBURSE_LOANS', input.method)
    const accounts = createMappingResolver(tx)
    const paidAt = input.paidAt ?? new Date()
    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'LOAN_DISBURSEMENT', sourceType: 'STAFF_LOAN', sourceId: loanId, eventKey: 'DISBURSEMENT', direction: 'OUT',
        amount: current.amount, occurredAt: paidAt, actorUid, actorRole, approvedByUid: current.approvedByUid,
        financialAccountId: account.id, partyType: 'STAFF', partyId: current.staffId, idempotency,
      },
      {
        reference: `LOAN-${loanId.slice(-8).toUpperCase()}`,
        description: `Staff loan paid out — ${current.staff.firstName} ${current.staff.lastName}`,
        lines: [
          { accountCode: await accounts.code('ASSET.LOAN_RECEIVABLE'), debit: toNumber(current.amount), partyType: 'STAFF', partyId: current.staffId, description: 'Staff loan principal' },
          { accountCode: account.ledgerCode, credit: toNumber(current.amount), financialAccountId: account.id, description: input.reference },
        ],
      },
    )
    const claim = await tx.staffLoan.updateMany({
      where: { id: loanId, status: 'APPROVED' },
      data: { status: 'DISBURSED', disbursedAt: paidAt, disbursedByUid: actorUid, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This loan was changed by someone else just now. Reload and try again.')
    const row = await tx.staffLoanDisbursement.create({
      data: {
        loanId, amount: current.amount, method: input.method, financialAccountId: account.id, reference: input.reference.trim(),
        paidAt, paidByUid: actorUid, financialTransactionId: registered.transactionId,
      },
    })
    await attachEvidence(tx, { type: EVIDENCE_OWNER.STAFF_LOAN_DISBURSEMENT, id: row.id }, evidenceKindFor(input.method), evidence, actorUid)
    const deduction = await tx.salaryStructure.updateMany({
      where: { staffUid: current.staff.uid }, data: { monthlyLoanDeduction: current.monthlyDeduction },
    })
    if (deduction.count === 0) logger.warn({ event: 'loan.disbursed_no_salary_structure', loanId, staffUid: current.staff.uid })
    await auditService.recordFinancial(tx, {
      action: 'hr.loan_disbursed', entityType: 'StaffLoan', entityId: loanId, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: { status: 'APPROVED' },
      after: { status: 'DISBURSED', amount: current.amount, financialAccountId: account.id, method: input.method, reference: input.reference.trim() },
    })
    return tx.staffLoan.findUniqueOrThrow({ where: { id: loanId }, include: { disbursement: true } })
  })
  logger.info({ event: 'loan.disbursed', loanId, actorUid })
  return loan
}

export async function recordRepayment(
  loanId: string, amountText: string, input: LoanMoneyInput, file: EvidenceUpload, actorUid: string, actorRole: UserRole,
  idempotency?: IdempotencyContext,
) {
  await assertLoansV2()
  const segregate = await settingsService.isFinanceV2('permissions')
  // [I-509] With cash control on, a cheque repaying a loan goes into the cheque clearing account like any other cheque.
  const clearing = await chequeNeedsClearing(input.method)
  const evidence = await storeEvidence(file)
  const result = await runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const loan = await lockLoan(tx, loanId)
    if (loan.status !== 'DISBURSED' && loan.status !== 'REPAYING') {
      throw new FinancialError('STATE_CONFLICT', 409, `A repayment can be recorded only on a loan that is being repaid (this one is ${loan.status}).`)
    }
    if (segregate) {
      assertSegregation('SoD-14', await resolvePerson(tx, actorUid), { uid: loan.staff.uid, staffId: loan.staffId }, 'You cannot record a repayment on your own loan. Ask another authorised user.')
    }
    const amount = sum([amountText])
    if (!gt(amount, ZERO)) throw new FinancialError('VALIDATION_ERROR', 400, 'The repayment must be more than zero.')
    if (gt(amount, loan.balance)) {
      throw new FinancialError('VALIDATION_ERROR', 400, `Only ${loan.balance.toFixed(2)} is still owed on this loan.`)
    }
    const owed = outstandingOf(loan, await repaidSoFar(tx, loanId))
    const split = splitRepayment(amount, owed)
    const account = await resolvePayingAccount(
      tx, input.financialAccountId, clearing ? CHEQUE_RECEIVING_USES : 'DISBURSE_LOANS', input.method,
    )
    assertChequeAccount(clearing, account)
    const accounts = createMappingResolver(tx)
    const repaidAt = input.paidAt ?? new Date()
    const repaymentId = crypto.randomUUID()
    const newBalance = sub(loan.balance, amount)
    const settled = isZero(newBalance)

    const registered = await financialRegister.recordAndPost(
      tx,
      {
        type: 'LOAN_REPAYMENT', sourceType: 'STAFF_LOAN', sourceId: loanId, eventKey: `REPAYMENT:${repaymentId}`, direction: 'IN',
        amount, occurredAt: repaidAt, actorUid, actorRole, financialAccountId: account.id, partyType: 'STAFF', partyId: loan.staffId, idempotency,
      },
      {
        reference: `LOAN-${loanId.slice(-8).toUpperCase()}-R`,
        description: `Staff loan repayment — ${loan.staff.firstName} ${loan.staff.lastName}`,
        lines: [
          { accountCode: account.ledgerCode, debit: toNumber(amount), financialAccountId: account.id, description: input.reference },
          ...(gt(split.principal, ZERO)
            ? [{ accountCode: await accounts.code('ASSET.LOAN_RECEIVABLE'), credit: toNumber(split.principal), partyType: 'STAFF' as const, partyId: loan.staffId, description: 'Loan principal repaid' }]
            : []),
          ...(gt(split.interest, ZERO)
            ? [{ accountCode: await accounts.code('REVENUE.LOAN_INTEREST'), credit: toNumber(split.interest), description: 'Loan interest collected' }]
            : []),
        ],
      },
    )
    await tx.staffLoanRepayment.create({
      data: {
        id: repaymentId, loanId, amount, principalPortion: split.principal, interestPortion: split.interest, source: 'MANUAL',
        financialAccountId: account.id, method: input.method, reference: input.reference.trim(), recordedByUid: actorUid,
        repaidAt, balanceAfter: newBalance, financialTransactionId: registered.transactionId,
      },
    })
    const claim = await tx.staffLoan.updateMany({
      where: { id: loanId, balance: loan.balance },
      data: {
        balance: newBalance, totalRepaid: { increment: amount }, status: settled ? 'SETTLED' : 'REPAYING',
        settledAt: settled ? repaidAt : null, version: { increment: 1 },
      },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This loan was changed by someone else just now. Reload and try again.')
    if (settled) await tx.salaryStructure.updateMany({ where: { staffUid: loan.staff.uid }, data: { monthlyLoanDeduction: 0 } })
    await attachEvidence(tx, { type: EVIDENCE_OWNER.STAFF_LOAN_REPAYMENT, id: repaymentId }, evidenceKindFor(input.method), evidence, actorUid)
    await auditService.recordFinancial(tx, {
      action: 'hr.loan_repayment_recorded', entityType: 'StaffLoan', entityId: loanId, actorUid, actorRole,
      financialTransactionId: registered.transactionId,
      before: { balance: loan.balance, status: loan.status },
      after: { balance: newBalance, status: settled ? 'SETTLED' : 'REPAYING', amount, principal: split.principal, interest: split.interest },
    })
    return tx.staffLoan.findUniqueOrThrow({ where: { id: loanId }, include: { repayments: { orderBy: { repaidAt: 'desc' } } } })
  })
  logger.info({ event: 'loan.repayment_recorded', loanId, actorUid })
  return result
}

export async function writeOff(
  loanId: string, reason: string, actorUid: string, actorRole: UserRole, idempotency?: IdempotencyContext,
) {
  await assertLoansV2()
  const segregate = await settingsService.isFinanceV2('permissions')
  return runFinancialTransaction({ actorUid, idempotency }, async (tx) => {
    const loan = await lockLoan(tx, loanId)
    if (loan.status !== 'DISBURSED' && loan.status !== 'REPAYING') {
      throw new FinancialError('STATE_CONFLICT', 409, `Only a loan that is being repaid can be written off (this one is ${loan.status}).`)
    }
    if (segregate) {
      assertSegregation('SoD-14', await resolvePerson(tx, actorUid), { uid: loan.staff.uid, staffId: loan.staffId }, 'You cannot write off your own loan.')
    }
    const owed = outstandingOf(loan, await repaidSoFar(tx, loanId))
    const accounts = createMappingResolver(tx)
    const now = new Date()
    let registerId: string | undefined
    if (gt(owed.principal, ZERO)) {
      const registered = await financialRegister.recordAndPost(
        tx,
        {
          type: 'LOAN_WRITE_OFF', sourceType: 'STAFF_LOAN', sourceId: loanId, eventKey: 'WRITE_OFF', direction: 'NONE',
          amount: owed.principal, occurredAt: now, actorUid, actorRole, partyType: 'STAFF', partyId: loan.staffId, idempotency,
        },
        {
          reference: `LOAN-${loanId.slice(-8).toUpperCase()}-W`,
          description: `Staff loan written off — ${loan.staff.firstName} ${loan.staff.lastName}`,
          lines: [
            { accountCode: await accounts.code('EXPENSE.BAD_DEBT'), debit: toNumber(owed.principal), description: reason },
            { accountCode: await accounts.code('ASSET.LOAN_RECEIVABLE'), credit: toNumber(owed.principal), partyType: 'STAFF', partyId: loan.staffId, description: 'Unpaid loan principal' },
          ],
        },
      )
      registerId = registered.transactionId
    }
    await tx.staffLoanRepayment.create({
      data: {
        loanId, amount: loan.balance, principalPortion: owed.principal, interestPortion: owed.interest, source: 'WRITE_OFF',
        reference: reason, recordedByUid: actorUid, repaidAt: now, balanceAfter: ZERO, financialTransactionId: registerId ?? null,
      },
    })
    const claim = await tx.staffLoan.updateMany({
      where: { id: loanId, balance: loan.balance },
      data: { balance: ZERO, status: 'SETTLED', settledAt: now, version: { increment: 1 } },
    })
    if (claim.count !== 1) throw new FinancialError('STATE_CONFLICT', 409, 'This loan was changed by someone else just now. Reload and try again.')
    await tx.salaryStructure.updateMany({ where: { staffUid: loan.staff.uid }, data: { monthlyLoanDeduction: 0 } })
    await auditService.recordFinancial(tx, {
      action: 'hr.loan_written_off', entityType: 'StaffLoan', entityId: loanId, actorUid, actorRole, reason,
      financialTransactionId: registerId,
      before: { balance: loan.balance, status: loan.status },
      after: { balance: ZERO, status: 'SETTLED', principalWrittenOff: owed.principal, interestDropped: owed.interest },
    })
    return tx.staffLoan.findUniqueOrThrow({ where: { id: loanId } })
  })
}

export async function statement(loanId: string) {
  const loan = await prisma.staffLoan.findUnique({
    where: { id: loanId },
    include: {
      disbursement: true,
      repayments: { orderBy: { repaidAt: 'asc' }, include: { payrollRun: { select: { month: true, year: true } } } },
    },
  })
  if (!loan) throw new FinancialError('NOT_FOUND', 404, 'Loan not found.')
  const owed = outstandingOf(loan, await repaidSoFar(prisma, loanId))
  return { loan, outstanding: { principal: owed.principal.toFixed(2), interest: owed.interest.toFixed(2), total: owed.total.toFixed(2) } }
}

/** INV-11: loans whose balance is not principal + interest - what live repayments say was repaid. */
export async function findDrift(limit = 50): Promise<Array<{ loanId: string; balance: string; expected: string }>> {
  const loans = await prisma.staffLoan.findMany({
    where: { status: { in: ['DISBURSED', 'REPAYING', 'SETTLED'] } }, orderBy: { id: 'asc' },
  })
  const grouped = await prisma.staffLoanRepayment.groupBy({
    by: ['loanId'], where: { reversedAt: null }, _sum: { principalPortion: true, interestPortion: true },
  })
  const repaid = new Map(grouped.map((g) => [g.loanId, { principal: g._sum.principalPortion ?? ZERO, interest: g._sum.interestPortion ?? ZERO }]))
  const out: Array<{ loanId: string; balance: string; expected: string }> = []
  for (const loan of loans) {
    const r = repaid.get(loan.id) ?? { principal: ZERO, interest: ZERO }
    if (!balanceAgrees(loan, r)) {
      out.push({ loanId: loan.id, balance: loan.balance.toFixed(2), expected: outstandingOf(loan, r).total.toFixed(2) })
      if (out.length >= limit) break
    }
  }
  return out
}
