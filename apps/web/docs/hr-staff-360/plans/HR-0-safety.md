# HR-0 Safety Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (one task at a time). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Close every reproduced defect that does not depend on the new schema.

**Start:** Task 9 first, on its own branch: it needs nothing. The other tasks start after step zero.

**Architecture:** No migration. Guards go into the services and routes that exist. Pieces built here (`HrError`, `assertNotOwnRecord`, `lockStaff`, the working calendar, the test app) are kept by later phases.

**Tech Stack:** Express 5, Prisma 6, Zod, Vitest (integration project on real Postgres), Firebase Admin.

**Spec:** `../01-decisions.md`, `../03-rules.md`, `../04-permissions-and-api.md`

## Global Constraints

See `../README.md`. In addition: HC-3.3 is built: `updateStaff` and `createStaff` now run in transactions with history entries. Keep them; `createStaff` takes `actorRole`.

## Review Focus

- A super user acting on their own record: refused like anyone else.
- An actor with no staff record approving leave: allowed (nothing to compare).
- A duplicate national ID, not only a duplicate email: 409 with a field name.
- Termination when the Firebase user no longer exists: the exit still completes.
- A holiday added for a date already inside approved leave: stored days do not change.

---

### Task 1: HR route test app

**Files:**
- Create: `apps/web/src/server/__integration__/hr/hrApp.ts`
- Test: `apps/web/src/server/__integration__/hr/hrApp.itest.ts`

**Interfaces:**
- Produces:
  - `type Actor = { uid: string; role: UserRole; superUser?: boolean }`
  - `startHrApp(db: TestDb): Promise<{ call(method: string, path: string, as: Actor, body?: unknown): Promise<{ status: number; body: any }>; auth: FakeAuth; close(): Promise<void> }>` mounting the real routers from `lib/api-app.ts` under `/api`.
  - `FakeAuth`: in-memory `createUser, updateUser, deleteUser, setCustomUserClaims, revokeRefreshTokens, getUser, verifyIdToken` (token `"<role>:<uid>"`), with `failNext(method)`.
  - `makeStaff(db, overrides?): Promise<StaffProfile>`

- [ ] **Step 1: Write the failing test**

```ts
it('serves the staff list to hr and refuses a student', async () => {
  const app = await startHrApp(db)
  expect((await app.call('GET', '/api/hr', hr)).status).toBe(200)
  expect((await app.call('GET', '/api/hr', student)).status).toBe(403)
})
```
- [ ] **Step 2: Run it.** `pnpm --filter web test:integration -- hr/hrApp` with `TEST_DATABASE_URL` set. Expected: FAIL, `startHrApp` not found.
- [ ] **Step 3: Implement the helper.** Mock `@/lib/prisma` with the holder pattern from `financeClaims.itest.ts`; mock email, Redis, Algolia, storage and notifications in the helper.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** `test(hr): route test app on real Postgres`

### Task 2: Who may grant which role

This also replaces data import IMP-0.1, which planned the same rule. It is the more urgent half of this phase.

**Files:**
- Modify: `apps/web/src/lib/roleChangePolicy.ts`, `server/routes/hr.ts` (POST `/`), `server/services/userManagementService.ts` (lines 83 and 278), `packages/shared/schemas/hr.ts`, `components/hr/StaffForm.tsx`, `app/(auth)/user-management/page.tsx`, `components/shared/AddUserTypeDialog.tsx`
- Test: `server/__integration__/hr/roles.itest.ts`

