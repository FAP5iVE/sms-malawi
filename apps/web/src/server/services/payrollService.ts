/*
 * apps/web/src/server/services/payrollService.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT, three fixes
 * [R-PHASE]: R10 — Finance II: Payroll, Forecasting & the Finance↔Library
 *   Reconciliation
 * [PURPOSE]:
 *   1. Replaced the hardcoded PAYE tax brackets (100_000/350_000/
 *      2_000_000 monthly thresholds, 0.15/0.3/0.35 rates) and
 *      PENSION_RATE=0.05 with reads from
 *      SETTING_KEYS.FINANCE_PAYE_BRACKETS/FINANCE_PENSION_PERCENT
 *      (Phase 1B; already built and simply uncalled — the fourth
 *      confirmed instance of a Settings panel with zero effect on real
 *      computation, after grading/3A, promotion/3C, and this one).
 *      FINANCE_PAYE_BRACKETS' bounds are annual (PayeBracket.minAnnualMwk/
 *      maxAnnualMwk), while this function computes a monthly gross —
 *      calculateMonthlyPAYE() below annualizes the monthly gross,
 *      applies genuine marginal (bracket-by-bracket) taxation across the
 *      configured brackets, then divides the resulting annual tax by 12.
 *   2. processMonthlyPayroll(): wrapped the PayrollRun create → per-staff
 *      Payslip create (+ loan-balance decrement) → PDF generation →
 *      status-update sequence in a single Prisma $transaction, so a
 *      mid-run crash cannot leave a run permanently stuck at PROCESSING
 *      against the @@unique([month,year]) constraint (which blocks any
 *      retry for that month regardless of the stuck row's status, since
 *      the existing-run check above is unconditional on status). PDF
 *      generation launches a headless browser per staff member and is
 *      genuinely slow — an explicit, generous transaction timeout (2
 *      minutes) is passed to accommodate this rather than leaving Prisma's
 *      default ~5s interactive-transaction timeout to fail large runs.
 *   3. staffName is now resolved via a real join against StaffProfile
 *      (matched by uid, the same "no Prisma relation exists for a
 *      Firebase-UID plain-string reference" pattern R9 established for
 *      invoice-note authors) instead of being set to the raw staffUid —
 *      the fifth confirmed "raw ID instead of name" instance in this
 *      audit.
 *
 *   [POST-R11, user-requested follow-up beyond the roadmap's literal
 *   scope]: this run loop previously decremented
 *   SalaryStructure.loanBalance — a field confirmed to have zero readers
 *   anywhere in the codebase, entirely disconnected from StaffLoan
 *   (the real, UI-connected loan model the Loans tab built in R11
 *   displays). Removed that dead write; after the transaction commits,
 *   each staff member's loanDeduction is now reconciled against their
 *   real StaffLoan via hrService.recordLoanRepayment() (which also
 *   settles the loan and clears SalaryStructure.monthlyLoanDeduction
 *   once the balance reaches zero — see hrService.ts's disburseLoan()/
 *   recordLoanRepayment() for the other half of this connection).
 *
 *   [Payroll Runs & Approvals / My Pay redesign, user-requested]:
 *     - getPayrollRunWindow()/getPayrollScalarSettings(): Settings >
 *       Finance > "Payroll Processing Day" (payroll_day_of_month) was a
 *       real, saved setting read by nothing — Run Payroll could be
 *       clicked on any date, any number of times (blocked only by luck,
 *       via the @@unique([month,year]) constraint on a *successful*
 *       first run). processMonthlyPayroll() now genuinely enforces a
 *       window of payroll_run_window_days days starting on
 *       payroll_day_of_month before it will create a run at all; once a
 *       month is run, the existing unique constraint already makes that
 *       permanent — this only closes the "whenever" half of the gap.
 *     - getPayrollHistory(): now resolves totalPaye/totalPension per run
 *       (summed from that run's own payslips — not a stored, independently
 *       driftable column) and runByUid/submittedByUid/approvedByUid to
 *       display names, for the Payroll Runs & Approvals history table.
 *     - getPayrollRunDetail(): new — GET /payroll/:id's "Inspect Payslips"
 *       drill-down. PayrollApprovalPanel.tsx (Phase D13) noted no such
 *       route existed and removed its own per-staff line table rather
 *       than call one; this adds it against the real Payslip rows.
 *     - getMySalaryStructure(): new — GET /payroll/my-salary did not
 *       exist at all (useMySalaryStructure() called it and 404'd). Built
 *       against the same base-salary + itemized-recurring-StaffAllowance
 *       computation this file already performs for a real payslip, not
 *       the stale flat SalaryStructure.allowances/loanBalance columns.
 * [DEPENDS ON]: settingsService.ts (FINANCE_PAYE_BRACKETS/
 *   FINANCE_PENSION_PERCENT, already correctly built), StaffProfile model,
 *   hrService.recordLoanRepayment() (POST-R11 loan↔payroll reconciliation)
 */

