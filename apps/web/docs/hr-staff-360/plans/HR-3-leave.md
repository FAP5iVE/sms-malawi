# HR-3 Leave Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Leave with dated policies, a ledger, half days, certificates, fixed conflicts and screens for staff and HR.

**Architecture:** D-08, D-09. Balance is the sum of the ledger; pending is computed; every write holds the staff row lock; the database refuses overlap.

**Spec:** `../02-data-model.md` (HR-3), `../03-rules.md` section 3, `../04-permissions-and-api.md` "Leave", `../05-screens.md` 1.4, 5, 7.

## Global Constraints

See `../README.md`. Leave notices and emails go through communications' `enqueue` (its task 4.2 moves today's HR producers; keep the call when you rewrite them). Days are `Decimal(5,1)`; use the decimal helpers, never float addition. All day counting goes through `getWorkingCalendar`.

## Review Focus

- A request from 29 December to 5 January: charged to two leave years correctly.
- A policy change dated mid-year: past approved requests keep their pay split.
- A holiday declared after approval: balance is corrected only by an explicit HR adjustment.
- Half day on a weekend or holiday: refused.
- HR records backdated sick leave that overlaps attendance marked "present": allowed, and the register shows On leave.

---

### Task 1: Migration and default policies

**Files:**
- Modify: `prisma/schema.prisma`; Create: `prisma/migrations/<ts>_hr_leave_ledger/migration.sql`
- Test: `server/__integration__/hr/leaveSchema.itest.ts`

**Interfaces:**
- Produces: `LeaveRequest` (reshaped), `LeavePolicy`, `LeaveLedgerEntry`, seven seeded policy rows; `LeaveBalance` dropped.

- [ ] **Step 1: Write the failing tests:** overlap refused; adjacent allowed; AM and PM on one day both allowed; second AM refused; cancelled frees the slot; updating or deleting a ledger row raises; a second ENTITLEMENT for a year raises; seven default policies exist.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** schema and SQL from `02-data-model.md`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): leave ledger schema`

### Task 2: Policy and ledger services

**Files:**
- Create: `server/services/hr/leave/{policyService,ledgerService}.ts`, `packages/shared/utils/leavePolicy.ts`, `packages/shared/schemas/hr/leave.ts`
- Modify: `packages/shared/types/settings.ts` and `schemas/settings.ts` (remove the seven keys), `server/routes/settings.ts`, `hooks/useSettings.ts`
- Test: `packages/shared/utils/__tests__/leavePolicy.test.ts`, `server/__integration__/hr/ledger.itest.ts`

**Interfaces:**
- Produces:
  - `proRata(entitlement: number, joinDate: string, year: number): number` (nearest 0.5)
  - `policyOn(db, type: LeaveType, date: string): Promise<LeavePolicy>`
  - `addPolicy(input: LeavePolicyInput, actor)` (effective date not before today)
  - `ensureEntitlement(tx, staffId, year): Promise<void>` (idempotent)
  - `getBalances(db, staffId, year): Promise<LeaveBalanceDTO[]>` = `{ type, entitled, carried, adjusted, used, pending, available }`
  - `post(tx, entry: LedgerInput): Promise<void>`

- [ ] **Step 1: Write the failing tests:** `proRata(15, '2027-07-15', 2027) === 7.5`; joining in a later year gives 0; `ensureEntitlement` twice posts once; `available = 15 - 3 used - 2 pending = 10`; a new policy dated 1 July does not change January's.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): dated leave policies and balances`

### Task 3: Request service

**Files:**
- Create: `server/services/hr/leave/requestService.ts`
- Modify: `server/services/hr/leave/conflictService.ts` (moved from `leaveConflictService.ts`), `server/services/auditService.ts`
- Modify also: `services/payrollService.ts` (the three pay-split columns become decimals: convert with `lib/decimal`)
- Delete: leave functions and `refreshLeaveBalances` in `hrService.ts`; `services/leaveConflictService.ts`
- Test: `server/__integration__/hr/leaveRequests.itest.ts`, rewrite `leaveConcurrency.itest.ts` against the new functions

