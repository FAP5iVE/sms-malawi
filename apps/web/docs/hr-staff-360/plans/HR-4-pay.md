# HR-4 Pay Changes and Payroll Eligibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Effective-dated, two-person pay changes, and payroll that pays exactly the people employed in the period.

**Architecture:** D-07, D-19. Payroll v1 and v2 take their inputs from one function; `payrollCalculation.ts` stays pure.

**Spec:** `../02-data-model.md` (HR-4), `../03-rules.md` section 4, `../04-permissions-and-api.md` "Pay". Also `docs/finance-hardening/` (payroll v2, approvals, lock): its controls stay.

## Global Constraints

See `../README.md`. Finance is complete (P9-07); keep its maker-and-checker rule on salary batches. This is finance-owned code: every existing payroll unit and integration test passes before each commit. No change to approval, lock, disbursement or ledger posting behaviour. Money through `lib/decimal` helpers only.

## Review Focus

- A joiner on the 15th and a leaver on the 15th: each paid for working days only.
- Two salary periods in one month: weighted, not the later one for the whole month.
- A locked month: no pay change alters its payslips.
- A loan smaller than its monthly deduction: deducts only what is owed.
- A no-login staff member: payslip produced, visible to HR, no notification error.

---

### Task 1: Migration

**Files:**
- Modify: `prisma/schema.prisma`; Create: `prisma/migrations/<ts>_hr_pay_periods/migration.sql`
- Test: `server/__integration__/hr/paySchema.itest.ts`

- [ ] **Step 1: Write the failing tests:** overlapping salary periods refused; zero salary refused; one-off allowance without month refused; two payslips for one person in one run refused.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** the three tables, `Payslip` changes, drop `salary_structures` and `staff_allowances`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): effective-dated pay schema`

### Task 2: Pay change service and routes

**Files:**
- Create: `server/services/hr/pay/payChangeService.ts`, `server/routes/hr/pay.ts`, `packages/shared/schemas/hr/pay.ts`
- Modify: `packages/shared/types/permissions.ts` (`hr.approvePayChange`), `services/approvals/{hrAdapters,registryAdapters}.ts`, `packages/shared/constants/approvals.ts` (source `pay_change`, module `hr`, gate `hr.approvePayChange`; `approvalParity.test.ts` must stay green), `services/auditService.ts`, `test/security/accessPolicy.ts`, `routes/__tests__/financeAccess.test.ts`
- Test: `server/__integration__/hr/payChange.itest.ts`

**Interfaces:**
- Produces:
  - `propose(staffId, input: PayChangeInput, actor)`; `decide(id, { decision: 'APPROVE'|'REJECT'|'CANCEL', note, version }, actor)`
  - `getPay(staffId): Promise<{ salary, allowances, history, pending }>`
  - `salaryOn(db, staffId, date): Promise<Decimal | null>`

- [ ] **Step 1: Write the failing tests:** proposer cannot approve (403 `OWN_RECORD`); the subject cannot propose or approve; approving a salary closes the previous period the day before; rejecting writes no period; two approvals at once create one period; ALLOWANCE_END sets `effectiveTo`; `recordFinancial` audit row written in the same transaction.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `runFinancialTransaction` and a claim on `status = 'PROPOSED'`. Remove salary and allowance handlers from `legacy.ts` and `hrService.ts`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(payroll): pay changes are proposed and approved`

### Task 3: Pay inputs and proration

**Files:**
- Create: `server/services/hr/pay/payInputs.ts`
- Test: `server/services/hr/__tests__/payInputs.test.ts`, `server/__integration__/hr/eligibility.itest.ts`

**Interfaces:**
- Consumes: `getWorkingCalendar`, `SalaryPeriod`, `AllowancePeriod`, contracts, suspensions (empty until HR-8), `LeaveRequest` pay split
- Produces:
  - `getPayInputs(db, month, year): Promise<{ inputs: PayInput[]; missingSalary: { staffId, name }[] }>`
  - `PayInput = { staffId, staffUid: string | null, name, fullGross: Decimal, pensionablePay: Decimal, leaveDeduction: Decimal, allowanceLines, daysPaid: number, daysInPeriod: number, plannedLoanDeduction: Decimal, loanOutstanding: Decimal | null }`

- [ ] **Step 1: Write the failing tests:** not-started and left staff excluded; a leaver mid-month prorated; a month with 22 working days and 11 employed gives half; mid-month raise weighted; suspension without pay removes days; missing salary listed, not dropped; orphan rows are impossible.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** per `03-rules.md` section 4, rounding once per staff member.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(payroll): eligibility and proration from employment dates`

### Task 4: Payroll uses the inputs

**Files:**
- Modify: `services/payrollService.ts` (`processMonthlyPayroll`, `processMonthlyPayrollV2`, `getPayrollRunWindow`, the preview near line 869), `services/payrollCalculation.ts`, `services/payrollLockService.ts`, `services/staffLoanService.ts`, `services/payrollSupport.ts`, `services/payrollDisbursementService.ts`, `services/receiptService.ts`, `services/repairService.ts`, `routes/payroll.ts`, `hooks/{usePayroll,usePayrollPayments}.ts`
- Test: extend `payrollCalculation.test.ts`, `payrollLockService.test.ts`, `financeClaims.itest.ts`

**Interfaces:**
- Produces: `PayslipInput.pensionablePay: MoneyLike` (pension percentages apply to it); run request `excludeStaffIds?: string[]`; GET `/payroll/eligibility`.

- [ ] **Step 1: Write the failing tests:** pension on 500,000 basic plus 50,000 non-pensionable is 25,000 employee and 50,000 employer; a run with a missing salary and no exclusion is 422 `MISSING_SALARY`; a disbursed loan is deducted without any salary row being written; rollback of a run restores the loan state.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Delete every `salaryStructure` write (`staffLoanService`, `payrollLockService`, `hrService`).
- [ ] **Step 4: Run** the full finance suites. Expected: PASS.
- [ ] **Step 5: Commit** `feat(payroll): pay only the employed, from approved pay`

### Task 5: Screens

**Files:**
- Create: `components/hr/profile/PayTab.tsx`, `components/hr/pay/{ProposePayChangeDialog,PayChangeList}.tsx`, `hooks/hr/usePay.ts`
- Modify: `components/finances/payroll/{SalaryStructureTab,PayrollWorkspace,MyPayTab}.tsx`, the approvals hub item renderer, `lib/api-client.ts`
- Test: `components/hr/pay/__tests__/ProposePayChangeDialog.test.tsx`, `components/finances/payroll/__tests__/PayrollWorkspace.test.tsx`

- [ ] **Step 1: Write the failing tests:** the dialog says "Waits for approval" and never "Saved"; "Propose change" is absent on your own profile; the run screen lists missing salaries and will not run until each is ticked or fixed; prorated rows show "11 of 22 days".
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and check both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(payroll): pay change screens and eligibility`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
