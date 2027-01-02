# EXM: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202705…` with `_exam_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
| Contract | Task |
|---|---|
| `resolveSubject` | EX-10 |
| `saveGradingScales` validation | EX-20 |
| `MARKS_MERGE_SAFE` | EX-13 |
| `getExamCompletion` (moved from AH-3.1) | EX-22 |
| `publishedResults` | EX-23 |
| `importedResultService.record`, `.publish` (adds the `source` column) | EX-23 |
| `manebResultService.saveUnverifiedBatch` | EX-30 |
| `ExamWorkList`, student results card, subjects slot, report-card comment setting row | EX-11, EX-26, EX-54 |

## You use
`membersOfClass`, `getTermWindow`, `onPlacementChanged` (subject registration), `resolveScope`, `eventOutbox`,
`sendWithAllowance`, `identityLines`.

## Changes to the task files
| Task | Change |
|---|---|
| Gate G0 | Done: the branches are on `main`; `.gitattributes` is step zero |
| EX-10 | `subjectId` on exam, class subject, timetable and assignment. Keep the `subject` strings filled. Staff qualified subjects are HR's: HR calls `resolveSubject` |
| EX-11 | Register through `onPlacementChanged`; do not edit `enrollmentService`. Put the screen in the student profile slot. Extend `ClassSubjectPreset`, do not replace it; a subject a result uses cannot be renamed |
| EX-14 onwards | Keep `ExamMark.absent` in step with the new outcome; PENDING, EXCUSED and EXEMPT rows have `mark = null` and `absent = false`, so existing readers skip them |
| EX-20 | The atomic save with revision check already exists (`PATCH /settings/grading-scales`, HC-1.3). Add only the validation. The screen is ACC's |
| EX-23 | `sealClassResults` opens its own transaction and takes `lockResultSet`: give it an optional outer transaction. Comment seal by role |
| EX migrations | `term_result_revisions` and `student_documents` have no foreign key to `term_results`; delete them explicitly |
| EX-33 | `routes/public/maneb.ts`. Placement and analytics readers use your published and verified reads |
| EX-52 | Exam calendar entries are your source file `calendar/exams` |

## Moved in
- From import: `ManebRegistrationPanel` CSV safety (IMP-0.3 part) and the 512 KB parser on the MANEB bulk route (IMP-0.4). Both are small and can go first.
- Report-card comment: setting key, settings row, enforcement (from ACC-3.3).
- From Historical Continuity: a recalculation should cover students who have left the class (`membersOfClass`); the report card shows today's date and a provisional card carries the school stamp (owner decision: no stamp on unreleased cards); batch generation returns a stored card (check before changing).

## Join tests
Imported past results publish and seal (IMP); marks import keeps untouched comments (IMP); subject registration follows a class move.

## After all plans merge
Drop the `subject` strings and `ExamMark.absent` once no code reads them.

## Requests to other plans

**Proof files** end in `.txt` so that the app build does not compile them. Drop the `.txt` when you copy one into a test folder.
