# HR-1 Staff Record and Employment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A permanent person record with dated contracts and assignments, optional logins, split services and routes, and the new staff screens.

**Architecture:** D-01 to D-05 and D-11 to D-15. Services in `server/services/hr/`, routers in `server/routes/hr/`, one URL space under `/api/hr/staff`.

**Tech Stack:** Prisma 6, Express 5, Zod, React Query, Next.js 16, Tailwind 4.

**Spec:** `../01-decisions.md`, `../02-data-model.md` (HR-1), `../04-permissions-and-api.md`, `../05-screens.md` sections 0, 1.1 to 1.3, 5.

## Global Constraints

See `../README.md`. **Start after HR-0** (HC-3.1 to 3.3 are on `main`): this phase moves the code HC-3.3 instruments. Carry every HC audit call across and keep HC's tests green.

**This is this plan's widest refactor.** Step zero already moved other plans' readers onto contracts and made `uid`, `email` and `role` nullable, so change only files this plan owns ([OWNERSHIP](../../parallel-delivery/OWNERSHIP.md)). From this phase until HR-4, pay can be set only for staff who have a login (today's rule), because salary rows are still keyed by account.

## Review Focus

- A person with no email and no login appears in directory, search, profile and payroll without a crash.
- Two people edit one profile: the second gets "Someone else changed this" and keeps their typing.
- A contract that starts in the future: the person shows "Not started" everywhere, not Active.
- A renamed department: every staff row, filter and report shows the new name.
- A very long name or job title on a phone does not break the row.

---

### Task 1: Migration and schema

**Files:**
- Modify: `apps/web/prisma/schema.prisma`
- Create: `apps/web/prisma/migrations/<ts>_hr_employment_backbone/migration.sql`
- Test: `server/__integration__/hr/schema.itest.ts`

**Interfaces:**
- Produces: models and enums in `02-data-model.md` section 2 "HR-1" and the `StaffProfile` changes, including `postalAddress` and `residentialAddress` (from settings ACC-5.3). Classify every new column in settings ACC-5.1's `PROFILE_FIELDS` if that has merged. `EmploymentContract.documentId` is added in HR-2, not here.

- [ ] **Step 1: Write the failing tests**

```ts
it('refuses overlapping contracts for one person', async () =>
  await expect(create({ startDate: '2027-01-01' }, { startDate: '2027-06-01' })).rejects.toThrow(/no_overlap/))
it('allows a renewal that starts the day after', …)
it('refuses a fixed-term contract with no end date', …)          // /employment_contracts_dates/
it('refuses probation longer than 12 months', …)
it('allows two staff with no uid and no email', …)
it('refuses the student role', …)
```
- [ ] **Step 2: Run.** Expected: FAIL, models missing.
- [ ] **Step 3: Write schema and SQL.** Recreate `StaffRole` as a new type and `ALTER COLUMN ... USING role::text::new_type`. `staff_profiles.employmentType` is dropped; `status` default `PRE_START`.
- [ ] **Step 4: Run** `pnpm --filter web exec prisma validate`, then the tests on a fresh database. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): employment backbone schema`

### Task 2: Status and projection

**Files:**
- Create: `server/services/hr/employmentStatus.ts`, `server/jobs/hr/statusJob.ts`
- Modify: `server/services/hrService.ts` (remove `syncLeaveStatuses` and `ensureLeaveStatusesFresh`; `reviewLeave` and `cancelLeave` call `applyProjection` in their own transaction), `app/api/cron/daily-tasks/route.ts` (step `staff-status` replaces `leave-status-sync`, and runs before the other staff steps)
- Test: `server/services/hr/__tests__/employmentStatus.test.ts`, `server/__integration__/hr/projection.itest.ts`, `server/__integration__/hr/statusJob.itest.ts`

**Interfaces:**
- Produces:
  - `computeStatus(input: { contracts: ContractFacts[]; suspended: boolean; onApprovedLeave: boolean; today: string }): StaffStatus`
  - `applyProjection(tx: Prisma.TransactionClient, staffId: string, today?: string): Promise<void>` writing `status, department, departmentId, jobTitle, contractBasis, workHours, contractExpiry, dateJoined`
  - `runStaffStatusRefresh(today: string): Promise<{ checked: number; changed: number }>` (every staff record, in batches of 100; dates pass without anyone pressing a button, so this is what turns Not started into Active)

- [ ] **Step 1: Write the failing tests** covering the five statuses in the order given in `03-rules.md` section 2, plus: renewal keeps the original `dateJoined`; `contractExpiry` is null for a permanent contract; a contract with `endedOn` set to today is over; a person whose contract starts today becomes Active when `runStaffStatusRefresh` runs; approved leave that ended yesterday returns the person to Active on the same run; running it twice changes nothing.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** both functions. `applyProjection` is the only new code that writes those columns; Tasks 3 and 5 remove the old writers.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): staff status and current-state projection`

