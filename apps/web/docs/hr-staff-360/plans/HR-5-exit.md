# HR-5 Exit and Rehire Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Scheduled exits that end access at midnight, settle leave and contracts, list what is owed, and allow rehire.

**Architecture:** D-06, D-18. One idempotent `takeEffect`; account calls after commit; `accessEndsAt` claim checked in `verifyAuth`.

**Spec:** `../02-data-model.md` (HR-5), `../03-rules.md` section 5, `../04-permissions-and-api.md` "Exit".

## Global Constraints

See `../README.md`. The exit must complete even when the login service, email or search fails; failures are recorded and retried by the daily job.

## Review Focus

- Exit dated today, scheduled while the person is signed in: the next request is refused.
- Exit cancelled the day before: access continues and leave is untouched.
- The job runs twice, or did not run for three days: same end state.
- A leaver who is also a parent: the parent account is separate and keeps working.
- The last admin or the last hr user cannot be exited without another active one.

---

### Task 1: Migration

**Files:**
- Modify: `prisma/schema.prisma`; Create: `prisma/migrations/<ts>_hr_exit/migration.sql`
- Test: `server/__integration__/hr/exitSchema.itest.ts`

- [ ] **Step 1: Write the failing test:** a second `SCHEDULED` exit for one person is refused.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** `staff_exits`, `staff_checklist_items`, partial index; drop `exitReason`, `exitDate`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): exit records and checklists`

### Task 2: Access cut-off

**Files:**
- Modify: `apps/web/src/lib/verifyAuth.ts`, `server/services/hr/accountService.ts`
- Test: `lib/__tests__/verifyAuth.accessEnds.test.ts`

**Interfaces:**
- Produces: `accountService.setAccessEnd(uid: string, endsAt: Date | null): Promise<void>` (claim `accessEndsAt`, epoch seconds, other claims preserved). `verifyAuth` answers 401 when `accessEndsAt <= now`. Settings ACC-7.1 adds a maximum session age in the same file: keep both checks.

- [ ] **Step 1: Write the failing tests:** one second before is allowed, at the instant is refused; no claim is allowed; changing role keeps the claim.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** including a change to every place that replaces custom claims so it merges.
- [ ] **Step 4: Run** the auth tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): access ends on the employment end date`

### Task 3: Exit service

**Files:**
- Create: `server/services/hr/exitService.ts`, `server/services/hr/clearanceService.ts`, `server/routes/hr/exit.ts`, `packages/shared/schemas/hr/exit.ts`, `server/jobs/hr/exitJob.ts`
- Modify also: `server/services/hr/employmentService.ts` (`addContract` and `correctContract` cancel a contract-ended exit that no longer applies), `packages/shared/{types/api.ts,schemas/hr.ts}` (drop `exitReason`, `exitDate`)
- Modify: `app/api/cron/daily-tasks/route.ts`, `services/auditService.ts`, `test/security/accessPolicy.ts`; remove `terminateStaff` from `hrService.ts`
- Test: `server/__integration__/hr/exit.itest.ts`

**Interfaces:**
- Consumes: `rejectPendingAndCancelFuture`, `employmentService.endEmployment`, `employmentService.addContract`, `applyProjection`, `accountService`
- Produces:
  - `schedule(staffId, input: { reason, lastWorkingDate, noticeGivenOn?, notes?, caseId? }, actor): Promise<StaffExit>`
  - `takeEffect(exitId): Promise<void>` (idempotent)
  - `scheduleLapsedContracts(today: string): Promise<{ scheduled: number; blocked: number }>` (D-20; run by `exitJob` before it takes due exits)
  - `cancel(exitId, actor)`; `rehire(staffId, input: ContractInput & { departmentId, jobTitle }, actor)`
  - `getClearance(staffId): Promise<{ service: { years, months }, unusedAnnualLeave, noticeGivenOn | null, loans, assets, books, fines, rooms, headOf, financialAccounts }>` (D-18: shown, never turned into money by the system)
  - This is the only staff clearance. Assets come from the assets plan's `custodyService.openObligations` (read `AssetAssignment` directly until it exists); `headOf` lists departments that name this person as head for asset requests. It takes over the staff half of assets AIH-9.

- [ ] **Step 1: Write the failing tests,** one per effect in `03-rules.md` section 5, plus: future date leaves status ACTIVE and sets the claim; a login failure still sets `TERMINATED` and the next job run disables the account; DECEASED sends nothing; rehire keeps id, number and history and adds a contract; exiting yourself is 403; last admin is `WRONG_STATE`; a fixed-term contract ending in 14 days with no renewal gets one scheduled exit however often the job runs; a renewal cancels it and clears the claim; cancelling it by hand is `WRONG_STATE`; a contract that ran out while the job was down takes effect on the next run; on the last working day itself a scheduled exit has not yet taken effect.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Finance data is read, never changed. Lesson cover rows are added by HR-6 through `coverService.syncForStaff`; leave that call behind a function exported here as a no-op until then.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): scheduled exit and rehire`

### Task 4: Screens

**Files:**
- Create: `components/hr/profile/dialogs/{ExitDialog,RehireDialog}.tsx`, `components/hr/profile/ExitPanel.tsx`, `hooks/hr/useExit.ts`
- Modify: `components/hr/profile/ProfileHeader.tsx`, `components/hr/directory/StaffTab.tsx` ("Leaving 30 Jun 2027" beside status)
- Delete: `components/hr/TerminateStaffModal.tsx`
- Test: `components/hr/profile/__tests__/ExitDialog.test.tsx`

- [ ] **Step 1: Write the failing tests:** the dialog states "Their login stops working at midnight on 30 Jun 2027"; the confirm names the person; the panel shows length of service, unused annual leave days and the date notice was given, with no severance figure; clearance items link to their modules; "Cancel exit" shows only while scheduled.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): exit and clearance screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
