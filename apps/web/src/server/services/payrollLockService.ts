/**
 * apps/web/src/server/services/payrollLockService.ts
 *
 * [CHANGE TYPE]: NEW FILE. Finance Hardening Plan P5-03, P5-05 and P5-07 (PR-16; X-35, X-37, X-38, X-39, X-41; INV-26).
 * [PURPOSE]: What locking a payroll run does beyond moving its status, and what rolling it back undoes. Both run in
 *   the caller's transaction (payrollApprovalService.lock / rollback), so the status, the journal entry, the loan
 *   repayments and the remittance rows all stand or fall together.
 *
 *   lockV2   One journal entry with a line for each component (PR-16): gross, employer pension and employer other
 *            costs against net pay, PAYE, pensions, loan principal and interest, fines and other deductions payable.
 *            Each loan on a payslip is repaid here, from the payslip (UQ-17), and the loan cached figures follow.
 *            One statutory remittance row per body is created, due on the 14th of the next month (decision I-304).
 *            It applies only when finance.v2.payroll is on and every payslip was made by the P5 calculation
 *            (calcVersion 2); otherwise it does nothing and the caller books the old three-line entry.
 *   undoV2   Refuses once any salary or statutory payment has been made. Otherwise it reverses the loan repayments,
 *            restores the loans, and cancels the remittance rows. (The ledger reversal is the caller's, as before.)
 *
 * Lock order (Part 4 §1.2): the run row (the caller), then the loans in id order, then accounts inside postEntry, and the
 * audit chain last.
 */
import 'server-only'
import type { Prisma, StatutoryRemittanceKind } from '@prisma/client'
import { add, gt, isZero, sub, sum, toNumber, ZERO } from '@/lib/money'
import { FinancialError, type FinancialTx, type IdempotencyContext } from '@/server/lib/financialUnitOfWork'
import * as financialRegister from '@/server/services/financialRegisterService'
import { createMappingResolver } from '@/server/services/accountMappingService'
import { nextNumber } from '@/server/services/invoiceNumberService'
import { isFinanceV2 } from '@/server/services/settingsService'
import { COUNTER_KEY } from '@/server/services/payrollSupport'
import { outstandingOf, splitRepayment } from '@/server/services/staffLoanMath'
import * as fineDeduction from '@/server/services/fineDeductionService'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import type { UserRole } from '@shared/types/roles'
import type { JournalLineInput } from '@/server/services/accountingService'

/** Remittances fall due on this day of the month after the payroll month (decision I-304, to be confirmed). */
export const REMITTANCE_DUE_DAY = 14

const REMITTANCE_PAYEES: Record<StatutoryRemittanceKind, string> = {
  PAYE: 'Malawi Revenue Authority (PAYE)',
  PENSION_EMPLOYEE: 'Pension fund (employee contributions)',
  PENSION_EMPLOYER: 'Pension fund (employer contributions)',
  OTHER: 'Other statutory bodies',
}

export function remittanceDueDate(month: number, year: number): Date {
  // month is 1-12: the next month is index `month`; 0-indexed Date.UTC rolls the year over by itself.
  return new Date(Date.UTC(year, month, REMITTANCE_DUE_DAY))
}

interface RunRef {
  id: string
  month: number
  year: number
  approvedByUid: string | null
  totalGross: Prisma.Decimal
  totalNet: Prisma.Decimal
}

export interface LockActor {
  actorUid: string
  actorRole: UserRole
  idempotency?: IdempotencyContext
}

export interface LockBooking {
  registerId: string
  journalEntryId: string
}

