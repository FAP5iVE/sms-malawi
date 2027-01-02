# ACC: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202703…` with `_acc_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
| Contract | Task |
|---|---|
| `lendingRules`, `computeDueDate`, `assertCanBorrow`, `capFine` | ACC-3.1 |
| `billingRules` | ACC-3.4 |
| `useDisplayName` | ACC-5.6 |
| Session check for maximum age | ACC-7.1 |

## You use
`eventOutbox` (ACC-6.5), `saveGradingScales`, `identityService.applyCorrection`, `removeAllDevices`, `getTermWindow`,
`REACHABLE_STATUSES`, `PublicPagesSettings` and the other settings slots.

## Changes to the task files
| Task | Change |
|---|---|
| ACC-2 | Settings screen slots exist. Mount nothing by hand; other plans fill their own slot |
| ACC-2.3 | Update old links with a redirect in your route file, not by editing other plans' pages |
| ACC-2.4 | Grading screen is yours; the save function is EXM's |
| ACC-3.1 | Write the enforcement in your own rules file. Do not edit library services: IMP calls your functions |
| ACC-3.2 | Already moved to analytics (AH-4.4) |
| ACC-3.3 | Moved to EXM: setting key, its row (EXM slot) and enforcement |
| ACC-3.4 | Do not edit fee or payroll services; change `billingRules` and the payroll window rule. Report reminder lead time belongs to COM |
| ACC-3.5 | Payslips moved to HR-4. Penalty rate column stays with you; ask FIN under "Requests" if the penalty writer must change |
| ACC-5.2 | The student self-service write goes in your own service file and calls HC's identity capture. Do not edit `studentService` |
| ACC-5.3 | Moved to HR |
| ACC-5.5 | `/settings/profile` links to My HR; you make that edit |
| ACC-7.3 | Call `removeAllDevices` (contract) |

## Moved in
- Delete the six `term1_start` to `term3_end` setting keys and their inputs. Every reader already uses `getTermWindow` (step zero).
  Before the term tables are the only source, keep the fallback until AH-1.1 is merged: make the deletion your last task.
- Delete `exam_pass_mark_threshold`.
- From Historical Continuity: the grading screen shows Save to `exam_officer` and Reset to `high_rank`, though the server refuses both. Hide them.
- `report_reminder_lead` stays with COM; `attendance_min_pct` default 85.

## Join tests
Library issue obeys the limits (IMP); correction applies to a staff record (HR); sign out everywhere removes devices (COM).

## After all plans merge
Delete setting keys that no code reads ("every key has a reader" test green).

## Requests to other plans

**Proof files** end in `.txt` so that the app build does not compile them. Drop the `.txt` when you copy one into a test folder.
