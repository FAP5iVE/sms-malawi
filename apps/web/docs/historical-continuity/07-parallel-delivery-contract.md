# Part 7: Parallel delivery contract with Student 360

[CHANGE TYPE]: NEW FILE (Revision 3, 22 Dec 2026). **Plan documentation only.** This is the document that lets the Student 360 plan (`docs/student-360`, phases SIS-0..7, **already in progress**) and this plan (Historical Continuity, "HC") be built **at the same time, in two separate sessions, without competing**, and then be joined by a few small, named tasks. Where this part conflicts with Parts 2-6 of this folder, **this part wins**. It never edits or overrides the Student 360 documents; those stay the owner's live plan.

---

## 1. What changed and why

Main gained the Student 360 plan while the first two revisions of this plan were being written. Both plans had designed the same things (an enrollment ledger, a student timeline, cases/follow-ups, an integrity page, retention rules). The owner asked for the two to be reconciled so they **do not overlap, do not build on top of each other, and can be implemented concurrently, "talking to each other at the end"**. Revision 3 does that in three moves:

1. **Subtract the overlap.** Student 360 owns everything about *where the student is and what the student's record shows*: the enrollment ledger, lifecycle, derived timeline, tabs, cases, Data checks page, retention review. HC deletes its own versions of these (§2).
2. **Keep the complement at full quality.** HC keeps every capture that Student 360 does not cover: facts that today are overwritten, regenerated or never recorded (§3). None of that was weakened.
3. **Join through narrow contracts.** The two lanes touch no common tables and almost no common files; the few shared functions are split by region (§5); everything else is joined by five small contracts (§6) wired in integration tasks at the end (§7).

## 2. Ownership: who builds what

| Concern | Owner | HC's role |
|---|---|---|
| Enrollment / class ledger, `classForPeriod`, lifecycle (status matrix, exit snapshot, readmit), exit clearance, access after exit | **Student 360** (SIS-2, 4) | none. HC's `StudentEnrollment` (Rev 1-2) is **deleted**; the `amend` operation is replaced by Student 360's CORRECTION pair (SIS D-01) |
| Derived student timeline ("Story" tab) | **Student 360** (SIS-6.1, 6.5; SIS D-10 "derived read model, no event table") | HC's `history_events` table, `emitStudentEvent`, finance projector and Journey tab are **deleted**. HC supplies **additional timeline sources** (§6 C1) |
| Student 360 tabs, per-section endpoints, masking | **Student 360** (SIS-6) | HC components are mounted inside (§7 INT-4) |
| Cases / follow-ups | **Student 360** (SIS-5) | HC's `FollowUp` is **deleted**. "Documents out of date" becomes a Data check (IC-16), not a task |
| Data checks page and integrity report | **Student 360** (SIS-0.1, 2.3, 4.4) | HC's `DataQualityFinding`, HINV rules and Settings → Data history are **deleted**; HC adds checks IC-15..IC-18 (§6 C2) |
| Retention review and runbook | **Student 360** (SIS-7; SIS D-22 periods, approved by the owner) | HC's redaction tool and retention report are **deleted**; HC tables are covered by the same rules (§6 C3) |
| Publication of results to students/parents (`isTermPublished`) | **Student 360** (SIS-1.9, D-13) | HC **does not change visibility**. It records what was published (sealed versions) |
| Sealed result versions, document registry, attendance corrections, identity revisions, grading-policy revisions, term dates, support-need end dates | **HC** | HC-1, HC-2 |
| Staff, user and asset change history | **HC** | HC-3 |
| As-at student statement | **HC** | HC-4 |

Nothing HC keeps is on the Student 360 task list (checked against SIS Part 2 and Part 6; the audit-coverage matrix lists none of these).

## 3. What HC still builds (the complement)

Six new tables and three column groups; every one is justified by a loss verified in the code (Part 1):