### Task 3: Employment service

**Files:**
- Create: `server/services/hr/employmentService.ts`, `packages/shared/schemas/hr/employment.ts`, `packages/shared/schemas/hr/index.ts` (re-export what `schemas/hr.ts` exports today, so imports keep working)
- Modify: `server/services/hrService.ts` (`terminateStaff` calls `endEmployment` in one transaction and no longer writes `status`; otherwise it behaves as today until HR-5)
- Test: `server/__integration__/hr/employment.itest.ts`

**Interfaces:**
- Consumes: `applyProjection`, `lockStaff`, `HrError`, `auditService.log(entry, tx)`
- Produces:
  - `createStaff(input: CreateStaffInput, actor: Actor): Promise<StaffProfile>` (record, first contract, first assignment; employee number through the existing `createWithNextEmployeeNo` and `hr_employee_no_format`, moved from `hrService.ts`; no Firebase call; onboarding items arrive in HR-9)
  - `updateStaff(staffId, input: UpdateStaffInput & { version: number }, actor)`
  - `addContract(staffId, input: ContractInput, actor)`, `correctContract(staffId, contractId, input: ContractInput & { reason: string }, actor)`
  - `decideProbation(staffId, contractId, input: { outcome: ProbationOutcome; newEndDate?: string; note: string }, actor)`
  - `reassign(staffId, input: { departmentId: string; jobTitle: string; startDate: string; reason: AssignmentReason; note?: string }, actor)`
  - `getHistory(staffId): Promise<{ contracts: ContractDTO[]; assignments: AssignmentDTO[] }>`
  - `endEmployment(tx: Prisma.TransactionClient, staffId: string, lastDay: string): Promise<void>` (sets `endedOn` on the open contract, ends the current assignment, projects). Used now by `terminateStaff` and by the exit service in HR-5
  - `CreateStaffInput` = `{ firstName, lastName, sex?, email?, phone?, departmentId, jobTitle, basis, hours, startDate, endDate?, probationEndDate? }` plus the existing `StaffIdentityShape` and `StaffComplianceShape` from `schemas/hr.ts` (`nrbNumber` stays required on create; the programme stays required for a diploma or degree; `tcmLicenceNo` and `tcmLicenceExpiry` stay required when `isTeaching`)

