# Part 3: Service and workflow specification

[CHANGE TYPE]: NEW FILE. Specification only. Function names and line numbers refer to `main @ 973ae20` and are re-verified by V-xx before each phase. "Hook" means *add a call inside the existing function's transaction*, not rewrite the function.

---

## 1. Shared helper: `emitStudentEvent`

```ts
// SPECIFICATION - signature sketch only
emitStudentEvent(tx: Prisma.TransactionClient, e: {
  subjectType: 'STUDENT'; subjectId: string; domain: HistoryDomain; eventType: string;
  occurredAt: Date; actor?: { uid: string; role?: string };
  source?: { type: string; id: string }; eventKeyVersion?: string;
  correlationId?: string; causationId?: string; supersedesEventId?: string;
  summaryKey: string; summaryParams?: Record<string, string | number>; sensitivity?: 'NORMAL' | 'RESTRICTED';
}): Promise<void>   // upsert-ignore on eventKey, so retries are safe
```

- Lives next to `auditService`, not inside it (audit stays generic).
- **Two call forms.** Services with interactive transactions call it with `tx`. `commitPromotion` uses the array `$transaction([...])` form, so the helper also exposes `buildStudentEventOps(...)` returning prepared `createMany` operations to include in the array (and `createMany` with `skipDuplicates`, keeping the batch inside Prisma's 5 s default timeout; a large promotion is chunked per class, which is how `commitPromotion` already scopes work).
- **Fail-closed inside the transaction.** If the event insert throws, the business change rolls back. Exception: projector-produced finance events (§9).
- Pure function `buildEventKey(sourceType, sourceId, eventType, version?)`; unit-tested.

## 2. Enrollment service (the choke point)

`enrollmentService` is the **only** module allowed to change `Student.classId` or `Student.status`. Operations, each in one transaction with the event emission and an `AuditLog` row (via `auditService.log(entry, tx)`):

| Operation | Effect |
|---|---|
| `admit(student, classId, startDate)` | create student (existing code) + open episode `ADMISSION`; event `student.admitted`, `enrollment.started` |
| `move(student, newClassId, date, reason)` | close current (`CLASS_CHANGED`), open new (`CLASS_CHANGE`); sets `Student.classId`; event `class.changed` |
| `promote(student, nextClassId, date)` | close (`PROMOTED`), open (`PROMOTION`); used by `commitPromotion` |
| `repeat(student, nextClassId, date)` | close (`REPEATED`), open (`REPEAT`) |
| `exit(student, reason, date, note)` | close with `endReason` + `exitNote`; sets status `ARCHIVED` and the legacy exit columns; event `student.exited` |
| `graduate(student, date)` | close (`GRADUATED`); status `GRADUATED`/`AWAITING_MANEB_RESULTS` as today |
| `readmit(student, classId, date)` | open `READMISSION`; clears legacy exit columns **after** the episode already holds them; event `student.readmitted` |

**Rewiring (C3-03).** The ~10 existing writers (studentService `create` l.902, `update` l.1083 when `classId` changes, `changeStatus` l.1283, `createFromApplication` l.1496, `softDelete` l.1237, and promotionService l.≈590/597/607) call these operations instead of writing `classId/status` directly. An ESLint-style guard is **not** added (too heavy); instead HINV-01 catches drift nightly and a unit test greps the services for direct `classId:` writes (V-xx check).

**`commitPromotion` constraint.** It uses the array `$transaction`. `enrollmentService.promote/repeat` therefore also exposes batch builders returning operation arrays (close episodes with `updateMany`, create episodes with `createMany`), so the whole promotion stays one atomic batch inside the existing timeout. A per-student `outcome.recorded` event and per-student audit row are added (closes X-04).

**Concurrency.** The partial unique index (one open episode per student) turns a race into a unique violation, which the service maps to a retryable 409.

## 3. Identity revision hook

In `studentService.update` (l.≈1083): widen the before-state select to the full set of editable identity fields (H-04), compute the diff, and if non-empty insert a `StudentIdentityRevision` and an `identity.revised` event **inside the same transaction as the update** (the current code writes audit after the transaction; for this path the audit also moves inside using the `tx` parameter, C1-08). NRB: set `nrbChanged = true`, never copy the number. Redaction hook: §10.

## 4. Results: seal, revise, reopen

**Seal (in `releaseTermEndResults`, l.≈1386).** For each `TermResult` released in the call, in the same transaction:

1. Resolve the frozen context: `classId`/`className`/`form` from `TermResult.classId` → `Class`; class teacher name as of now (release time); attendance days from the `AcademicTerm`-aware summary; grading scale via the **current head** `AcademicPolicyRevision(GRADING_SCALE)` (created on demand if none, so legacy installs are covered).
2. Build the canonical frozen content, `contentHash = sha256(canonicalJson)`.
3. If `(termResultId, contentHash)` exists → no-op. Else insert `revisionNo = max+1` (reason required for N>1).
4. Write `TermResult.releasedAt`, `currentRevisionId`; emit `results.released` (rev 1) or `results.revised` (rev N).

**Reopen (`unlockMarks`, l.≈706).** Allowed as today, but: emit `results.reopened` (reason required: OQ-06), mark the student's CURRENT documents for that term `STALE`, create a `DOCUMENTS_STALE` follow-up for the registrar/headteacher role. Nothing is deleted.

**Corrections in review (`correctMarksInReview`, l.≈1289).** Before release there is no published fact to protect; unchanged. After release a change can only happen through reopen → recompute → re-release, which is what produces the revision.

**Recompute (`computeTermResults`, l.≈897).** Unchanged in v1 except that it must not touch a `TermResult` whose latest revision is sealed unless the exam state was reopened (guard + test). It still loops current ACTIVE students; students who left mid-term are a known existing limitation, recorded as X-xx in the log, not fixed here.

**Legacy terms (already released before this feature).** One-off `sealLegacyReleasedTerms` job (C2): for each `TermResult` that was released (derive from `ExamStatus = RESULTS_RELEASED` / the audit release entry), create revision 1 with `confidence = DERIVED` metadata (class resolved from `TermResult.classId`; teacher/scale "as of seal date"; documented honestly as "sealed on <date> from the then-current values"). Dry-run first, owner approves the report, then apply.

## 5. Report card and transcript generation

- **`getReportCardData` (l.≈253).** For a released term, read everything frozen from the revision (class, form, teacher, subject results, attendance, scale used). Current-form logic for the **MANEB branch** and "next class" is replaced by the enrollment episode that was open at the term date (fallback: `AnnualResult.nextClassId`). Issue date = the document's `issuedAt`, not `now()`.
- **MANEB terms** (no `TermResult` row): keep the existing MANEB path but source class/form from the enrollment episode for that year and label the document `templateVersion` accordingly.
- **`getTranscriptData` (l.≈141).** Already resolves class via `TermResult.classId`; additions: use revisions for released terms, add `ManebRecord` results and annual outcomes (`StudentYearOutcome`), use the scale stamped on each revision, and compute attendance via `AcademicTerm`.
- **Generate = register.** `generateSingleReportCard` (l.≈1149) and the transcript upload (l.≈427) go through `documentService.issue({ studentId, kind, term, inputs })`:
  1. compute `inputHash` (revision ids + outcome ids + template version);
  2. if a CURRENT document with the same `(student, kind, year, term, templateVersion, inputHash)` exists → return it (this ends regenerate-on-every-click and orphaned PDFs);
  3. otherwise render, upload to a **new** R2 key (never overwrite), insert `StudentDocument(CURRENT)`, mark the previous CURRENT as `SUPERSEDED`, emit `document.issued`/`document.superseded`;
  4. keep `TermResult.reportCardKey` / `Student.transcriptKey` pointing at the CURRENT document's key.
- `uploadReportCard` (l.≈988) and `uploadTranscript` become thin wrappers over `issue`.
- The student "mine" route serves the CURRENT stored document; it no longer regenerates per request.

## 6. Attendance correction hook

In `markAttendance` (l.≈52): read the existing row for `(studentId, classId, date)` in the same transaction; if it exists **and** `status` differs, insert `AttendanceCorrection` (previous status/marker, new status, corrector, reason) and emit `attendance.corrected`; always set `updatedAt` (new column). First-time marking and no-op re-saves write nothing extra. The aggregate class-count audit stays. Reason rules: OQ-07.

`getAttendanceSummaryForTerm` (l.≈189) reads `AcademicTerm` for the date range (fallback to `ACADEMIC_TERMS`).

## 7. Policy revisions

`gradeService.updateGradeScale` (l.≈276) and `resetToDefaults` (l.≈289): inside one transaction, apply the change, compute the canonical payload hash of the whole scale set, insert an `AcademicPolicyRevision` only if the hash differs from the latest of that kind, and write the **first audit entry** these operations ever had. Promotion rules / CA configuration: included as the same `kind` mechanism if (and only if) they are stored in settings (V-08 verifies where they live; otherwise they are out of v1).

## 8. Support needs

`addSupportNeed` (l.≈2122): emit `support_need.opened` (RESTRICTED). `updateSupportNeed` (l.≈2145): unchanged audit (field names only). `deleteSupportNeed` (l.≈2166): replaced by "end" (`endedAt`, `endedReason`, `endedByUid`), emit `support_need.ended`. Every read of support needs filters `endedAt IS NULL` (V-xx lists the reads). Welfare content never enters events or audit.

## 9. Finance: read-only projector

`financeProjector.run({ limit })` (own route, §12) reads `FinancialTransaction` rows where `partyType = STUDENT` and `status IN (POSTED, REVERSED)` and maps a **whitelist** of `FinancialTransactionType` values to student-story events. Rows still `PENDING_POSTING` or `POSTING_FAILED` are not real yet and are skipped; they appear once posted.

| `FinancialTransactionType` | Event | Note |
|---|---|---|
| `STUDENT_INVOICE_RECOGNITION` | `invoice.issued` | |
| `INVOICE_ADJUSTMENT`, `INVOICE_VOID` | `invoice.adjusted`, `invoice.voided` | |
| `LATE_PENALTY` | `penalty.applied` | |
| `STUDENT_PAYMENT` | `payment.received` | |
| `STUDENT_PAYMENT_REVERSAL` | `payment.reversed` | `supersedesEventId` = the original payment's event |
| `CREDIT_APPLICATION` | `credit.applied` | |
| `STUDENT_REFUND` | `refund.paid` | |
| `LIBRARY_FINE_ASSESSMENT/PAYMENT/WAIVER/CANCEL/PAYMENT_REVERSAL` | `fine.*` | only when the party is the student |
| everything else (`DEFERRED_INCOME_RELEASE`, payroll, expense, loan, transfer...) | *(ignored)* | accounting internals, not part of a student's story |

Scholarship/waiver ledger types are added to the table only if V-10 finds them as distinct types.

Properties:

- **Idempotent and resumable.** Watermark on `postedAt` stored in `JobRun` via the existing `runJobOnce`, re-reading a small overlap window each run; `eventKey = "FinancialTransaction:<id>:<eventType>"` makes the overlap harmless. A row that posts late is still caught because the watermark is `postedAt`, not `recordedAt`.
- **Lag-tolerant.** A lagging projector delays the timeline only; it cannot affect finance or user requests.
- **`occurredAt` = the transaction's `occurredAt`**, `recordedAt` = the transaction's `recordedAt`; no new clocks.
- **Reversals.** A reversal row links to its original through `reversalOfId`; the projector emits `payment.reversed` with `supersedesEventId`.
- **Never writes to finance tables.** Never reads `FinancialAuditLog` hash fields. When P9 repairs history (for example the five payments that have no ledger entry), the next run picks the new rows up automatically.
- Event `summaryParams` carry reference numbers; **amounts are resolved at render time** from the ledger by `sourceEntityId`, so a P9 correction shows through and no stale copy is frozen.

## 10. Redaction and retention services

`historyRedactionService.redactStudent(studentId, scope, reason, actor)`:

- Scope `ROUTINE` (default for rectification/erasure requests): null `summaryParams` on events, `before/after` on identity revisions, `exitNote`, `reason`/`outcomeNote` text on corrections/follow-ups; set `redactedAt`.
- Scope `FULL` is owner-only and still keeps the *shape* (type, time, actor) and never touches finance, results, enrollment dates or transcripts (these are the school's academic record; stance in OQ-03/OQ-05).
- Writes one `AuditLog` row per redaction (who, when, scope) and one `StudentEvent`-free record, because the event stream itself is what is being redacted.
- `retentionReport()` (dry-run only in v1): counts rows by table older than N years after exit, for owner review.

## 11. Backfill (only if production holds real history: OQ-01)

Never touches finance (P9 owns that) and never invents events. Two jobs, both **dry-run → report → owner approval → apply**, both idempotent:

1. **`backfillEnrollments`** builds episodes per student from evidence, best first:
   1. `PromotionRun.log` / `AnnualResult.classId/nextClassId` → year transitions (`EXACT` for dates = run date, `DERIVED` for class).
   2. `TermResult.classId` per term → class per year (`DERIVED`).
   3. `Attendance.classId` first/last date per class → date range (`DERIVED`).
   4. AuditLog `student.edit` before/after `classId` → exact move dates (`EXACT`).
   5. Class year only → `ESTIMATED`, start = academic-year start (`AcademicTerm` or constant).
   Below rung 5 (no evidence) → no episode; a `DataQualityFinding` is filed instead.
   Adds: open episode for each current ACTIVE student = `Student.classId`; dates from the best evidence. Overlap or gap → finding, **not** an automatic fix. The `EXCLUDE` constraint is added only when the report shows zero overlaps.
2. **`sealLegacyReleasedTerms`** (§4).

Output of each dry run is a CSV/markdown report in R2 plus counts by confidence; applying requires the report id.

## 12. Integrity rules (HINV-xx) and where they run

Same pattern as the finance integrity monitor: a rule returns violations; the runner upserts `DataQualityFinding` by `(ruleCode, fingerprint)` and auto-resolves findings that no longer fire.

| Rule | Checks |
|---|---|
| HINV-01 | Open enrollment ⇔ status ∈ {ACTIVE, AWAITING_MANEB_RESULTS}; open episode `classId == Student.classId`. |
| HINV-02 | No overlapping episodes per student (before the `EXCLUDE` constraint exists; afterwards a safety net). |
| HINV-03 | Every `TermResult` with `releasedAt` has a `currentRevisionId`; revision numbers are gap-free. |
| HINV-04 | A CURRENT `StudentDocument` exists for each pointer key (`reportCardKey`, `transcriptKey`) and is not STALE; STALE documents older than N days are listed. |
| HINV-05 | Every `StudentEvent` with a `sourceEntityId` points at an existing source row (catches dangling events after manual SQL). |
| HINV-06 | Each `AttendanceCorrection` has a matching `Attendance` row and a status that equals the latest `newStatus`. |
| HINV-07 | Open `FollowUp` older than its due date + grace, by owner role (a nudge list, not an alarm). |

**Where it runs.** Not inside the existing 13-task `daily-tasks` cron (60 s ceiling, already crowded). A dedicated route `app/api/cron/history-integrity/route.ts` guarded by `guardCron`, like `risk-detection`. The repository's `vercel.json` has a single daily cron; the planning notes assumed an external GitHub Actions scheduler for frequent jobs, but no `.github` directory is visible in the shallow clone, so **V-02 confirms the scheduler before C3 ships**. Fallback: add the route to `vercel.json` `crons` (daily cadence is what Hobby allows; V-02 re-checks the current plan limits) or trigger it from an admin button. Because the finance projector is also run **per student on read** (§14), a once-a-day schedule is enough for the integrity rules and the timeline stays fresh regardless.

## 13. Follow-ups

Allowed triggers (v1; kept to five so the module cannot grow into a task manager):

| Trigger | Created by | Closed by |
|---|---|---|
| `DOCUMENTS_STALE` | `unlockMarks` | re-issue of the document (auto) or manual |
| `EXIT_CLEARANCE` | `enrollmentService.exit` | manual (outstanding fees/library/assets listed as reason codes; amounts shown live, not stored) |
| `ATTENDANCE_CONCERN` | **staff action** on the existing risk list ("create follow-up") | manual with outcome note |
| `SUPPORT_REVIEW` | staff action | manual |
| `OTHER` | staff | manual |

- Reason codes are **domains only** (`ATTENDANCE`, `FEES`, …). No score, no welfare detail, no automatic creation from `riskService` (R5 kept; D-15).
- Guardian "contact changed, re-verify" is **not** a new trigger: it already exists as `GuardianLink.reverifyRequired`; the Journey tab links to it.

## 14. Timeline API

*(Available from C1 with non-finance events; finance items arrive with the projector in C4. Every endpoint listed here and in Part 6 has a UI caller in the same task.)*

`GET /students/:id/journey?cursor=&limit=&domains=&from=&to=&chapter=`

- Keyset pagination on `(occurredAt desc, id desc)` (index in Part 2 §4); `limit` max 100, default 30. No offset.
- Authorisation: reuse existing permission keys mapped per domain (Part 4 §2). The query adds `WHERE domain IN (:allowed)` and drops `RESTRICTED` rows unless `viewWelfare` is held. A user with no domain permission gets an empty page, not a 403 with hints.
- Response item: `{ id, occurredAt, recordedAt, domain, eventType, summaryKey, summaryParams, actor: { name, role }, sensitivity, sourceLink }`. Finance amounts are resolved at response time from the ledger by `sourceEntityId` (batched, one query per page).
- Every read of RESTRICTED rows writes a **view audit** entry (who looked, which student) using the existing audit service.
- **Read-time catch-up for one student.** Before building a page for a student, run the projector for that student only (`partyId = :id`, bounded to a small `limit`, idempotent by `eventKey`). This keeps the finance part of the Journey fresh without depending on a scheduler, and the global job only has to sweep the rest.
- `chapter` = an enrollment episode id; returns that episode's events (the UI's "chapters" are enrollment episodes, Part 4).
- Also: `GET /students/:id/enrollments` (episodes) and `GET /students/:id/documents` (registry).

## 15. As-at student statement (C5)

Extend the pure statement builder to accept `asAt`: include `FinancialTransaction` rows with `occurredAt <= asAt` (and optionally `recordedAt <= asAt` for "what did we know then"), plus the open episode and class at that date. The "Other adjustments" reconciliation row stays untouched (it is a guard by design). No finance schema change.

## 16. Settings and rollout flags

Reuse the existing settings mechanism (`settingsService`) for: `history.read.reportCardFromRevision`, `history.read.transcriptFromRevision`, `history.ui.journeyEnabled`, `history.retention.routineYears` (null = report only). **Writes are always on** (additive tables), **reads are flagged**, so rollout can be reversed without a migration (Part 5 §4).
