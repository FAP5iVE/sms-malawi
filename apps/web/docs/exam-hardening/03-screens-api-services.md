# Exams Hub hardening: screens, API, services and ownership

Every item names the task in `04-tasks.md` that changes it. "Keep" means read it, test it, leave it.

Paths are relative to `apps/web/src`.

## 1. Screens and components

| Screen or component | Change | Task |
|---|---|---|
| `app/(auth)/exams/page.tsx` | 7 tabs become 5: Exams, Results, MANEB, Promotion, Analytics. Students get My results only. Remove per-exam Release button | EX-50, EX-06 |
| `components/exams/ExamForm.tsx` | Subject list from the class's offered subjects; date within term; end after start; clash messages; paper weight | EX-10, EX-52 |
| `components/exams/MarksEntrySheet.tsx` | Phase 0: full roster. Later becomes `exams/[examId]/marks` page: outcome per row, autosave, keyboard entry, paste from spreadsheet, conflict notice, counts of done and left | EX-01, EX-13 |
| `components/exams/ResultsReleaseWorkflow.tsx` | Per-class readiness list, Prepare, problems, preview, Publish, history, amendment requests | EX-23, EX-24 |
| `components/exams/StudentResultsView.tsx` | Published only (SIS), excused and withheld wording, no classmates' names | EX-07, EX-23 |
| `components/exams/ReportCardGenerator.tsx` | Publishable classes only; per-student status; regenerate after change (HC documents); comments | EX-25, EX-26 |
| `components/shared/PrintableReportCard.tsx` | Render from the sealed revision; "not taken" subjects omitted | EX-25 |
| `components/exams/ManebPanel.tsx` | Manual entry (one candidate), verify, correct, history; verification status as words; an "Import results" link to data import; the "Bulk entry" form is removed | EX-30, EX-31 |
| `components/exams/ManebRegistrationPanel.tsx` | Subjects prefilled from the student's registrations; mismatch warnings | EX-32 |
| `components/exams/PromotionEngine.tsx` | One card per form with readiness, preview, commit; committed runs read-only; amendments | EX-40, EX-41 |
| `components/exams/AnalyticsPanel.tsx` | Published results only; subject averages over registered students; year and term filters | EX-51 |
| `components/settings/ExamGradingSettings.tsx` | Edit a whole track, validate, save once, show effective date and history (HC-1.3) | EX-20 |
| `components/settings/AcademicPolicySettings.tsx` | Promotion rules that really apply; remove unused pass mark | EX-05 |
| `app/(auth)/classes/[id]` | New section: subjects offered (core or elective) and student registrations, with bulk fill | EX-11 |
| `app/(auth)/students/[id]` | Student's subjects this year; results from SIS Academics tab | EX-11 |
| `app/(auth)/timetable/page.tsx` | Exam timetable view for a class or teacher, printable | EX-52 |
| `app/(auth)/assignments` | "Use these marks for a CA paper" | EX-53 |
| `app/(auth)/reports/page.tsx`, exam report panels | Read published results; new statuses | EX-51 |
| `components/dashboards/ExamOfficerDashboard.tsx` | Work list: marks overdue, awaiting approval, classes ready to publish, MANEB to verify | EX-54 |
| `components/dashboards/AcademicDashboard.tsx` | Teacher's own papers to mark and returned papers | EX-54 |
| `components/dashboards/StudentDashboard.tsx` | Published results only | EX-07 |
| `app/(parent)/parent/[linkId]/page.tsx` | Published results, same wording as student view | EX-23 |
| Public site exam statistics | Verified records only; hide groups under `PUBLIC_MIN_GROUP` (10) | EX-33 |

Every new or changed screen must have loading, empty, error, no-permission and conflict states, work at phone width, and pass `apps/web/docs/hills/RULEBOOK.md`: sentence case, status as words, no raw enum values, no em dashes in interface text, none of the avoided words.

## 2. API routes

### Existing

