# Part 3: Service and workflow specification

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026: rewritten as the complement of the Student 360 plan; the enrollment service, `emitStudentEvent`, finance projector, follow-ups, redaction and HINV rules of Revision 2 are removed). **Specification only.** Function and file names were re-read on `main` (the commit that merged both plans, `7e4a81d`); line numbers are deliberately omitted because Student 360 is editing neighbouring code, and `HV-01` re-reads each function before its task starts. "Hook" means *add a call inside the existing function*, never rewrite the function. Every HC line placed inside a Student 360 region is marked `// HC-SEAM:<id>` (Part 7 §5.2).

---

## 1. Conventions

- **Namespace.** New services live in `src/server/services/history/`; routes in `src/server/routes/history.ts` (one mount line); schemas in `packages/shared/schemas/history.ts`; components in `src/components/history/`.
- **Atomic capture.** A history row and the change it describes commit together (interactive `$transaction` with the existing `tx` convention). The one exception is changes made through an external identity provider (users, §9), described there.
- **No new permission keys, no cron, no projector.** Each endpoint reuses an existing key (Part 4 §2).
- **Cheap inside transactions.** Prisma's default interactive timeout is 5 s; any task that writes per-student rows batches with `createMany`, chunks per class, and sets an explicit timeout where measured (HV-08).

## 2. Attendance corrections (HC-1.2)

`markAttendance` (in `attendanceService`) is split into two regions. **Student 360 owns the preamble** (roster membership and ACTIVE check with a 409 offenders list, membership by placement at the date). **HC owns the upsert loop** (`HC-SEAM:att-upsert`):

1. Inside the loop's transaction, read the existing row for `(studentId, classId, date)`.
2. No existing row → create as today (first marking: nothing extra is written).
3. Existing row, same status → no write (no-op re-save).
4. Existing row, different status → update status, `markedBy`, `updatedAt`, **and** insert one `AttendanceCorrection` (previous status, previous `markedBy`, corrector, reason).
5. **Reason rule (HD-17):** if any row changed and `date` is before today in Africa/Blantyre, the request must carry `reasonCode` (and `reasonText` only with `OTHER`); otherwise respond **422** `{ code: "REASON_REQUIRED", changes: [{ studentId, from, to }] }` and write nothing. Same-day changes need no reason.
6. The existing class-level aggregate audit entry stays.

Reads: `GET /attendance/corrections?classId&date` (per-day popover) and `GET /students/:id/attendance-corrections?term&year` (student view), both returning corrector names resolved by the existing user lookup.

`getAttendanceSummaryForTerm` (`HC-SEAM:att-range`): resolve the term start/end from `AcademicTerm` for `(academicYear, term)`; fall back to the constants (`ACADEMIC_TERMS`) when no row exists. **Counting is Student 360's** (distinct dates, SIS-1.6) and is untouched.

## 3. Term dates (HC-1.1)

`GET/PUT /settings/academic-terms?year=` (admin, high_rank): list, add and edit the term rows for a year; validation: `startDate < endDate`, terms of a year do not overlap, term number 1-3. Hosted by `AcademicPolicySettings` ("Terms" table). IC-18 reports attendance in a year with no rows.

## 4. Results: seal, reopen, guard (HC-2.1)

**Release (`examService.releaseTermEndResults`).** Today it flips approved END_TERM exams to `RESULTS_RELEASED` in an array transaction, writes one audit entry, then calls `computeTermResults` per released class, then posts the top-performers announcement. HC adds, **after each class's compute succeeds**:

`sealClassResults(classId, academicYear, term, actor)` in one interactive transaction (explicit timeout, chunks of 100 rows if a class is larger):

1. Load the class's `TermResult` rows, the class (name, form, class-teacher display name as of now), and the **head** `AcademicPolicyRevision(GRADING_SCALE)` (created now if none exists yet).
2. For each row build the canonical `content` (scores, comments, positions, attendance days, subject results, aggregate fields, track, class name, form, teacher name, scale revision id), `contentHash = sha256(canonicalJson(content))`.
3. If a revision with that hash exists for the row: nothing. Otherwise insert `revisionNo = latest + 1` (unique constraint retries once on a race), `changeReasons` = the reasons from `exam.marks_unlocked` audit entries for that class's END_TERM exams recorded after the previous revision's `releasedAt` (empty for revision 1), and `supersedesRevisionId`.
4. Set `TermResult.releasedAt` (first time) and `currentRevisionId`.

**Self-repair.** The seal step runs for **every** released END_TERM class in the call, not only classes released now, so pressing Release again re-seals a class whose seal failed. A class that fails to seal is reported in the response (`notSealed`) exactly like the existing `notComputed` list. IC-15 reports any residual gap.

