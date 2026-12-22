# Part 1: Verification of the audit, corrected findings, and what we drop

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026). Evidence columns are unchanged from Revisions 1-2; the **Owner / plan** column now says which lane (Student 360 "SIS" or Historical Continuity "HC") closes each finding, because main gained the Student 360 plan (`docs/student-360`) that covers part of this audit. Plan documentation only; no code is changed.
**Greenfield (21 Dec 2026):** the database holds only demo data and is being reset to empty, so priorities mean "must be in place before the first real record", and every backfill/reconstruction idea was removed.

Verified against: `main` after finance hardening P1-P8 (the code read for this part is unchanged by the two docs-only merges that followed). Each "Code says" line was read in the repository; Part 7 and `DECISIONS.md` list the `HV-xx` checks that re-read the code before each task, because Student 360 is now editing neighbouring files.

The pasted audit ("Historical continuity, data lineage and institutional memory", H-01..H-18) predates finance hardening. It is **not taken as true**. Each claim gets a verdict: **CONFIRMED**, **PARTLY TRUE**, **STALE**, or **BY DESIGN**.

---

## 1. What is already strong (and must not be rebuilt)

| Area | Evidence | Consequence |
|---|---|---|
| Finance ledger | `FinancialTransaction` carries `occurredAt` vs `recordedAt`, `reversalOfId`, `partyType/partyId`; hash-chained `FinancialAuditLog` written in-transaction; period close; integrity monitor; ledger statements already as-at | **Finance write paths are not touched.** Student 360's Accounts chapter reads the ledger directly; HC only extends the student statement with `asAt` |
| Asset custody, staff promotions | `AssetAssignment` and `StaffPromotion` are episode-based | Reused as they are; HC adds only condition/status/location and HR-field history |
| Inventory, book condition | append-only logs | Reused |
| Class-per-year design | `Class` is one row per academic year; `Student.classId` points at the year-specific class; `TermResult.classId`, `AnnualResult`, `Attendance.classId`, `PromotionRun.log` carry class identity | Student 360's placement ledger builds the class path; HC freezes class/form into sealed results |
| Audit infrastructure | `auditService.log(entry, tx?)` accepts a transaction client; `AuditLog` indexed on `[entityType, entityId]` and `[actorUid]` | Atomic capture needs no new infrastructure; staff/user/asset history reads it by entity |
| Guardian links | `GuardianLink.reverifyRequired/reverifyReason` | No new obligation system |

**Principle:** *capture what would otherwise be lost; derive or read what is already kept.*

---

## 2. Verdicts on H-01..H-18

Priority (greenfield): **P0** lost for good the moment real data is entered and visible to a parent or auditor; **P1** lost, lower visibility; **P2** consistency; **P3** deferred.

