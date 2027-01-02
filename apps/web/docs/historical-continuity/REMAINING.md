# Historical Continuity: what is left

HC-0 to HC-4 and INT-1 to INT-8 are built and on `main`. This list comes from the "Deferred" notes in the
[implementation log](IMPLEMENTATION-LOG.md), checked on 2 January 2027 where marked. Code **HC**. Migration block `202702…`.
Starts after step zero.

## Fixes this folder owns

- [ ] **HC-R1** A failed past-day attendance save, after the date picker has moved, shows the earlier day's marks until refresh. Restore only the day that was edited.
- [ ] **HC-R2** Leaving the page before a past-day change is answered drops the question silently. Warn before leaving.
- [ ] **HC-R3** Creating a student or parent account writes no "Account created" history line. Record it from the history side (a hook or the audit entry), not by editing another plan's service; if that is not possible, file a request.
- [ ] **HC-R4** A hand-typed history cursor with an impossible date answers 500. Answer 400.
- [ ] **HC-R5** Two people editing one record at the same moment can record a stale old value. Read the old value inside the change's transaction where the writer is yours.
- [ ] **HC-R6** On the as-at statement: a late-penalty line added by the repair tool understates the days; a cancelled invoice with no cancellation date is treated as always cancelled. Decide each with the accountant before changing.
- [ ] **HC-R7** Attendance corrections have no identity-style integrity check beyond IC-15 to IC-18 (identity revisions have none). Add one only if a fault is seen.

## Accepted behaviour (no task)

Custody history still shows allocations made before asset history; documents issued before the register are registered on the next request; the statement prints the student's current name and dates post-billing notes at the billing day.

## Passed to the owning plan

| Item | Plan |
|---|---|
| Grading screen shows Save and Reset to roles the server refuses | ACC |
| A grade row accepts lowest above highest, and overlaps | EXM (EX-20) |
| Recalculation misses students who left the class; report card date and stamp; batch returns a stored card | EXM |
| `PATCH /hr/:id` returns raw error text | HR (HR-0 T4) |
| Assets created by procurement have no history line | AIH |
| High Rank dashboard panel does not reload after a refused decision; the approval entry is written after the change, not in its transaction | AH (panel); S0 records the second in the test baseline notes |

## Already fixed since the log entry (checked)

The edit-student form now fills the email field; the retention review counts eligible history rows (INT-6).