**Interfaces:**
- Consumes: `lockStaff`, `getWorkingCalendar`, `ledgerService`, `applyProjection`, `documentService`
- Produces:
  - `preview(staffId, input: LeaveDatesInput): Promise<{ days, fullPayDays, halfPayDays, unpaidDays, balance, conflicts: Conflict[], problems: Problem[] }>`
  - `apply(staffId, input: LeaveApplyInput, actor)`; `review(requestId, { decision, notes, overrideReason?, version }, actor)`; `cancel(requestId, { reason }, actor)`
  - `rejectPendingAndCancelFuture(tx, staffId, afterDate: string, reason: string, actorUid: string): Promise<number>` (used by HR-5)
  - `Conflict = { kind: 'CRITICAL_ROLE'|'DEPARTMENT'|'LESSONS'; blocking: boolean; message: string }`

- [ ] **Step 1: Write the failing tests,** one per bullet of `03-rules.md` section 3: sick leave in month 11 is `NOT_ELIGIBLE`; maternity 30 months after the last is `NOT_ELIGIBLE`; study needs no balance; approving sick without a certificate is `DOCUMENT_REQUIRED` unless `overrideReason`; blocking conflict is `BLOCKING_CONFLICT` unless overridden; split year; cancel approved future leave posts `REVERSAL`; owner cannot cancel started leave; pay split for 25 sick days is 20 full and 5 half; the three concurrency tests.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `conflictService.check(db, staffId, dates)` returns the `Conflict[]` described in the rules.
- [ ] **Step 4: Run** leave and payroll tests (payroll reads the stored split). Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): leave requests on the ledger`

### Task 4: Year jobs

**Files:**
- Create: `server/jobs/hr/leaveYearJob.ts`
- Modify: `app/api/cron/daily-tasks/route.ts` (replace the `leave-balances` step)
- Test: `server/__integration__/hr/leaveYear.itest.ts`

**Interfaces:**
- Produces: `runLeaveYear(today: string): Promise<{ entitled: number; carried: number; expired: number }>`, safe to run daily.

- [ ] **Step 1: Write the failing tests:** on 1 January entitlement and carry-over are posted once even if run twice; on 1 July the unused carry-over is expired; days used before then came from the carry-over first.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** in batches of 50 so it fits the 60 second function limit, resuming where it stopped.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): carry-over and yearly entitlement`

### Task 5: Routes

**Files:**
- Create: `server/routes/hr/leave.ts`; Modify: `routes/hr/legacy.ts` (remove leave), `lib/api-client.ts`, `hooks/hr/useLeave.ts`, `test/security/accessPolicy.ts`, `services/approvals/hrAdapters.ts`, `services/analytics/{hrAnalytics,hrLogic}.ts`, `routes/reporting/hr.ts`, `services/{reportService,analyticsService}.ts` (`days` is now a decimal; if analytics AH-4 has moved them, edit the new files and keep its figure definitions), `routes/calendar.ts` (or communications' leave source once its 3.2 has split that file), `server/templates/emails/leave-update.ts`, `components/reports/panels/HrPanels.tsx`
- Test: `server/__integration__/hr/leaveRoutes.itest.ts`, `lib/__tests__/approvalsContract.test.ts`

- [ ] **Step 1: Write the failing tests:** every route in the "Leave" table answers for its holder and 403 for the next role down; `/hr/leave/mine` never returns another person; the approvals hub approve uses `requestService.review` and shows the blocking conflict.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Mine, options and on-leave keep their response shapes so dashboards keep working; balances come from `getBalances`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): leave API`

### Task 6: Screens

**Files:**
- Create: `components/hr/leave/{LeaveRequestsView,LeaveCalendarView,LeaveReviewPanel,RecordLeaveDialog,BalanceTable,AdjustBalanceDialog}.tsx`, `components/hr/self/ApplyLeaveDialog.tsx`, `components/hr/profile/LeaveTab.tsx`, `components/settings/LeavePoliciesSettings.tsx`
- Modify: `components/hr/leave/LeaveTab.tsx`, `components/hr/self/SelfLeaveTab.tsx`, the settings shell (settings hardening's `/settings/hr` route if it exists), `components/dashboards/HRDashboard.tsx`
- Delete: `components/hr/LeaveConflictWarning.tsx` (replaced by the panel)
- Test: `components/hr/leave/__tests__/{LeaveReviewPanel,ApplyLeaveDialog}.test.tsx`, `components/settings/__tests__/LeavePoliciesSettings.test.tsx`

- [ ] **Step 1: Write the failing tests:** apply dialog shows "3 working days. 12 left after this" from preview and disables submit while `problems` is non-empty; blocking conflicts are listed first; "Approve anyway" needs a reason; policy form says from which date it applies and never edits an old row.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md`.
- [ ] **Step 4: Run** and check at 390px and 1280px. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): leave screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