| ID | Audit claim | Verdict | What the code actually shows | Priority | Owner / plan |
|---|---|---|---|---|---|
| H-01 | Audit is entity-centric; no per-student story | **CONFIRMED** | `AuditLog` indexes are `[entityType, entityId]` and `[actorUid]`; attendance/TermResult rows are keyed by their own ids; no student timeline UI (`AuditLogViewer.tsx` exists, unused) | P1 | **SIS** (derived timeline, SIS D-10, SIS-6.1). **HC** adds five timeline sources (INT-1) |
| H-02 | `queryByEntity` has no paging | **CONFIRMED, narrow** | Only `queryByEntity` is un-paged (asc, default 50, max 200, one caller `routes/audit.ts`); `query()` pages | P3 | **HC** adds a paged sibling for the History tabs (HC-3.1); `queryByEntity` untouched |
| H-03 | Audit written after transaction / async loss | **PARTLY TRUE** | Business audits are written after the transaction (e.g. student update, status change, `unlockMarks`); `logAsync` has a Redis loss window but only 3 non-critical callers | P2 | **SIS** makes lifecycle audits transactional (SIS-2.4); **HC** does it for identity (HC-1.4), unlock (HC-2.1), user/staff/asset (HC-3), pending actions (HC-1.6) |
| H-04 | Student edit audit omits fields | **CONFIRMED** | `update()` before-state select omits `dateOfBirth, sex, nationality, district, village, address, phone, email, guardianName/Phone/Relation`; NRB masked on both sides so a replacement is invisible | P1 | **HC-1.4** `StudentIdentityRevision` |
| H-05 | Exit/readmission loses data | **PARTLY TRUE** | Leaving `ARCHIVED` clears `exitReason/exitDate/exitNote`; reason/date recoverable from `student.archive` audit; `exitNote` never audited | P1 | **SIS** (exit reason/note/snapshot on the closing ledger row, SIS-2/4) |
| H-06 | Summary tables only | **CONFIRMED, acceptable** | One row per student/year by design | — | Keep |
| H-07 | Report cards are not historical | **CONFIRMED, worse than stated** | `getReportCardData` uses the **current** class, form, teacher, grading scale, current form for the MANEB branch and next class, `issueDate = now`; `uploadReportCard` overwrites `reportCardKey`; the student "mine" route regenerates every request; old PDFs are orphaned | **P0** | **HC-2** (sealed versions, builders from revisions, registry) |
| H-08 | Term results are overwritten | **CONFIRMED** | `computeTermResults` upserts per student/year/term; `unlockMarks` rewinds `RESULTS_RELEASED` to `MARKS_PENDING`; `correctMarksInReview` audits counts only; `TermResult.releasedAt` **exists but is never written** | **P0** | **HC-2.1** |
| H-09 | Transcript not historical | **CONFIRMED** | `getTranscriptData` reads `TermResult` only (class via `TermResult.classId`, correct) but omits MANEB records and annual outcomes, uses current scale, recomputes attendance; `uploadTranscript` overwrites `transcriptKey` | P1 | **HC-2.4** |
| H-10 | No document registry | **CONFIRMED** | See H-07/H-09 | P1 | **HC-2.3** |
| H-11 | Attendance overwritten | **CONFIRMED, plus original marker lost** | `markAttendance` upserts status **and** `markedBy`; audit has class counts only; no `Attendance.updatedAt` | P1 | **HC-1.2** (Student 360 only validates membership and counts distinct dates) |
| H-12 | Assignment resubmission loses prior work | **CONFIRMED, low value** | Upsert nulls marks/feedback and deletes the file; marks are session marks that never feed exam results | P3 | **Deferred** (HD-12) |
| H-13 | Fee statement not as-at | **STALE / PARTLY** | Ledger statements already as-at; the student-level statement is "now" but its builder is pure | P2 | **HC-4.1** |
| H-14 | Support needs hard-deleted | **CONFIRMED, with nuance** | `deleteSupportNeed` hard-deletes; welfare audit stores field names only by design; rows cascade-delete with the student | P1 | **HC-1.5** (soft end) |
| H-15 | No risk-score history | **BY DESIGN** | R5 removed persisted risk; welfare is never a risk input | — | **Dropped** (HD-11); Student 360 cases are the human-reviewed record |
| H-16 | No unified timeline UI | **CONFIRMED** | No Student360/timeline UI | P1 | **SIS-6** Story tab; HC sources at INT-1 |
| H-17 | No enrollment history | **CONFIRMED** | Class changes visible only in audit `student.edit` before/after; `Student.classId` written from many sites; `commitPromotion` writes no per-student domain audit | **P0** | **SIS-2** (ledger, lifecycle, single write path) |
| H-18 | No obligations / follow-ups | **PARTLY** | `PendingAction` is maker-checker, not obligations; guardian re-verify already exists | P2 | **SIS-5** cases; "documents out of date" is a Data check (IC-16) |

---

## 3. Extra findings the audit did not contain (HX-xx)