**Interfaces:**
- Produces: `assignableRoles(actor: { role: UserRole; superUser?: boolean }): UserRole[]` and `assertCanAssignRole(actor: Actor, currentRole: unknown, newRole: UserRole | null): void` (throws `HrError(403,'ROLE_NOT_ALLOWED')`; also throws when `actor.uid` is the target, passed as `targetUid`).

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['admin', 'high_rank'])('hr cannot create %s', async (role) => {
  const res = await app.call('POST', '/api/hr', hr, newStaff({ role }))
  expect(res.status).toBe(403)
  expect(res.body.code).toBe('ROLE_NOT_ALLOWED')
  expect(app.auth.users()).toHaveLength(0)
})
it('no one creates a student or parent as staff', async () => {
  expect((await app.call('POST', '/api/hr', admin, newStaff({ role: 'student' }))).status).toBe(400)
})
it('admin can create high_rank', async () => {
  expect((await app.call('POST', '/api/hr', admin, newStaff({ role: 'high_rank' }))).status).toBe(201)
})
it('hr cannot change their own role', async () => { /* PATCH user-management role for hr.uid → 403 */ })
```
- [ ] **Step 2: Run.** Expected: FAIL, first case answers 201.
- [ ] **Step 3: Implement.** `CreateStaffSchema.role` excludes `parent` and `student`. Call `assertCanAssignRole` in all three write paths before any Firebase call. Role pickers list `assignableRoles(currentUser)`.
- [ ] **Step 4: Run.** Expected: PASS, and `roleChangePolicy.test.ts` still passes.
- [ ] **Step 5: Commit** `fix(hr): only admin may grant admin or high_rank`

### Task 3: Own-record guard and permission checks

**Files:**
- Create: `apps/web/src/server/services/hr/access.ts`, `server/services/hr/errors.ts`
- Modify: `server/routes/hr.ts`, `packages/shared/types/permissions.ts`, `app/(auth)/hr/page.tsx`, `app/(auth)/hr/[id]/page.tsx`
- Test: `server/__integration__/hr/ownRecord.itest.ts`; update `server/routes/__tests__/financeAccess.test.ts`, `test/security/accessPolicy.ts`

**Interfaces:**
- Produces:
  - `class HrError extends Error { status: number; code: HrCode; details?: unknown }`
  - `assertNotOwnRecord(db, actorUid: string, staffId: string, what: string): Promise<void>` using `resolvePerson` and `isSamePerson`
  - `lockStaff(tx: Prisma.TransactionClient, staffId: string): Promise<void>` (`SELECT id FROM staff_profiles WHERE id = $1 FOR UPDATE`; 404 if none)
- `sendError` adds `'HrError'` to `RULE_ERRORS`.

- [ ] **Step 1: Write the failing tests**

```ts
it('hr cannot set their own salary or allowance', async () => {
  expect((await app.call('PUT', `/api/hr/${hrStaff.id}/salary`, hr, salary)).body.code).toBe('OWN_RECORD')
  expect((await app.call('POST', `/api/hr/${hrStaff.id}/allowances`, hr, allowance)).status).toBe(403)
})
it('nobody reviews their own leave', async () => { /* 403 OWN_RECORD */ })
it('admin approves leave through hr.approveLeave', async () => {
  expect(ROLE_PERMISSIONS.admin.has('hr.approveLeave')).toBe(true)
})
it('high_rank can create staff and read contract alerts, as the screen offers', async () => {
  expect((await app.call('POST', '/api/hr', highRank, newStaff({ role: 'academic' }))).status).toBe(201)
  expect((await app.call('GET', '/api/hr/alerts/contracts-upcoming', highRank)).status).toBe(200)
})
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Replace every `requireRole` in `routes/hr.ts` with the matching permission from `04-permissions-and-api.md` section 1; add `hr.approveLeave` and `hr.viewAllLeaveRecords` to admin; call `assertNotOwnRecord` in salary, allowance add, allowance delete, leave review, terminate.
- [ ] **Step 4: Run** the new tests, `financeAccess.test.ts`, `hrRouteOrder.test.ts`, then `pnpm --filter web docs:security`. Expected: PASS, inventory updated.
- [ ] **Step 5: Commit** `fix(hr): permission checks and own-record guard`

### Task 4: Safe errors and duplicate detection