import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { generatePayslipPdf, type PayslipEarnings } from '@/server/services/receiptService'
import * as settingsService from '@/server/services/settingsService'
import * as hrService from '@/server/services/hrService'
import * as auditService from '@/server/services/auditService'
import { SETTING_KEYS } from '@shared/types/settings'
import type { PayeBracket } from '@shared/types/settings'
import type { ApiPayrollRunWindow, ApiSalaryStructure } from '@shared/types/api'
import type { UserRole } from '@shared/types/roles'
import { monthLeaveReduction, leaveDeductionAmount } from '@shared/utils/leave'
import type { PayrollStatus } from '@prisma/client'
import { FinancialError, runFinancialTransaction } from '@/server/lib/financialUnitOfWork'
import { add, round2, ZERO, toNumber } from '@/lib/money'
import * as fineDeductionService from '@/server/services/fineDeductionService'
import { calculatePayslip, PayslipCalculationError, sumPayslips, type PayslipFigures } from '@/server/services/payrollCalculation'

/** [P5-02] A run in one of these states no longer holds its month: a new version can be generated. */
const RUN_DONE_STATES: PayrollStatus[] = ['VOIDED', 'FAILED']

// ─────────────────────────────────────────────────────────────────────────────
// RUN WINDOW — payroll_day_of_month / payroll_run_window_days
//
// Both are plain generic-string SystemSettings rows (like settings.ts's own
// FINANCE_KEYS scalars), not part of the typed SETTING_KEYS/settingsService
// registry, so they're read directly here rather than fighting that typed
// system for two ad hoc values — same convention settings.ts itself uses for
// every other FINANCE_KEYS entry.
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_WINDOW_START_DAY = 25
const DEFAULT_WINDOW_LENGTH_DAYS = 5

async function getPayrollScalarSettings(): Promise<{ startDay: number; windowDays: number }> {
  const rows = await prisma.systemSettings.findMany({
    where: { key: { in: ['payroll_day_of_month', 'payroll_run_window_days'] } },
  })
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  const startDay = Number(byKey['payroll_day_of_month']) || DEFAULT_WINDOW_START_DAY
  const windowDays = Number(byKey['payroll_run_window_days']) || DEFAULT_WINDOW_LENGTH_DAYS
  return { startDay, windowDays }
}

/**
 * Computes the [opensAt, closesAt) window for a given payroll month/year.
 * Plain Date arithmetic — `new Date(year, month - 1, startDay + windowDays)`
 * rolls over into the next calendar month on its own when the window
 * overruns month-end, so no per-month day-count clamping is needed.
 * closesAt is set to the end of its calendar day (23:59:59.999) so the
 * window's last day is fully usable rather than closing at midnight.
 */
function computeRunWindow(month: number, year: number, startDay: number, windowDays: number) {
  const opensAt = new Date(year, month - 1, startDay, 0, 0, 0, 0)
  const closesAt = new Date(year, month - 1, startDay + windowDays - 1, 23, 59, 59, 999)
  return { opensAt, closesAt }
}

/**
 * GET /payroll/run-window — whether payroll for month/year can be triggered
 * right now, for the Run Payroll button's enabled state and "opens on"/
 * "window closed" copy in Payroll Runs & Approvals.
 */
export async function getPayrollRunWindow(
  month: number,
  year: number
): Promise<ApiPayrollRunWindow> {
  const { startDay, windowDays } = await getPayrollScalarSettings()
  const { opensAt, closesAt } = computeRunWindow(month, year, startDay, windowDays)
  const now = new Date()

  const [existingRun, enrolledStaffCount] = await Promise.all([
    // [P5-02] The month's live run: a VOIDED or FAILED run no longer holds the month.
    prisma.payrollRun.findFirst({
      where: { month, year, status: { notIn: RUN_DONE_STATES } },
      select: { id: true, status: true },
    }),
    prisma.salaryStructure.count(),
  ])

  return {
    month,
    year,
    opensAt: opensAt.toISOString(),
    closesAt: closesAt.toISOString(),
    isOpen: now >= opensAt && now <= closesAt,
    alreadyRun: !!existingRun,
    existingRun: existingRun ?? undefined,
    enrolledStaffCount,
    windowStartDay: startDay,
    windowLengthDays: windowDays,
  }
}

// Genuine marginal (bracket-by-bracket) PAYE calculation. Brackets are
// configured in annual MWK (Settings > Finance); grossMonthly is
// annualized, taxed bracket-by-bracket, then the resulting annual tax is
// divided back down to a monthly deduction.
function calculateMonthlyPAYE(grossMonthly: number, brackets: readonly PayeBracket[]): number {
  const annualGross = grossMonthly * 12
  const sorted = [...brackets].sort((a, b) => a.minAnnualMwk - b.minAnnualMwk)

  let annualTax = 0
  for (const bracket of sorted) {
    if (annualGross <= bracket.minAnnualMwk) continue
    const upper = bracket.maxAnnualMwk ?? annualGross
    const taxableInBracket = Math.min(annualGross, upper) - bracket.minAnnualMwk
    if (taxableInBracket > 0) {
      annualTax += taxableInBracket * (bracket.ratePercent / 100)
    }
  }
  return annualTax / 12
}