| Route | Change | Task |
|---|---|---|
| `GET /exams` | Single query; no fee or head counts for students | EX-07, EX-51 |
| `POST /exams`, `PATCH /exams/:id` | `subjectId`, date and clash checks, `version` | EX-10, EX-52 |
| `DELETE /exams/:id` | Keep rule; audit in transaction | EX-14 |
| `POST /exams/:id/marks` | Becomes `PUT`: versioned batch, outcomes | EX-13 |
| `GET /exams/:id/marks` | Returns the roster rows | EX-12 |
| `POST /exams/:id/finalize` | Expected version; no PENDING rows; freezes roster | EX-14 |
| `POST /exams/:id/correct-marks` | Reason required; revisions; resets approval | EX-09, EX-14 |
| `POST /exams/:id/approve` | Expected version; approver did not enter the marks | EX-14 |
| `POST /exams/:id/release` | Remove (410) | EX-06 |
| `POST /exams/:id/unlock` | Reason required; refused once published (use amendments) | EX-24 |
| `POST /exams/release-term` | Replaced by prepare and publish | EX-23 |
| `POST /exams/compute` | Officer only; then replaced by prepare | EX-03, EX-23 |
| `GET /exams/fee-blocked` | Count students, not invoices | EX-07 |
| `GET /exams/results/:studentId` | No fee check for staff; published only | EX-07 |
| `GET /exams/results/:studentId/class-standing` | Own position and class average only | EX-07 |
| `GET /exams/report-cards/:classId/:term` | Becomes `POST` (it creates files); published only | EX-25 |
| `GET /exams/report-card/:studentId`, `.../data`, `POST /report-card`, `/report-card/mine`, `/transcript` | Publication check; scoped staff access; HC documents | EX-07, EX-25 |
| `GET`, `PUT /exams/report-comments...` | Comment role stored on the row; locked after publish | EX-26 |
| `GET /exams/analytics/class` | Delete (no caller) | EX-07 |
| `GET /exams/analytics/top-bottom` | Teachers limited to own classes and subjects, via `reportingScope` | EX-07 |
| `GET`, `POST /exams/maneb` | Unverified on entry | EX-30 |
| `POST /exams/maneb/bulk` | **Delete** (data import's MANEB importer is the only bulk path) | EX-30 |
| `/exams/maneb/registrations...` | Subject checks; keep locking | EX-32 |
| `POST /exams/maneb/recompute` | Writes revisions | EX-31 |
| `GET /promotion/:year`, `/eligibility`, `POST /preview`, `/commit` | Per form; see below | EX-02, EX-40 |
| `GET /settings/exam`, `PATCH`, `/exam/ca-config`, `/grading-scales` | Remove unused key; `PUT` whole-track save | EX-05, EX-20 |
| `assignments` routes | Only the CA copy is new | EX-53 |

### New

| Route | Permission |
|---|---|
| `GET /subjects`, `POST /subjects`, `PATCH /subjects/:id` | view: staff; edit: high_rank, admin |
| `GET`, `PUT /classes/:id/subject-registrations` | view: class staff; edit: exam_officer, high_rank, class teacher |
| `GET /exams/:id/roster`, `POST /exams/:id/roster/refresh` | teacher of the subject, exam_officer |
| `POST /exams/:id/return` | exam_officer |
| `GET /exams/results/sets?academicYear&term` | exam_officer, high_rank |
| `POST /exams/results/prepare` | exam_officer |
| `POST /exams/results/publish` | `exam.authorizeRelease` |
| Amendment requests | through the existing approvals routes, type `exam.amend` |
| (MANEB file upload and approval) | data import's `/imports` routes, adapter `maneb-results` (IMP-3.4) |
| `POST /exams/maneb/verify` | `exam.manageManebRecords`; verifier differs from the person who entered it |
| `PATCH /exams/maneb/:id` | correction with reason |
| `GET /promotion/:year/cohorts`, `POST /promotion/:year/:form/preview`, `.../commit` | as today's preview and commit |

Every write route: Zod schema in `packages/shared/schemas`, permission middleware, object-level check in the service, `idempotent()` on bulk and irreversible actions, 409 on version mismatch.

## 3. Services

| Service | Functions | Change |
|---|---|---|
| `examService` | `createExam`, `updateExam`, `deleteExam`, `listExams` | EX-10, EX-14, EX-51, EX-52 |
| | `enterMarks`, `getMarksForExam`, `finalizeMarks`, `correctMarksInReview`, `approveResults` | EX-12 to EX-14, through one new `examWorkflow.ts` |
| | `releaseResults` | delete (EX-06) |
| | `unlockMarks`, `computeTermResults`, `releaseTermEndResults` | EX-21 to EX-24, **only after HC-2 merges** |
| | `getStudentResults`, `getStudentClassStanding`, `listFeeBlockedStudents`, `getClassAnalytics`, `getTopPerformersByClass`, `getExamAnalytics` | EX-07, EX-51 |
| | `createManebRecord`, `listManebRecords`, `bulkCreateManebRecords` (delete), `recomputeManebAggregates` | move into `manebResultService.ts` (EX-30, EX-31) |
| `gradeService` | `loadScales` cache, `updateGradeScale`, `resetToDefaults`, `calcGrade` | EX-08, EX-20 (after HC) |
| | `computeManebAggregate` | reject unknown grades (EX-30) |
| | `isEnglish` style name matching | use `Subject.isEnglish` (EX-10) |
| `promotionService` | all four exports | EX-02, EX-05, EX-40, EX-41 |
| `reportCardService`, `transcriptService` | data builders, batch, comments | EX-25, EX-26 (HC-2.3 and HC-2.4 own the document store) |
| `manebRegistrationService` | `register`, `bulkRegister`, `update` | EX-32 |
| `classService` | subject offering and teacher assignment | EX-10, EX-11 |
| `enrollmentService` (SIS) | add `membersOfClass(classId, date)` | EX-12 |
| `riskService`, `analytics/*`, `reportService`, `guardian/parentPortalService`, public stats route | switch `absent` to `outcome` (in EX-12's pull request), published and verified filters | EX-12, EX-51. Figure definitions stay with analytics |
| `approvals/academicAdapters` | add `exam.amend` | EX-24 |

Hooks: `hooks/useExams.ts` and `hooks/useManebRegistration.ts` follow the routes; add `useSubjects`, `useSubjectRegistrations`, `useResultSets`. Invalidate by key after every write.

## 4. Ownership and conflicts

| Area | Owner | Rule for this work |
|---|---|---|
| Enrollment, class placement, lifecycle, year outcomes | Student 360 | Call `promotionWrites`, `classForPeriod`; never write `student.classId` |
| Publication guard `termPublication` | Student 360 built it; this work owns it from EX-23 | Change its inside to read `ClassResultSet`; keep the function signature and its tests |
| Promotion drift check (SIS-1.7) | Student 360 | Keep; extend to per-form runs |
| `releaseTermEndResults`, `unlockMarks`, `computeTermResults`, `gradeService` | Historical Continuity until HC-2 merges | Then this work owns them and keeps `sealClassResults` as a step of publish |
| Result revisions, documents, policy revisions, term calendar | Historical Continuity | Read and write through its services |
| `checkBalanceGate` | Finance | Call only |
| Interface standards | UI rulebook | Gate every screen |
| Academic follow-up cases | Student 360 SIS-5 | No separate intervention module |
| Figure definitions, dashboards layout, `reportingScope` | Analytics | Use; do not redefine |
| MANEB file upload | Data import | Do not build a second upload |

Task EX-00 re-checks every assumption in this table against merged `main`.