- [ ] **Step 1: Write the failing tests:** create writes three rows and one audit entry; a fixed-term without end date is 400 with `details.endDate`; renewal closes nothing and keeps history; reassign ends the previous assignment the day before; stale `version` is 409 `STALE`; nobody reassigns themselves (403); `NOT_CONFIRMED` returns `{ openExit: true }`; a terminated person is still `TERMINATED` after `runStaffStatusRefresh`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Every method: transaction, `lockStaff` (except create), rule checks, write, `applyProjection`, audit. Audit actions `employment.created|renewed|corrected|reassigned|probation_decided`, `staff.updated` added to `ACTION_SEVERITY`. No pay, bank or national ID values in audit `before`/`after`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): employment service`

### Task 4: Account service

**Files:**
- Create: `server/services/hr/accountService.ts`
- Modify: `server/services/userManagementService.ts` (role and disable paths call it for staff)
- Test: `server/__integration__/hr/accountService.itest.ts`

**Interfaces:**
- Consumes: `assertCanAssignRole`, `assertNotOwnRecord`
- Produces:
  - `grantLogin(staffId: string, role: UserRole, actor): Promise<{ uid: string; tempPassword: string; emailSent: boolean }>`
  - `changeRole(staffId, role, actor)`, `setDisabled(staffId, disabled: boolean, reason: string, actor)`
  - `syncIdentity(staffId, change: { email?: string; phone?: string; displayName?: string }): Promise<void>` (no-op without uid)
  - `endSessions(uid: string): Promise<void>` (revoke, remove push tokens)

- [ ] **Step 1: Write the failing tests:** grant without email is 400; grant twice is 409; a Firebase or claims failure leaves the record without uid and no Firebase user; a database failure after Firebase creation deletes the user; role change writes claim and row; `role: null` is never granted.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** per D-04, reusing the claim shape `userManagementService` writes today (`role, subtitle, requiresPasswordChange`).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): login as a separate, retryable step`

### Task 5: Routers, directory and client

**Files:**
- Create: `server/routes/hr/{index,staff,identity,loans,legacy}.ts`, `server/services/hr/{directoryService,identityService,responsibilityService}.ts`, `packages/shared/schemas/hr/directory.ts`
- Modify: `lib/api-app.ts`, `lib/api-client.ts`, `hooks/useHR.ts` (becomes `hooks/hr/{useStaff,useEmployment,useAccount,useLeave,useLoans,useSelf}.ts` with `useHR.ts` re-exporting), `test/security/accessPolicy.ts`, `server/routes/__tests__/hrRouteOrder.test.ts`
- Delete: `server/routes/hr.ts` once every handler has moved
- Move HC's staff history mount from `/hr/:id/history` to `/hr/staff/:id/history` and update its hook; add the new field names to HC's list of shown fields
- Test: `server/__integration__/hr/directory.itest.ts`

**Interfaces:**
- Produces: the "Staff and employment" and "Loans" routes of `04-permissions-and-api.md`. `legacy.ts` holds the leave, salary and performance handlers unchanged until HR-3, HR-4 and HR-7 replace them.
  - `directoryService.list(q: DirectoryQuery): Promise<Paged<StaffRow>>`; `StaffRow = { id, employeeNo, name, jobTitle, departmentName, basis, hours, status, hasLogin, role | null, photoUrl | null }`
  - `directoryService.getSummary(staffId): Promise<StaffSummary>` with no national ID, TPIN, birth date, pay, loans, leave or notes

- [ ] **Step 1: Write the failing tests:** 30 staff, page 2 has 5; search matches name, number and national ID; `hasLogin=false` filter; summary keys exclude `nrbNumber, tpinNumber, dateOfBirth, salary, loans, leaveRequests, performanceNotes` even for admin; identity read by hr writes `hr.sensitive_viewed`; DELETE responsibility sets `endDate` and keeps the row.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the routers and move loan handlers verbatim. Delete `getStaffProfile`, `listStaff`, `createStaff`, `updateStaff` and the balance refresh on read from `hrService.ts`.
- [ ] **Step 4: Run** all HR, finance and security tests; regenerate the endpoint inventory. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): staff routes, paging and sectioned profile data`

### Task 6: Shared screen pieces

**Files:**
- Create: `components/hr/shared/{labels.ts,HrSections.tsx}`
- Test: `components/hr/shared/__tests__/labels.test.ts`

**Interfaces:**
- Consumes (production hardening F-2 to F-4): `formatDate`, `QueryState`, `EmptyState`, `ReasonDialog`. Do not build HR copies. `ReasonDialog` is on `main`; step zero extends it.
- Produces: `hrLabel(value: HrEnumValue): string`, `<HrSections>`

- [ ] **Step 1: Write the failing test:** every member of every HR enum in `@prisma/client` has a label that contains no underscore and is not all capitals.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): shared labels`