export async function lockV2(tx: FinancialTx, run: RunRef, actor: LockActor, journalReference: string): Promise<LockBooking | null> {
  if (!(await isFinanceV2('payroll'))) return null
  const payslips = await tx.payslip.findMany({ where: { payrollRunId: run.id }, orderBy: { id: 'asc' } })
  if (payslips.length === 0 || payslips.some((p) => p.calcVersion < 2)) return null

  // The run's own totals must be the sum of its payslips (X-40).
  const gross = sum(payslips.map((p) => p.grossSalary))
  const net = sum(payslips.map((p) => p.netSalary))
  if (!gross.equals(run.totalGross) || !net.equals(run.totalNet)) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'The totals of this payroll run do not match its payslips. Void the run and generate it again.',
      { runGross: run.totalGross, payslipGross: gross, runNet: run.totalNet, payslipNet: net },
    )
  }
  const paye = sum(payslips.map((p) => p.paye))
  const pensionEmployee = sum(payslips.map((p) => p.pension))
  const pensionEmployer = sum(payslips.map((p) => p.employerPension))
  const employerOther = sum(payslips.map((p) => p.employerOther))
  const otherDeduction = sum(payslips.map((p) => p.otherDeduction))
  const fineDeductionTotal = sum(payslips.map((p) => p.fineDeduction))

  // ── Loans: one repayment per payslip that has a loan deduction ─────────────────────────────────
  let loanPrincipal = ZERO
  let loanInterest = ZERO
  const withLoan = payslips.filter((p) => gt(p.loanDeduction, ZERO))
  if (withLoan.length > 0) {
    const staffIds = withLoan.map((p) => p.staffId)
    if (staffIds.some((id) => !id)) {
      throw new FinancialError('STATE_CONFLICT', 409, 'A payslip with a loan deduction has no staff record. Void the run and generate it again.')
    }
    const candidates = await tx.staffLoan.findMany({
      where: { staffId: { in: staffIds as string[] }, status: { in: ['DISBURSED', 'REPAYING'] } },
      select: { id: true }, orderBy: { id: 'asc' },
    })
    for (const c of candidates) {
      await tx.$queryRaw`SELECT "id" FROM "staff_loans" WHERE "id" = ${c.id} FOR UPDATE`
    }
    const loans = await tx.staffLoan.findMany({
      where: { id: { in: candidates.map((c) => c.id) } }, orderBy: { id: 'asc' },
    })
    const loanByStaff = new Map<string, (typeof loans)[number]>()
    for (const l of loans) {
      if (loanByStaff.has(l.staffId)) {
        throw new FinancialError('STATE_CONFLICT', 409, 'A staff member has more than one active loan. Settle one of them before locking this run.')
      }
      loanByStaff.set(l.staffId, l)
    }
    for (const p of withLoan) {
      const loan = loanByStaff.get(p.staffId as string)
      if (!loan) {
        throw new FinancialError('STATE_CONFLICT', 409,
          `${p.staffName} no longer has an active loan to repay. Void this run and generate it again.`)
      }
      if (gt(p.loanDeduction, loan.balance)) {
        throw new FinancialError('STATE_CONFLICT', 409,
          `${p.staffName}'s loan balance is now less than the deduction on the payslip. Void this run and generate it again.`)
      }
      const repaid = await tx.staffLoanRepayment.aggregate({
        where: { loanId: loan.id, reversedAt: null }, _sum: { principalPortion: true, interestPortion: true },
      })
      const owed = outstandingOf(loan, {
        principal: repaid._sum.principalPortion ?? ZERO, interest: repaid._sum.interestPortion ?? ZERO,
      })
      const split = splitRepayment(p.loanDeduction, owed)
      const newBalance = sub(loan.balance, p.loanDeduction)
      const settled = isZero(newBalance)
      const repayment = await tx.staffLoanRepayment.create({
        data: {
          loanId: loan.id, amount: p.loanDeduction, principalPortion: split.principal, interestPortion: split.interest,
          source: 'PAYROLL', payslipId: p.id, payrollRunId: run.id, recordedByUid: actor.actorUid,
          repaidAt: new Date(), balanceAfter: newBalance,
        },
      })
      const claim = await tx.staffLoan.updateMany({
        where: { id: loan.id, balance: loan.balance },
        data: {
          balance: newBalance, totalRepaid: { increment: p.loanDeduction }, status: settled ? 'SETTLED' : 'REPAYING',
          settledAt: settled ? new Date() : null, version: { increment: 1 },
        },
      })
      if (claim.count !== 1) {
        throw new FinancialError('STATE_CONFLICT', 409, `${p.staffName}'s loan was changed by someone else just now. Reload and try again.`)
      }
      if (settled) {
        await tx.salaryStructure.updateMany({ where: { staffUid: p.staffUid }, data: { monthlyLoanDeduction: 0 } })
      }
      await tx.payslip.update({ where: { id: p.id }, data: { loanRepaymentId: repayment.id } })
      loanPrincipal = add(loanPrincipal, split.principal)
      loanInterest = add(loanInterest, split.interest)
    }
  }

  // [P5-08] A fine taken from salary settles the fine. Only when some payslip lost one (the channel is off by default).
  if (gt(fineDeductionTotal, ZERO)) await fineDeduction.applyAtLock(tx, run.id, payslips)

  // ── The entry (PR-16) ──────────────────────────────────────────────────────────────────────────
  const accounts = createMappingResolver(tx)
  const lines: JournalLineInput[] = []
  for (const l of componentLines({ gross, net, paye, pensionEmployee, pensionEmployer, employerOther, otherDeduction, fineDeduction: fineDeductionTotal, loanPrincipal, loanInterest })) {
    const accountCode = await accounts.code(l.key)
    lines.push(l.side === 'debit'
      ? { accountCode, debit: toNumber(l.amount), description: l.description }
      : { accountCode, credit: toNumber(l.amount), description: l.description })
  }

  if (lines.length === 0) {
    logger.warn({ event: 'payroll.lock_nothing_to_book', runId: run.id })
    await createRemittances(tx, run, { paye, pensionEmployee, pensionEmployer, employerOther })
    return null
  }

  const earlier = await tx.financialTransaction.count({
    where: { sourceType: 'PAYROLL_RUN', sourceId: run.id, type: 'PAYROLL_RECOGNITION' },
  })
  const registered = await financialRegister.recordAndPost(
    tx,
    {
      type: 'PAYROLL_RECOGNITION', sourceType: 'PAYROLL_RUN', sourceId: run.id, eventKey: `RECOGNITION:v${earlier + 1}`,
      direction: 'NONE', amount: add(add(gross, pensionEmployer), employerOther), occurredAt: new Date(),
      actorUid: actor.actorUid, actorRole: actor.actorRole, approvedByUid: run.approvedByUid, idempotency: actor.idempotency,
    },
    { reference: journalReference, description: `Payroll run — ${run.month}/${run.year}`, lines },
  )
  await createRemittances(tx, run, { paye, pensionEmployee, pensionEmployer, employerOther })
  return { registerId: registered.transactionId, journalEntryId: registered.journalEntryId }
}