/**
 * POST /payroll/runs/:id/discard — clears a run stuck in PROCESSING so
 * Finance can retry. [NEW, user-requested]
 *
 * PROCESSING only exists for the moment processMonthlyPayroll() is
 * literally mid-transaction below — it should never be visible to a user
 * for longer than that. If a run is ever OBSERVED sitting at PROCESSING
 * (the transaction crashed after creating the row but before completing,
 * a serverless function timed out mid-run, etc.), the
 * @@unique([month,year]) constraint means that month can never be run
 * again — there was previously no way out of this short of a manual DB
 * fix. Only valid on a PROCESSING run; every other status has a real,
 * intentional next step (submit/approve/lock/rollback) and should go
 * through payrollApprovalService.ts instead, not be discarded.
 */
export async function discardStuckRun(
  runId: string,
  actorUid: string,
  actorRole: UserRole
): Promise<void> {
  const run = await prisma.payrollRun.findUniqueOrThrow({ where: { id: runId } })
  if (run.status !== 'PROCESSING') {
    throw Object.assign(
      new Error(`Only a run stuck in PROCESSING can be discarded (this one is ${run.status}).`),
      { status: 409 }
    )
  }
  // [P5-02] Nothing is deleted any more (TRG-08): the stuck run is marked FAILED and kept with its payslips, and
  // the month is free for a new version. The claim makes a second discard (or a run that just finished) a 409.
  await prisma.$transaction(async (tx) => {
    const claim = await tx.payrollRun.updateMany({
      where: { id: runId, status: 'PROCESSING' },
      data: { status: 'FAILED' },
    })
    if (claim.count !== 1) {
      throw new FinancialError('STATE_CONFLICT', 409, 'This payroll run changed while it was being discarded. Reload and check it.')
    }
    await auditService.recordFinancial(tx, {
      action: 'payroll.discardStuckRun', entityType: 'PayrollRun', entityId: runId, actorUid, actorRole,
      before: {
        month: run.month, year: run.year, status: run.status,
        totalGross: run.totalGross, totalNet: run.totalNet, runByUid: run.runByUid,
      },
      after: { status: 'FAILED' },
    })
  })
  await auditService.logAfterCommit({
    action: 'payroll.discardStuckRun',
    entityType: 'PayrollRun',
    entityId: runId,
    actorUid,
    actorRole,
  })
  logger.warn({
    event: 'payroll.discarded_stuck_run',
    runId,
    month: run.month,
    year: run.year,
    actorUid,
  })
}

