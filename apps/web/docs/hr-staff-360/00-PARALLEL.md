# HR: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202710…` with `_hr_ (day = phase number)`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
| Contract | Task |
|---|---|
| `EMPLOYED_STATUSES`, `REACHABLE_STATUSES` values | HR-0 T8 |
| `getWorkingCalendar` | HR-0 T10 |
| `employmentService.createStaff` (`ready=true`) | HR-1 T3 |
| `accountService.grantLogin` | HR-1 T4 |
| `identityService.applyCorrection` | HR-1 T3 |
| Session check for access end | HR-5 T2 |

## You use
`eventOutbox` and `registerHandler` (never send directly), `sendEmail` with `cls`, `onTimetableChanged`, `findTimetableClash`,
`custodyService.openObligations`, `removeAllDevices`, `resolveSubject`, the shared screen pieces, `getTermWindow`.

## Changes to the task files
| Task | Change |
|---|---|
| HR-0 Task 9 | Do it first, on its own branch, before step zero. Bands take effect 1 January 2026 (`effectiveFrom: '2026-01-01'`): 0% to MWK 2,040,000 a year, 30% to 18,840,000, 35% to 120,000,000, 40% above. Your accountant must confirm. Leave the employer pension default (already 10) |
| HR-0 Task 2 | Also covers the role-escalation fault the import plan found (IMP-0.1): all three role paths and own-record changes |
| HR-1 Task 1 | `uid`, `email` and `role` are already nullable (step zero). Migrate existing rows as [02-data-model](02-data-model.md) "Rows already in the database" says; never delete `staff_profiles` or `payslips`; do not require empty tables |
| HR-1 Task 6 | Shared pieces exist (step zero). Do not add HR copies |
| HR-1 Task 9 | My HR has no self-edit form for profile fields: it links to `/settings/profile` (ACC). Do not edit `ProfileSettings.tsx`; ACC adds the link back |
| HR-1 Task 10 | Step zero already guards nullable `uid` and switches status filters in other plans' files. Change only your own files |
| HR-4 | Payslip rate columns (moved from ACC-3.5) are yours |
| HR-9 Task 3 | Edit `routes/public/careers.ts` |
| HR-10 Task 2 | No wait for analytics: build `analytics/hrAnalytics`, `/reporting/hr/*` and `HrPanels` (all yours, including their error states, moved from AH-1.7) |
| HR-10 Task 3 | Retention rows through `retentionRows()` |

## Moved in
Term-of-service settings: `hr_attendance_marker_staff_ids`, `hr_attendance_lock_days`, `hr_applicant_retention_months`; you
remove the seven leave setting keys. Departments, leave policies, holidays and staff attendance panels (settings slots).

## Join tests (`it.todo` until both are merged)
IMP staff import creates a staff record; ACC correction applies; exit refused while assets are held (AIH); cover on timetable change.

## Requests to other plans
(Add here. Do not edit their files.)
