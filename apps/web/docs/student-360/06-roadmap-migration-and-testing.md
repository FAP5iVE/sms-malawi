# Part 6 — Roadmap, migrations, testing, risks

**Plan only.** Sizes are relative (S ≈ a focused session, M ≈ a few, L ≈ a week of sessions), not calendar promises. Every task closes its Part 5 §6 parity rows, so backend and screen ship together.

## 1. Phases and tasks

```
SIS-0 safety nets ─► SIS-1 close bypasses ─► SIS-2 ledger + lifecycle ─┬► SIS-3 admissions
                                                                       ├► SIS-4 exit + access ─┐
                                                                       └► SIS-5 cases (core) ──┴► SIS-6 Student 360 ─► SIS-7 retention + notice
```

### SIS-0 — Safety nets (S, no behaviour change)
| Task | Work | Parity rows |
|---|---|---|
| 0.1 | Integrity report v1 (checks that work before the ledger: IC-01, 02, 06, 07, 08, 09, 10, 14) as service + admin endpoint + **Data checks page** | 6A-23 |
| 0.2 | Sanity queries V-04…V-07 (one line each; the database is empty) | — |
| 0.3 | Characterisation tests of today's behaviour: status route, archive, conversion, promotion commit, attendance mark and summary | — |
| 0.4 | Test that `completeOwnRegistration` is safe to retry (C-05); no code change | — |
| 0.5 | Create `IMPLEMENTATION-LOG.md` in this folder | — |

### SIS-1 — Close the bypasses (M, **no migration**)
| Task | Work | Screen | Parity |
|---|---|---|---|
| 1.1 | lower_rank branch on `PATCH /:id/status` → `student.statusChange` pending | Guard on an orphan route; its screen arrives in 2.10. The approvals page already renders the type (V-14) | 6A-5 |
| 1.2 | Mask `feeBalance` / `currentBorrowings` in list and detail; `/me` untouched | Tables and profile tolerate absent fields | 6A-6 |
| 1.3 | `archiveClass` rejects while ACTIVE/AWAITING students are placed | Classes page shows the count | 6A-10 |
| 1.4 | `generateInvoice` requires ACTIVE or AWAITING_MANEB_RESULTS | `InvoicesTab` inline error | 6A-11 |
| 1.5 | Attendance stage 1: ids must be in the class and ACTIVE; 409 with offenders | `AttendanceSheet` reload message | 6A-12 |
| 1.6 | Attendance summary counts distinct dates | Existing displays | 6A-13 |
| 1.7 | Promotion commit drift check, 409 with list | `PromotionEngine` drift table | 6A-14 |
| 1.8 | Conversion: class year = application year (or current); NRB clash blocks | `AdmitStudentDialog` message | 6A-15 |
| 1.9 | Shared `isTermPublished` on student results, standing, progress, report card (no data gate: OQ-03 resolved) | "Not published yet" state | 6A-17 |

### SIS-2 — Placement ledger and lifecycle (L)
| Task | Work | Parity |
|---|---|---|
| 2.1 | Migration `student_enrollments` (Part 3 §2) incl. partial unique and CHECKs | — |
| 2.1b | Migration `student_guardians_one_primary` | 6A-26 |
| 2.2 | `enrollmentService` (open, change, close, `classForPeriod`); strict, no lazy repair | — |
| 2.3 | `reconcile` + endpoint + Data checks button; IC-03, 04, 05 added | 6A-23 |
| 2.4 | `lifecycleService` with the matrix; graduation outcome inside the transaction; transactional audit | 6A-2 |
| 2.5 | Funnel the five `classId` writers; `update()` stops writing `status`/`classId`; `softDelete` delegates to `lifecycleService` | 6A-1, 6A-3 |
| 2.6 | Projection consistency tests | — |
| 2.7 | Promotion ledger writes (set-based) inside the existing array transaction; timing test at ~1,000 students | 6A-14 |
| 2.8 | `classForPeriod` into `studentAnalytics.loadContext` | 6A-18 |
| 2.9 | Attendance stage 2: membership by placement at the date | 6A-12 |
| 2.10 | **UI:** status chip with placement, Class history card, Change status menu and dialogs, remove the edit-form status select, class-change fee warning; `/placements` and detail `placement` | 6A-1, 2, 7, 8 |

Deploy order: migrations → services and routes → UI in the same release as the status-select removal (so the form never submits a field the server now rejects).

### SIS-3 — Admissions (M)
| Task | Work | Parity |
|---|---|---|
| 3.1 | Migration `application_converted_student_unique` | — |
| 3.2 | Conversion as one interactive transaction with conditional claim | 6A-15 |
| 3.3 | Concurrency tests: two parallel conversions → one student, one 409 | — |
| 3.4 | Duplicate check function + `GET …/duplicate-check`; match card in `AdmitStudentDialog` and `StudentForm` (create) | 6A-15, 16 |
| 3.5 | `REACTIVATE` resolution through `lifecycleService` | 6A-15 |
| 3.6 | *Optional:* `nextNumber(tx,'REG',year)` with the `P2002` retry kept | 6C |