export async function processMonthlyPayroll(
  month: number,
  year: number,
  runByUid: string
): Promise<string> {
  // Prevent duplicate payroll runs — once a month is run, it is
  // permanently locked; this constraint is the actual enforcement of that
  // (nothing below can ever re-create a row for the same month/year).
  const existing = await prisma.payrollRun.findFirst({
    where: { month, year, status: { notIn: RUN_DONE_STATES } },
  })
  if (existing) {
    throw Object.assign(
      new Error(`Payroll for ${month}/${year} has already been run and is locked for this month.`),
      { status: 409 }
    )
  }
  // [P5-02] The next version of the month (1 when nothing was ever run; a VOIDED or FAILED run does not block it).
  const latest = await prisma.payrollRun.findFirst({ where: { month, year }, orderBy: { version: 'desc' }, select: { version: true } })
  const version = (latest?.version ?? 0) + 1

  // [PRODUCTION FIX] Run window enforcement — payroll_day_of_month/
  // payroll_run_window_days were real settings with no reader anywhere;
  // Run Payroll could otherwise be triggered on any date. See
  // getPayrollRunWindow()'s header comment above.
  const { startDay, windowDays } = await getPayrollScalarSettings()
  const { opensAt, closesAt } = computeRunWindow(month, year, startDay, windowDays)
  const now = new Date()
  if (now < opensAt || now > closesAt) {
    throw Object.assign(
      new Error(
        `Payroll for ${month}/${year} can only be run between ${opensAt.toDateString()} and ${closesAt.toDateString()}.`
      ),
      { status: 403 }
    )
  }

  // [P5-01] With finance.v2.payroll on, the payslips are worked out exactly (Decimal, rounded per payslip) and the run
  // is saved in one short transaction without PDFs. Off, the calculation below is unchanged.
  if (await settingsService.isFinanceV2('payroll')) {
    return processMonthlyPayrollV2(month, year, version, runByUid)
  }

  // Salary structures of everyone still employed. A terminated staff member
  // keeps their salary row but must not be paid again.
  const allSalaries = await prisma.salaryStructure.findMany()
  if (allSalaries.length === 0) throw new Error('No salary structures found')

  // [R10 fix 1] Real, configured PAYE brackets and pension rate instead
  // of hardcoded constants.
  const { finance_paye_brackets: payeBrackets, finance_pension_percent: pensionPercent } =
    await settingsService.getMany([
      SETTING_KEYS.FINANCE_PAYE_BRACKETS,
      SETTING_KEYS.FINANCE_PENSION_PERCENT,
    ])

  // [R10 fix 3] Real staff names — SalaryStructure.staffUid is a Firebase
  // UID plain string with no Prisma relation, so this is a manual
  // StaffProfile lookup, not an `include`.
  const allStaffProfiles = await prisma.staffProfile.findMany({
    where: { uid: { in: allSalaries.map((s) => s.staffUid) } },
    select: { id: true, uid: true, firstName: true, lastName: true, status: true },
  })
  const terminatedUids = new Set(allStaffProfiles.filter((p) => p.status === 'TERMINATED').map((p) => p.uid))
  const salaries = allSalaries.filter((s) => !terminatedUids.has(s.staffUid))
  if (salaries.length === 0) throw new Error('No active salary structures found')
  const staffUids = salaries.map((s) => s.staffUid)
  const staffProfiles = allStaffProfiles.filter((p) => !terminatedUids.has(p.uid))
  const staffNameByUid = new Map(staffProfiles.map((s) => [s.uid, `${s.firstName} ${s.lastName}`]))
  const staffIdByUid = new Map(staffProfiles.map((s) => [s.uid, s.id]))

  // [PRODUCTION FIX] Allowances are itemized now (StaffAllowance) — a
  // recurring one counts every month; a one-time one only counts for the
  // specific (paidMonth, paidYear) it names. sal.allowances (the old flat
  // field) is no longer read here.
  const allowances = await prisma.staffAllowance.findMany({
    where: {
      staffUid: { in: staffUids },
      OR: [{ recurring: true }, { recurring: false, paidMonth: month, paidYear: year }],
    },
  })
  const allowanceTotalByUid = new Map<string, number>()
  // The itemised lines behind those totals — the payslip PDF prints each one
  // (Base Salary, Allowance (Housing), ...) instead of a single gross figure.
  const allowanceLinesByUid = new Map<string, Array<{ type: string; amount: number }>>()
  for (const a of allowances) {
    allowanceTotalByUid.set(
      a.staffUid,
      (allowanceTotalByUid.get(a.staffUid) ?? 0) + Number(a.amount)
    )
    const lines = allowanceLinesByUid.get(a.staffUid) ?? []
    lines.push({ type: a.type, amount: Number(a.amount) })
    allowanceLinesByUid.set(a.staffUid, lines)
  }
  const earningsByUid = new Map<string, PayslipEarnings>()

  // Approved leave that touches this month. Half-paid and unpaid days dock
  // pay (the split was fixed when HR approved the request); paid days do not.
  const monthStart = new Date(Date.UTC(year, month - 1, 1))
  const monthEnd   = new Date(Date.UTC(year, month, 0))
  const leaveRows = await prisma.leaveRequest.findMany({
    where: {
      status:    'APPROVED',
      startDate: { lte: monthEnd },
      endDate:   { gte: monthStart },
      staff:     { uid: { in: staffUids } },
    },
    select: {
      startDate: true, endDate: true, fullPayDays: true, halfPayDays: true, unpaidDays: true,
      staff: { select: { uid: true } },
    },
  })
  const leaveByUid = new Map<string, typeof leaveRows>()
  for (const r of leaveRows) {
    const list = leaveByUid.get(r.staff.uid) ?? []
    list.push(r)
    leaveByUid.set(r.staff.uid, list)
  }

  let totalGross = 0
  let totalNet = 0
  const payslipData: {
    staffUid: string
    staffName: string
    grossSalary: number
    paye: number
    pension: number
    loanDeduction: number
    leaveDeduction: number
    netSalary: number
  }[] = []

  for (const sal of salaries) {
    const fullGross = Number(sal.baseSalary) + (allowanceTotalByUid.get(sal.staffUid) ?? 0)
    // Leave docks the day rate (gross over the month's weekdays) for each
    // unpaid day and half of it for each half-pay day. PAYE and pension are
    // then worked out on the reduced pay, not on the full salary.
    const leave = monthLeaveReduction(leaveByUid.get(sal.staffUid) ?? [], month, year)
    const leaveDeduction = leaveDeductionAmount(fullGross, leave.reductionDays, month, year)
    const gross = fullGross - leaveDeduction
    const paye = calculateMonthlyPAYE(gross, payeBrackets)
    const pension = gross * (pensionPercent / 100)
    const loanDeduction = Number(sal.monthlyLoanDeduction)
    const net = gross - paye - pension - loanDeduction

    totalGross += gross
    totalNet += net

    const leaveParts = [
      leave.unpaidDays > 0 ? `${leave.unpaidDays} unpaid` : '',
      leave.halfPayDays > 0 ? `${leave.halfPayDays} half-pay` : '',
    ].filter(Boolean).join(', ')
    earningsByUid.set(sal.staffUid, {
      baseSalary: Number(sal.baseSalary),
      allowances: allowanceLinesByUid.get(sal.staffUid) ?? [],
      ...(leaveDeduction > 0
        ? { leaveAdjustment: { label: `Leave pay adjustment (${leaveParts} day${leave.unpaidDays + leave.halfPayDays === 1 ? '' : 's'})`, amount: leaveDeduction } }
        : {}),
    })

    payslipData.push({
      staffUid: sal.staffUid,
      staffName: staffNameByUid.get(sal.staffUid) ?? sal.staffUid,
      grossSalary: gross,
      paye,
      pension,
      loanDeduction,
      leaveDeduction,
      netSalary: net,
    })
  }

  // [R10 fix 2] Single transaction across run creation, per-staff payslip
  // creation + loan-balance decrement, PDF generation, and the final
  // status update — a mid-run crash now rolls back entirely (no stuck
  // PROCESSING row blocking retry) rather than leaving partial state.
  const runId = await prisma.$transaction(
    async (tx) => {
      const run = await tx.payrollRun.create({
        data: { month, year, version, totalGross, totalNet, runByUid, status: 'PROCESSING' },
      })

      for (const ps of payslipData) {
        const payslip = await tx.payslip.create({
          data: { payrollRunId: run.id, ...ps },
        })

        // Generate payslip PDF → store in R2
        const pdfKey = await generatePayslipPdf(
          payslip.id,
          { ...ps, pensionPercent, earnings: earningsByUid.get(ps.staffUid), runByUid, processedAt: new Date() },
          month,
          year,
        )
        await tx.payslip.update({ where: { id: payslip.id }, data: { payslipKey: pdfKey } })
      }

      await tx.payrollRun.update({
        where: { id: run.id },
        data: { status: 'COMPLETED', completedAt: new Date() },
      })

      await auditService.recordFinancial(tx, {
        action: 'finance.payroll_run_completed', entityType: 'PayrollRun', entityId: run.id, actorUid: runByUid,
        after: { month, year, totalGross, totalNet, status: 'COMPLETED', payslips: payslipData },
      })
      return run.id
    },
    { timeout: 120_000, maxWait: 10_000 }
  )

  logger.info({ event: 'payroll.completed', runId, month, year, totalGross, totalNet })

  // [POST-R11] Reconcile this run's loan deductions against the real,
  // UI-connected StaffLoan.balance — hrService.recordLoanRepayment()
  // also settles the loan and resets SalaryStructure.monthlyLoanDeduction
  // to 0 once the balance reaches zero. Runs after the transaction (not
  // inside it — recordLoanRepayment() uses the global prisma client, not
  // this transaction's `tx`, the same constraint R9/R10 hit for
  // accountingService calls); a single staff member's reconciliation
  // failure is logged and does not roll back the already-committed,
  // real payroll run.
  for (const ps of payslipData) {
    if (ps.loanDeduction <= 0) continue
    const staffId = staffIdByUid.get(ps.staffUid)
    if (!staffId) continue
    try {
      const activeLoan = await prisma.staffLoan.findFirst({
        where: { staffId, status: { in: ['DISBURSED', 'REPAYING'] } },
      })
      if (activeLoan) {
        await hrService.recordLoanRepayment(activeLoan.id, ps.loanDeduction)
      } else {
        logger.warn({ event: 'payroll.loan_deduction_no_active_loan', staffId, runId })
      }
    } catch (err) {
      logger.error({ event: 'payroll.loan_repayment_failed', staffId, runId, err })
    }
  }

  return runId
}

