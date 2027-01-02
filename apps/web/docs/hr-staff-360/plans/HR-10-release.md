# HR-10 Alerts, Reports, Privacy and Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Nothing is missed, every figure is real, personal data has a lifetime, and the whole HR area is proven end to end.

**Spec:** `../02-data-model.md` (HR-10), `../03-rules.md` section 10, `../05-screens.md` 1.7 and 8.

**No wait:** the HR analytics file, `/reporting/hr/*` and `HrPanels` are this plan's (step zero moved them). Follow the analytics figure definitions.

## Global Constraints

See `../README.md`. The daily cron has 60 seconds: each HR job is bounded and resumable.

## Review Focus

- The cron did not run for a week: each alert still arrives once.
- An empty school (no staff, no leave): every panel shows a sentence, not zeros dressed as insight or a broken chart.
- Turnover with a tiny headcount.
- An anonymised applicant in an old vacancy list.
- A role losing access to a report it had before.

---

### Task 1: Alerts

**Files:**
- Modify: `prisma/schema.prisma`; Create: `prisma/migrations/<ts>_hr_alerts/migration.sql`, `server/services/hr/alertService.ts`, `server/jobs/hr/alertJob.ts`, `server/routes/hr/overview.ts`, `components/hr/alerts/AlertsTab.tsx` (rewrite)
- Delete: `server/jobs/contractExpiryJob.ts`, `app/api/cron/contract-alerts/`, `/hr/alerts/contracts*` routes
- Modify: `app/api/cron/daily-tasks/route.ts`, `server/templates` contract alert email (cover all kinds)
- Test: `server/__integration__/hr/alerts.itest.ts`, `daily-tasks/__tests__`

**Interfaces:**
- Produces: `dueAlerts(today): Promise<AlertItem[]>`, `runAlerts(today): Promise<{ sent: number }>`, `AlertItem = { kind, subjectId, staffId, staffName, title, dueDate, thresholdDays }`

- [ ] **Step 1: Write the failing tests:** each kind and threshold in `03-rules.md` section 10; a week's gap sends each once; a renewed contract stops alerting.
- [ ] **Step 2: Run.** Expected: FAIL.
- Alert emails go through communications' `enqueue`.
- [ ] **Step 3: Implement;** order the daily steps: exits, statuses, leave year, movements, cover, alerts, retention.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): alerts that are sent once and never missed`

### Task 2: Overview, dashboards and reports

**Files:**
- Modify: `services/analytics/{hrAnalytics,hrLogic}.ts`, `routes/reporting/hr.ts`, `packages/shared/types/reporting-hr.ts`, `components/reports/panels/HrPanels.tsx`, `components/dashboards/{HRDashboard,HighRankDashboard}.tsx`, `app/(auth)/reports/page.tsx`, `lib/hills/attention.ts`
- Create: `server/services/hr/overviewService.ts`
- Test: `services/analytics/__tests__/hrLogic.test.ts`, `components/dashboards/__tests__/HRDashboard.test.tsx`

**Interfaces:**
- Produces: `getOverview(user): Promise<{ onLeaveToday, waitingLeave, waitingPayChanges, absentToday, uncoveredToday, dueAlerts }>` with keys omitted when the role cannot act on them.
- Reports: headcount by department and basis; joiners and leavers by month; turnover = leavers ÷ average headcount (hidden when average < 10); leave by type; attendance rate = (present + late + official) ÷ (marked days); contracts ending in 90 days; appraisal progress.

- [ ] **Step 1: Write the failing tests** with fixed data and exact expected figures for each report, and the empty-school case.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement;** charts follow the existing `ChartCard`. Remove promotion panels that read dropped tables and point them at movements.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(hr): reports from real records`

### Task 3: Retention and privacy

**Files:**
- Create: `server/jobs/hr/retentionJob.ts`
- Modify: `types/settings.ts` (`hr_applicant_retention_months` default 12), `app/api/cron/daily-tasks/route.ts`
- Test: `server/__integration__/hr/retention.itest.ts`

- [ ] **Step 1: Write the failing tests:** an unsuccessful applicant 13 months after closing has name, contact, note replaced and files deleted, `anonymisedAt` set; hired applicants untouched; no staff, pay, leave or case row is ever deleted.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(privacy): applicant retention`

### Task 4: Release proof

**Files:**
- Create: `server/__integration__/hr/journeys.itest.ts`, `server/routes/__tests__/hrPermissionCoverage.test.ts`, `apps/web/docs/hr-staff-360/release-checklist.md`
- Modify: `docs/security/endpoint-inventory.md` (generated), `tools/hills/logic-diff` exceptions if the check flags HR paths

- [ ] **Step 1: Write the journey tests:** (a) vacancy → public application → hire → login → first leave → first payroll; (b) promotion with pay change; (c) absence → cover; (d) case → dismissal → exit → access refused → rehire.
- [ ] **Step 2: Write the coverage tests:** every `hr.*` permission is checked by at least one route; every `/hr` route has an access policy; every HR enum has a label; no `requireRole(` in `server/routes/hr/`.
- [ ] **Step 3: Run everything:** `pnpm --filter web typecheck && pnpm --filter web lint && pnpm --filter web test && pnpm --filter web test:integration && pnpm --filter web build`. Expected: all pass.
- [ ] **Step 4: Walk the screens** in `05-screens.md` at 390px and 1280px, each role, light and dark; run the AI-tells detector in `tools/hills/ai-tells`. Record results in the release checklist.
- [ ] **Step 5: Commit** `test(hr): release proof`

---

## Phase gate

- [ ] Run the full list under "Phase gate" in `../README.md`. Expected: every command passes. Only then ask for the branch to be merged.