### Task 7: Staff list and Add staff

**Files:**
- Modify: `app/(auth)/hr/page.tsx` (shell and tabs only)
- Create: `components/hr/directory/{StaffTab.tsx,StaffFilters.tsx,AddStaffDialog.tsx,addStaffSteps/{PersonStep,JobStep,AccessStep}.tsx}`, `components/hr/loans/LoansTab.tsx` (moved), `components/hr/alerts/AlertsTab.tsx` (moved), `components/hr/leave/LeaveTab.tsx` (moved unchanged until HR-3)
- Delete: `components/hr/StaffForm.tsx` after its fields move into the steps and the edit dialogs
- Test: `components/hr/directory/__tests__/StaffTab.test.tsx`, `AddStaffDialog.test.tsx`

- [ ] **Step 1: Write the failing tests:** default tab is Staff; finance sees only Loans; filters update the URL; a row shows "Fixed term" not `FIXED_TERM`; "Give a login" is off and disabled without email; role options equal `assignableRoles`; a failed login step shows "Staff saved. The login could not be created." with "Try again".
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` 1.1 and 1.2, with `DataTable`, `ListPager`, `Modal`, `ModuleTabs`.
- [ ] **Step 4: Run**, then open the screen at 390px and 1280px and compare with the sketch. Expected: PASS and no horizontal scroll.
- [ ] **Step 5: Commit** `feat(hr): staff directory and add staff`

### Task 8: Staff profile

**Files:**
- Modify: `app/(auth)/hr/[id]/page.tsx` (shell only)
- Create: `components/hr/profile/{ProfileHeader,OverviewTab,EmploymentTab,IdentityTab,HistoryTab}.tsx`, `components/hr/profile/dialogs/{EditStaffDialog,ContractDialog,ProbationDialog,ReassignDialog,AccountDialog}.tsx`
- Modify: `components/hr/StaffResponsibilities.tsx` (end instead of delete, shared pieces)
- Test: `components/hr/profile/__tests__/{ProfileHeader,EmploymentTab}.test.tsx`

- [ ] **Step 1: Write the failing tests:** only permitted tabs are listed per role; the Identity request is not made until the tab opens; "Disable login" is absent on your own profile; a stale save keeps the form open with "Someone else changed this"; HistoryTab renders Historical Continuity's `EntityHistoryList`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` 1.3. Pay, Leave, Documents tabs show the existing controls until their phases.
- [ ] **Step 4: Run** and check at both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): sectioned staff profile`

### Task 9: My HR

**Files:**
- Create: `app/(auth)/my-hr/page.tsx`, `components/hr/self/{SelfOverviewTab,SelfPayTab,SelfLeaveTab}.tsx`, `server/services/hr/selfService.ts`, `server/routes/hr/self.ts`
- Modify: `packages/shared/constants/pageAccess.ts`, `config/navigation.ts`, `packages/shared/types/permissions.ts` (self set to admin), `components/settings/ProfileSettings.tsx` (link to My HR instead of repeating the form)
- Test: `components/hr/self/__tests__/SelfOverviewTab.test.tsx`, `server/__integration__/hr/self.itest.ts`, page access snapshot tests

**Interfaces:**
- Produces: `selfService.getOverview(uid): Promise<SelfOverview | null>`

- Include postal and residential address and next of kin in the editable fields; settings hardening's profile page links here instead of repeating them.
- [ ] **Step 1: Write the failing tests:** an account with no staff record gets the "no staff record" line, not an error; GET `/hr/me` ignores any id parameter; teacher sees My HR and not HR in navigation; pay tab shows payslips and loans.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `SelfLeaveTab` moves today's apply form unchanged.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): My HR for every staff member`

### Task 10: Everything else that reads staff

