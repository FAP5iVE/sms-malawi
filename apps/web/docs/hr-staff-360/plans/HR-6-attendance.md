# HR-6 Attendance and Lesson Cover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A daily staff register that knows about leave, and cover for every lesson left without a teacher.

**Architecture:** D-10, `03-rules.md` section 6. Cover rows are derived by one idempotent sync. Cover notices go through communications' `enqueue`; `notificationService` is deleted by that plan.

**Spec:** `../02-data-model.md` (HR-6), `../03-rules.md` section 6, `../04-permissions-and-api.md`, `../05-screens.md` 1.5.

## Global Constraints

See `../README.md`. Student attendance (and Historical Continuity HC-1.2) is a different feature: do not reuse or alter its tables.

## Review Focus

- Two people mark the same day: the second is told what changed, nothing is silently overwritten.
- Saving a register for a holiday or a future date is refused.
- A timetable slot is approved for a teacher who is already on leave.
- Leave cancelled after cover was assigned: the cover person is told it is no longer needed.
- A register of 150 staff saves in one request and is usable on a phone.

---

### Task 1: Migration

**Files:** `prisma/schema.prisma`, `prisma/migrations/<ts>_hr_attendance_cover/migration.sql`; Test `server/__integration__/hr/attendanceSchema.itest.ts`

- [ ] **Step 1: Write the failing tests:** one row per person per day; one cover per slot per day; deleting a timetable slot removes its covers.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** the three tables and enums.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): attendance and cover schema`

### Task 2: Attendance service and routes

**Files:**
- Create: `server/services/hr/attendanceService.ts`, `server/routes/hr/attendance.ts`, `packages/shared/schemas/hr/attendance.ts`
- Modify: `packages/shared/types/permissions.ts`, `types/settings.ts` (`hr_attendance_marker_staff_ids: string[]` default `[]`, `hr_attendance_lock_days: number` default 7), `test/security/accessPolicy.ts`
- Test: `server/__integration__/hr/attendance.itest.ts`

**Interfaces:**
- Produces:
  - `getRegister(date, departmentId?): Promise<{ workingDay: boolean; rows: RegisterRow[] }>`; `RegisterRow = { staffId, name, departmentName, status | null, portion, onLeave: { type, portion } | null, version | null }`
  - `saveRegister(date, entries: RegisterEntry[], actor): Promise<{ saved: number; stale: string[] }>`
  - `summary(from, to, departmentId?)`; `forStaff(staffId, from, to)`
  - `canMark(user): Promise<boolean>`

- [ ] **Step 1: Write the failing tests:** approved leave appears as `ON_LEAVE` and saving over it is refused; a change without reason is 400; a change writes a correction row; day 8 is refused to a delegate and allowed to hr; marking yourself is `OWN_RECORD`; stale rows are returned by id and the rest saved; a delegate can mark and cannot read summaries.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): staff register`

### Task 3: Cover service

**Files:**
- Create: `server/services/hr/coverService.ts`, `server/routes/hr/cover.ts`, `server/jobs/hr/coverJob.ts`
- Modify: `requestService.review` and `cancel`, `attendanceService.saveRegister`, `exitService`, `server/services/classService.ts` (`createTimetableSlot` when it approves at once, and `approveTimetableSlot`: call `syncForStaff` for that teacher; only approved slots get cover), `app/api/cron/daily-tasks/route.ts`
- Test: `server/__integration__/hr/cover.itest.ts`

**Interfaces:**
- Produces: `syncForStaff(staffId, from: string, to: string)`, `syncForDate(date)`, `list(date)`, `suggest(coverId): Promise<{ staffId, name, qualified: boolean, coversThisTerm: number }[]>`, `assign(coverId, { coverStaffId | notNeeded, version }, actor)`, `mine(staffId, from, to)`

- [ ] **Step 1: Write the failing tests:** approving three days of leave creates one row per timetabled lesson on working days only; sync twice adds nothing; suggestions exclude anyone teaching, covering, absent or on leave then, and put qualified first; assigning a busy teacher is `OVERLAP`; cancelling leave marks `NOT_NEEDED` and notifies the assigned teacher.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Term dates come from `termCalendarService` (analytics AH-1.1), which reads HC's `AcademicTerm`. Suggested teachers match by subject id once exam EX-10 has merged.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): lesson cover`

### Task 4: Screens

**Files:**
- Create: `components/hr/attendance/{AttendanceTab,RegisterView,CoverView,SummaryView,ChooseCoverSheet}.tsx`, `components/hr/profile/AttendanceTab.tsx`, `components/hr/self/SelfCoverTab.tsx`, `components/hr/shared/MyCoverToday.tsx`, `components/settings/AttendanceSettings.tsx`, `hooks/hr/{useAttendance,useCover}.ts`
- Modify: `app/(auth)/hr/page.tsx`, `app/(auth)/my-hr/page.tsx`, `components/dashboards/{AcademicDashboard,LowerRankDashboard}.tsx`, `app/(auth)/settings/page.tsx`
- Test: `components/hr/attendance/__tests__/{RegisterView,CoverView}.test.tsx`

- [ ] **Step 1: Write the failing tests:** "Mark the rest present" fills only unmarked rows; leaving with changes asks; a weekend shows "Not a working day"; a changed mark asks for a reason; each status choice is a radio group with a 44px target.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` 1.5.
- [ ] **Step 4: Run** and check both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): register and cover screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
