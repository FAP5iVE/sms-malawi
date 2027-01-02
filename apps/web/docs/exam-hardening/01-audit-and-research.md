# Exams Hub hardening: audit and research

Baseline: `main` at `54d48b0`, checked 26 December 2026. Branches also read: `feat/student-360-sis-1`, `feat/student-360-sis-2`, `hc/1.1-academic-terms`, `hc/1.2-attendance-corrections`, `historical-continuity/hc-0`.

## 1. How this was checked

- Read the exam, grading, promotion, MANEB, report card and transcript services, the exam, promotion and settings routes, the exam models, and the main exam screens.
- Ran the nine existing exam-related test files on `main`: 96 tests pass (after adding the missing `@testing-library/jest-dom` dev dependency locally). None of them covers the defects below.
- Wrote 7 reproduction tests (`repro/examAudit.repro.test.ts`) that run the real service code against an in-memory database stand-in. All 7 pass, which means all 7 defects exist today.
- Not done: no browser run, no real Postgres, no concurrency test, and no view of your unpushed local work.

## 2. Findings

Severity: **P0** corrupts or blocks academic records. **P1** wrong, unsafe or misleading in normal use. **P2** quality or process.

### P0

| ID | Finding | Evidence | Proof |
|---|---|---|---|
| F-01 | Marks entry loads only the first 25 students. Submitting requires a mark or absence for every active student, so a class over 25 cannot be finalised. | `MarksEntrySheet.tsx:98` calls `useStudents` with no page size; the students route defaults to 25; the sheet has no paging. | Code |
| F-02 | A committed promotion can be previewed again, which resets it to PREVIEW, and committed again. Today this is also the only way to promote Form 2 after JCE results arrive, so simply blocking it would strand every Form 2 student. | `promotionService.runPromotion` upserts `status: 'PREVIEW'` without checking. Still true on `sis-2`. | R1 |
| F-03 | `AnnualResult.annualAverage` stores the percentage of subjects passed, not an average mark. A student averaging 40 with every subject passed is stored as 100. | `promotionService` | R2 |
| F-04 | There is no per-student subject list. Every active student is expected in every class paper, so a student who does not take a subject is marked absent and averaged as zero. You confirmed students in one class take different subjects. | No model; `examService.computeTermResults` | R4 |
| F-05 | Any `academic` user can recompute any class's results and can pass `allowIncompleteCa` to skip the completeness check. | `routes/exams.ts:375`; role holds `exam.computeResults` | Code |
| F-06 | A wrong or re-marked MANEB result cannot be corrected: there is no update or delete route for `ManebRecord`. MANEB released 2026 JCE re-marking results on 3 October. | Route list | Code |
| F-07 | If computation fails during term release, the exams stay released, and pressing Release again computes nothing. | `releaseTermEndResults` only computes classes released in that call | R5 |

### P1

| ID | Finding | Proof |
|---|---|---|
| F-08 | An approved exam keeps its approval after marks are changed; the audit entry holds a count, not old and new values. | R6 |
| F-09 | Unlock needs no reason, is two separate writes, works on released exams and leaves the published term result in place. | R7 |
| F-10 | The promotion settings (minimum average, required passes) change nothing. The stored pass-mark setting is not used by grading or promotion. | R3 |
| F-11 | Promotion eligibility requires the current term to be 3. JCE results arrive in the August holiday and re-marks in October, after the new year has opened. | Code, sources in section 5 |
| F-12 | Grading scales are cached for one hour per server instance, so instances can compute with different scales. | Code |
| F-13 | The fee check inside `getStudentResults` also blocks staff. | Code |
| F-14 | `academic` users can read any student's report card data and any class's analytics. | Code |
| F-15 | The exam list returned to students includes a fee-blocked count; class standing shows classmates' names and averages. | Code |
| F-16 | On `main`, student result screens do not check that results are released. **Already fixed on `sis-1`** (`termPublication.ts`). | R7 |
| F-17 | Imported MANEB grades are used at once by promotion, report cards and public statistics with no second check. Unknown grade codes are silently dropped from aggregates. | Code |
| F-18 | The per-exam "Release to Students" action releases without computing results. | Code |
| F-19 | Status checks happen before the write, not inside it, on approve, release, unlock, edit and promotion commit. | Code; not reproduced under load |
| F-20 | If the class teacher changes, the old teacher's comment is treated as the head teacher's and can be overwritten by the head. | Code |
| F-21 | English is matched exactly in promotion but by `/english/i` in grading, so "English Literature" counts as English in one and not the other. | Code |

### P2

