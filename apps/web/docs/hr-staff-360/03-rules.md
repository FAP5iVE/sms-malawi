# HR and Staff 360: rules and workflows

Exact values the code and tests use.

## 1. Rules that apply everywhere

- **Dates** are Malawi calendar dates. "Today" is `todayInMalawi()`.
- **Own record.** Nobody decides anything about themselves: leave review, pay approval, appraisal review, movement decision, case handling, exit, role change, login disable, marking their own attendance. The check compares both uid and staff id (`resolvePerson` + `isSamePerson`), applies to the super user, and answers 403 `OWN_RECORD`.
- **Writes** run in one transaction, lock the staff row first (`lockStaff(tx, staffId)`), and write their audit entry in the same transaction. Emails, push, search indexing and Firebase calls happen after commit.
- **Edits** send the `version` they were read with. A stale version answers 409 `STALE`.
- **Errors** answer `{ error, code, details? }`. Messages are plain sentences. A database or provider message is never sent to the browser.

| Code | Status | Meaning |
|---|---|---|
| `VALIDATION` | 400 | Input is wrong; `details` holds field errors |
| `OWN_RECORD` | 403 | You cannot act on your own record |
| `ROLE_NOT_ALLOWED` | 403 | You cannot assign or manage that role |
| `NOT_FOUND` | 404 | |
| `DUPLICATE` | 409 | Email, national ID or number already used |
| `STALE` | 409 | Someone else changed it |
| `OVERLAP` | 409 | Dates overlap an existing record |
| `WRONG_STATE` | 409 | Not possible from the current status |
| `INSUFFICIENT_BALANCE` | 422 | Not enough leave |
| `NOT_ELIGIBLE` | 422 | Service or recurrence rule |
| `DOCUMENT_REQUIRED` | 422 | A certificate is needed |
| `BLOCKING_CONFLICT` | 422 | Cover conflict; send `overrideReason` |
| `ACCOUNT_PROVIDER` | 502 | The login service did not confirm; safe to retry |

## 2. Employment