| Capture | New storage | Why Student 360 does not cover it |
|---|---|---|
| Report cards/transcripts that stay true | `TermResultRevision` (sealed at release), `StudentDocument` | SIS-1.9 decides *who may see* a term; it keeps no frozen copy, and report cards still read the live class, scale and teacher |
| Attendance fixes | `AttendanceCorrection`, `Attendance.updatedAt` | SIS-1.5/1.6/2.9 validate membership and count distinct dates; the overwritten status and original marker stay lost |
| Identity edits | `StudentIdentityRevision` | SIS D-04 funnels *class and status* writers; ordinary identity fields stay unaudited |
| Grading-scale changes | `AcademicPolicyRevision` | Not in the Student 360 scope |
| Term calendar | `AcademicTerm` | Not in the Student 360 scope |
| Support-need end | `endedAt/endedReason/endedByUid` on `StudentSupportNeed` | SIS reads support needs (Care chapter); it does not change how they are removed |
| Staff / user / asset change history | **no new table**: complete, atomic audit entries read back by entity (HC-3) | Not in the Student 360 scope |
| As-at fee statement | no storage (`asAt` parameter) | Not in the Student 360 scope |

## 4. The seven rules that keep the lanes apart

1. **Disjoint tables.** Student 360 migrations are named `<ts>_sis_*`; HC migrations `<ts>_hc_*`. Neither lane adds a foreign key to the other's tables or alters the other's tables. HC tables reference only existing tables (`students`, `classes`, `term_results`, `attendance_records`). Shared existing tables are split **by column owner** (§5.1).
2. **Disjoint files.** Every new HC file lives under a namespace Student 360 never uses: `src/server/services/history/**`, `src/server/routes/history*.ts`, `src/components/history/**`, `packages/shared/schemas/history.ts`, `src/server/__tests__/history/**`, `__integration__/history*.itest.ts`. HC never edits a file whose owner is Student 360 except in the **regions** of §5.2.
3. **No cross-imports until an integration task.** During parallel work HC code does not import any SIS module and SIS code does not import any HC module. Where HC needs something Student 360 will provide (for example "which class was the student in on this date"), HC codes against its **own port** with a safe default (§6 C4). The only exception is a marked seam line (§5.2), which necessarily imports one HC module into a shared function. A unit test (`history/noCrossImports.test.ts`) greps both directions and fails on any other import: an HC file importing an SIS module, or a Student 360 file importing `services/history/**` or `components/history/**` outside a line carrying an `HC-SEAM` marker.
4. **Each lane works alone.** If Student 360 never merged, every HC feature would still work (§8 fallbacks); if HC never merged, Student 360 would be unaffected.
5. **Append-only shared registries, separate blocks.** `ACTION_SEVERITY`, permission maps, route mounts and `schema.prisma` get each lane's additions in its own delimited block (`// ===== HC: historical continuity =====` / `// ===== SIS: student 360 =====`), appended at the end. Two blocks never produce overlapping hunks.
6. **Region ownership beats file ownership.** The few shared functions are divided into regions with one owner each (§5.2). The region owner's text wins any merge conflict; the other lane re-applies its own lines.
7. **Seams are tested.** Every HC line inside a Student 360 region is marked `// HC-SEAM:<id>`, and `history/seams.test.ts` fails if a marker disappears. Whichever lane merges second runs the test; a red result means "re-add the seam", never "delete the test".

## 5. Where the lanes touch

### 5.1 Shared existing tables: column ownership

| Table | Student 360 changes | HC changes | Conflict? |
|---|---|---|---|
| `students` | none to columns (writes by `enrollmentService`/`lifecycleService`; exit fields move onto ledger rows) | none | no |
| `attendance_records` | none (no DB constraint, SIS D-15) | adds `updatedAt` | no |
| `student_support_needs` | none | adds `endedAt`, `endedReason`, `endedByUid` | no (SIS-6.4 *reads*; contract §6 C5) |
| `term_results` | none (publication is derived from exam status, SIS D-13) | writes `releasedAt` (exists, never written today); adds `currentRevisionId` | no |
| `audit_logs` | none to columns | none to columns (new action names only) | no |

### 5.2 Shared functions: regions