**Reopen (`unlockMarks`).** Behaviour for visibility is unchanged (Student 360 hides the term everywhere because publication is derived from exam status). HC changes only: (a) the update, draft flip and audit entry happen in **one transaction**; (b) a `reason` is **required** when the exam is `RESULTS_RELEASED` and is stored in the audit metadata. The approvals "send back" adapter (`approvals/academicAdapters.ts`) already keeps a reason in the hub entry; it passes it through (HV-02 confirms the hub hands the adapter the reason).

**Recompute guard (`computeTermResults`).** After release the live `TermResult` must not drift away from the sealed revision unnoticed. A manual recompute for a class whose END_TERM exams are all `RESULTS_RELEASED` responds 409 "reopen first"; the release flow passes `{ allowReleased: true }` for its own call. (HV-02 lists every caller first.)

**Comments after release.** `teacherComment` and `headComment` are part of the sealed content. If the existing comment-edit path allows edits after release, it calls `sealTermResult(termResultId, reason: 'COMMENT_EDITED')` for that one row (idempotent by hash). HV-11 verifies where comments are written.

**Corrections in review (`correctMarksInReview`).** Before release there is no published fact to protect; unchanged. After release a change can only come through reopen, recompute, re-release.

## 5. Report cards, transcripts and the document registry (HC-2.3, HC-2.4)

**Builders.** New pure functions in `history/reportCardFromRevision.ts` and `history/transcriptFromRevisions.ts`; the existing `getReportCardData` and `getTranscriptData` get **one early dispatch** each (`HC-SEAM:reportcard`, `HC-SEAM:transcript`) after Student 360's publication guard:

- *Report card, released term:* class, form, teacher, subject results, comments, positions, attendance and scale all come from the revision. Issue date is the document's `issuedAt`. "Next class/outcome" comes from the year outcome row if one exists, otherwise the line is omitted (the old "compute from current form" logic is not used for released terms).
- *MANEB terms* (no `TermResult` row): keep the existing MANEB path; class and form come from the **placement port** (Part 7 C4): `classForPeriod`, default `TermResult/AnnualResult` classes.
- *Transcript:* every released term from its **current revision**, plus `ManebRecord` results and annual outcomes (`StudentYearOutcome`); the scale and attendance are the frozen ones.
- An unreleased term keeps today's live preview, labelled "Provisional".
- A released term with **no** revision yet returns 409 "Results are being finalised" (strict; there is no legacy data).

**`documentService.issue({ studentId, kind, scopeKey, actor })`** (`HC-SEAM:doc-serve` is the call site in the "mine" routes):

1. Resolve the source revision ids, compute `inputHash` (revision ids + MANEB/outcome ids + `templateVersion`).
2. If a CURRENT document with the same `(studentId, kind, scopeKey, templateVersion, inputHash)` exists, return it.
3. Otherwise render, upload to a **new** R2 key (never overwrite; follows `docs/storage` conventions, HV-09), insert `StudentDocument(CURRENT)`, mark the previous CURRENT for that scope `SUPERSEDED` (`supersededById`, `supersededAt`), and point `TermResult.reportCardKey` / `Student.transcriptKey` at the new key.
4. Crash safety: upload happens before the insert, so a crash can leave an unreferenced object but never a row without a file; the unique key makes a retry return the existing row.
- `uploadReportCard` and `uploadTranscript` become thin wrappers over `issue`.
- The student and parent "mine" routes serve the CURRENT document (issuing lazily on first request) **after** Student 360's publication guard; they no longer regenerate per request.
- `GET /students/:id/documents?kind=&scope=` lists documents with an `outdated` flag (derived, §Part 2 §7).
- **Re-issue** is offered only when `outdated` (a newer sealed revision exists) or the template version changed.

## 6. Version history and compare (HC-2.2)

`GET /students/:id/results/:year/:term/revisions` (list: version, releasedAt, releasedBy, reasons) and `GET .../revisions/compare?from=&to=` (differences: per-subject marks and grades, class, scale revision, positions, comments). Hosted by `ResultVersionHistory` (mounted in `StudentResultsView` at `HC-SEAM:ui-versions`; mounted in the Student 360 Academics tab at INT-4). Permission: the existing "view any student performance" key used by the results views (HV-12).

## 7. Identity revisions (HC-1.4)

