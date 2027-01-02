# HR-7 Appraisals, Promotions and Transfers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Run an appraisal cycle end to end, and record promotions and transfers that take effect on their date.

**Architecture:** `03-rules.md` section 7. Movements write assignments through `employmentService`; pay goes through `payChangeService`.

**Spec:** `../02-data-model.md` (HR-7), `../03-rules.md` section 7, `../05-screens.md` section 2.

## Global Constraints

See `../README.md`. A person never sees their scores before `SHARED`, through any endpoint, export or notification.

## Review Focus

- Staff who join or leave while a cycle is open.
- A staff member with no login: HR records the review and skips self-assessment.
- Editing after sharing: not possible.
- A promotion approved after its effective date has passed.
- An acting post that ends while another movement is pending.

---

### Task 1: Migration

**Files:** `prisma/schema.prisma`, `prisma/migrations/<ts>_hr_appraisals/migration.sql`; Test `server/__integration__/hr/appraisalSchema.itest.ts`

- [ ] **Step 1: Write the failing tests:** one review per person per cycle; one score per criterion per review.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** the changes, drop `staff_promotions` and `ReviewStatus`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): appraisal and movement schema`

### Task 2: Appraisal service and routes

**Files:**
- Create: `server/services/hr/appraisalService.ts`, `server/routes/hr/appraisals.ts`, `packages/shared/schemas/hr/appraisal.ts`, `packages/shared/constants/appraisal.ts` (default criteria)
- Modify: `packages/shared/types/permissions.ts`, `services/auditService.ts`, `test/security/accessPolicy.ts`; remove `addPerformanceNote` and POST `/performance` from `legacy.ts`/`hrService.ts` into `services/hr/noteService.ts`; `services/analytics/hrAnalytics.ts` (`getHrReviews` reads cycles and the new statuses), `routes/reporting/hr.ts`, `components/reports/panels/HrPanels.tsx`, `packages/shared/types/reporting-hr.ts`
- Test: `server/__integration__/hr/appraisal.itest.ts`

**Interfaces:**
- Produces: `createCycle`, `updateCycle`, `openCycle(id)`, `closeCycle(id)`, `list(filter)`, `getForReviewer(id)`, `getForSelf(id, staffId)`, `saveReview(id, { scores, strengths, improvements, goals, version })`, `skipSelf(id, reason)`, `share(id)`, `submitSelf(id, text)`, `acknowledge(id, response?)`

- [ ] **Step 1: Write the failing tests:** open creates reviews for active staff only; `getForSelf` before sharing has no `scores`, `strengths`, `improvements`, `goals`; share with a missing score is 400; overall is the mean to two decimals; reviewing yourself is 403; closed cycle is `WRONG_STATE`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `openCycle` inserts in batches of 100. Notify on open and share through communications' `enqueue`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): appraisals`

### Task 3: Movements

**Files:**
- Create: `server/services/hr/movementService.ts`, `server/routes/hr/movements.ts`, `server/jobs/hr/movementJob.ts`
- Modify: `services/approvals/hrAdapters.ts`, `packages/shared/constants/approvals.ts` (source `staff_movement`, module `hr`, gate `hr.approveMovement`), `app/api/cron/daily-tasks/route.ts`, `services/analytics/hrAnalytics.ts` (`getHrPromotions` reads `staff_movements`), `components/reports/panels/HrPanels.tsx`, `packages/shared/types/reporting-hr.ts`
- Test: `server/__integration__/hr/movement.itest.ts`

**Interfaces:**
- Produces: `propose(staffId, MovementInput & { pay?: PayChangeInput }, actor)`, `decide(id, { decision, note, version }, actor)`, `applyDue(today)`

- [ ] **Step 1: Write the failing tests:** proposer and subject cannot approve; approval dated today applies at once; a future one applies on the job run and only once; acting post reverts the day after `endDate`; an attached pay change stays `PROPOSED` for its own approval.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** through `employmentService.reassign`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): promotions and transfers`

### Task 4: Screens

**Files:**
- Create: `app/(auth)/hr/performance/page.tsx`, `app/(auth)/hr/performance/appraisals/[id]/page.tsx`, `components/hr/performance/{AppraisalsTab,MovementsTab,CyclesTab,CycleDialog,ReviewForm,MovementDialog}.tsx`, `components/hr/profile/PerformanceTab.tsx`, `components/hr/self/SelfAppraisalsTab.tsx`, `hooks/hr/{useAppraisals,useMovements}.ts`
- Modify: `pageAccess.ts`, `HrSections.tsx`, `app/(auth)/my-hr/page.tsx`
- Test: `components/hr/performance/__tests__/ReviewForm.test.tsx`, `components/hr/self/__tests__/SelfAppraisalsTab.test.tsx`

- [ ] **Step 1: Write the failing tests:** score radios carry their meaning (1 "Not met" to 5 "Excellent"); "Share with staff member" confirms and then the form is read-only; self tab shows only the self-assessment box before sharing.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` section 2.
- [ ] **Step 4: Run** and check both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): performance screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