/**
 * [P5-01 to P5-03] The run with finance.v2.payroll on.
 *
 * Everything is worked out in Decimal before the transaction opens. The transaction then writes the run and its
 * payslips and nothing else: no PDF is made inside it (X-42), and no loan is touched (X-35: a loan is repaid when the
 * run is LOCKED). Payslip PDFs are made afterwards, one at a time; a failure only leaves that payslip without its PDF,
 * which is then made the first time it is opened (`ensurePayslipPdf`).
 */
async function processMonthlyPayrollV2(month: number, year: number, version: number, runByUid: string): Promise<string> {
  const allSalaries = await prisma.salaryStructure.findMany()
  if (allSalaries.length === 0) throw new Error('No salary structures found')

  const [settings, employerPensionPercent] = await Promise.all([
    settingsService.getMany([SETTING_KEYS.FINANCE_PAYE_BRACKETS, SETTING_KEYS.FINANCE_PENSION_PERCENT]),
    settingsService.get(SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT),
  ])
  const payeBrackets = settings.finance_paye_brackets
  const pensionPercent = settings.finance_pension_percent

  const profiles = await prisma.staffProfile.findMany({
    where: { uid: { in: allSalaries.map((s) => s.staffUid) } },
    select: { id: true, uid: true, firstName: true, lastName: true, status: true },
  })
  const terminated = new Set(profiles.filter((p) => p.status === 'TERMINATED').map((p) => p.uid))
  const salaries = allSalaries.filter((s) => !terminated.has(s.staffUid))
  if (salaries.length === 0) throw new Error('No active salary structures found')
  const staffUids = salaries.map((s) => s.staffUid)
  const profileByUid = new Map(profiles.filter((p) => !terminated.has(p.uid)).map((p) => [p.uid, p]))

  const allowances = await prisma.staffAllowance.findMany({
    where: {
      staffUid: { in: staffUids },
      OR: [{ recurring: true }, { recurring: false, paidMonth: month, paidYear: year }],
    },
  })
  const allowanceTotal = new Map<string, ReturnType<typeof round2>>()
  const allowanceLines = new Map<string, Array<{ type: string; amount: number }>>()
  for (const a of allowances) {
    allowanceTotal.set(a.staffUid, add(allowanceTotal.get(a.staffUid) ?? ZERO, a.amount))
    const lines = allowanceLines.get(a.staffUid) ?? []
    lines.push({ type: a.type, amount: toNumber(a.amount) })
    allowanceLines.set(a.staffUid, lines)
  }

  const monthStart = new Date(Date.UTC(year, month - 1, 1))
  const monthEnd = new Date(Date.UTC(year, month, 0))
  const leaveRows = await prisma.leaveRequest.findMany({
    where: { status: 'APPROVED', startDate: { lte: monthEnd }, endDate: { gte: monthStart }, staff: { uid: { in: staffUids } } },
    select: {
      startDate: true, endDate: true, fullPayDays: true, halfPayDays: true, unpaidDays: true,
      staff: { select: { uid: true } },
    },
  })
  const leaveByUid = new Map<string, typeof leaveRows>()
  for (const r of leaveRows) {
    const list = leaveByUid.get(r.staff.uid) ?? []
    list.push(r)
    leaveByUid.set(r.staff.uid, list)
  }

  // What is still owed on each active loan (a payslip never deducts more than that).
  const staffIds = [...profileByUid.values()].map((p) => p.id)
  const loans = await prisma.staffLoan.findMany({
    where: { staffId: { in: staffIds }, status: { in: ['DISBURSED', 'REPAYING'] } },
    select: { staffId: true, balance: true },
  })
  const loanBalanceByStaffId = new Map(loans.map((l) => [l.staffId, l.balance]))

  // [P5-08] Library fines taken from salary: off unless the owner switched it on (and then only for staff who agreed).
  // First the pay left before any fine, per person; then the fine each can lose this month; then the real payslips.
  const netBeforeFine = new Map<string, ReturnType<typeof round2>>()
  if (await fineDeductionService.isActive()) {
    for (const sal of salaries) {
      const profile = profileByUid.get(sal.staffUid)
      if (!profile) continue
      const fullGross = add(sal.baseSalary, allowanceTotal.get(sal.staffUid) ?? ZERO)
      const leave = monthLeaveReduction(leaveByUid.get(sal.staffUid) ?? [], month, year)
      try {
        const base = calculatePayslip({
          fullGross, leaveDeduction: round2(leaveDeductionAmount(toNumber(fullGross), leave.reductionDays, month, year)),
          payeBrackets, pensionPercent, employerPensionPercent, plannedLoanDeduction: sal.monthlyLoanDeduction,
          loanOutstanding: loanBalanceByStaffId.get(profile.id) ?? null,
        })
        netBeforeFine.set(profile.id, base.net)
      } catch { /* the real payslip below reports the problem */ }
    }
  }
  const plannedFines = await fineDeductionService.planFor(netBeforeFine)

  const rows: Array<{
    staffUid: string; staffName: string; staffId: string | null; figures: PayslipFigures
    earnings: PayslipEarnings; capped: boolean
  }> = []
  for (const sal of salaries) {
    const profile = profileByUid.get(sal.staffUid)
    const staffName = profile ? `${profile.firstName} ${profile.lastName}` : sal.staffUid
    const fullGross = add(sal.baseSalary, allowanceTotal.get(sal.staffUid) ?? ZERO)
    const leave = monthLeaveReduction(leaveByUid.get(sal.staffUid) ?? [], month, year)
    const leaveDeduction = round2(leaveDeductionAmount(toNumber(fullGross), leave.reductionDays, month, year))
    let figures: PayslipFigures
    try {
      figures = calculatePayslip({
        fullGross, leaveDeduction, payeBrackets, pensionPercent, employerPensionPercent,
        plannedLoanDeduction: sal.monthlyLoanDeduction,
        loanOutstanding: profile ? (loanBalanceByStaffId.get(profile.id) ?? null) : null,
        fineDeduction: profile ? (plannedFines.get(profile.id)?.amount ?? 0) : 0,
      })
    } catch (err) {
      if (err instanceof PayslipCalculationError) {
        throw new FinancialError('VALIDATION_ERROR', 422, `${staffName}: ${err.message} Check their salary structure before running payroll.`)
      }
      throw err
    }
    const leaveParts = [
      leave.unpaidDays > 0 ? `${leave.unpaidDays} unpaid` : '',
      leave.halfPayDays > 0 ? `${leave.halfPayDays} half-pay` : '',
    ].filter(Boolean).join(', ')
    const leaveCount = leave.unpaidDays + leave.halfPayDays
    rows.push({
      staffUid: sal.staffUid, staffName, staffId: profile?.id ?? null, figures, capped: figures.loanDeductionCapped,
      earnings: {
        baseSalary: toNumber(sal.baseSalary),
        allowances: allowanceLines.get(sal.staffUid) ?? [],
        ...(figures.leaveDeduction.gt(0)
          ? { leaveAdjustment: { label: `Leave pay adjustment (${leaveParts} day${leaveCount === 1 ? '' : 's'})`, amount: toNumber(figures.leaveDeduction) } }
          : {}),
      },
    })
  }
  const totals = sumPayslips(rows.map((r) => r.figures))

  let runId: string
  try {
    runId = await runFinancialTransaction({ actorUid: runByUid }, async (tx) => {
      const run = await tx.payrollRun.create({
        data: {
          month, year, version, runByUid, status: 'COMPLETED', completedAt: new Date(),
          totalGross: totals.gross, totalNet: totals.net, totalPaye: totals.paye,
          totalPensionEmployee: totals.pensionEmployee, totalPensionEmployer: totals.pensionEmployer,
          totalLoanDeduction: totals.loanDeduction, totalOtherDeductions: totals.otherDeductions,
          totalLeaveDeduction: totals.leaveDeduction, totalEmployerOther: totals.employerOther,
          totalFineDeduction: totals.fineDeduction,
        },
      })
      for (const r of rows) {
        const f = r.figures
        await tx.payslip.create({
          data: {
            payrollRunId: run.id, staffUid: r.staffUid, staffId: r.staffId, staffName: r.staffName, calcVersion: 2,
            grossSalary: f.gross, paye: f.paye, pension: f.pension, employerPension: f.employerPension,
            employerOther: f.employerOther, loanDeduction: f.loanDeduction, otherDeduction: f.otherDeduction,
            fineDeduction: f.fineDeduction, leaveDeduction: f.leaveDeduction, roundingAdjustment: f.roundingAdjustment,
            netSalary: f.net,
          },
        })
      }
      await auditService.recordFinancial(tx, {
        action: 'finance.payroll_run_completed', entityType: 'PayrollRun', entityId: run.id, actorUid: runByUid,
        after: {
          month, year, version, status: 'COMPLETED', payslips: rows.length,
          totalGross: totals.gross, totalNet: totals.net, totalPaye: totals.paye,
          totalPensionEmployee: totals.pensionEmployee, totalPensionEmployer: totals.pensionEmployer,
          totalLoanDeduction: totals.loanDeduction,
        },
      })
      return run.id
    })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') {
      throw new FinancialError('STATE_CONFLICT', 409, `Payroll for ${month}/${year} was started by someone else just now. Reload and check it.`)
    }
    throw err
  }
  logger.info({ event: 'payroll.completed', runId, month, year, version, payslips: rows.length })

  // Payslip PDFs, after the commit. A failure leaves that payslip without a file; it is made when first opened.
  const created = await prisma.payslip.findMany({ where: { payrollRunId: runId }, select: { id: true, staffUid: true } })
  const idByUid = new Map(created.map((p) => [p.staffUid, p.id]))
  for (const r of rows) {
    const payslipId = idByUid.get(r.staffUid)
    if (!payslipId) continue
    try {
      const f = r.figures
      const key = await generatePayslipPdf(
        payslipId,
        {
          staffUid: r.staffUid, staffName: r.staffName, grossSalary: toNumber(f.gross), paye: toNumber(f.paye),
          pension: toNumber(f.pension), pensionPercent, loanDeduction: toNumber(f.loanDeduction),
          leaveDeduction: toNumber(f.leaveDeduction), netSalary: toNumber(f.net), earnings: r.earnings,
          runByUid, processedAt: new Date(),
        },
        month,
        year,
      )
      await prisma.payslip.update({ where: { id: payslipId }, data: { payslipKey: key } })
    } catch (err) {
      logger.warn({ event: 'payroll.payslip_pdf_deferred', runId, payslipId, err })
    }
  }
  return runId
}

