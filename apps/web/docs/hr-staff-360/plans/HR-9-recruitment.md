# HR-9 Recruitment and Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Vacancies with a public careers page where HR chooses it, applications, hiring into a staff record, and a joining checklist.

**Architecture:** D-16, `03-rules.md` section 9. Public endpoints return a fixed public shape and accept uploads only for an open online vacancy.

**Spec:** `../02-data-model.md` (HR-9), `../03-rules.md` section 9, `../05-screens.md` sections 4 and 6. Read how admissions handles public uploads in `server/routes/applications.ts` and reuse it.

## Global Constraints

See `../README.md`. This is the only HR surface open to the internet: Zod `.strict()` bodies, rate limits, PDF only, private bucket, no reflection of input in errors, `Content-Disposition: attachment` on candidate files.

## Review Focus

- The vacancy closes while someone is filling in the form: a clear message, not a lost page.
- Double tap on Submit: one application.
- Script or HTML in the cover note or CV file name: shown as text.
- A tampered request attaching someone else's file id: refused.
- Ticketed files never attached to an application are removed.

---

### Task 1: Migration

**Files:** `prisma/schema.prisma`, `prisma/migrations/<ts>_hr_recruitment/migration.sql`; Test `server/__integration__/hr/recruitmentSchema.itest.ts`

- [ ] **Step 1: Write the failing tests:** online without public refused; same email twice for one vacancy refused; same email after withdrawal allowed.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** four tables, check, partial index.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): recruitment schema`

### Task 2: Vacancies, applications, hire

**Files:**
- Create: `server/services/hr/recruitment/{vacancyService,applicationService,hireService}.ts`, `server/routes/hr/recruitment.ts`, `packages/shared/schemas/hr/recruitment.ts`
- Modify: `lib/storage.ts` (prefix `candidate_document`, private `hr` bucket, folder `candidates`, PDF, 5 MB, `READ_ROLES` `['admin','high_rank','hr']`), `app/api/files/[fileId]/route.ts` (always `attachment` for this prefix), `packages/shared/types/permissions.ts`, `services/auditService.ts`, `test/security/accessPolicy.ts`
- Test: `server/__integration__/hr/recruitment.itest.ts`

**Interfaces:**
- Produces: `create/update/open/close(vacancy)`, `addOfficeApplication`, `moveStage(id, stage, reason?)`, `scheduleInterview`, `recordInterview`, `hire(applicationId, input: CreateStaffInput, actor): Promise<{ staffId }>`

- [ ] **Step 1: Write the failing tests:** stage `HIRED` cannot be set directly; hire creates record, contract, assignment and checklist and marks the application; hiring twice is `WRONG_STATE`; the last opening sets `FILLED`; a new hire with a future start is `PRE_START`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement;** `hire` calls `employmentService.createStaff` in the same transaction (accept an optional `tx`).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): vacancies and hiring`

### Task 3: Public API and careers pages

**Files:**
- Create: `app/(public)/careers/page.tsx`, `app/(public)/careers/[id]/page.tsx`, `components/public/careers/{VacancyList,ApplicationForm}.tsx`, `hooks/useCareers.ts`
- Modify: `server/routes/public.ts`, `src/proxy.ts` (`PUBLIC_PATHS`), public header and footer, `app/sitemap.ts` and `robots.ts` if present
- Test: `server/__integration__/hr/publicCareers.itest.ts`, `components/public/careers/__tests__/ApplicationForm.test.tsx`

**Interfaces:**
- Produces: `PublicVacancy = { id, reference, title, departmentName, basis, hours, openings, summary, description, requirements, closesOn, acceptsOnline }`; POST body `{ firstName, lastName, phone, email?, coverNote?, fileIds: string[], consent: true, website: '' }`

- The form links to the privacy page, whose staff and applicant section production hardening P0-6 adds before this phase (the law requires the notice at the point of collection).
- [ ] **Step 1: Write the failing tests:** draft, private, closed and past-date vacancies are 404; response has no `createdByUid` or applications; honeypot filled answers 201 and stores nothing; sixth submission in an hour is 429; a file id from another prefix is refused; repeat email gets the same 201 body; without consent 400.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** with `lib/ratelimit.ts`. Add a daily step deleting candidate uploads older than 24 hours with no application.
- [ ] **Step 4: Run** and load `/careers` signed out at 390px. Expected: PASS.
- [ ] **Step 5: Commit** `feat(public): careers page and applications`

### Task 4: HR screens and joining checklist

**Files:**
- Create: `app/(auth)/hr/recruitment/page.tsx`, `app/(auth)/hr/recruitment/vacancies/[id]/page.tsx`, `app/(auth)/hr/recruitment/applications/[id]/page.tsx`, `components/hr/recruitment/{VacanciesTab,VacancyForm,ApplicationsTab,ApplicationView,InterviewDialog,JoiningTab}.tsx`, `components/hr/shared/Checklist.tsx`, `server/services/hr/checklistService.ts`, `packages/shared/constants/checklists.ts`, `hooks/hr/useRecruitment.ts`
- Modify: `employmentService.createStaff` (create onboarding items), `exitService` (create exit items through `checklistService`), `server/routes/hr/exit.ts` (PATCH item), `pageAccess.ts`, `HrSections.tsx`, `AddStaffDialog.tsx` (accept prefill)
- Test: `components/hr/recruitment/__tests__/VacancyForm.test.tsx`, `server/__integration__/hr/checklist.itest.ts`

**Interfaces:**
- Produces: `checklistService.createFor(tx, staffId, kind, exitId?)`, `setDone(itemId, done, note, actor)`

- [ ] **Step 1: Write the failing tests:** "Accept applications online" is disabled until "Show on the public site" is on; creating staff twice does not duplicate items; only the owner role or editStaff ticks an item.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` section 4.
- [ ] **Step 4: Run** and check both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): recruitment and joining screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