**Files:**
- Modify: `server/services/hr/errors.ts`, `server/routes/hr.ts` (every catch), `server/services/hrService.ts` (`createStaff`, `updateStaff`)
- Test: `server/__integration__/hr/errors.itest.ts`

**Interfaces:**
- Produces: `toHrError(err: unknown): unknown` mapping Prisma `P2002` to `HrError(409,'DUPLICATE', 'That <email|national ID|employee number> is already used.')`; `sendHrError(res, err)` sending the fixed text "Something went wrong. Try again." for any 500.

- [ ] **Step 1: Write the failing tests**

```ts
it('duplicate email is 409 DUPLICATE, with no database text', async () => {
  const res = await app.call('PATCH', `/api/hr/${b.id}`, hr, { email: a.email })
  expect(res.status).toBe(409)
  expect(res.body.code).toBe('DUPLICATE')
  expect(res.body.error).not.toMatch(/prisma|invocation|\//i)
})
it('duplicate national ID names the field', async () => { /* 409, error matches /national ID/ */ })
```
- [ ] **Step 2: Run.** Expected: FAIL with status 500.
- [ ] **Step 3: Implement** and use `sendHrError` in every handler of `routes/hr.ts`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): duplicate records answer 409, errors stay on the server`

### Task 5: Account creation and identity sync

**Files:**
- Modify: `server/services/hrService.ts` (`createStaff`, `updateStaff`), `server/services/userManagementService.ts` (`updateUserRole`, `createUser` with `staffId`)
- Test: `server/__integration__/hr/account.itest.ts`

**Interfaces:**
- Consumes: `FakeAuth.failNext`
- Produces: behaviour only. HR-1 replaces it with `accountService`.

- [ ] **Step 1: Write the failing tests**

```ts
it('a claims failure leaves no Firebase user, so retry succeeds', async () => {
  app.auth.failNext('setCustomUserClaims')
  expect((await app.call('POST', '/api/hr', hr, body)).status).toBe(502)
  expect(app.auth.users()).toHaveLength(0)
  expect((await app.call('POST', '/api/hr', hr, body)).status).toBe(201)
})
it('changing email changes the login email', async () => { /* auth.getUser(uid).email === new */ })
it('a login provider failure changes neither side', async () => { /* failNext('updateUser') → 502, DB unchanged */ })
it('a role change updates StaffProfile.role', async () => { /* academic → library, row.role === 'library' */ })
it('a staff record that already has a login cannot be linked to another', async () => { /* 409 WRONG_STATE */ })
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Creation: wrap claims and database write in one try; on any failure delete the Firebase user. Update: Firebase first, database second, restore Firebase if the database write fails. Role change writes `StaffProfile.role` and an audit entry.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): no orphan logins, identity stays in step`

### Task 6: Leave writes are serialised and audited

**Files:**
- Modify: `server/services/hrService.ts` (`applyForLeave`, `reviewLeave`, `cancelLeave`), `server/services/auditService.ts` (`ACTION_SEVERITY`)
- Test: `server/__integration__/hr/leaveConcurrency.itest.ts`

**Interfaces:**
- Consumes: `lockStaff`, `db.runConcurrently`
- Produces: audit actions `leave.applied`, `leave.approved`, `leave.rejected`, `leave.cancelled`

- [ ] **Step 1: Write the failing tests** (each repeated 20 times)

```ts
it('five identical applications: exactly one is accepted', async () => {
  const out = await db.runConcurrently(5, async ({ client, barrier }) => { await barrier(); return applyForLeave(input) })
  expect(out.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect((await balance()).pendingDays).toBe(3)
})
it('four approvals: one succeeds, used 3, pending 0', async () => { /* … */ })
it('approve against withdraw: one succeeds and the balance matches the status', async () => { /* … */ })
it('leave more than one year ahead is refused', async () => { /* 400 for 2040 */ })
it('each decision writes one audit row', async () => { /* … */ })
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Run each operation inside `prisma.$transaction`, call `lockStaff` first, then re-read status, overlap and balance inside the lock. Status changes use `updateMany({ where: { id, status: expected } })` and check `count === 1`. Refuse dates after 31 December of next year. Audit inside the transaction; emails and push after it.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): leave cannot be double-spent`

### Task 7: Leavers lose access now

**Files:**
- Modify: `server/services/hrService.ts` (`terminateStaff`, `requestLoan`), `components/hr/TerminateStaffModal.tsx` (say that the login will be disabled)
- Test: `server/__integration__/hr/exitInterim.itest.ts`

- [ ] **Step 1: Write the failing tests**

```ts
it('termination disables the login and revokes sessions', async () => {
  await app.call('POST', `/api/hr/${s.id}/terminate`, hr, exitBody)
  expect(app.auth.getSync(s.uid).disabled).toBe(true)
  expect(app.auth.revoked).toContain(s.uid)
})
it('pending leave is rejected with "Employment ended"', async () => { /* … */ })
it('a leaver cannot request a loan', async () => { /* 409 WRONG_STATE */ })
it('termination completes when the login no longer exists', async () => { /* auth/user-not-found ignored */ })
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** After the transaction: `updateUser(uid, { disabled: true })`, `revokeRefreshTokens(uid)`, remove push tokens, update the Algolia record.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): disable the login when employment ends`

### Task 8: Cover warning, contract alerts and staff on leave

**Files:**
- Modify: `server/services/leaveConflictService.ts`, `server/jobs/contractExpiryJob.ts`, `packages/shared/utils/retirement.ts` or the module that holds `getContractExpiryAlert`
- Create: `packages/shared/constants/staffStatus.ts`
- Modify also: `server/services/announcementService.ts`, the alert queries in `server/services/hrService.ts`
- Test: `server/services/__tests__/leaveConflictService.test.ts` (create), `server/jobs/__tests__/contractExpiryJob.test.ts`, `server/__integration__/hr/onLeave.itest.ts`

**Interfaces:**
- Produces: `contractAlertBand(expiry: Date, today: Date): 7 | 30 | 60 | null` (the smallest threshold the date is within); `EMPLOYED_STATUSES = ['ACTIVE','ON_LEAVE','SUSPENDED']` (contracts, licences, headcount, payroll) and `REACHABLE_STATUSES = ['ACTIVE','ON_LEAVE']` (messages and pickers)

Contract alerts, licence alerts and staff announcements filter on `status: 'ACTIVE'`, so a person on approved leave is silently left out of all three.

- [ ] **Step 1: Write the failing tests**

```ts
it('warns when the only colleague in a critical role is also away', …)   // conflicts.length === 1
it('does not warn when a colleague is at work', …)                        // conflicts.length === 0
it('6 days left is in the 7 band', () => expect(contractAlertBand(d(6), today)).toBe(7))
it('45 days left is in the 60 band', () => expect(contractAlertBand(d(45), today)).toBe(60))
it('61 days left has no band', () => expect(contractAlertBand(d(61), today)).toBeNull())
it('the job sends once per band across several runs', …)
it('a person on leave still gets a contract alert', …)
it('a person on leave receives a staff announcement', …)
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Invert the cover condition. Each send goes through `runJobOnce('contract-alert', `${staffId}:${band}:${expiry}`, send)` from `server/lib/financialUnitOfWork` so a band is sent once and a failed send is retried. Both alert queries and both announcement queries use the constants above. Communications later rebuilds announcements; it keeps `REACHABLE_STATUSES` for staff audiences. Query with `getUpcomingContractExpiries(60)` (and the matching licence range query, to add) in place of the exact-day functions. HR-10 replaces this with `HrAlert`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): cover warning and missed contract alerts`

### Task 9: Income tax bands and employer pension

**31 Dec:** finance already made the employer pension default 10% (I-313); skip that part. The PAYE bands on `main` are still the 2024 ones.

Payroll belongs to Finance Hardening: this is a finance change to defaults and tests.

**Files:**
- Modify: `packages/shared/constants/malawi/finance.ts`, `packages/shared/types/settings.ts` (`finance_employer_pension_percent` default 10), the finance payroll settings panel (show "Verified 30 December 2025")
- Test: `apps/web/src/server/services/__tests__/payrollCalculation.test.ts` (extend)

- [ ] **Step 1: Write the failing tests**

```ts
it.each([[170_000, 0], [500_000, 99_000], [1_570_000, 420_000], [3_000_000, 920_500], [12_000_000, 4_170_500]])(
  'PAYE on %i a month is %i', (gross, paye) =>
    expect(toNumber(calculateMonthlyPaye(gross, DEFAULT_PAYE_BRACKETS.brackets))).toBe(paye))
