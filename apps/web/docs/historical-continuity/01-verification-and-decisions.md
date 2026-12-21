# Part 1: Verification of the audit, corrected findings, and what we drop

[CHANGE TYPE]: NEW FILE. Plan documentation only; no code is changed by this feature plan.
Verified against: `main @ 973ae20` (20 Dec 2026, finance hardening P1–P8 merged). Every "Code says" line below was read in
the repository on that commit; line numbers are approximate and are re-checked by the V-xx list in `DECISIONS.md` before each phase.

The pasted audit ("Historical continuity, data lineage and institutional memory", H-01..H-18) was written **before**
finance hardening finished. This part does not treat it as true. Each finding gets a verdict: **CONFIRMED**, **PARTLY TRUE**,
**STALE** (already fixed by finance hardening), or **BY DESIGN** (the code deliberately does it). Priorities are re-scored.

---

## 1. What is already strong (and must not be rebuilt)

| Area | Evidence | Consequence for this plan |
|---|---|---|
| Finance ledger | `FinancialTransaction` already carries `occurredAt` vs `recordedAt`, `reversalOfId`, `source/eventKey`, `partyType/partyId`, `idempotencyKey`. Hash-chained `FinancialAuditLog` is written inside the transaction under a school-wide advisory lock. Period close (`FinancialPeriod`, `AccountPeriodBalance`), integrity monitor (INV-xx → `PostingException`), `runFinancialTransaction`, `runJobOnce`/`JobRun` exist. Ledger statements are already as-at. | **Do not touch finance write paths.** Student timeline *projects* finance rows that already exist. Finance repair stays with P9. |
| Asset custody | `AssetAssignment` is episode-based (who held what, when). | Assets only need condition/status/location history (Part 2 §9), not a custody redesign. |
| Staff promotions | `StaffPromotion` is episode-based. | Reuse; add an adapter only. |
| Inventory, book condition | `InventoryTransaction`, `BookConditionLog` are append-only logs. | Reuse; optional timeline adapters later. |
| Class-per-year design | `Class` is one row **per academic year**; `Student.classId` points at the year-specific class. `TermResult.classId`, `AnnualResult.classId/nextClassId`, `Attendance.classId`, `PromotionRun.log`, and `student.edit` audit before/after all carry class identity. | A student's class path can be *derived* even today. This is what makes an honest backfill possible. |
| Audit infrastructure | `auditService.log(entry, tx?)` already accepts a transaction client. | Atomic audit for history-bearing writes needs no new infrastructure. |
| Guardian links | `GuardianLink.reverifyRequired/reverifyReason` flag and several `guardian.*` audit actions exist. | Guardian follow-up reuses the flag; no new "obligation" system for it. |

**Principle that follows:** *capture what would otherwise be lost; project what is already kept.*

---

## 2. Verdicts on H-01..H-18

Legend for priority: **P0** data is being lost now and the loss is user-visible; **P1** data is lost now but recoverable partially; **P2** quality/consistency; **P3** deferred.

