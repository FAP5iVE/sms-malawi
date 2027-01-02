# 01. Verification of the GPT audit

Checked against `main` at `54d48b0` (the same commit GPT inspected). "Proven" means the behaviour was reproduced by running the real
`settingsRouter` and `settingsService` with an in-memory Prisma and Redis (`proofs/`). "Read" means confirmed from source only.
No live database, browser or deployed environment was tested.

## Claim by claim

| GPT claim | Verdict | Evidence and correction |
|---|---|---|
| Notification UI and delivery use different storage | **Confirmed, worse than stated** (P8) | Not "can potentially": no sender reads the keys the screen writes, so every toggle is ignored. A correct table and two APIs for it already exist and no screen calls them. Contract, library-overdue and pending-action senders read no preference at all. No "payslip ready" notification exists, although there is a toggle for it. |
| Student registration can be replayed | **Confirmed** (read) | `PATCH /students/me/registration` and `completeOwnRegistration()` have no completion check and reset `registrationCompletedAt`. |
| Session timeout has no verified enforcement | **Confirmed, root cause found** (P2) | `GET /settings/session-timeout` was deleted by commit `7b6bc38` (an ID-numbering change). `useInactivityTimer` still calls it, gets 404, swallows the error and uses 1 h (students) and 5 h (staff). |
| Parallel writes can partly succeed | **Confirmed** (P5, P6) | Library returns 400 after saving other keys. HR saves retirement age, then rejects leave. |
| Typed and legacy keys coexist | **Confirmed** | See the key catalogue in 04. |
| Server actions are a third write path | **Wrong** | `actions/settings.actions.ts` has no importer except its own test. It is dead code (and its test fails on `main`). Delete it. |
| Several preferences have no consumer | **Confirmed, much larger** | None of the classroom keys, most library keys and most finance legacy keys have a reader. |
| Library has competing key definitions | **Confirmed, worse** | Neither definition is enforced. The due date comes from the browser (`libraryService.ts:263`). Loan period, book limit and grace days are never read. |
| Cache invalidation is inconsistent | **Confirmed, worse** (P3, P4) | Raw writes clear nothing. Even `settingsService.set()` leaves the identity, public and term-date caches. Redis TTL is up to 24 h. |
| Exam screen may save fallback defaults | **Confirmed** (read) | `catch` falls back to built-in values and Save stays available. |
| Exam officer sees the screen but cannot write | **Confirmed** (P10) | GET 200, PATCH 403. The permission registry says exam officers *should* manage grading. |
| History is inconsistent | **Confirmed** | Finance config writes an audit entry in the same transaction. Other settings only write a log line. |
| 13 flat sections | **Confirmed** | |
| No student profile editing; staff limited to four fields | **Confirmed** | Display name is a Firebase-only write. |
| `settings.*` permissions exist and should be used | **Confirmed unused** | 18 are declared. The server checks none. Routes use role arrays. |
| Malawi DPA 2024 s.21: rectify within 14 days | **Confirmed** | See 03. The Act designates MACRA as the authority, not a separate "Data Protection Authority". |
| Maturity scores (5.6/10 etc.) | **Not verifiable** | No method is given. Do not use them as targets. Use the exit tests in 07. |

## GPT recommendations: adopt, change or reject

| Recommendation | Decision |
|---|---|
| One canonical write path, registry-driven | Adopt (ACC-1) |
| Field-level profile policy with a correction workflow | Adopt, as a code registry rather than a `ProfileFieldPolicy` table |
| New `SettingChangeRequest` two-person approval for policies | Reject for now. Finance rollout keeps its own. See D6. |
| `SettingRevision` | Adopt for change history only. Result interpretation stays with Historical Continuity's `AcademicPolicyRevision`. |
| Generic effective dating | Reject. See D7. |
| Separate `UserPreference` table and accessibility preferences | Reject until there is a preference something actually reads. |
| About 45 new settings across assets, procurement, admissions, welfare | Reject as a settings task. A setting ships only with the code that enforces it. |
| Self-editable profile photograph | Change: photo needs approval because it prints on school documents. |
| Draft/publish for website content | Defer. |
| Quiet hours, digests, language preference | Defer. No delivery support exists. |

## What GPT missed (details in 02)

Changing the current term does nothing. The academic form can blank stored values. A finance field is silently discarded.
School identity stays stale for up to a day. Library lending rules are not enforced. Parents have no settings screen at all.
Several screens keep Save enabled over default values after a failed load.