| Function / file | Student 360 region (SIS owns) | HC region (HC owns) | Seam id |
|---|---|---|---|
| `attendanceService.markAttendance` | validation preamble before the loop (SIS-1.5 roster/ACTIVE 409, SIS-2.9 membership by placement date) | the upsert loop: read existing row, correction insert, `updatedAt`, reason rule | `HC-SEAM:att-upsert` |
| `attendanceService.getAttendanceSummaryForTerm` | counting (SIS-1.6 distinct dates) | resolving the term date range from `AcademicTerm` with constant fallback | `HC-SEAM:att-range` |
| `studentService.update` | the status/classId parts (SIS-2.5 stops writing them) and the lifecycle audit | **one** small transaction around the identity-field update: widened before-select, `identityHistory.captureInTx`, audit entry inside the same transaction | `HC-SEAM:identity` |
| `reportCardService.getReportCardData`, `transcriptService.getTranscriptData` | the publication guard at entry (SIS-1.9 `isTermPublished`) | one early dispatch line to the revision-based builders (new files) | `HC-SEAM:reportcard`, `HC-SEAM:transcript` |
| student/parent "mine" report-card routes | the publication guard | serve the stored CURRENT document instead of regenerating | `HC-SEAM:doc-serve` |
| `StudentResultsView.tsx` | the "Not published yet" state (SIS-1.9) | one mount line for `ResultVersionHistory` (new component) | `HC-SEAM:ui-versions` |
| `AttendanceSheet` / attendance page | the 409 "roster changed, reload" message | the 422 `REASON_REQUIRED` branch that opens `AttendanceCorrectionDialog` (new component) and the "Edited" marker | `HC-SEAM:ui-att` |
| `WelfareCard.tsx` | none (SIS-5 adds a separate Cases card; SIS-6.4 mounts WelfareCard in the Care tab) | "End this need" replaces delete; "Past needs" list | n/a (HC-owned) |
| `studentService` welfare readers (`getWelfare`, `updateSupportNeed`, `getWelfareSummary`) | none | filter with `activeSupportNeedWhere` (C5); the marked line is its import | `HC-SEAM:support-need` |
| `StudentIdentity.tsx` | none | one mount line for `IdentityEditHistory` (new component) | `HC-SEAM:ui-identity` |
| `studentTimelineService` (INT-1) | the chapter map, sources, merge and paging (SIS-6.1) | one import line that brings `historyTimelineSources` into the source list | `HC-SEAM:timeline` |
| `AcademicPolicySettings.tsx`, `ExamGradingSettings.tsx`, `ResultsReleaseWorkflow.tsx`, `ReportCardGenerator.tsx`, `userManagement`, `hr/[id]`, `assets` pages | none | all HC | n/a (HC-owned) |
| `examService.releaseTermEndResults`, `unlockMarks`, `computeTermResults` | none (SIS-1.9 edits the *readers*, not these) | all HC | n/a (HC-owned) |
| `reportCardService.saveComment` | none | after the audit entry, one call that writes a new sealed version when the result is already sealed (HC-2.1) | `HC-SEAM:comment-seal` |
| `gradeService`, `userManagementService`, `hrService` HR-field paths, `assetService`, `pendingActionService` rejection/cancel audit | none | all HC | n/a (HC-owned) |
| `students/[id]/page.tsx` | tabs restructure (SIS-6.5) | **none**. HC never edits this file | n/a |
| Data checks page and integrity service | all (SIS-0.1) | **none** during parallel work; checks arrive in INT-3 | n/a |

**Resolution rule when a merge conflicts in a shared region:** the region owner's text wins; the other lane re-applies its marked lines; both lanes' suites plus the seam test must pass before the second merge.

### 5.3 Shared registries

| Registry | Rule |
|---|---|
| `schema.prisma` | HC models and column additions are grouped in one delimited block at the end of the file (new columns on existing models are single-line hunks inside those models); Student 360 uses its own block |
| `auditService` `ACTION_SEVERITY` | HC actions appended under `// ===== HC =====` |
| Router index | one mount line for `routes/history.ts` appended at the end of the mount list |
| `ROLE_PERMISSIONS` | **HC adds no permission keys.** Student 360 adds `student.manageCases`; no overlap |
| Hills gates | both lanes are ordinary non-Hills work (HD-18, SIS plan agrees): no allowlist entries |

## 6. The five contracts (how the lanes talk)

### C1: timeline sources (HC → Student 360 timeline)

Student 360's `studentTimelineService` (SIS-6.1) composes read-time events from durable rows using the shape

```ts
// from SIS Part 4 §9 (owner of the type: Student 360)
type TimelineEvent = { id: string /* "<source>:<rowId>:<type>" */; at: Date; chapter: string;
  type: string; title: string; summary?: string; actor?: { role: string }; href?: string }
```

HC ships **pure source functions** in `services/history/timelineSources.ts` with the signature `(ctx: { db; studentId; viewer; before?: Date; limit: number }) => Promise<TimelineEvent[]>` (newest `limit + 1` older than `before`, the same convention as SIS §9). They are unit-tested against that shape and **not** registered anywhere during parallel work. INT-1 appends them to SIS's source list.