| ID | Audit claim | Verdict | What the code actually shows | Priority | Plan |
|---|---|---|---|---|---|
| H-01 | Audit is entity-centric; no per-student story | **CONFIRMED** | `AuditLog` indexes are `[entityType, entityId]` and `[actorUid]`. Attendance/TermResult rows are keyed by their own ids, not the student's. No student 360/timeline UI exists (`AuditLogViewer.tsx` exists, unused on the student page). | P1 | Curated `StudentEvent` spine (Part 2 §4). **Not** a new column on `AuditLog` (D-25). |
| H-02 | `queryByEntity` has no paging | **CONFIRMED, narrow** | Only `queryByEntity` is un-paged (asc, default 50, max 200, one caller `routes/audit.ts`). `query()` pages. | P3 | Timeline uses keyset paging on its own table. Leave `queryByEntity` alone. |
| H-03 | Audit written after transaction / async loss | **PARTLY TRUE** | Business audits are written **after** the transaction (confirmed: e.g. `studentService.update`, `changeStatus`). `logAsync` has a Redis loss window, but has only 3 callers (generic `activityLog` middleware, `pendingActionService` rejection/cancel entries, `signatureService`). | P2 (was P0) | Move *history-bearing* audits inside the transaction using the existing `tx` parameter (C1-08). Move the pending-action entries to sync `log`. Do not rewrite audit. |
| H-04 | Student edit audit omits fields | **CONFIRMED** | `update()` before-state select omits `dateOfBirth, sex, nationality, district, village, address, phone, email, guardianName/Phone/Relation`. NRB is masked on both sides as `[recorded]`, which hides a *replacement*. | P1 | `StudentIdentityRevision` (Part 2 §6) stores only what changed; NRB stores "changed" flag, not the number (minimisation). |
| H-05 | Exit/readmission loses data | **PARTLY TRUE** | Leaving `ARCHIVED` clears `exitReason/exitDate/exitNote`. Reason/date are still recoverable from the `student.archive` audit `after`. `exitNote` is **never** audited, so it is lost on readmission. `status_changed` audit `before` holds only `{status}`. | P1 | Exit details live on the closing `StudentEnrollment` episode (kept), `exitNote` restricted. Student columns stay as the "current" cache. |
| H-06 | Summary tables only (`AnnualResult`, `StudentYearOutcome`) | **CONFIRMED, acceptable** | One row per student/year; they are summaries by design and are the *evidence* source for backfill. | — | Keep. Used as evidence rank 2 in backfill. |
| H-07 | Report cards are not historical | **CONFIRMED, worse than stated** | `getReportCardData` uses the **current** `student.class` (name, form, teacher), the current form to choose the MANEB branch, current form to compute next class, **current** grading scale, `issueDate = now`. `uploadReportCard` overwrites `TermResult.reportCardKey`; there is no `TermResult` row for MANEB terms. The student "mine" route regenerates on every request; old PDFs are orphaned in R2. | **P0** | `TermResultRevision` + `StudentDocument` registry (C1, C2). |
| H-08 | Term results are overwritten | **CONFIRMED** | `computeTermResults` loops current ACTIVE students and upserts (unique per student/year/term). `unlockMarks` can rewind an exam from `RESULTS_RELEASED` to `MARKS_PENDING`. `correctMarksInReview` audits counts only. `TermResult.releasedAt` exists but is **never written**; release time is derived from audit. | **P0** | Seal-at-release revision; write `releasedAt` (C1-04). |
| H-09 | Transcript not historical | **CONFIRMED** | `getTranscriptData` reads only `TermResult` (class resolved by `TermResult.classId`, which is correct), but omits MANEB/`ManebRecord` results and annual outcomes, uses current grading scales and recomputed attendance. `uploadTranscript` overwrites `Student.transcriptKey`. | P1 | C1-05 + C2. |
| H-10 | No document registry | **CONFIRMED** | See H-07/H-09. | P1 | `StudentDocument` (Part 2 §8). |
| H-11 | Attendance overwritten | **CONFIRMED, plus original marker lost** | `markAttendance` upserts status **and** `markedBy`; audit has aggregate class counts only; `Attendance` has no `updatedAt`. | P1 | `AttendanceCorrection` (Part 2 §5). |
| H-12 | Assignment resubmission loses prior work | **CONFIRMED but low value** | `submitAssignment` upsert nulls marks/feedback and deletes the previous file. Marks are *session marks, never fed into exam results* (finance-era P3 rule). | P3 | **Deferred** (D-16). Revisit if a school asks for submission history. |
| H-13 | Fee statement not as-at | **STALE / PARTLY** | Ledger statements are already as-at and periods can close. The *student-level* statement is "now", but its builder is pure and `FinancialTransaction.occurredAt/recordedAt` exist, so as-at is a small extension. The "Other adjustments" row is a reconciliation guard by design. | P2 | As-at student statement in C5; no finance schema change. |
| H-14 | Support needs hard-deleted | **CONFIRMED, with nuance** | `deleteSupportNeed` hard-deletes; no `endedAt`. Welfare audit deliberately stores **field names only** for privacy. Rows also cascade-delete with the student. | P1 | `endedAt/endedReason/endedByUid` instead of delete. Do **not** log more welfare content (that would undo a privacy decision). |
| H-15 | No risk-score history | **BY DESIGN** | R5 deliberately removed persisted `Student.riskLevel`; risk is computed on the fly (`riskService`) and the job only logs and updates an Algolia facet. Welfare is never a risk input. | — | **Dropped** (D-15). Human-reviewed `FollowUp` records replace it. |
| H-16 | No unified timeline UI | **CONFIRMED** | No Student360/timeline UI. | P1 | "Journey" tab (Part 4). |
| H-17 | No enrollment history | **CONFIRMED** | Class changes are only visible in audit `student.edit` before/after; `Student.classId` is written from ~10 sites (studentService + promotionService ≈l.590/597/607). `PromotionRun.log` holds per-student class ids but `commitPromotion` writes no per-student domain audit; `ROLLED_BACK` enum has no implementation. | **P0** | `StudentEnrollment` episodes behind one service choke point (C3). |
| H-18 | No obligations / follow-ups | **PARTLY** | `PendingAction` is maker-checker (approvals), not obligations. `GuardianLink.reverifyRequired` already covers the "guardian contact changed" example. | P2 | Small `FollowUp` table with ≤5 triggers (C5). |