(Renamed from X-xx to avoid clashing with Student 360's own X-xx list.)

| ID | Finding | Evidence | Priority | Owner / plan |
|---|---|---|---|---|
| HX-01 | **Grading-scale changes are unaudited and unversioned** | `gradeService.updateGradeScale` and `resetToDefaults` mutate rows in place; every historical report card re-grades | **P0** | **HC-1.3** |
| HX-02 | **Term calendar is not historical** | `getAttendanceSummaryForTerm` uses hard-coded `ACADEMIC_TERMS` constants; settings hold only a mutable "current" term | P1 | **HC-1.1** |
| HX-03 | **User role/claims/disable changes are not audited** | `userManagementService` only calls `logger.info` (`user.created`, `user.role_updated`, `user.disabled/enabled`); `user.role_changed` and `user.suspended` severities exist but no code writes them | P1 | **HC-3.2** |
| HX-04 | Promotion commit has no per-student domain audit | `commitPromotion` uses an array `$transaction`; only the generic middleware logs | P1 | **SIS-2.7** (a ledger row per student *is* the durable per-student record) |
| HX-05 | Mark corrections are counted, not recorded | `correctMarksInReview` audits counts only | P2 | Covered by sealed versions: after release every change is a revision (HC-2.1) |
| HX-06 | Class teacher changes live only in audit | `Class` teacher fields updated in place | P2 | Captured in the sealed revision (teacher name as of release) |
| HX-07 | Staff HR fields overwritten in place; audit is field names only | `hrService` writes `hr.staff_compliance_edited` / `hr.staff_identity_edited` with `fieldsChanged` | P1 | **HC-3.3** |
| HX-08 | Asset condition/status/location overwritten; audit keeps only the new value | `assetService.markCondition` audits `after` only | P1 | **HC-3.4** |
| HX-09 | Pending-action rejections written through Redis | `pendingActionService` uses `logAsync` | P2 | **HC-1.6** |
| HX-10 | `unlockMarks` takes no reason and audits outside a transaction | `examService.unlockMarks(examId, actor)` | P1 | **HC-2.1** (reason required after release; atomic) |

---

## 4. What we drop or hand over, and why

| Dropped / handed over | Why |
|---|---|
| `EventOutbox`, `StudentEventLink`, lifecycle and period-snapshot tables | Single Postgres; same-transaction capture is already atomic; three columns or a derived read cover the real cases (HD-03) |
| **`history_events` spine, `emitStudentEvent`, finance projector** (Revisions 1-2) | Student 360 composes the timeline at read time from durable rows (SIS D-10); a second event store would drift from the truth. Finance reaches the Story tab through SIS's Accounts chapter |
| **`StudentEnrollment` and `enrollmentService`** (Revisions 1-2) | Student 360 SIS-2 builds the same ledger, with a richer lifecycle matrix |
| **`FollowUp`, `DataQualityFinding`, Settings → Data history, redaction tool, retention report** (Revisions 1-2) | Student 360 has cases (SIS-5), a Data checks page (SIS-0.1) and a retention review with approved periods (SIS-7) |
| Extending the global hash chain to student data | The finance chain is serialised by a school-wide advisory lock and conflicts with redaction/erasure obligations (HD-06) |
| Persisted risk-score history | By design (H-15) |
| "Level 1-7 institutional memory" taxonomy as a build target | Vocabulary, not a deliverable |
| Per-attribute bitemporal modelling | Overkill; keep ranges only where facts have duration (HD-05) |
| Assignment resubmission revisions | Low value (H-12) |
| Backfill, legacy sealing, confidence/source columns, rollout flags | The database is empty (greenfield, HD-19) |

---

## 5. Net effect on scope

Revision 2 created ten tables. Revision 3 creates **six**: `AcademicTerm`, `AcademicPolicyRevision`, `AttendanceCorrection`, `StudentIdentityRevision`, `TermResultRevision`, `StudentDocument`, plus three column groups (`Attendance.updatedAt`; `StudentSupportNeed.endedAt/endedReason/endedByUid`; `TermResult.releasedAt` now written and `currentRevisionId`). Staff, user and asset history need **no table**. Everything is additive, independent of Student 360's tables, and untouched in finance.