export interface ComponentTotals {
  gross: Prisma.Decimal
  net: Prisma.Decimal
  paye: Prisma.Decimal
  pensionEmployee: Prisma.Decimal
  pensionEmployer: Prisma.Decimal
  employerOther: Prisma.Decimal
  otherDeduction: Prisma.Decimal
  fineDeduction: Prisma.Decimal
  loanPrincipal: Prisma.Decimal
  loanInterest: Prisma.Decimal
}

/** The lines of PR-16, in order, for the amounts that are not zero. Used by the lock and by its preview, so they agree. */
export function componentLines(t: ComponentTotals): Array<{
  key: Parameters<ReturnType<typeof createMappingResolver>['code']>[0]; side: 'debit' | 'credit'; amount: Prisma.Decimal; description: string
}> {
  const all: Array<{ key: Parameters<ReturnType<typeof createMappingResolver>['code']>[0]; side: 'debit' | 'credit'; amount: Prisma.Decimal; description: string }> = [
    { key: 'EXPENSE.PAYROLL', side: 'debit', amount: t.gross, description: 'Gross staff salaries' },
    { key: 'EXPENSE.EMPLOYER_PENSION', side: 'debit', amount: t.pensionEmployer, description: 'Employer pension contributions' },
    { key: 'EXPENSE.EMPLOYER_OTHER', side: 'debit', amount: t.employerOther, description: 'Other employer costs' },
    { key: 'LIAB.SALARIES', side: 'credit', amount: t.net, description: 'Net payroll payable' },
    { key: 'LIAB.PAYE', side: 'credit', amount: t.paye, description: 'PAYE payable' },
    { key: 'LIAB.PENSION_EE', side: 'credit', amount: t.pensionEmployee, description: 'Employee pension payable' },
    { key: 'LIAB.PENSION_ER', side: 'credit', amount: t.pensionEmployer, description: 'Employer pension payable' },
    { key: 'LIAB.STATUTORY_OTHER', side: 'credit', amount: t.employerOther, description: 'Other statutory payable' },
    { key: 'ASSET.LOAN_RECEIVABLE', side: 'credit', amount: t.loanPrincipal, description: 'Staff loan principal repaid by payroll' },
    { key: 'REVENUE.LOAN_INTEREST', side: 'credit', amount: t.loanInterest, description: 'Staff loan interest collected by payroll' },
    { key: 'AR.FINE', side: 'credit', amount: t.fineDeduction, description: 'Fines taken from salary' },
    { key: 'LIAB.AP', side: 'credit', amount: t.otherDeduction, description: 'Other deductions payable' },
  ]
  return all.filter((l) => gt(l.amount, ZERO))
}

