# Part 7: The unmerged branch and other lanes' files

Revised 30 Dec 2026. `finance-hardening/p9-repair-apply` is merged. The line-by-line "leave alone" table that was here described a `main` that no longer exists.

## What is open

| Tip | Ahead of `main` | Contents |
|---|---|---|
| `feat/student-360` | many commits and migrations | Student 360 SIS-0 to SIS-7 and Historical Continuity HC-0 to HC-3 |
| `finance-hardening/p8-reporting-close-control` | 2 session-log files | No effect |

A trial merge of `feat/student-360` into `main` @ `5e4cc22` conflicts in `prisma/schema.prisma` (both sides appended a block: keep both) and the generated `docs/security/endpoint-inventory.md`. The exact steps are in `historical-continuity/MERGE-NOTES-student-360.md`. **The owner merges it first (gate G0).** After that there are no lines to step around.

## Screens and files other lanes own

| Lane | Files this plan leaves to it |
|---|---|
| Analytics | reports page, report panels, dashboards, `ChartCard` |
| Exam hardening | exam hub and marks screens, MANEB panels, promotion |
| Communications | announcements, calendar, notification settings, bell, parent notices, email sending, contact API |
| Settings hardening | settings screens and `components/settings/*` except `PublicPagesSettings.tsx` |
| Assets | assets, inventory, procurement, stocktake |
| Data import | import screens; book-copy screens in the library |
| Student 360 | tabbed student profile, cases, retention review (built) |
| HR | HR screens, My HR, staff dashboards' HR content, `hr/[id]` |

## Files the branch adds

These arrive with gate G0. The new non-test code is mostly clean: 13 of 56 files had a scan signal, chiefly date and money formatting. They belong to this plan's M tasks unless the table below says otherwise.

| New file | Tells | Unlabeled fields | No error state | Money calls | Date calls | Browser dialogs | Strings with em dash |
|---|---|---|---|---|---|---|---|
| `app/(auth)/cases/page.tsx` |  |  |  |  |  |  | 1 |
| `app/(auth)/monitoring/data-checks/page.tsx` |  |  |  |  | 1 |  |  |
| `components/approvals/ExitRequestClearance.tsx` | 1 |  |  |  |  |  | 1 |
| `components/cases/caseView.tsx` |  |  |  |  | 1 |  |  |
| `components/history/IdentityEditHistory.tsx` |  |  |  |  | 2 |  |  |
| `components/history/PastSupportNeeds.tsx` |  |  |  |  | 1 |  |  |
| `components/history/PolicyHistory.tsx` |  |  |  |  | 1 |  |  |
| `components/students/ClassHistoryCard.tsx` |  |  |  |  | 1 |  |  |
| `components/students/ClearanceItems.tsx` |  |  |  | 2 | 1 |  |  |
| `components/students/DuplicateMatchCard.tsx` |  |  |  | 2 |  |  |  |
| `server/services/history/timelineSources.ts` |  |  |  |  | 1 |  |  |
| `server/services/studentClearanceService.ts` |  |  |  | 2 |  |  |  |
| `packages/shared/schemas/history.ts` |  |  |  |  | 1 |  |  |

The gate also fails on the branch tip: 12 em dashes, 9 abbreviations, 23 internal words, 2 pills. That is one more em dash and one more pill than `main`.