| ID | Finding |
|---|---|
| F-22 | Exams have no check that the date is inside the term, that end is after start, or that class, venue or teacher do not clash. Marks can be entered before the exam date. |
| F-23 | `listExams` runs extra queries per exam. |
| F-24 | The Exams page has 7 tabs; UI rulebook R5.5 allows 5 (6 or 7 only with one-word labels). |
| F-25 | `sis-2` and `hc/1.2` conflict in 12 files, including `schema.prisma`, `attendanceService.ts`, `routes/attendance.ts` and `studentAnalytics.ts`. |
| F-26 | `examService.ts` is CRLF on `main` and LF on the Student 360 branch, so the diff looks like a full rewrite and will conflict with any other edit. |

## 3. GPT report, claim by claim

| GPT claim | Verdict |
|---|---|
| Past exams depend on current class membership | Correct |
| Release is not atomic | Correct, and worse (F-07) |
| Corrections keep approval | Correct (F-08) |
| Unlock is too destructive | Correct (F-09) |
| Concurrent operations can both pass checks | Correct from code; not load-tested |
| `weightPercent` is not used in term computation | Correct |
| Grade lookup ignores the maximum; scales not validated | Correct |
| Ties get sequential positions | Correct |
| Report cards use current context; batch reuses stale PDFs | Correct |
| Promotion preview can go stale; direct `classId` writes | Correct on `main`; `sis-2` addresses both |
| Destination falls back to current-year classes | Correct |
| Assignment marks do not feed results | Correct; the schema says this is deliberate |
| MSCE two-route eligibility is implemented correctly | Correct against MANEB |
| Certificate by accumulation is not handled | Correct |
| MANEB registration is "relatively mature" | Fair, but results have no correction path (F-06) |
| Marks entry is "usable with hardening" (6.8/10) | **Wrong** for classes over 25 (F-01) |
| Numeric ratings and percentages | Not verifiable. Ignore them |
| New navigation with 12 workspaces, "Hub", "command centre" | Rejected: breaks UI rulebook R5.5 and the avoided-words list |
| Build full exam logistics (invigilators, rooms, incidents) | Deferred: see D-17 |
| Exams lane must not rewrite functions Historical Continuity owns | Correct and adopted (D-01) |
| Missed entirely | F-01 to F-06, F-10, F-11, F-13 to F-15, F-18, F-20, F-25 |

## 4. Strengths to keep

- One grading service with separate junior and senior tracks, and MSCE points handled as a sum of best six, not an average.
- Teacher subject ownership checks on exam creation and marks.
- Finalise runs marks and status in one transaction.
- Deletion refused once marks were ever finalised.
- MANEB registration with list locking, candidate numbers and server-computed aggregates.
- Continuous assessment slots with a completeness check.
- Existing building blocks: `idempotent()` and rate limits, audit service that accepts a transaction, approvals framework, parent portal, and the Student 360 placement ledger on its branch.

## 5. External research

| Topic | What it says | Effect on the plan |
|---|---|---|
| JCE is running | 2026 results released 15 August; pass needs six subjects including English ([The Truth](https://thetruthmw.com/2026/08/15/maneb-releases-2026-pslce-and-jce-results-recording-over-80-pass-rate/)) | The code's Form 2 pass rule matches |
| JCE re-marking | Results released 3 October 2026 ([Malawi Voice](https://www.malawivoice.com/2026/10/03/maneb-releases-2026-jce-re-marking-results/)) | Promotion needs an amendment path |
| Result access | Schools use the MANEB e-registration portal; queries go in writing through the head ([summary of MANEB release](https://client.kizitochikuni.com/blog/2026-pslce-jce-results-released-check-your-results-now)) | Import with a source file and a second-person check |
| MSCE award | Six passes incl. English with one credit, or five with three; accumulation across up to four sittings; aggregate is best six ([MANEB](https://www.maneb.edu.mw/examinations/school-examinations/msce.html)) | Keep current rule; accumulation is later work |
| 2026/27 calendar | Term 1: 14 Sep to 18 Dec. Term 2: 4 Jan to 25 Mar. Term 3: 12 Apr to 16 Jul ([Malawi24](https://malawi24.com/2026/09/14/2026-27-school-year-begins/)) | F-01 must be fixed before the March exams; Form 2 promotion happens in August or September |
| Data protection | The Data Protection Act 2024 is in force from June 2024 and has specific provisions for children ([overview](https://techhiveadvisory.africa/insights/malawis-data-protection-act-aligning-to-the-new-regulatory-framework)) | Least-privilege reads; no names in broadcast notices |
| Withholding results for fees | I found no Malawi rule either way. South African and Zimbabwean authorities restrict it | Keep as a school setting; ask the school's lawyer |

Unconfirmed: the exact file format MANEB's portal exports. Please supply a sample (with names removed) before task EX-30.

A 2015-era page says government planned to end JCE from 2016/17. The 2026 releases show it did not happen.