/** Resolves a set of Firebase UIDs to "First Last" display names — the same
 *  manual lookup processMonthlyPayroll() already does above (SalaryStructure/
 *  PayrollRun store plain UID strings with no Prisma relation to
 *  StaffProfile). Returns a Map so callers can look up "" for an unknown/
 *  missing uid without a conditional at every call site. */
async function resolveStaffNames(
  uids: (string | null | undefined)[]
): Promise<Map<string, string>> {
  const distinct = [...new Set(uids.filter((u): u is string => !!u))]
  if (distinct.length === 0) return new Map()
  const profiles = await prisma.staffProfile.findMany({
    where: { uid: { in: distinct } },
    select: { uid: true, firstName: true, lastName: true },
  })
  return new Map(profiles.map((p) => [p.uid, `${p.firstName} ${p.lastName}`]))
}

/**
 * GET /payroll — payroll run history for a year, with totalPaye/totalPension
 * summed from each run's own payslips (never a stored, independently
 * driftable column) and runByUid/submittedByUid/approvedByUid resolved to
 * display names for the Payroll Runs & Approvals history table.
 */
export async function getPayrollHistory(year: number) {
  const runs = await prisma.payrollRun.findMany({
    where: { year },
    orderBy: { month: 'desc' },
    include: {
      _count: { select: { payslips: true } },
      payslips: { select: { paye: true, pension: true } },
    },
  })

  const nameByUid = await resolveStaffNames(
    runs.flatMap((r) => [r.runByUid, r.submittedByUid, r.approvedByUid])
  )

  return runs.map(({ payslips, ...run }) => ({
    ...run,
    totalPaye: payslips.reduce((sum, p) => sum + Number(p.paye), 0),
    totalPension: payslips.reduce((sum, p) => sum + Number(p.pension), 0),
    runByName: run.runByUid ? nameByUid.get(run.runByUid) : undefined,
    submittedByName: run.submittedByUid ? nameByUid.get(run.submittedByUid) : undefined,
    approvedByName: run.approvedByUid ? nameByUid.get(run.approvedByUid) : undefined,
  }))
}