export interface LockPreview {
  /** False for a run made by the old calculation (it is booked as three lines, as before). */
  detailed: boolean
  lines: Array<{ accountCode: string; accountName: string; debit: number; credit: number; description: string }>
  totalDebit: number
  totalCredit: number
  balanced: boolean
  /** Things Finance should look at before locking (a loan that has changed since the run was made). */
  warnings: string[]
}

/** What locking this run would book, without booking anything. Reads only. */
export async function previewLock(runId: string): Promise<LockPreview> {
  const db = prisma
  const run = await db.payrollRun.findUnique({ where: { id: runId }, select: { id: true, totalGross: true, totalNet: true } })
  if (!run) throw new FinancialError('NOT_FOUND', 404, 'Payroll run not found.')
  const payslips = await db.payslip.findMany({ where: { payrollRunId: runId }, orderBy: { id: 'asc' } })
  const detailed = (await isFinanceV2('payroll')) && payslips.length > 0 && payslips.every((p) => p.calcVersion >= 2)
  if (!detailed) return { detailed: false, lines: [], totalDebit: 0, totalCredit: 0, balanced: true, warnings: [] }

  const warnings: string[] = []
  let loanPrincipal = ZERO
  let loanInterest = ZERO
  for (const p of payslips.filter((x) => gt(x.loanDeduction, ZERO))) {
    const loan = p.staffId
      ? await db.staffLoan.findFirst({ where: { staffId: p.staffId, status: { in: ['DISBURSED', 'REPAYING'] } } })
      : null
    if (!loan || gt(p.loanDeduction, loan.balance)) {
      warnings.push(`${p.staffName}: the loan is no longer large enough for this payslip's deduction. Void the run and generate it again.`)
      continue
    }
    const repaid = await db.staffLoanRepayment.aggregate({
      where: { loanId: loan.id, reversedAt: null }, _sum: { principalPortion: true, interestPortion: true },
    })
    const split = splitRepayment(p.loanDeduction, outstandingOf(loan, {
      principal: repaid._sum.principalPortion ?? ZERO, interest: repaid._sum.interestPortion ?? ZERO,
    }))
    loanPrincipal = add(loanPrincipal, split.principal)
    loanInterest = add(loanInterest, split.interest)
  }
  const totals: ComponentTotals = {
    gross: sum(payslips.map((p) => p.grossSalary)), net: sum(payslips.map((p) => p.netSalary)),
    paye: sum(payslips.map((p) => p.paye)), pensionEmployee: sum(payslips.map((p) => p.pension)),
    pensionEmployer: sum(payslips.map((p) => p.employerPension)), employerOther: sum(payslips.map((p) => p.employerOther)),
    otherDeduction: sum(payslips.map((p) => p.otherDeduction)), fineDeduction: sum(payslips.map((p) => p.fineDeduction)),
    loanPrincipal, loanInterest,
  }
  if (!totals.gross.equals(run.totalGross) || !totals.net.equals(run.totalNet)) {
    warnings.push('The totals of this run do not match its payslips. Void the run and generate it again.')
  }
  const accounts = createMappingResolver(db)
  const built = componentLines(totals)
  const codes = await Promise.all(built.map((l) => accounts.code(l.key)))
  const names = await db.chartOfAccount.findMany({ where: { code: { in: codes } }, select: { code: true, name: true } })
  const nameOf = new Map<string, string>(names.map((n) => [n.code, n.name] as [string, string]))
  const lines = built.map((l, i) => {
    const accountCode = codes[i] ?? ''
    return {
      accountCode, accountName: nameOf.get(accountCode) ?? accountCode, description: l.description,
      debit: l.side === 'debit' ? toNumber(l.amount) : 0, credit: l.side === 'credit' ? toNumber(l.amount) : 0,
    }
  })
  const totalDebit = lines.reduce((a, l) => a + l.debit, 0)
  const totalCredit = lines.reduce((a, l) => a + l.credit, 0)
  return { detailed: true, lines, totalDebit, totalCredit, balanced: Math.abs(totalDebit - totalCredit) < 0.005, warnings }
}

