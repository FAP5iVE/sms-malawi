# 02. Independent audit

Base `54d48b0`. Severity: **P0** wrong behaviour or data damage today; **P1** must fix before calling the feature production ready; **P2** quality.
Baseline on untouched `main`: `tsc` 0 errors; Vitest 4,019 passed, 23 failed, 304 skipped (10 files failing), with `@testing-library/jest-dom`
installed by hand because `package.json` does not list it. Record this before starting so old failures are not blamed on this work.

## Strengths to keep
- Typed key registry with Zod schemas and defaults (`SETTING_KEYS`, `SETTING_META`).
- Finance config: one transaction with before/after audit; rollout has propose and decide separation.
- `verifyIdToken(..., checkRevoked)`, so revoked sessions are rejected server side.
- Student detail uses an explicit `select` that leaves out vulnerability and medical notes.
- JSON-LD output is escaped, so school fields cannot break out of the script tag.
- Approvals use an adapter registry, so a new source plugs in cleanly.
- Staff self-service derives the record from the token, never from a client ID.
- Web push has a service worker and token registration in place (not exercised here).

## Findings

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| A-01 | P0 | Current term saved as `"3"`; the typed schema wants a number, so the system keeps using term 1. Affects promotion, risk, reporting, classes, reports and cron jobs. | P1 |
| A-02 | P0 | Academic policy form sends every field. Unset or unloaded fields go as `''`, blanking the academic year and term dates. | read |
| A-03 | P0 | Session-timeout endpoint removed in `7b6bc38`; the setting has no effect. | P2 |
| A-04 | P0 | Stale cache: renaming the school leaves the old name in identity reads (report cards, transcripts, PDFs, notifications) and single-key reads. Term-date cache survives typed writes. | P3, P4 |
| A-05 | P0 | Library lending rules are not enforced; the client supplies the due date. | read |
| A-06 | P0 | Notification toggles are ignored. | P8 |
| A-07 | P0 | Student registration can be resubmitted. | read |
| A-08 | P1 | `payroll_run_window_days` is not on the finance allow-list: 200 "saved", nothing stored, payroll uses 5. | P11 |
| A-09 | P1 | Raw writes accept objects, `javascript:` URLs, a bad email, attendance 150 and term date `banana`. React blocks the script URL on render, so this is bad data rather than proven XSS. | P7, P9 |
| A-10 | P1 | Non-atomic saves (library, HR, school scalars then structured fields, grade rows one request each). | P5, P6 |
| A-11 | P1 | Only finance configuration leaves an audit trail. | read |
| A-12 | P1 | `settings.*` permissions are not enforced. | read |
| A-13 | P1 | After a failed load, the Academic, Classroom, Exam, Finance, Library, System and Notification screens show a message but still render built-in defaults with Save enabled. Saving then overwrites real values. | read |
| A-14 | P1 | Settings that change nothing, including exam pass mark threshold, session minutes, login attempts, lockout, maintenance mode. Attendance setting defaults to 80 while analytics hardcodes 85. | 04 |
| A-15 | P1 | Parents have no profile, account or notification screen. | read |
| A-16 | P1 | Students cannot change any contact detail after registration. Staff have no postal or home address fields. | read |
| A-17 | P1 | 54 of 69 `<label>` elements are not linked to a control (no `htmlFor`, no wrapped input). | count |
| A-18 | P1 | No self-service session list or "sign out everywhere"; no MFA; password change is by reset email only. | read |
| A-19 | P1 | `max_login_attempts` and lockout cannot be enforced: sign-in happens in the Firebase client, not on this server. | design |
| A-20 | P2 | Dead server actions with a failing test file. | read |
| A-21 | P2 | Display name is written straight to Firebase and is not tied to the school record. Check every place that renders it (task ACC-5.6). | read |

## Coverage matrix

| Surface today | Findings | Work item |
|---|---|---|
| `/settings` page shell (`?section=` + local state) | flat tabs, no history | ACC-2 |
| Profile and account | A-16, A-18, A-21 | ACC-5, ACC-7 |
| System configuration | A-03, A-09, A-19 | ACC-0, ACC-1, ACC-7 |
| Public holidays | move under Academic calendar; no behaviour change | ACC-2.6 |
| Search index | move under System; no behaviour change | ACC-2.6 |
| Academic policy | A-01, A-02, A-09 | ACC-0, ACC-2, ACC-3 |
| Exam and grading | A-10, A-12, A-13 | exam EX-20 (was ACC-1.6), ACC-2 |
| Finance (7 sub-tabs) | A-08, A-14 | ACC-0, ACC-1, ACC-3 |
| Library rules | A-05, A-10 | ACC-3 |
| Departments, leave, retirement | A-10 | ACC-1, ACC-2 |
| School identity | A-04, A-09 | ACC-0, ACC-1, ACC-2 |
| ID numbers | behaviour fine; move to shell | ACC-2 |
| Classroom preferences | A-14 (nothing reads them) | ACC-3.6 |
| Notifications | A-06 | ACC-4 |
| First-login registration | A-07 | ACC-0 |
| Parent portal | A-15 | ACC-4, ACC-5 |
| Dashboards and header links to `/settings` | must follow new routes | ACC-2.3 |