/**
 * GET /payroll/:id — a single run's full detail, including every payslip
 * line, for the "Deep Inspection" / "Inspect Payslips" drill-down. No such
 * route existed before (PayrollApprovalPanel.tsx's own header comment
 * confirmed this gap and removed its per-staff table rather than call a
 * route that didn't exist).
 */
export async function getPayrollRunDetail(runId: string) {
  const run = await prisma.payrollRun.findUniqueOrThrow({
    where: { id: runId },
    include: {
      payslips: { orderBy: { staffName: 'asc' } },
      _count: { select: { payslips: true } },
    },
  })

  const nameByUid = await resolveStaffNames([run.runByUid, run.submittedByUid, run.approvedByUid])
  const totalPaye = run.payslips.reduce((sum, p) => sum + Number(p.paye), 0)
  const totalPension = run.payslips.reduce((sum, p) => sum + Number(p.pension), 0)

  return {
    ...run,
    totalPaye,
    totalPension,
    runByName: run.runByUid ? nameByUid.get(run.runByUid) : undefined,
    submittedByName: run.submittedByUid ? nameByUid.get(run.submittedByUid) : undefined,
    approvedByName: run.approvedByUid ? nameByUid.get(run.approvedByUid) : undefined,
  }
}

export async function getStaffPayslips(staffUid: string) {
  return prisma.payslip.findMany({
    where: { staffUid },
    orderBy: { createdAt: 'desc' },
    include: { payrollRun: { select: { month: true, year: true } } },
  })
}

