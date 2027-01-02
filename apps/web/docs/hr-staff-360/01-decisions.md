# HR and Staff 360: decisions

Date: 26 December 2026. Baseline: `main` at `54d48b0`. This is the spec that the phase plans argue from. Read it with `02-data-model.md`, `03-rules.md`, `04-permissions-and-api.md` and `05-screens.md`.

## 1. Intent

Make the HR area something a school can run on with real records: nobody can quietly raise their own access or pay, leave and payroll figures are right under simultaneous use, what was true on a past date can still be answered, and every screen reads as if one person designed it.

## 2. Owner decisions (fixed)

| ID | Decision |
|---|---|
| U-01 | All four extra modules are in scope: staff attendance with lesson cover, appraisals with promotions, discipline with grievance, recruitment with onboarding. |
| U-02 | A leaver's login is disabled on the exit date. |
| U-03 | A login is optional. Staff who never sign in (guards, cleaners, cooks) have HR and payroll records. |
| U-04 | Contract basis and working hours are recorded separately. This replaces the 21 November 2026 rule "full-time means permanent". |
| U-05 | Attendance is an office register. No hardware, no self check-in. |
| U-06 | HR chooses, per vacancy, whether it appears on the public site and whether people can apply online or HR enters applications. Public vacancies have their own place on the public site. |
| U-07 | HR, high_rank and admin review leave and appraisals. There is no line manager. |
| U-08 | Existing seed data is disposable. Migrations do not preserve rows. |

## 3. Design decisions

Each records what was weighed. A builder who finds a reason to change one stops and asks.

### D-01 The person and the employment are separate

- A. Add history tables beside today's `StaffProfile` columns. Smallest change; the current columns and the history can disagree.
- B. `StaffProfile` stays the permanent person record. Dated `EmploymentContract` and `StaffAssignment` rows are the truth; the columns the rest of the app reads (`department`, `jobTitle`, `departmentId`, `workHours`, `contractBasis`, `contractExpiry`, `status`) become a projection written by one function.
- C. Rename to `Person` and `Employment`. Cleanest names; touches every module.

**B.** Everything that reads `StaffProfile` today keeps working, history is answerable, and drift is impossible because there is one writer (`employmentService.applyProjection`), checked by a test.

### D-02 Contract basis is PERMANENT or FIXED_TERM; probation is a date

U-04 named probation as a basis. A teacher can be permanent and on probation at once, so probation is `probationEndDate` with an outcome, and screens show "On probation" beside the basis. Today's `CONTRACT` and `TEMPORARY` become `FIXED_TERM`.

### D-03 Optional login

`StaffProfile.uid`, `email` and `role` become nullable. `role` null means no system access. `student` leaves the `StaffRole` enum. Everything keyed by a staff member's uid for pay (`SalaryStructure`, `StaffAllowance`, `Payslip`) is keyed by `staffId`. Teaching staff need a login before they can be put on the timetable, because the timetable stores `teacherUid`.

### D-04 Record first, then account

Today the login is created first and can be left orphaned. The staff record is now committed on its own, and "Give login" is a second step that can be retried. If linking a new Firebase user to the record fails, the Firebase user is deleted.

### D-05 Who may grant which role

Only `admin` (or the super user) may create, assign or remove `admin` and `high_rank`. `hr` and `high_rank` may manage the other roles. Nobody changes their own role. The staff record and the login claim change together.

### D-06 Exits end access at midnight, not when a job runs

The exit date is the last day of employment. Scheduling an exit sets a claim `accessEndsAt`; `verifyAuth` refuses any token past it. The daily job then disables the account and finishes the record. A job alone would leave access open until 06:00.

### D-07 Pay changes are proposals

- A. A status column on the effective rows: every payroll query must remember to filter it.
- B. A `PayChangeRequest` table for proposals. Approval writes `SalaryPeriod` / `AllowancePeriod` rows. Payroll reads only the effective tables.

**B.** `hr`, `finance` or `high_rank` proposes; `high_rank` or `admin` approves; never the same person, never the person being paid. A new hire's first salary follows the same path.

### D-08 Leave is a ledger

Balances are the sum of posted entries (entitlement, carry-over, expiry, adjustment, taken, reversal) as in Frappe HR. Pending days are the sum of pending requests, not stored. Two safeguards: the staff row is locked (`SELECT ... FOR UPDATE`) for every leave write, and a Postgres exclusion constraint refuses overlapping pending or approved leave. The constraint was run against Postgres 16 on 26 December 2026, including morning and afternoon half days.

### D-09 Leave rules live in a dated table

`LeavePolicy` rows with `effectiveFrom` replace the `hr_*_leave_days` settings. A change in the rules never rewrites past entitlements.

### D-10 One working calendar

