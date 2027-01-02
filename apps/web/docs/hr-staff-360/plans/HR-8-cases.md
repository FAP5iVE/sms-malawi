# HR-8 Discipline and Grievance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Restricted case records that enforce a hearing before a sanction, and a private way to raise a grievance.

**Architecture:** D-17, `03-rules.md` section 8. Every read goes through one access function.

**Spec:** `../02-data-model.md` (HR-8), `../03-rules.md` section 8, `../05-screens.md` section 3.

## Global Constraints

See `../README.md`. A case the caller may not see is 404. Case text never appears in notifications, emails, search, global audit summaries, or `before`/`after` audit fields. Notifications say only "You have an update on a case in My HR", and go through communications' `enqueue`.

## Review Focus

- A grievance about the only HR officer.
- The subject of a case is the signed-in HR user: they see only the subject view.
- A case document opened through `/api/files` directly.
- An appeal on day 8.
- A person who leaves with an open case.

---

### Task 1: Migration

**Files:** `prisma/schema.prisma`, `prisma/migrations/<ts>_hr_cases/migration.sql`; Test `server/__integration__/hr/caseSchema.itest.ts`

- [ ] **Step 1: Write the failing test:** updating or deleting a case event raises.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write** both tables, the append-only trigger, `staff_exits.caseId` FK, sequence key `case` for `caseNo` (`CASE-2027-001`) using the existing `SequenceCounter`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): case schema`

### Task 2: Case service and access

**Files:**
- Create: `server/services/hr/cases/{caseAccess,caseService}.ts`, `server/routes/hr/cases.ts`, `packages/shared/schemas/hr/case.ts`
- Modify: `documentService.canRead`, `server/services/hr/employmentStatus.ts` (`applyProjection` reads open suspensions; `decide`, `decideAppeal` and `withdraw` call it, and the daily status refresh from HR-1 starts and ends them on their dates), `pay/payInputs.ts` (unpaid suspension days), `packages/shared/types/permissions.ts`, `services/auditService.ts`, `test/security/accessPolicy.ts`
- Test: `server/__integration__/hr/cases.itest.ts`

**Interfaces:**
- Produces:
  - `caseView(user, case): 'HANDLER' | 'SUBJECT' | null`
  - `openCase`, `fileGrievance`, `addEvent`, `decide(id, { outcome, note, warningExpiresOn?, suspendedFrom?, suspendedTo?, suspensionPaid? , version })`, `respond`, `appeal`, `decideAppeal`, `close`, `withdraw`
  - `getSuspensions(db, staffId, from, to): Promise<{ from, to, paid }[]>`

- [ ] **Step 1: Write the failing tests:** access matrix for handler, subject, filer, person named in the grievance, admin, teacher; warning without notice and hearing is `WRONG_STATE`; `HEARING_DECLINED` satisfies it; subject view omits `visibleToSubject: false` events; appeal after 7 days refused; suspension sets status and removes paid days only when unpaid; a suspension starting tomorrow changes status on tomorrow's refresh, and one that ended yesterday clears it; an upheld appeal clears it at once; dismissal returns `{ openExit: true }` and leaves status unchanged; reading a case writes `hr.sensitive_viewed`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): discipline and grievance`

### Task 3: Screens

**Files:**
- Create: `app/(auth)/hr/cases/page.tsx`, `app/(auth)/hr/cases/[id]/page.tsx`, `components/hr/cases/{CaseList,OpenCaseDialog,CaseTimeline,AddEventDialog,DecisionDialog}.tsx`, `components/hr/profile/CasesTab.tsx`, `components/hr/self/{SelfCasesTab,RaiseGrievanceDialog}.tsx`, `hooks/hr/useCases.ts`
- Modify: `pageAccess.ts`, `HrSections.tsx`, `my-hr/page.tsx`, `ExitDialog.tsx` (prefill from a case)
- Test: `components/hr/cases/__tests__/DecisionDialog.test.tsx`, `components/hr/self/__tests__/SelfCasesTab.test.tsx`

- [ ] **Step 1: Write the failing tests:** "Record decision" is disabled with "Record the notice and the hearing first" beside it; the grievance form says who will be able to read it; admin sees no Cases link.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** to `05-screens.md` section 3.
- [ ] **Step 4: Run** and check both widths. Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): case screens`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