| HC source | Chapter | Permission (same as the chapter) | Events |
|---|---|---|---|
| `attendanceCorrections` | 4 Attendance | `student.viewAttendance` | "Attendance corrected: Absent → Present on 14 Oct" + reason label, actor role |
| `resultRevisions` | 3 Academics | `report.viewAnyStudentPerformance` (SIS V-11) | "Term 1 results published (version 1)", "revised (version 2)" + reasons. Shown even while the term is currently unpublished because it records a fact; the *current* results section stays gated by `isTermPublished` |
| `documents` | 3 Academics | same | "Report card issued (Term 1, 2026)", "superseded by a newer issue" |
| `supportNeedEnded` | 7 Care | `student.viewWelfare` | "Support need ended" with the type label only; never accommodation text, never device |
| `identityRevisions` | **9 Records (new chapter)** | `student.edit` | "Record updated: phone, village" (field names only; values on request inside the same permission) |

Chapter 9 "Records" is the only addition to Student 360's chapter list; INT-1 adds it (one entry in SIS's chapter map).

### C2: integrity checks (HC → Data checks page)

HC ships checks in `services/history/integrityChecks.ts`, numbered **IC-15 to IC-18** (Student 360 uses IC-01..IC-14):

```ts
type IntegrityCheck = { code: string; title: string; severity: 'high' | 'medium'; run(db): Promise<{ count: number; sampleIds: string[] }> }
```

| ID | Check | Severity |
|---|---|---|
| IC-15 | A `TermResult` with `releasedAt` whose `currentRevisionId` is null, or whose revision numbers have a gap | high |
| IC-16 | `reportCardKey`/`transcriptKey` pointing at a non-CURRENT (or missing) `StudentDocument`; CURRENT documents built from a revision that has been superseded ("outdated issued documents") | medium |
| IC-17 | An `AttendanceCorrection` whose `Attendance` row is missing or whose latest `newStatus` differs from the row's status | medium |
| IC-18 | Attendance exists for a year with no `AcademicTerm` rows ("term dates not entered") | medium |

The **exact registration signature** belongs to SIS-0.1; INT-3 adapts HC's checks to it (an adapter, not a rewrite). Until then each check is exercised by its own unit/integration test.

### C3: retention (HC → Student 360 retention review)

Student 360 fixed the periods (SIS D-22, owner-approved). HC adds **no periods**; it declares which rule each of its tables follows, and ships a pure function `retentionContribution(db)` returning `{ table, rule, eligibleCount, totalCount }` rows for INT-6 to feed into SIS-7.1.

| HC table | SIS D-22 rule it follows |
|---|---|
| `TermResultRevision`, `StudentDocument`, `AcademicPolicyRevision`, `AcademicTerm` | permanent academic record / school configuration: kept |
| `AttendanceCorrection` | with attendance (academic record): kept; its optional free-text reason is covered by the redact step below |
| `StudentIdentityRevision` | **with guardian contact cards**: enrolled + 2 years after exit, then `before`/`after` are nulled; `changedFields` and time stay |
| `StudentSupportNeed.ended*` | with support needs: enrolled + 2 years after exit, then free text redacted |

When SIS-7.3's anonymise/redact runbook is written, INT-6 adds these rows to it. **No deletion, no automatic job, in either plan.**

### C4: placement reads (Student 360 → HC), through an HC-owned port

HC code that needs "which class was this student in at a date/term" calls an interface it owns:

```ts
// services/history/ports.ts (HC-owned)
interface PlacementReader {
  classForPeriod(studentId: string, academicYear: string, term: number): Promise<{ classId: string; form: number } | null>
}
```

**Default implementation (used during parallel work and as the permanent fallback):** `TermResult.classId` for that term, else `AnnualResult.classId`, else `Student.classId` only when the year is the current one, else `null`. INT-5 swaps the default for SIS's `enrollmentService.classForPeriod` (SIS D-14), whose own fallback chain is the same, so behaviour improves without changing HC code.

### C5: support-need readers (HC → every reader)

