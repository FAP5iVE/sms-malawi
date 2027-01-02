# PH: running this plan in parallel

**This file wins** over any other file in this folder. Read [parallel-delivery](../parallel-delivery/README.md),
[OWNERSHIP](../parallel-delivery/OWNERSHIP.md), [CONTRACTS](../parallel-delivery/CONTRACTS.md) and
[step zero](../step-zero/README.md) first.

- **Start:** when step zero is on `main`. Wait for no other plan.
- **Migration block:** `202711…` with `_ph_`.
- **Older text:** "gate G0", "after <another plan's task>", "lane" and "register" notes in the task files are history.
  Student 360 and Historical Continuity are on `main`. Where a task needs another plan's work, use the contract.

## You provide
The shared formatter and screen pieces (F-2 to F-4; first versions come from step zero), `identityLines` defaults,
`PublicPagesSettings` and `MissingSchoolDetails` settings slots.

## You use
`eventOutbox`, the slot components of other plans.

## Changes to the task files
| Task | Change |
|---|---|
| G-1, G-2 | Done by step zero |
| P0-1 | Change `identityLines` defaults and your own pages; every document renderer already calls it |
| P0-3 | Only screens you own. Each other owner applies the standard to its screens |
| P0-4 | Moved to AH-2.3 |
| P0-6 | Privacy page: also fill in the school's legal name, still shown as "[School's full legal name]" |
| F-2 | `schoolTime.ts` is step zero's |
| F-5, F-6 | Boundaries everywhere are yours; server message wording only in routes you own |
| M0 to M6 | Apply only to files OWNERSHIP.md gives you. The list of findings for other plans' screens is their reading list, not your task |
| M3 | Moved to AH |
| Copy detector (F-1) | Warn, do not fail the build, until every plan has merged |

## After all plans merge
C-1 source hygiene (comment-only commits), V-1 rendered audit, V-2 human read-through, turn the copy detector to fail.

## Requests to other plans
