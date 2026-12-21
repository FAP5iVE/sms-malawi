# Part 2 — Audit coverage matrix

Every point of the pasted audit → verified? → **Included**, **Modified**, **Deferred** or **Dropped** → reason → task. IDs refer to Part 1 (A, C, X, D) and Part 6 (task IDs).

## 1. Findings and hardening items

| Audit point | Verified | Decision | Why | Task |
|---|---|---|---|---|
| Status route bypasses approval | A1 yes | **Included** | Pending type already exists; tiny fix | SIS-1.1 |
| Fee/library leak in list/detail | A2 yes | **Included** | Server-side masking; UI already gated | SIS-1.2 |
| Class archive with students | X-03 (new) | **Included** | Strands ACTIVE students | SIS-1.3 |
| Single-invoice status guard | X-04 (new) | **Included** | Bulk path already safe | SIS-1.4 |
| Attendance membership validation | A9 yes | **Included**, two-stage | Stage 1 uses `Student.classId`; stage 2 uses placement at date | SIS-1.5, SIS-2.9 |
| Attendance double counting | X-05 (new) | **Included** | Count distinct dates | SIS-1.6 |
| Promotion stale preview | A11 yes | **Included**, two-stage | Stage 1 drift check; stage 2 ledger writes | SIS-1.7, SIS-2.7 |
| Admission class year check | A4 yes | **Included** | Cheap, no schema | SIS-1.8 |
| NRB clash silently admits | A5 yes | **Modified** | Block + duplicate-aware flow, not just a task | SIS-1.8, SIS-3.4 |
| Result publication mismatch | A19 yes | **Modified** | One derived rule; gated on legacy-data check | SIS-1.9 |
| Transition matrix | A6 yes | **Included** | Service-level matrix, corrections restricted | SIS-2.4 |
| General update bypasses class rules | A6 yes | **Included** | Delegate to `enrollmentService` | SIS-2.5 |
| Graduation outcome best-effort | A7 yes | **Included** | Make it part of the transition transaction | SIS-2.4 |
| Enrollment episode ledger | A12 partly | **Modified** | Slim placement ledger; projection kept; no backfill (empty database) | SIS-2.1–2.3 |
| Historical assignments use current class | A10 yes | **Included** | `classForPeriod` resolver | SIS-2.8 |
| Admission atomic / concurrency-safe | A3 yes | **Included** | Conditional claim + unique link | SIS-3.1–3.3 |
| Returnee handling | X-01 (new) | **Included** | Duplicate check, reactivation path | SIS-3.4, SIS-3.5 |
| Registration-number counter | A8 partly | **Modified** | Optional polish inside the conversion rewrite | SIS-3.6 |
| Exit / clearance workflow | A13 yes | **Modified** | Inform + snapshot, never block | SIS-4.1–4.3 |
| Account disable on exit | A14 yes | **Included** | ARCHIVED disabled; GRADUATED keeps access | SIS-4.4 |
| Exit history lost on reactivation | X-02 (new) | **Included** | Solved by the ledger | SIS-2.3 |
| First-login atomicity | A15 corrected | **Dropped as a change** | DB-first is the correct fail-safe (C-05) | test only, SIS-0.4 |
| Guardian DB constraints | A16 partly | **Modified** | Partial unique for primary only | SIS-2.1b |
| Risk without intervention | A17 yes | **Included** (core) | Slim manual cases, hard limits (D-12) | SIS-5 |
| Profile is a record, not a hub | A18 yes | **Included** | Student 360 tabs | SIS-6.x |
| Timeline / storyline | audit idea | **Included** (derived) | D-10 | SIS-6.1 |
| Edit-form status select and orphan `/status` route | X-12 (new) | **Included** | Remove the back door, give the route a screen | SIS-2.10 |
| Retention and erasure | audit idea | **Modified** | Decided periods, read-only report, anonymise action scheduled | SIS-7 |
| Backend/UI parity | owner request | **Included** | Two-way manifest, enforced per task (D-23) | Part 5 §6 |
| Data-quality dashboard | audit idea | **Modified** | Integrity report (read-only) | SIS-0.1 |
| Promotion cannot be undone | X-11 (new) | **Deferred** | Out of scope; ledger enables it later | — |
| Seven-service split of `studentService` | C-07 | **Dropped** | Refactor, not hardening | — |
| Maturity scores, effort split | C-08 | **Dropped** | Unverifiable | — |

## 2. Feature ideas in the audit that were not adopted

| Idea | Decision | Reason |
|---|---|---|
| Boarding / hostel | **Dropped** | No evidence in the code or the school's scope; separate product area |
| Transport | **Dropped** | Same |
| Discipline module | **Dropped** | `DisciplinaryRecord` is a roadmap model owned by another phase; Student 360 will show it when it exists, via the same section pattern |
| Extracurricular | **Dropped** | Not part of the verified data model |
| Alumni module | **Dropped** | `GRADUATED` + placement already cover the school's alumni need; the timeline shows the outcome |
| Student document register | **Deferred** | Transcript key exists on the student; a register adds storage and permission design with no verified demand |
| Bulk student import | **Deferred** | Not a hardening item; needs its own plan (idempotency, duplicate policy from D-07 would apply) |
| Unified "student identity" service split | **Dropped** | C-07 |

## 3. What this plan adds beyond the audit

1. Returnee/duplicate-person handling (X-01) and the reactivation path.
2. Exit-history preservation (X-02) and the clearance snapshot.
3. A single "which class was the student in" resolver used by analytics, attendance and the 360 view.
4. Result-publication consistency that survives `unlockMarks`.
5. A read-only integrity report (with a Data checks page) that doubles as the migration gate.
6. Compliance notes against the Malawi Data Protection Act 2024 (D-20).
7. Class-archive and single-invoice guards the audit did not mention.