it('employer pension defaults to 10', () => expect(SETTING_META.finance_employer_pension_percent.defaultValue).toBe(10))
```
- [ ] **Step 2: Run.** Expected: FAIL (115,000 for 500,000).
- [ ] **Step 3: Implement** the four bands from `03-rules.md` section 4, `effectiveFrom: '2025-12-30'`, `lastVerified: '2026-12-26'`, source the MRA notice. Check the brackets schema accepts `min` equal to the previous `max` (it requires ascending `min` only).
- [ ] **Step 4: Run** all `payroll*` unit and integration tests; update expected figures that used the old bands. Expected: PASS.
- [ ] **Stored setting:** a saved `finance_paye_brackets` row overrides the constant. If production has one, the owner saves the new bands on the payroll settings screen, or the change has no effect.
- [ ] **Step 5: Commit** `fix(payroll): 2026 PAYE bands and employer pension default`

### Task 10: One working calendar

Analytics AH-3.3 (school days) and the calendar in communications 3.2 use this calendar; neither builds its own holiday list. Production hardening F-2 moves `todayInMalawi` into `schoolTime.ts`.

**Files:**
- Create: `apps/web/src/server/services/hr/workingCalendar.ts`
- Modify: `packages/shared/constants/malawi/holidays.ts`, `packages/shared/utils/leave.ts`, callers in `hrService.ts`, `payrollService.ts`, `leaveConflictService.ts`, settings Holidays panel
- Test: `packages/shared/utils/__tests__/leave.test.ts`, `server/__integration__/hr/calendar.itest.ts`

**Interfaces:**
- Produces:
  - `getPublicHolidaysForYear(year)` includes the Saturday after Good Friday and substitute days: a holiday on a Saturday or Sunday also adds the next Monday-to-Friday day that is not a holiday (except that Saturday).
  - `countLeaveDays(start, end, extraHolidays?: ReadonlySet<string>): number` and the same optional argument on `isWorkingDay`, `leaveWorkingDays`, `nextWorkingDay`, `weekdaysInMonth`-based callers
  - `getWorkingCalendar(db, from: string, to: string): Promise<{ holidays: ReadonlySet<string>; isWorkingDay(day: string): boolean; workingDays(a: string, b: string): string[] }>` merging computed and `malawi_public_holidays`

- [ ] **Step 1: Write the failing tests**

```ts
it('1 May 2027 is a Saturday, so Monday 3 May is a holiday', () => expect(isPublicHoliday('2027-05-03')).toBe(true))
it('Christmas 2027 falls on a weekend: 27 and 28 December are holidays', …)
it('a database holiday is not counted as leave', async () => {
  await db.prisma.malawiPublicHoliday.create({ data: eid2027 })
  const cal = await getWorkingCalendar(db.prisma, '2027-03-08', '2027-03-10')
  expect(cal.workingDays('2027-03-08', '2027-03-10')).toEqual(['2027-03-08', '2027-03-10'])
})
```
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Server callers load the calendar once per request or run.
- [ ] **Step 4: Run** shared tests, payroll tests, leave tests. Expected: PASS.
- [ ] **Step 5: Commit** `fix(hr): holidays include Eid entries and substitute days`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