One function answers "is this a working day". It combines weekends, the computed holidays (with the Public Holidays Act substitution rule) and the `malawi_public_holidays` table (Eid and one-off days). Leave, attendance, cover and pay proration all call it. Today leave ignores the table.

### D-11 HR files are split by subject

`hrService.ts` (about 1,750 lines) and `routes/hr.ts` are replaced by `server/services/hr/*` and `server/routes/hr/*`. Loan functions stay where Finance Hardening put them.

### D-12 One staff URL space

Person routes move from `/api/hr/:id` to `/api/hr/staff/:id`, matching the `GET /staff/:id/history` route that Historical Continuity plans, and removing the catch-all that forces route ordering. Loan routes do not move.

### D-13 The profile is fetched in sections

One broad response becomes one endpoint per tab, each with its own permission. Identity, pay, medical files and case records are never in the header response.

### D-14 Two HR screens, not one

`/hr` is for people who run HR. `/my-hr` is every staff member's own leave, pay, documents, appraisal and cases.

### D-15 History is not the audit log

Dated records (contracts, assignments, pay periods, ledger) answer what was true. The audit log answers who changed what. Historical Continuity owns the staff History tab and its reader; HR adds field names to its whitelist and builds no second reader.

### D-16 Recruitment has its own tables

Vacancies are not announcements: they need applications, closing dates and a hiring step. The existing "academic advertisements" posts are left alone. Admissions already uses the name `Application`, so these are `Vacancy` and `VacancyApplication`.

### D-17 Cases are closed to the system administrator

Discipline and grievance are visible to `hr` and `high_rank`, and to the person concerned for the parts marked for them. `admin` is a system role and is excluded. This is a judgement call: say if admin should see them.

### D-18 Severance is shown, not calculated

Exit screens show years of service, unused annual leave and notice dates. HR enters any severance or leave pay as a one-off pay change that is approved like any other. The statutory formula depends on the reason for the exit and needs legal confirmation before the system computes it.

### D-19 Payroll proration counts working days

A joiner, leaver or mid-month salary change is paid by working days employed out of working days in the month, using D-10. Suspension without pay removes its working days. Unpaid and half-pay leave is deducted as today.

### D-20 A contract's end date is an exit date
A fixed-term contract that nobody renews schedules its own exit 14 days ahead, so login, lessons and pay stop on the date written on the contract (owner decision: disable on the exit date). Considered: only alerting HR, which leaves a departed teacher able to sign in until someone remembers. The cost of the choice is that late renewal paperwork locks a teacher out, which is why HR is alerted from 60 days before and the list shows "Leaving" for the last 14.

## 4. Non-goals

Fingerprint or card devices, self check-in, a line-manager hierarchy, training and development records, automatic severance, bank files per staff member (Finance Hardening OQ-17), payroll execution changes beyond inputs, pension remittance tracking (the Pension Act's 14-day duty stays with finance), and automatic deletion of staff records.

## 5. Anti-goals (these make the work a failure even if it passes tests)

- A second history, approvals or notification system beside the existing ones.
- A screen that offers an action the server refuses.
- Stored codes such as `FIXED_TERM` shown to a person.
- Cards inside cards, coloured status pills, or words the Hills rulebook bans.
- A dashboard figure that nothing in the system can produce.

## 6. Decided on 30 December 2026 (the owner asked for these to be decided)

| Item | Decision | Basis |
|---|---|---|
| Maternity and paternity leave | Keep 40 and 10 working days | The Act gives at least eight weeks' maternity leave, and the 2021 amendment two weeks' paternity leave, each once in three years (checked 30 December) |
| 14 June (Freedom Day) | Keep as a holiday | Published 2027 calendars still list it. Check the government's list each January; a change is one settings row or one constant |
| Retention | Unsuccessful applicants anonymised 12 months after closing; staff, pay, leave and case records 7 years after exit, then a person reviews | Data Protection Act 2024 storage limitation; matches the finance period |
| Life insurance under the Pension Act 2023 | Not in this system; it stays an office duty | Outside scope |
| Carry-over | Annual leave only, expiring 30 June | Employment Act s.44 |
| Six-day week | Assume Monday to Friday. If anyone works six days, add an 18-day policy row for them before their first request | s.44 |
| Who sees discipline and grievance cases (D-17) | `hr` and `high_rank` and the person concerned; not `admin` | Data minimisation |
| PAYE bands | 0% to K170,000 a month, 30% to K1,570,000, 35% to K10,000,000, 40% above | In force since 30 December 2025; MRA's 2026/27 measures did not change them. Check again after each budget |

The Data Protection Act now applies in full (the 24-month exemption for smaller organisations ended on 3 June 2026). HR holds sensitive data (health certificates, identity numbers), so the data protection impact assessment in `docs/parallel-delivery/` must cover it before real staff records are entered.
