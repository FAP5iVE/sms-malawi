# COM: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202704…` with `_comms_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
`eventOutbox` (real outbox row inside the transaction), `registerHandler`, `sendEmail` classes and `sendWithAllowance`,
`getNonSchoolDays`, `removeAllDevices`, `onUserDisabled` device removal, `NotificationBell`, `LatestPosts`, `ParentNotices`,
the notification and sent-message settings panels (sent messages at `/settings/system/messages`).

## You use
`getWorkingCalendar`, `getTermWindow`, `REACHABLE_STATUSES`, `onAttendanceMarked`, `identityLines`, `schoolTime`.

## Changes to the task files
| Task | Change |
|---|---|
| 0.4 | `routes/public/contact.ts` |
| 1.2 | `schoolTime.ts` exists (step zero). Skip |
| 1.3, 1.6 | Replace the bodies of the step-zero contracts. Their signatures do not change |
| 3.2 | Write the aggregator only. Leave, holiday and exam sources are HR's and EXM's files |
| 4.2 | Producers already call `eventOutbox` (step zero B8). **Do not open another plan's service.** Write the handler for each event in `server/comms/handlers/com.ts`; the other plans own their own handler files |
| 5.2 | Absence alerts hang on `onAttendanceMarked`. Do not edit `attendanceService` |
| 6.3 | Delete the old senders only after the step-zero callers are gone (they are). Keep the legacy purge script |

## Retention (decided by the owner)
[02-design](02-design.md) section 5: notifications 180 days read or unread, delivery records 90, finished outbox rows 30,
push time-to-live 7. The earlier text that deleted only read notifications was wrong.

## Join tests
Each other plan's event reaches the inbox; absence notice after an import of attendance (IMP).

## After all plans merge
Drop `UserNotificationPref` if no code reads it; confirm no direct call to the old senders remains.

## Requests to other plans