`studentService.update` (`HC-SEAM:identity`): wrap the identity-field update in one `$transaction`: (1) read the full set of editable identity fields before the update (the widened select), (2) update, (3) `identityHistory.captureInTx(tx, { studentId, before, after, actor })` which computes the diff over **identity fields only** and inserts a `StudentIdentityRevision` when non-empty (`nrbChanged = true`, never the number), (4) the existing audit entry written with the same `tx`. If the call changes only `classId`/`status`/exit fields, no revision is written (those are Student 360's ledger). Reads: `GET /students/:id/identity-revisions` (`student.edit`). Hosted by `IdentityEditHistory` mounted in `StudentIdentity` (`HC-SEAM:ui-identity`).

**Seam-first rule.** Whoever reaches `update()` first adds the seam in the version of the function on `main` at that time; the second lane preserves it (the seam test enforces this). Student 360's SIS-2.5 owns the status/classId parts of the same function; on a text conflict its lines win and the seam is re-applied.

## 8. Policy revisions (HC-1.3)

`gradeService.updateGradeScale` and `resetToDefaults`: in one transaction apply the change, compute `contentHash` of the whole canonical scale set, insert an `AcademicPolicyRevision(GRADING_SCALE, reason)` only if the hash differs from the latest, and write the **first audit entries** these operations ever had (HX-01). `GET /grading/policy-revisions?kind=` lists them; the UI is a "Policy history" drawer in `ExamGradingSettings` plus an optional "reason for change" field on save. `PROMOTION_RULES` and `CA_CONFIG` kinds are added **only if** HV-05 finds them stored as settings.

## 9. Support needs (HC-1.5) and pending-action audit (HC-1.6)

`addSupportNeed`: unchanged (welfare audit remains field-names-only). `updateSupportNeed`: unchanged. `deleteSupportNeed` is replaced by **`endSupportNeed(id, { endedReason }, actor)`**, route `POST /students/:id/support-needs/:needId/end` (the old DELETE route is removed in the same task, and its caller in `WelfareCard` is replaced). Every reader filters `endedAt: null` through `activeSupportNeedWhere` (contract C5); `listSupportNeeds(studentId, { includeEnded })` serves the "Past needs" list. Permissions: write `student.editWelfare`, read `student.viewWelfare`.

`pendingActionService` rejection/cancel audit entries switch from `logAsync` to the synchronous `log` (HX-09), a property of an existing capability with no new screen (Part 6 §1 exception).

## 10. Staff, user and asset history (HC-3)

Shared pieces (HC-3.1): `auditService.queryByEntityPage(entityType, entityId, { before?, limit })` (new function, keyset on `(createdAt desc, id desc)`, limit ≤ 100; `queryByEntity` is untouched), `entityHistoryService.list(subject, viewer, cursor)` applying a **per-subject projection whitelist** (allowed actions and allowed metadata keys, so older audit rows holding pay fields can never leak), and the `EntityHistoryList` component.

| Subject | Capture (hook inside the existing service) | Read route / tab | Permission |
|---|---|---|---|
| User | `userManagementService`: create, role update, disable/enable, claims change each write an audit row with before/after (`role`, `disabled`, claims keys) **after** the identity-provider call succeeds and before returning; if the audit write fails the endpoint reports an error so the operator retries (the provider calls are idempotent). Closes HX-03. | `GET /users/:uid/history`; History tab on `user-management` | admin |
| Staff | `hrService` staff update: replace field-names-only entries with before/after for the **HR fields** (job title, department, role, employment status, contract expiry; exact names verified in HV-07); written inside the update's transaction where the code uses one. Salary, allowances, loans, bank and national-ID fields are never copied and live under other entity types. | `GET /staff/:id/history`; History tab on `hr/[id]` | the HR module's existing read permission |
| Asset | `assetService`: `update`, `markCondition`, `dispose` (and status/location changes) add `before` alongside `after` for condition, status and location; allocation episodes (`AssetAssignment`) are untouched. | `GET /assets/:id/history`; History tab on the asset detail | the asset module's existing read permission |

## 11. As-at student statement (HC-4.1)

The student statement builder is pure; extend it to accept `asAt` (date): include `FinancialTransaction` rows with `occurredAt <= asAt` for the student party and compute the position at that date. The "Other adjustments" reconciliation row is untouched (it is a guard by design). The class and status line comes from the placement port and is **omitted** when the port cannot answer. Endpoint: existing statement route with `?asAt=`; UI: a date picker in the statement/fee view (moved into the Student 360 Accounts tab at INT-4). No finance schema change and no finance write.

## 12. What is deliberately not here

No event table, no emit helper, no finance projector (Student 360's Accounts chapter reads the ledger directly), no enrollment service or amend operation, no follow-ups, no findings table, no redaction tool, no retention report, no scheduler dependency (V-02 of Revision 2 disappears). Corrections of mistakes made through HC captures:

| Mistake | Correction | Who |
|---|---|---|
| Wrong attendance mark | mark again; creates a correction with a reason | attendance editors |
| Wrong released results | reopen (reason) → recompute → re-release; creates revision N+1 | exam officer / high_rank |
| Wrong identity field | edit again; creates another revision | `student.edit` |
| Wrong class dates / status | Student 360's CORRECTION operation (not HC) | Student 360 |
| Wrong term dates | edit the term row (audited) | admin / high_rank |
| Wrong grading scale | change it again; creates another revision | existing roles |
