# HR and Staff 360: screens

`docs/hills/RULEBOOK.md` governs every screen and wins over this file on looks. In short: one surface (no card inside a card), `StatusText` instead of pills, at most 5 tabs in `ModuleTabs`, 25 rows on desktop and 20 plus "Show 20 more" on a phone, shared `Modal`/`ConfirmDialog`, 44px touch targets, plain words, no em dashes.

## 0. Shared pieces (HR-1)

| File | What it is |
|---|---|
| `components/hr/shared/labels.ts` | The only place a stored code becomes words: `FIXED_TERM` → "Fixed term", `PRE_START` → "Not started", `ON_LEAVE` → "On leave", `TERMINATED` → "Left", and every other HR enum. A test fails if an enum value has no label. |
| production hardening's `formatDate`, `QueryState` and `EmptyState` | Dates, loading, empty and error states. Not rebuilt here. |
| `components/hr/shared/HrSections.tsx` | Links between `/hr`, `/hr/performance`, `/hr/cases`, `/hr/recruitment`, filtered by page access. |
| production hardening's `ReasonDialog` | A required reason on every reject, cancel, override and correction. |

Every mutation button is disabled while pending, shows the server's message on failure, and is hidden (not just disabled) when the permission is missing. A test per screen renders it for each role and checks that no offered action would be refused.

## 1. `/hr` people who run HR

Header: "Staff", one line with active count and on leave today, buttons "Add staff" (createStaff).

Tabs: **Staff · Leave · Attendance · Loans · Alerts**. Default is Staff. The old "My pay" tab moves to `/my-hr`. Finance sees Loans only.

### 1.1 Staff (HR-1)

```
[ Search name, number, national ID ]  Status ▾  Department ▾  Basis ▾  Login ▾
Name              Number     Job title        Department   Basis        Status
Grace Banda       EMP-0012   Teacher          Sciences     Permanent    Active
John Phiri        EMP-0041   Guard            Operations   Fixed term   Active · no login
                                                             < 1 2 3 >  54 staff
```
Row opens the profile. Filters live in the URL. Phone: name, job title, status; "Show 20 more". Empty: "No staff match." with "Clear filters".

### 1.2 Add staff (HR-1), dialog in three steps

1. **Person:** first, other, last name; national ID; sex; date of birth; phone; email (optional).
2. **Job:** department, job title, "Teaches classes" switch (then teaching licence number and expiry, subjects); basis; hours; start date; end date (fixed term); probation end (optional).
3. **Access and pay:** "Give a login" switch (off for no email) with role (roles the caller may grant); "Propose starting salary" (optional, goes for approval).

On success: the profile opens. If the login step failed, the record stays, a line says "Staff saved. The login could not be created." with "Try again". The temporary password is shown once with copy and is also emailed, as today.

### 1.3 Staff profile `/hr/[id]`

Header: photo, name, number, job title, department, `StatusText`, basis and hours, login state. Actions menu: Edit, Change department or title, Give login / Change role / Disable login, End employment, Rehire.

`ModuleTabs` with a "More" item past five (rulebook): **Overview · Employment · Pay · Leave · Documents · More (Attendance, Performance, Cases, Identity, History)**. Each tab loads its own endpoint and only when opened. A tab the role cannot read is not listed.

| Tab | Content | Phase |
|---|---|---|
| Overview | contact, next of kin summary, current contract, responsibilities, teaching subjects, open items (probation due, licence expiring) | 1 |
| Employment | contracts timeline newest first; assignments; "Renew", "Correct", "Record probation result" | 1 |
| Pay | current salary and allowances; pending proposals; history; "Propose change" dialog (kind, amount, effective date, pensionable, reason) | 4 |
| Leave | balances per type with entitlement, used, pending, available; ledger; requests; "Record leave", "Adjust balance" | 3 |
| Documents | by category with expiry; upload; archive with reason | 2 |
| Attendance | month view and totals | 6 |
| Performance | appraisals, movements, notes | 7 |
| Cases | list; only with manageDiscipline | 8 |
| Identity | national ID, TPIN, date of birth, next of kin, computed retirement date; opening it is logged | 1 |
| History | Historical Continuity's `EntityHistoryList`, mounted unchanged | 1 |

One save model per tab: each form has its own Save and Cancel, and leaving with changes asks first. The current split between "Save changes" and a separate salary save goes.

### 1.4 Leave (HR-3)

Segmented control: **Requests · Calendar**.
Requests: filter status (default Waiting), type, department, dates. Row: person, type, dates, days, status. Opening a row shows a panel with balance before and after, conflicts (blocking ones first), the certificate, and Approve / Reject. Approve with a blocking conflict or missing certificate opens `ReasonDialog` titled "Approve anyway". Calendar: one month, one line per day listing who is away; phone shows an agenda list.

### 1.5 Attendance and cover (HR-6)

Segmented control: **Register · Cover · Summary**.

```
Register   < Tue 12 Jan 2027 >        Department ▾      Mark the rest present
Grace Banda     ( Present | Late | Absent | Official duty )
John Phiri      On leave (sick)
Mary Zulu       Late  07:52   "bus"
                                             3 changes   [ Save register ]
```
Weekends and holidays show "Not a working day". Changing a saved mark opens `ReasonDialog`. Unsaved changes warn on leave.
Cover: today's lessons needing cover, grouped by period: absent teacher, class, subject, "Choose teacher" (sheet listing suggestions with why), or "No cover needed".
Summary: per person present, late, absent, leave for a date range; export CSV.

