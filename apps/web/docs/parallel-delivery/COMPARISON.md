# What was compared, kept, added and corrected

Three document sets described the same work. "Set 1/2/3" are the uploaded `Plan_1/2/3.zip`.

## Base chosen

Set 3 is the text base for every plan: it is the only one with a register that treats the other plans' files as shared
and includes the finance, Student 360 and history records. Set 1 was stronger in places and supplied the items below.

| Plan | Taken from set 1 or 2 | Corrected or dropped |
|---|---|---|
| Communications | Set 1: automatic deletion of notifications (read or unread), `purgeAt` columns, push time-to-live, purge of old Firestore data, clean-up tests | Set 3 and set 2 deleted only read notifications, against the owner's decision |
| HR | Set 1: how each migration treats existing rows; staff audiences use reachable statuses | Set 3's no-login records are kept; set 1's `pend_` placeholder ids are not used |
| Settings | One lending rule function reused by import; grading save already exists (set 1) | Term-date keys now deleted here; report-card comment moved to exams |
| Exams | Keep `ClassSubjectPreset`; atomic grading save already built by HC-1.3 | "Merge `feat/student-360` first" is obsolete |
| Analytics | Reversed expenses excluded | `placementPort` (set 2) dropped: `classForPeriod` is built |
| Import | Brought-forward invoice rules | Set 1 and 2 `pend_` uids not used |
| Assets, production | Nothing further needed | Register lanes and waits removed |

## Claims checked against `main` (`a0382ce`, 2 January 2027)

| Claim in the plans | Result |
|---|---|
| Student 360 and HC are not merged, or HC-4 is unbuilt | Wrong. Both are on `main`; HC-4 is built |
| PAYE bands are out of date | True: still dated 1 April 2024 |
| Students can post announcements | True |
| A terminated staff member can still log in | True |
| HR can grant the admin role (role escalation) | True |
| `ReasonDialog` must be built | Wrong: it exists; extend it |
| Edit student opens without the email | Fixed since |
| Retention review cannot count history rows | Fixed since |
| Notifications of any age are kept forever | Only read ones are cleared today; the plan now clears all by age |

Legal, tax and provider statements inside the plans were not re-verified here, except the 2026 PAYE bands, which came from two
secondary web sources. An accountant must confirm them.

## What changed in how the plans fit together

- Every earlier version made some plan wait for another. Step zero replaces the waits with contracts.
- Shared registries are split into one file per plan, so two branches do not append to the same lines.
- Tasks moved to a single owner: MANEB upload fixes (import to exams), report-card comment (settings to exams), payslip
  rates (settings to HR), exam completion figure (analytics to exams), HR and operations figures (analytics to HR and assets),
  term-date keys (analytics to settings), teacher view (production to analytics).