### SIS-4 — Exit, clearance, access (M)
| Task | Work | Parity |
|---|---|---|
| 4.1 | `studentClearanceService` + `GET …/exit-clearance` (V-12 first) | 6A-4 |
| 4.2 | Leave-school dialog (single and bulk), acknowledgement rule, "Request approval" for lower_rank, Exit record card (`exitRecord` on detail) | 6A-3, 4, 7 |
| 4.3 | Persist the snapshot on the closing row and in the audit entry | 6A-4 |
| 4.4 | Firebase disable/revoke on ARCHIVED, re-enable on reactivation, failure audit, **banner + admin Re-sync**; logins check (IC-11) | 6A-9, 23 |

### SIS-5 — Cases (core, M) — decision D-12
| Task | Work | Parity |
|---|---|---|
| 5.1 | Migration `student_cases`; `student.manageCases` added to the permission map and the three roles | — |
| 5.2 | `studentCaseService`, routes, Zod schemas, audit actions with severities | 6A-21, 25 |
| 5.3 | UI: open-case dialog, case drawer, Cases card on the profile, `/cases` page, sidebar entry | 6A-21 |
| 5.4 | Risk badge and at-risk list show "Case open · owner" and "Open a case"; `riskJob` reads open cases only | 6A-22 |
| 5.5 | Tests: one open case per domain, welfare isolation, owner must hold the permission, append-only notes, closing needs an outcome | — |

### SIS-6 — Student 360 (L)
| Task | Work | Parity |
|---|---|---|
| 6.1 | `studentTimelineService` + endpoint (Part 4 §9); V-10 indexes; includes case events | 6A-19 |
| 6.2 | Academics section (class journey from `/placements`, published results, attendance) | 6A-18, 20 |
| 6.3 | Accounts section | 6A-20 |
| 6.4 | Care section (support needs, welfare summary, cases) | 6A-20 |
| 6.5 | Tabbed profile UI and Story tab with all states | 6A-19, 20 |
| 6.6 | Sensitive-read audit (`student.welfare_viewed`) and labels in `AuditLogViewer` | 6A-25 |
| 6.7 | Role-matrix tests against the real permission map | — |

### SIS-7 — Retention and notice (S)
| Task | Work | Parity |
|---|---|---|
| 7.1 | `retentionReportService` + endpoint + Retention review page | 6A-24 |
| 7.2 | Privacy notice §10 replaced with the owner-approved text in Part 5 Appendix A (OQ-13 resolved) | 6A-27 |
| 7.3 | Runbook: how to redact, anonymise and delete when records become eligible, with the trigger dates (first unadmitted application + 12 months; first exit + 2 years) | — |

## 2. Migrations (additive only)

| Order | Folder name pattern | Content | Task |
|---|---|---|---|
| M1 | `<ts>_sis_student_enrollments` | table, enums, partial unique, CHECKs | 2.1 |
| M2 | `<ts>_sis_student_guardians_one_primary` | partial unique index | 2.1b |
| M3 | `<ts>_sis_application_converted_student_unique` | unique + FK on `Application.convertedStudentId` | 3.1 |
| M4 | `<ts>_sis_student_cases` | two tables, enums, partial unique | 5.1 |

Names are unique and descriptive (check `ls prisma/migrations`, V-08); timestamps sort after `20270111000000`; lowercase `migration.sql`; never reuse or hand-rename. Generate with `--create-only`, edit the SQL, apply. Nothing is dropped or renamed. With no production data there are no backfills or data-dependent pre-flights.

## 3. Rollout gates (every phase)
1. V-checks for the phase re-run and recorded in `IMPLEMENTATION-LOG.md`.
2. `tsc` strict clean; unit and integration suites green; new tests per task.
3. Integrity report: no new high findings.
4. **Parity gate:** every §6A/§6B row the task owns has a screen-or-route test; reviewer ticks the rows.
5. Owner approval before anything is pushed or deployed. This plan pushes nothing.

## 4. Integrity checks (IC-xx)

| ID | Check | Severity |
|---|---|---|
| IC-01 | ACTIVE student whose class is ARCHIVED | high |
| IC-02 | ACTIVE student whose class year ≠ current year (outside the promotion window) | medium |
| IC-03 | Student with a class (ACTIVE/AWAITING) but no open enrollment row | high |
| IC-04 | More than one open row for a student (guard; the index should prevent it) | high |
| IC-05 | Open row's class ≠ `Student.classId` | high |
| IC-06 | ARCHIVED without exit reason/date, or non-ARCHIVED with exit fields | medium |
| IC-07 | `ADMITTED` application with null/dangling `convertedStudentId`, or two applications for one student | high |
| IC-08 | Same NRB across students and applications | medium |
| IC-09 | Students sharing first name, last name and date of birth | medium |
| IC-10 | Student with guardian cards but not exactly one primary | medium |
| IC-11 | ARCHIVED student whose Firebase account is enabled (on demand, batched) | high |
| IC-12 | Attendance row whose class ≠ the student's placement at that date | medium |
| IC-13 | Case integrity: CLOSED without outcome; open case for an ARCHIVED student | medium |
| IC-14 | GRADUATED student without a GRADUATED year outcome | medium |