async function createRemittances(
  tx: FinancialTx,
  run: Pick<RunRef, 'id' | 'month' | 'year'>,
  amounts: { paye: Prisma.Decimal; pensionEmployee: Prisma.Decimal; pensionEmployer: Prisma.Decimal; employerOther: Prisma.Decimal },
): Promise<void> {
  const due: Array<[StatutoryRemittanceKind, Prisma.Decimal]> = [
    ['PAYE', amounts.paye], ['PENSION_EMPLOYEE', amounts.pensionEmployee],
    ['PENSION_EMPLOYER', amounts.pensionEmployer], ['OTHER', amounts.employerOther],
  ]
  for (const [kind, amount] of due) {
    if (!gt(amount, ZERO)) continue
    const n = await nextNumber(tx, COUNTER_KEY.STATUTORY_REMITTANCE, run.year)
    await tx.statutoryRemittance.create({
      data: {
        remittanceNumber: `REM-${run.year}-${String(n).padStart(6, '0')}`,
        payrollRunId: run.id, kind, periodMonth: run.month, periodYear: run.year, payeeName: REMITTANCE_PAYEES[kind],
        amountDue: amount, dueDate: remittanceDueDate(run.month, run.year),
      },
    })
  }
}

/**
 * Called by rollback before the run is claimed. Refuses once money has gone out: a salary payment that is waiting or
 * paid, or any amount paid to a statutory body. Those must be dealt with first (a returned or failed payment frees it).
 */
export async function assertNothingPaid(tx: FinancialTx, runId: string): Promise<void> {
  const live = await tx.payslipPayment.count({
    where: { payslip: { payrollRunId: runId }, status: { in: ['PENDING', 'PAID'] } },
  })
  if (live > 0) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'Salaries of this run have been paid or are being paid, so it cannot be rolled back. Mark failed or returned payments first, or correct the books with an adjusting entry.',
    )
  }
  const paid = await tx.statutoryRemittance.count({
    where: { payrollRunId: runId, status: { not: 'CANCELLED' }, amountPaid: { gt: 0 } },
  })
  if (paid > 0) {
    throw new FinancialError(
      'STATE_CONFLICT', 409,
      'Tax or pension for this run has already been paid, so it cannot be rolled back. Correct the books with an adjusting entry.',
    )
  }
}

/** Undo the loan repayments and the remittance rows of a locked run. Data-driven: it does nothing for an old run. */
export async function undoV2(tx: FinancialTx, runId: string, reason: string, actorUid: string): Promise<void> {
  await fineDeduction.undoAtRollback(tx, runId)
  const repayments = await tx.staffLoanRepayment.findMany({
    where: { payrollRunId: runId, source: 'PAYROLL', reversedAt: null }, orderBy: { loanId: 'asc' },
  })
  for (const r of repayments) {
    await tx.$queryRaw`SELECT "id" FROM "staff_loans" WHERE "id" = ${r.loanId} FOR UPDATE`
    const loan = await tx.staffLoan.findUniqueOrThrow({ where: { id: r.loanId } })
    const marked = await tx.staffLoanRepayment.updateMany({
      where: { id: r.id, reversedAt: null },
      data: { reversedAt: new Date(), reversedByUid: actorUid, reversalReason: `Payroll rolled back: ${reason}` },
    })
    if (marked.count !== 1) throw new FinancialError('ALREADY_REVERSED', 409, 'A loan repayment of this run was already reversed.')
    const balance = add(loan.balance, r.amount)
    const totalRepaid = sub(loan.totalRepaid, r.amount)
    await tx.staffLoan.update({
      where: { id: loan.id },
      data: {
        balance, totalRepaid: gt(totalRepaid, ZERO) ? totalRepaid : ZERO,
        status: gt(totalRepaid, ZERO) ? 'REPAYING' : 'DISBURSED', settledAt: null, version: { increment: 1 },
      },
    })
    if (loan.status === 'SETTLED') {
      // The deduction that stopped when the loan was settled starts again.
      const staff = await tx.staffProfile.findUnique({ where: { id: loan.staffId }, select: { uid: true } })
      if (staff) await tx.salaryStructure.updateMany({ where: { staffUid: staff.uid }, data: { monthlyLoanDeduction: loan.monthlyDeduction } })
    }
    await tx.payslip.updateMany({ where: { loanRepaymentId: r.id }, data: { loanRepaymentId: null } })
  }
  await tx.statutoryRemittance.updateMany({
    where: { payrollRunId: runId, status: { not: 'CANCELLED' } },
    data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: `Payroll rolled back: ${reason}` },
  })
}