Ending a support need replaces deleting it, so **every reader of `StudentSupportNeed` must filter `endedAt: null`** unless it is deliberately showing past needs. HC ships the helper `activeSupportNeedWhere` (in `services/history/supportNeeds.ts`) and updates the readers that exist today (HV-04 lists them). Student 360's new readers (SIS-6.4 Care endpoint, risk and timeline code) did not exist when HC wrote this, so `history/supportNeedReaders.test.ts` greps all production code for `studentSupportNeed.find*/count/groupBy` calls that neither use the helper nor mention `endedAt`, and fails with the file and line. INT-7 fixes any hit.

## 7. Integration tasks (the "talk at the end")

Each integration task is small (S) and has an explicit **ready-when**. It is executed by **whichever lane finishes second** (the lane that merges later owns the wiring) and ends with the cross-lane test it names. None of them is a prerequisite for the other lane's own tasks.

| ID | Wires | Ready when | Edits (Student 360 files, minimal) | Acceptance |
|---|---|---|---|---|
| INT-1 | C1 timeline sources + chapter 9 | SIS-6.1 merged, and at least one HC source's table exists | append `...historyTimelineSources` to SIS's source list; add chapter `records` to its chapter map and permission map | A student with a sealed result, an issued document, a corrected attendance day, an identity edit and an ended support need shows all five in the Story tab; a viewer without the permission never receives that chapter (role matrix test); welfare content absent |
| INT-2 | `HC-SEAM:identity` verified after the lifecycle rewrite | SIS-2.5 merged | none if the seam survived; otherwise re-add the marked lines | Seam test green; editing a student's phone writes one revision and one audit row in one transaction; a status change writes none |
| INT-3 | C2 checks into the Data checks page | SIS-0.1 merged, tables for the check exist | add HC's checks to the integrity service's list (adapter) | IC-15..18 appear with counts and sample links; seeded violations are reported and clear when fixed |
| INT-4 | HC components mounted in Student 360 tabs | SIS-6.2 (Academics), 6.4 (Care), 6.3 (Accounts), Overview merged | mount `ResultVersionHistory` and `StudentDocumentsList` in the Academics tab, `IdentityEditHistory` in Overview, `PastSupportNeeds` in the Care tab, the as-at date picker in the Accounts statement block | Each component renders inside its tab with the tab's permission; hidden when the viewer lacks it |
| INT-5 | C4 port bound to `classForPeriod` | SIS-2.2 merged | none in SIS files; one line in `history/ports.ts` | Report card for a past term shows the class from the placement ledger when it differs from the term result's class (seeded) |
| INT-6 | C3 retention rows | SIS-7.1 merged | register `retentionContribution` in the retention report; add runbook rows | HC rows appear with correct eligible counts for seeded ages |
| INT-7 | C5 support-need filter | SIS-6.4 merged | fix hits found by the grep test | Grep test green; Care tab lists active needs and, separately, ended needs |
| INT-8 | Cross-lane acceptance | all of the above | none | The "one student story" walkthrough (§9) passes end to end |

If Student 360 is delayed, nothing in HC waits for it. If HC finishes first, the Student 360 lane keeps its own plan and the owner (or the second-finishing session) executes the INT tasks.

## 8. Fallbacks: each lane works alone

| Situation | What still works |
|---|---|
| HC merged, Student 360 not yet | Sealed results and documents (class/form from `TermResult.classId` via the default port), attendance corrections with popover, policy history, term dates, identity history on the student's Overview through the existing `StudentIdentity` component, support-need end/past needs, staff/user/asset History tabs, as-at statement (class line hidden when unknown) |
| Student 360 merged, HC not yet | Everything in its plan; the Story tab simply has no HC chapters; Data checks has IC-01..14 only |
| Both merged, INT tasks pending | Both work independently; HC's data is visible in its own surfaces (popover, drawers, History tabs) and appears in Story / Data checks / retention once INT-1/3/6 land |

## 9. Cross-lane tests

| Test | Lane | What it proves |
|---|---|---|
| `history/seams.test.ts` | HC (run by both) | every `HC-SEAM:` marker still exists in its file |
| `history/noCrossImports.test.ts` | HC (run by both) | no HC file imports an SIS module, and no Student 360 file imports an HC module except on a marked seam line, before INT |
| `history/supportNeedReaders.test.ts` | HC (run by both) | contract C5 |
| `history/timelineSources.contract.test.ts` | HC | each source returns events that satisfy the `TimelineEvent` shape (copied from SIS §9) and respects `before`/`limit` |
| `history/integrityChecks.test.ts` | HC | each check fires on a seeded violation and clears when fixed |
| **One student story** (INT-8, integration) | joint | Admit student → mark attendance → correct it (past day, reason) → edit phone → release results → reopen with reason → re-release → issue a report card twice → move class → promote → exit. Story tab shows each moment once, in order, under the right chapter; a role matrix sample (finance, library, academic, hr) sees only its chapters; the report card for the first release still renders identically after the class, scale and teacher change |