> **Parallel delivery:** step zero (B11, B12) already made these changes in files other plans own. Change only the files in this list that [OWNERSHIP](../../parallel-delivery/OWNERSHIP.md) gives HR, and check the rest by running typecheck.

**Files (each checked and changed for: no `employmentType`, nullable `uid`/`role`/`email`, new statuses):**
`server/services/{algoliaService,announcementService,assetService,assignmentService,cashCountService,classService,controlCentreService,financialAccountService,libraryService,libraryWorkflowService,locationService,monitoringService,pendingActionService,placementService,receiptService,reportService,sessionService,mappingService,accountMappingService,paymentVerificationService,repairService,settingsService,analyticsService,pdfBranding,fineDeductionService,libraryFinePaymentService}.ts`, `services/analytics/{adminAnalytics,examAnalytics,hrAnalytics,operationsAnalytics}.ts`, `services/approvals/{helpers,hrAdapters,registryAdapters}.ts`, `routes/{algoliaAdmin,analytics,announcements,assets,calendar,finances,public,settings}.ts`, `jobs/reconciliationOverdueJob.ts`, `components/shared/{StaffSelect,TeacherSelect,GlobalSearch,WelcomeHeader,AddUserTypeDialog}.tsx`, `components/classes/{TimetableSlotForm,SubjectTeachersPanel}.tsx`, `components/settings/{HRDepartmentsSettings,finance/PaymentAccountsFacts}.tsx`, `components/dashboards/{HRDashboard,HighRankDashboard,LowerRankDashboard,AcademicDashboard}.tsx`, `components/reports/panels/HrPanels.tsx`, `hooks/{useMySex,usePublic,useReports,useAnalytics,useSettings}.ts`, `lib/hills/attention.ts`, `app/(public)/leadership/page.tsx`, `app/(auth)/{assets,library,classes,reports,settings,user-management}/page.tsx`, `packages/shared/{types/api.ts,types/reporting-hr.ts,schemas/admin.ts,schemas/announcement.ts,constants/audit.ts}`

Also change `server/jobs/{overdueLibraryJob,contractExpiryJob}.ts`, `server/services/{loanStatementPdf,pdfBranding}.ts` and `server/lib/selfReview.ts` (check only), and `server/services/payrollService.ts` (status filter only).

**Status rule** (a new `PRE_START` value and derived `ON_LEAVE` make bare `'ACTIVE'` filters wrong). Use the constants from HR-0 Task 8:

| Query | Uses |
|---|---|
| headcount and groupings (`reportService`, `analyticsService`, `analytics/*`) | `EMPLOYED_STATUSES` |
| message recipients (`announcementService`, `pendingActionService`, `reconciliationOverdueJob`, `contractExpiryJob`), signatories (`pdfBranding`), `listStaffForPicker` | `REACHABLE_STATUSES` |
| teacher assignment (`classService.assertIsTeacherStaff` and the teacher list) | `REACHABLE_STATUSES`, with a uid and role `academic` |
| cash count witness (`cashCountService`) | `ACTIVE` only: the witness must be present |
| payroll, until HR-4 replaces it (`payrollService`, both run paths) | leave out `PRE_START` as well as `TERMINATED` |

Every recipient query also filters `uid: { not: null }` where it returns uids.

- [ ] **Step 1: Run** `pnpm --filter web typecheck`. Expected: errors. Save the list; it is the work list for this task.
- [ ] **Step 2: Write the failing tests:** a no-login staff member is indexed in search without error; the public leadership list excludes left and not-started staff; TeacherSelect omits staff without uid; an asset or library screen shows a no-login custodian's name.
- [ ] **Step 3: Fix every error** by handling the missing value, never with `!` or `as string`.
- [ ] **Step 4: Add the guard test** (`server/__tests__/staffProjectionGuard.test.ts`): no `data:` write of the projected columns exists outside `employmentStatus.ts`. Run typecheck, lint, the whole unit and integration suites. Expected: PASS with zero errors.
- [ ] **Step 5: Commit** `refactor: adapt staff readers to the employment model`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