## 5. Test plan

**Unit** — transition matrix (every allowed and rejected pair); `classForPeriod` fallbacks; `isTermPublished` (no exams, one unlocked exam, other class); clearance composition; duplicate matching (NRB, name+DOB, twins).

**Integration** (`__integration__/*.itest.ts` pattern, real database):
- AT-01 lower_rank status change creates a pending action and changes nothing; approval applies it; a stale approval fails.
- AT-02 graduation: status, `StudentYearOutcome` and ledger change together or not at all (injected failure).
- AT-03 two simultaneous conversions → one student, one 409.
- AT-04 conversion into a class of the wrong year is rejected.
- AT-05 NRB clash with an active student blocks; with an archived one needs a resolution; reactivation keeps the registration number and history.
- AT-06 exit stores the snapshot and disables login; reactivation re-enables; a Firebase failure leaves the database change and a visible flag.
- AT-07 promotion: drift → 409, no writes; clean run writes ledger and student rows consistently; 1,000-student timing recorded.
- AT-08 attendance for a student not in the class → 409, nothing written; same-day transfer leaves two rows and the summary counts one date.
- AT-09 results: release → student, parent and report card all see the term; unlock one exam → all three stop; re-release → all see it.
- AT-10 archiving a class with placed students is rejected.
- AT-11 single-invoice generation for ARCHIVED/GRADUATED is rejected.
- AT-12 `reconcile` is idempotent; Data checks reports zero afterwards.
- AT-13 cases: second open case in a domain returns 409 with the existing id; welfare cases invisible without `viewWelfare`; closing needs an outcome; notes cannot be edited.
- AT-14 retention report counts match seeded ages for each D-22 rule.
- AT-15 edit form no longer submits `status`; the server rejects `status`/`classId` through plain `update`.

**Permission tests** — per role: no fee or library fields without the matching permission; each section endpoint 403 without its permission; the timeline contains only permitted chapters; welfare reads write the audit entry; the Part 5 §3 matrix is asserted against `ROLE_PERMISSIONS`.

**Parity tests** — one per §6A/§6B row (screen test with mocked endpoint, or route reachable for the permission set that sees the screen).

**Concurrency** — the AT-03 pattern for conversion, status change and class change on one student.

**UI** — component tests for the status dialogs, leave-school dialog (single and bulk), Story tab states, case drawer and `/cases` page; Overview renders when `feeBalance` is absent.

## 6. Risks

| ID | Risk | Mitigation |
|---|---|---|
| R-02 | Interactive transaction timeout on Neon/Vercel during conversion | Keep the transaction small (no email or Algolia inside); explicit timeout; measure on staging |
| R-03 | Promotion commit slower with ledger statements | Set-based statements; 1,000-student timing test; fallback is a per-class resumable commit |
| R-04 | Firebase call fails after commit | Audit + visible flag + admin re-sync; reactivation re-enables |
| R-06 | A consumer depended on unmasked `feeBalance` | Grep done: students table, profile (both gated) and `/me`; re-run before 1.2 |
| R-07 | Timeline reads slow | Per-source limits, V-10 indexes, 30 per page |
| R-08 | Cases grow into ticketing | Hard limits in D-12: manual open, one per domain, append-only notes, no SLA or templates |
| R-09 | Pending actions approved long after the world changed | Matrix re-check at approval |
| R-10 | Duplicate matching false positives (siblings, twins) | Name+DOB is a prompt with a confirm path; only NRB blocks |
| R-11 | Raw-SQL objects unknown to Prisma | Same pattern as the finance CHECKs; integrity report covers the invariants |
| R-12 | Docs drift from code during a long build | V-checks before each phase; log every task |
| R-13 | Removing the edit-form status select breaks a flow someone uses | Replaced by lifecycle actions in the same release (2.10) |
| R-14 | Retention periods differ from what a lawyer would expect | Owner approved the text (OQ-13); not legal advice, so revisit if the school takes legal advice |

## 7. Working rules (same as finance hardening)
One task at a time · no package installs · modify existing files, create new ones only where a task says so · additive migrations only · append each task's outcome to `IMPLEMENTATION-LOG.md` · re-run the V-checks before each phase · nothing is pushed or deployed without the owner's explicit authorisation.

## 8. Definition of done

**Per task:** code and tests local, strict types clean, V-checks and integrity report logged, audit actions registered in `ACTION_SEVERITY`, new routes mounted and permissioned, schemas in `@shared/schemas`, UI states covered, **parity rows closed (§3 gate 4)**.

**Overall:** every row of Part 2 is Included/Modified with a closed task or an explicit Deferred/Dropped reason; Part 5 §6A and §6B have no unowned row; the integrity report has no high findings; a student's whole story — application to outcome — is readable in one place, each viewer seeing only what their role allows.