- A new staff record needs: first and last name, national ID, department, job title, contract basis, hours, start date. Email is needed only for a login.
- `status` is computed by `employmentService.computeStatus(staff, today)` in this order: a contract is over and none is current or future → `TERMINATED` (a contract is over when `endedOn` is set, which happens only when someone's employment is ended, or when `endDate` is before today); first contract starts after today → `PRE_START`; an open suspension covers today → `SUSPENDED`; approved leave covers today → `ON_LEAVE`; otherwise `ACTIVE`.
- A renewal is a new contract starting the day after the previous one ends. Editing a past contract is allowed only to correct it, with a reason.
- A department or job title change closes the current assignment on the day before and opens a new one.
- Probation is at most 12 months. Outcomes: confirm; extend (new end date, still within 12 months of start); do not confirm (opens an exit).

## 3. Leave

Default policies (days are working days):

| Type | Basis | Entitlement | Full / half | Service | Again after | Document | Pro-rata | Carry-over |
|---|---|---|---|---|---|---|---|---|
| ANNUAL | per year | 15 | 15 / 0 | 0 | | no | yes | all, expires 06-30 |
| SICK | per year | 60 | 20 / 40 | 12 months | | yes | no | none |
| MATERNITY | per occurrence | 40 | 40 / 0 | 0 | 36 months | yes | no | none |
| PATERNITY | per occurrence | 10 | 10 / 0 | 0 | 36 months | no | no | none |
| STUDY | per occurrence | 10 | 10 / 0 | 0 | | no | no | none |
| EMERGENCY | per year | 3 | 3 / 0 | 0 | | no | no | none |
| UNPAID | unlimited | 0 | 0 / 0 | 0 | | no | no | none |

- A school on a six-day week or a more generous policy adds a new dated row in Settings.
- **Leave year** is the calendar year. A request that crosses 31 December is split: each year's days are checked against that year.
- **Pro-rata** for a joiner: `entitlement × months remaining including the start month ÷ 12`, rounded to the nearest half day.
- **Available** = sum of ledger entries for the type and year − days of pending requests in that year.
- **Carried days are used first.** On the expiry date, the unused part of the carry-over is posted as `EXPIRY`.
- **Apply** (self): start date is today or later, except SICK and EMERGENCY which may start up to 14 days back. HR may record any date on or after the joining date. No date after 31 December of next year. At least half a working day.
- **Approve**: allowed from `PENDING`. Re-check balance inside the lock. A blocking conflict or a missing required document needs `overrideReason` of at least 10 characters. Posts `TAKEN` entries, sets pay split, updates status, creates cover rows (HR-6).
- **Reject**: from `PENDING`, with notes.
- **Cancel**: the owner may cancel `PENDING`, or `APPROVED` leave that has not started. HR may cancel approved leave from any future date; days already taken stay. Posts `REVERSAL`.
- **Conflicts.** Critical roles (`exam_officer`, `high_rank`, `admin`): blocking when no other active person with that role is free for any requested day; otherwise a warning naming who is also away. Department: warning when more than `hr_max_concurrent_leave_pct` (30) of the department's active people would be away on any day. Teaching staff: warning listing lessons that need cover.

## 4. Pay

- Income tax, monthly, from 30 December 2025 (stored annually as the settings expect): 0% to 2,040,000; 30% to 18,840,000; 35% to 120,000,000; 40% above. Each band's `minAnnualMwk` equals the previous band's `maxAnnualMwk`, so no kwacha is lost between bands.
- Test values per month: 170,000 → 0; 500,000 → 99,000; 1,570,000 → 420,000; 3,000,000 → 920,500; 12,000,000 → 4,170,500.
- Pension: employee 5%, employer 10% of pensionable pay. Pensionable pay is base salary plus allowances marked pensionable, after leave deduction. One-off payments are not pensionable.
- **Who is paid** for a month: everyone with a contract that covers at least one working day of it and an approved salary covering that day.
- **Proration:** for each day segment, `monthly figure × working days in segment ÷ working days in month`, summed, rounded once at the end with `round2`.
- **Missing salary:** an employed person with no approved salary blocks the run unless the request names them in `excludeStaffIds`. The run screen lists them.
- A pay change may be effective from a past date. It does not alter a locked run; the run screen shows that a difference exists. Arrears are entered as a one-off allowance.

## 5. Exit

- Reasons: resigned, transferred, retired, contract ended, dismissed, deceased, other.
- `lastWorkingDate` today or earlier: the exit takes effect immediately. Later: `SCHEDULED`, and the claim `accessEndsAt` is set to midnight Malawi time at the end of that date. A scheduled exit takes effect on the first daily run after that date has passed.
- **Contracts that run out (D-20).** 14 days before a fixed-term contract ends, if no renewal is recorded, the daily job schedules an exit with reason contract ended and tells HR. Recording a renewal, or correcting the end date to a later one, cancels that exit and removes the access cut-off. Such an exit cannot be cancelled by hand, only by renewing or extending. If it would exit the last active admin or HR user, nothing is scheduled and the admins are alerted instead.
- **Taking effect** (idempotent, one transaction, then account calls): end the contract and assignment; status `TERMINATED`; end open responsibilities; reject pending leave ("Employment ended"); cancel approved leave after the last day with reversals; create cover rows for future timetabled lessons with cause `EXIT`; create exit checklist; then disable the login, revoke sessions, remove push tokens and update search.
- Deceased: no emails or notifications are sent to the person.
- **Clearance list** is read live: outstanding loans, assigned assets, borrowed books and fines, rooms in custody, financial accounts in custody. They do not block the exit; the final payroll screen shows them.
- **Cancel** is possible only while `SCHEDULED`. **Rehire** adds a new contract to the same record and re-enables or creates the login.

## 6. Attendance and cover

- The register lists people employed on that date. Working days only.
- Approved leave shows as `ON_LEAVE` and cannot be edited there. Half-day leave leaves the other half markable.
- First marking needs no reason. Any later change needs a reason of at least 5 characters and writes a correction row.
- After `hr_attendance_lock_days` (7) days only `hr` and `high_rank` may change a day.
- Who may mark: `hr`, `high_rank`, `admin`, plus the staff listed in the setting `hr_attendance_marker_staff_ids`.
- **Cover rows** are created for every timetabled lesson of a teacher who is on approved leave, marked absent, or has left, on working days in the current term. The sync function is idempotent: it adds missing rows and marks `NOT_NEEDED` those whose cause has gone.
- **Suggested teachers:** teaching, active, present, no lesson or cover in that period. Order: qualified in the subject, then fewest covers this term, then name.

## 7. Appraisals and movements

- Cycle: `DRAFT` → `OPEN` (creates one review per active staff member with a contract on `opensOn`; criteria frozen) → `CLOSED` (no further edits).
- Review: `PENDING_SELF` → `PENDING_REVIEW` (self-assessment sent, or HR skips it for staff without a login or after `selfDueOn`) → `SHARED` → `ACKNOWLEDGED`. The person sees scores and comments only from `SHARED`.
- Scores 1 to 5 for every criterion before sharing. Overall = mean, two decimals.
- Default criteria: subject knowledge and job skill; quality of work; punctuality and attendance; teamwork; care for learners; records and administration.
- Movement: proposed by `hr`; decided by `high_rank` or `admin`; applied on `effectiveDate` (immediately if past) by closing and opening assignments. An acting post reverts the day after `endDate`. A pay change attached to a movement is a normal `PayChangeRequest` with its own approval.

## 8. Cases

- Disciplinary: `OPEN` → `INVESTIGATING` → `HEARING_SCHEDULED` → `DECIDED` → (`APPEALED`) → `CLOSED`. `WITHDRAWN` from any state before `DECIDED`.
- A warning or dismissal needs a `NOTICE_SENT` event and a later `HEARING` or `HEARING_DECLINED` event (Employment Act s.57). The server refuses otherwise with `WRONG_STATE`.
- Warnings expire: verbal 6 months, written 12 months, final 12 months (proposed defaults, editable per decision).
- Appeal within 7 days of the decision, once.
- Suspension sets `SUSPENDED` for its dates. Without pay needs an explicit tick and a reason; it removes those working days from pay.
- Dismissal opens the exit form filled in with reason `DISMISSED` and the case id. It does not end employment by itself.
- Grievance: filed by the person from My HR; `OPEN` → `INVESTIGATING` → `DECIDED` → (`APPEALED`) → `CLOSED`. A person named in `againstStaffId` cannot see or handle it.

## 9. Recruitment and onboarding

- Vacancy: `DRAFT` → `OPEN` → `CLOSED` → `FILLED` or `CANCELLED`. Public only when `OPEN`, `isPublic`, and `closesOn` is today or later.
- Online applications: name, phone, optional email, cover note up to 3,000 characters, one CV (PDF, up to 5 MB) and up to two more PDFs, consent tick. A hidden honeypot field. Rate limit: 5 submissions and 10 upload tickets per hour per address. The reply is the same whether or not the email has applied before.
- Stages move forward or to `REJECTED`/`WITHDRAWN`. `HIRED` only through the hire action, which creates the staff record (`PRE_START` or `ACTIVE`), contract and assignment from the vacancy, and the onboarding checklist. Filling the last opening sets the vacancy `FILLED`.
- Onboarding checklist defaults: signed contract (within one month, s.27), copy of national ID, qualifications seen, teaching licence (teaching staff), bank and tax details with finance, login created, introduced to department, probation review date set.
- Exit checklist defaults: handover notes, books and assets returned, keys and room custody, loan balance agreed with finance, final pay checked, certificate of service given.

## 10. Alerts, retention and privacy

- Alerts are sent once per threshold: when the due date is within N days and no `HrAlert` row exists for (kind, subject, due date, N). Thresholds: contract 90/60/30/7; licence 90/30; probation 30/7; document 30; warning 0.
- Recipients: active `hr` users; contract and probation also `high_rank`.
- Retention (proposed; see 01-decisions section 6): unsuccessful applicants anonymised 12 months after the vacancy closes (automatic); staff, pay, leave and case records kept 7 years after exit, then reviewed by a person (no automatic deletion).
- Opening identity, medical documents or a case writes `hr.sensitive_viewed` to the audit log.