---

## 3. Extra findings the audit did not contain (X-xx)

| ID | Finding | Evidence | Priority | Plan |
|---|---|---|---|---|
| X-01 | **Grading scale changes are unaudited and unversioned** | `gradeService.updateGradeScale` (≈l.276) and `resetToDefaults` (≈l.289) mutate rows in place; only logger + generic middleware trace. `GradingScale` is one row per examType+grade. Every historical report card re-grades with the new scale. | **P0** | `AcademicPolicyRevision` (C1-03). |
| X-02 | **Term calendar is not historical** | `getAttendanceSummaryForTerm` (≈l.189) uses hard-coded `ACADEMIC_TERMS` constants (`packages/shared/constants/malawi/academic.ts`); settings hold only a mutable "current" term. | P1 | `AcademicTerm` table (C1-01). |
| X-03 | **User role/claims/disable changes are not audited** | `userManagementService` only calls `logger.info`. `auditService` registers `user.created`, `user.role_changed`, `user.suspended` severities but **no code path writes them**. | P1 | C1-08 (small, additive). |
| X-04 | **Promotion commit has no per-student domain audit** | `commitPromotion` (≈l.518) uses an array `$transaction`; only the generic middleware logs. | P1 | One `StudentEvent` + `AuditLog` row per student inside the same array transaction (C3). |
| X-05 | **Mark corrections are counted, not recorded** | `correctMarksInReview` (≈l.1289) audits counts only. | P2 | Rolled into the release/unlock flow: after release every change becomes a revision (C1-04). |
| X-06 | Class teacher changes live only in audit | `Class` teacher fields updated in place. | P2 | Captured in the sealed revision (teacher name as of release). |
| X-07 | Staff HR fields overwritten in place | `StaffProfile` role/jobTitle/department/status/contractExpiry updated in place. | P2 | Generic spine adapter (C6). |
| X-08 | Asset condition/status/location overwritten | Custody episodes are fine; the other fields are not. | P2 | Generic spine adapter (C6). |
| X-09 | Pending-action rejections written through Redis | `pendingActionService` uses `logAsync`. | P2 | Sync `log` (C1-08). |

---

## 4. What we drop from the audit, and why

Dropping is a decision, not an omission. Each has a D-xx entry in `DECISIONS.md` with "what would change my mind".

| Dropped / reshaped | Why |
|---|---|
| `EventOutbox` | Single Postgres: inserting the event in the same transaction as the business write is already atomic. An outbox would only matter for external delivery (Algolia/notifications), which is a separate, existing carry-over, not a history problem. (D-04) |
| `StudentEventLink` table | Replaced by three nullable columns on the event: `correlationId`, `causationId`, `supersedesEventId`. (D-05) |
| `StudentLifecycleEvent`, `StudentPeriodSnapshot` | Covered by enrollment episodes + `StudentEvent`; period snapshots are covered by sealed `TermResultRevision`, `AttendanceCorrection` as-at, and the as-at statement. (D-06) |
| Extending the global hash chain to student data | The finance chain is serialised by a school-wide advisory lock and conflicts with redaction/erasure obligations for personal data. Student history gets tamper-*evidence* through append-only rows + integrity rules, not a global chain. (D-10) |
| Persisted risk-score history | See H-15. (D-15) |
| "Level 1–7 institutional memory" taxonomy as a build target | Useful vocabulary, not a deliverable. We keep only the pieces that map to a concrete table or rule above. |
| Per-attribute bitemporal modelling | Overkill. Fowler: keep both time dimensions only where facts have duration; otherwise record-time plus audit is enough. (D-09) |
| Assignment resubmission revisions | See H-12. (D-16) |

---

## 5. Net effect on scope

The audit proposed a larger set (including an outbox, an event-link table, a lifecycle table and period snapshots). This plan creates **9 small tables**, each justified by a verified loss:
`AcademicTerm`, `AcademicPolicyRevision`, `AttendanceCorrection`, `StudentIdentityRevision`, `TermResultRevision`,
`StudentEnrollment`, `StudentEvent`, `StudentDocument`, `FollowUp` (+ the findings table reused from the integrity pattern:
`DataQualityFinding`). Plus 3 additive column groups (`Attendance.updatedAt`, `StudentSupportNeed.ended*`, `TermResult.releasedAt` now written / `currentRevisionId`).
Everything is additive, so no destructive migration and no change to finance tables.