/**
 * GET /payroll/my-salary — self-service current salary structure (own, or
 * another staff member's when the route's caller holds hr.viewAnyPayslips).
 * [PRODUCTION FIX] This route/function did not exist at all —
 * useMySalaryStructure() called GET /payroll/my-salary and 404'd. Computes
 * monthlyGross the same way processMonthlyPayroll() computes a real
 * payslip's gross (base salary + every currently-recurring StaffAllowance),
 * not the stale flat SalaryStructure.allowances/loanBalance columns
 * confirmed to have zero readers elsewhere in this file.
 */
/**
 * Returns the payslip's PDF key, generating and saving the PDF first if the
 * payslip has none. Mirrors feeService.ensurePaymentReceipt().
 *
 * [PRODUCTION FIX] Payslip rows can legitimately exist without a file: payroll
 * runs created by the seed/demo script never generate one, and a storage or
 * rendering failure at run time leaves payslipKey null. GET
 * /payroll/payslips/:id/download used to answer 404 "Payslip PDF not ready"
 * for those forever, so "View Payslip" failed for every payslip in that state.
 * It now builds the PDF on first view from the figures already stored on the
 * Payslip row (no recalculation — the PDF always matches what was paid).
 * Idempotent: an existing payslipKey is returned as-is.
 */
export async function ensurePayslipPdf(payslipId: string): Promise<string> {
  const payslip = await prisma.payslip.findUniqueOrThrow({
    where: { id: payslipId },
    include: { payrollRun: { select: { month: true, year: true, runByUid: true, completedAt: true } } },
  })
  if (payslip.payslipKey) return payslip.payslipKey

  const gross = Number(payslip.grossSalary)
  const pension = Number(payslip.pension)
  // The rate that was actually applied, recovered from the stored amounts so a
  // later change to the pension setting cannot rewrite history.
  const pensionPercent = gross > 0 ? Math.round((pension / gross) * 10000) / 100 : 0

  const payslipKey = await generatePayslipPdf(
    payslip.id,
    {
      staffUid: payslip.staffUid,
      staffName: payslip.staffName,
      grossSalary: gross,
      paye: Number(payslip.paye),
      pension,
      pensionPercent,
      loanDeduction: Number(payslip.loanDeduction),
      netSalary: Number(payslip.netSalary),
      leaveDeduction: Number(payslip.leaveDeduction),
      // No earnings here: this payslip pre-dates its PDF, so the breakdown is
      // rebuilt inside generatePayslipPdf from the staff allowances in force
      // for that month (the stored gross stays the source of truth).
      runByUid: payslip.payrollRun.runByUid,
      processedAt: payslip.payrollRun.completedAt ?? payslip.createdAt,
    },
    payslip.payrollRun.month,
    payslip.payrollRun.year,
  )
  await prisma.payslip.update({ where: { id: payslip.id }, data: { payslipKey } })
  return payslipKey
}

export async function getMySalaryStructure(staffUid: string): Promise<ApiSalaryStructure | null> {
  const [salary, staff, allowances] = await Promise.all([
    prisma.salaryStructure.findUnique({ where: { staffUid } }),
    prisma.staffProfile.findFirst({
      where: { uid: staffUid },
      select: { firstName: true, lastName: true, department: true, jobTitle: true },
    }),
    prisma.staffAllowance.findMany({
      where: { staffUid, recurring: true },
      orderBy: { createdAt: 'desc' },
    }),
  ])
  if (!salary) return null

  const recurringTotal = allowances.reduce((sum, a) => sum + Number(a.amount), 0)
  const baseSalary = Number(salary.baseSalary)

  return {
    id: salary.id,
    staffUid,
    staffName: staff ? `${staff.firstName} ${staff.lastName}` : staffUid,
    department: staff?.department ?? null,
    jobTitle: staff?.jobTitle ?? null,
    baseSalary,
    monthlyLoanDeduction: Number(salary.monthlyLoanDeduction),
    monthlyGross: baseSalary + recurringTotal,
    updatedAt: salary.updatedAt.toISOString(),
    allowances: allowances.map((a) => ({
      id: a.id,
      type: a.type,
      amount: Number(a.amount),
      recurring: a.recurring,
      paidMonth: a.paidMonth,
      paidYear: a.paidYear,
      notes: a.notes,
    })),
  }
}