## 10. Handoff note for the Student 360 session (paste-ready)

> **From the Historical Continuity plan (`apps/web/docs/historical-continuity`, Part 7).** We are building in parallel; please:
> 1. **Do not create or alter** these tables/columns: `term_result_revisions`, `student_documents`, `attendance_corrections`, `student_identity_revisions`, `academic_policy_revisions`, `academic_terms`, `Attendance.updatedAt`, `StudentSupportNeed.ended*`, `TermResult.currentRevisionId`. Name your migrations `*_sis_*`; HC's are `*_hc_*`. Keep your models in your own delimited block at the end of `schema.prisma`.
> 2. **Keep every `// HC-SEAM:<id>` line** in `markAttendance`, `getAttendanceSummaryForTerm`, `studentService.update`, `getReportCardData`, `getTranscriptData` and the report-card "mine" routes. If your edit would remove one, re-add it; `history/seams.test.ts` will tell you.
> 3. **Do not import** (marked seam lines excepted) from `services/history/**` or `components/history/**`, and do not edit them.
> 4. In your new readers of `StudentSupportNeed` (Care endpoint, timeline, risk), filter `endedAt: null` (HC ends needs instead of deleting them); `history/supportNeedReaders.test.ts` checks this.
> 5. Leave a one-line extension point where convenient: your timeline source list (SIS-6.1), your chapter map, and your integrity check list (SIS-0.1) should each be a plain array/object that one line can extend. HC will append to them in INT-1/INT-3.
> 6. Your `classForPeriod` (SIS-2.2) may be used by HC through a port at INT-5; please keep its signature `(studentId, academicYear, term)`.
> Nothing else in your plan changes.

## 11. Traceability: what changed from Revision 2

| Revision 2 item | Revision 3 | Reason |
|---|---|---|
| `StudentEnrollment` + `enrollmentService` + `amend` | **deleted** (Student 360 SIS-2) | Same job, richer spec; its CORRECTION pair replaces `amend` |
| `history_events`, `emitStudentEvent`, finance projector, event catalogue | **deleted** (SIS D-10) | Derived read model has no drift; finance reaches the timeline directly through SIS's Accounts chapter |
| Journey tab, chapters = episodes, As-at header | **deleted**; replaced by timeline sources + one as-at date picker on the Accounts statement | Student 360's Story tab and chapters |
| `FollowUp` table and pages | **deleted** (SIS-5 cases) | Same job; "documents out of date" is IC-16 |
| `DataQualityFinding`, HINV-01..06, Settings → Data history | **deleted** (SIS-0.1 Data checks, IC-xx); HC adds IC-15..18 | One integrity page |
| Redaction tool, retention report | **deleted** (SIS-7 retention + runbook); HC declares its tables' rules (C3) | One retention policy |
| Staff/user/asset events on the spine | **replaced** by complete atomic audit entries read by entity (HC-3) | No event table exists any more; `AuditLog` is already indexed by entity |
| `STALE` document status, `DOCUMENTS_STALE` follow-up | **replaced** by derived staleness + IC-16 | Staleness can be computed from the current revision; nothing to keep in sync |
| `StudentIdentityRevision.revisionNo` | removed (ordered by time) | Avoids a max+1 race |
| `StudentDocument` unique key with nullable year/term | now uses a non-null `scopeKey` | A unique index over NULLs does not dedupe transcripts |
| `academicYear Int` in HC tables | **`String` ("2025/2026")** | Verified in `schema.prisma`: `Class`, `TermResult` and the unique keys use `String` |

## 12. What the owner has to decide

Nothing blocks starting HC. Two defaults to confirm or reverse, both cheap to change:

1. **Chapter 9 "Records" for identity edits** (instead of hiding them in the audit viewer). Reversal: drop the source in INT-1.
2. **HC lane starts with HC-0..HC-3 now; INT tasks run at the end.** If you would rather run HC strictly after Student 360, the plan still holds; only the INT tasks get simpler.
