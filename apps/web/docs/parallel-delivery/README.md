# Parallel delivery: rules for all plans

Written 2 January 2027 against `main` at `a0382ce`. This folder replaces the three earlier registers.
Where a plan file disagrees with this folder or with that plan's `00-PARALLEL.md`, these win.

## Read in this order

1. This file.
2. [OWNERSHIP.md](OWNERSHIP.md): who may edit each shared file and screen.
3. [CONTRACTS.md](CONTRACTS.md): the signatures plans use to talk to each other.
4. [../step-zero/README.md](../step-zero/README.md): the one merge that happens first.
5. Your plan's `00-PARALLEL.md`, then its task files.

[COMPARISON.md](COMPARISON.md) records which earlier version each plan was built from and what changed.

## Start order

| Order | What | Why |
|---|---|---|
| Now, alone | HR-0 Task 9 (PAYE bands) | Live payroll fault. The bands in `packages/shared/constants/malawi/finance.ts` date from April 2024 |
| 1 | Step zero (0A, then 0B) | Gives every plan its own files to write in |
| 2 | Every plan below, at the same time | No plan waits for another |
| Last | Contract tasks, PH C-1, V-1, V-2 | Only after every branch is merged |

| Plan folder | Code | Migration block |
|---|---|---|
| step-zero | S0 | `202701` (after `20270122000000`) |
| student-360, historical-continuity (leftovers) | SIS, HC | `202702` |
| settings-hardening | ACC | `202703` |
| communications-hardening | COM | `202704` |
| exam-hardening | EXM | `202705` |
| analytics-hardening | AH | `202706` |
| assets-hardening | AIH | `202707` |
| data-import | IMP | `202708` |
| finance-hardening (leftovers) | FIN | `202709` |
| hr-staff-360 | HR | `202710` |
| production-hardening | PH | `202711` (only if needed) |

## Rules for every branch

1. Branch from `main` after step zero is merged. Rebase on `main` before each merge.
2. Edit only files your plan owns in [OWNERSHIP.md](OWNERSHIP.md), your own fragment files and your own new files.
3. Need a change in another plan's file? Do not make it. Use a contract in [CONTRACTS.md](CONTRACTS.md). If none fits, write the request in your `00-PARALLEL.md` under "Requests to other plans" and continue with the stub.
4. A screen, button or workflow has one owner. If your task text mentions one that is not yours, build only your side of the contract.
5. Add columns and tables; do not drop or rename anything another plan reads. Keep old columns filled until the contract task in your folder runs, after all merges.
6. `schema.prisma`: append inside your plan's marker block. A field on an existing model goes in only if OWNERSHIP.md gives you that field.
7. Migrations: name by hand inside your block. No migration may depend on another plan's migration.
8. Do not commit the regenerated endpoint inventory or hills inventory on a plan branch. Regenerate them on `main` after each merge.
9. A `pnpm-lock.yaml` conflict is fixed by running `pnpm install` again, not by hand.
10. Never run `prisma migrate reset` on a shared database. Use your own Neon branch.
11. Money is written `MWK`. School dates use Africa/Blantyre through `schoolTime`.
12. Merging to `main` runs migrations on production (`tools/migrate-deploy.mjs`). Merge only what is ready to run there.

## Join tests

Some behaviour needs two plans. The consuming plan writes the test as `it.todo` (or skips the action behind `ready=false`),
and the plan that provides the contract turns it on in its own test file. Each `00-PARALLEL.md` lists its joins.
A feature behind `ready=false` shows no button and no menu entry, so a half-merged system never offers an action that fails.

## Before any real data goes in

| # | Item | Who |
|---|---|---|
| 1 | HR-1 to HR-5 and exam phases 1 and 2 merged (their migrations drop or delete seed data) | owner |
| 2 | Database restore window confirmed and an independent backup export (finance `DECISIONS-FINAL.md`) | owner |
| 3 | Data protection impact assessment submitted to the Data Protection Authority (the Malawi Communications Regulatory Authority), Data Protection Act 2024 s.30 | school |
| 4 | Written terms with each service provider (s.32); basis for storing data outside Malawi (s.38) | school |
| 5 | Record of processing (s.29), 72-hour breach procedure (s.36), named privacy contact | school |
| 6 | Privacy page additions (PH P0-6) read by a legal adviser; the school's full legal name filled in | PH, school |
| 7 | Vercel Pro; sending domain verified in Resend; QStash schedule created | owner |
| 8 | Accountant has checked PAYE bands and due date, pension settings, asset and stock policies; accrual cutover applied before balances are imported; Finance and High Rank sign go-live | school |

The legal points above come from the earlier plans. They have not been checked by a lawyer.

## Owner decisions already made

| Area | Decision |
|---|---|
| MANEB results | Old bulk form deleted; the import engine is the only bulk path |
| AI placement explanation | Removed (PH P0-5) |
| Hosting | Vercel Pro before real use |
| Finance role | No access to pupils' results and attendance |
| Public statistics | Groups under 10 hidden |
| Attendance floor | 85% |
| Unreleased report cards | No school stamp |
| Fee balances | May hide results on screen; never refuse a formal request for a copy of one's data |
| Staff | Admin does not see discipline or grievance cases; 14 June stays a holiday; Monday to Friday; keep 7 years, applicants 12 months |
| Settings | Classroom preferences screen deleted; HR cannot edit public identity |
| Assets | Items may be issued to students; procurement gets its own page; one approver for write-offs; no offline counting |
| Notifications | Deleted automatically, read or unread: 180 days; delivery records 90; finished outbox rows 30; push messages expire after 7 |
| Email and SMS | Free email plan (100 a day); no SMS |
| Announcements | Students cannot post |
| Leavers | Login disabled on the exit date |