### 1.6 Loans (HR-1, moved only)

The existing tab and `LoanMoneyActions`, unchanged in behaviour, with paging and labels from `labels.ts`.

### 1.7 Alerts (HR-10)

One list sorted by due date: what, who, due, "Open". Kinds: contract ending, licence, probation, document, warning.

## 2. `/hr/performance` (HR-7)

Tabs: **Appraisals · Promotions and transfers · Cycles**.
Appraisals: cycle picker; progress line "18 of 42 shared"; list with status. Review page `/hr/performance/appraisals/[id]`: self-assessment beside the reviewer's scores (1 to 5 as radio buttons with the meaning written), comments, goals, "Save draft", "Share with staff member".
Movements: list with status; "Propose" dialog; decision dialog showing current and new.
Cycles: create (name, year, term, three dates, criteria list), open, close.

## 3. `/hr/cases` (HR-8)

List: number, type, person, category, status, opened. Case page `/hr/cases/[id]`: summary, a single timeline of events, "Add event" (type, date, details, file, "Show to the staff member"), "Record decision" (disabled with the reason written beside it until notice and hearing exist), "Close". Never linked from the staff list row; only from the Cases tab of a profile and from here.

## 4. `/hr/recruitment` (HR-9)

Tabs: **Vacancies · Applications · Joining**.
Vacancies: list with status, closing date, applications count, "Public" / "Online" words. Form: title, department, basis, hours, openings, closing date, summary, description, requirements, switches "Show on the public site" and "Accept applications online" (second needs the first). Preview opens the public layout.
Vacancy page: applications by stage as a filtered list (not a drag board). Application page: details, files, interviews, stage buttons, "Hire" (opens Add staff pre-filled).
Joining: new starters with checklist progress and probation date.

## 5. `/my-hr` every staff member (HR-1 and later)

Tabs: **Overview · Leave · Pay · Documents · More (Appraisals, Cases, Cover)**.

| Tab | Content | Phase |
|---|---|---|
| Overview | job, department, contract, number, editable phone, postal and residential address and next of kin, attendance this month; a link to request a correction to identity details (settings ACC-6) | 1, 6 |
| Leave | balances, "Apply for leave" (live day count, split and balance from the preview endpoint, certificate upload), my requests with cancel | 3 |
| Pay | payslips (existing `MyPayTab`), loans (existing my-loans and request) | 1 |
| Documents | own documents, download | 2 |
| Appraisals | current self-assessment, past reviews, acknowledge | 7 |
| Cases | own case notices, respond, appeal, "Raise a grievance" | 8 |
| Cover | lessons I am covering; also a line on the teacher dashboard for today | 6 |

A person with no staff record sees: "There is no staff record for your account. Ask HR to add one."

## 6. Public `/careers` (HR-9)

List: title, department, basis and hours, closing date. Empty: "There are no open vacancies." Detail `/careers/[id]`: summary, description, requirements, closing date, then either the application form (online) or "Apply in person at the school office" with the contact from school settings. Success: "We have received your application." A closed or private vacancy is a 404. Linked from the public header and footer. Phone first; the form works without a login.

## 7. Settings (`/settings`)

| Panel | Change | Phase |
|---|---|---|
| HR departments | block deleting a department in use; a rename updates every staff record's department name. No leave or appraisal approver (U-07). The head used for asset requests is set on the assets Setup screen, not here | 1 |
| Leave policies | replaces the seven day-count fields: current policy per type, "Change from date", history | 3 |
| Holidays | existing list; note that these days are not counted as leave; computed holidays shown read-only with substitution days | 0 |
| Attendance | marker staff picker, lock days | 6 |
| Finance payroll | tax bands show "Verified 30 December 2025"; employer pension default 10 | 0 |

## 8. Other screens that change

| Screen | Change | Phase |
|---|---|---|
| `/user-management` | role change goes through `accountService`; admin and high_rank options only for admin; linking a staff record refuses one that already has a login | 0 |
| `AddUserTypeDialog` | "Staff" opens the new Add staff flow | 1 |
| `StaffSelect`, `TeacherSelect` | exclude left and not-started staff; TeacherSelect lists only staff with a login | 1 |
| Finances → Salary structures | reads and proposes through the pay change API; no direct edit | 4 |
| Payroll workspace | shows eligibility, missing salaries, prorated rows before running | 4 |
| Approvals hub | pay changes and movements appear with approve/reject; leave as now | 4, 7 |
| HR dashboard | waiting leave, waiting pay changes, today's absences and uncovered lessons, alerts; no invented figures | 10 |
| High rank dashboard | approvals counts include pay and movements | 10 |
| Lower rank and academic dashboards | "My cover today" line | 6 |
| Reports → HR panels | headcount, joiners and leavers, turnover, leave, attendance, contracts ending, appraisal progress | 10 |
| Public leadership page | reads only staff who have not left | 1 |
| Global search | staff results link to the new profile; left staff marked | 1 |
| Navigation | add "My HR" for all staff; "HR" only for the `/hr` roles | 1 |
