# Implementation log, Phase P9 (historical repair and go-live)

Branch `finance-hardening/p9-historical-repair`, from `main` at `973ae20` (P8 merged). Decisions: `DECISIONS-P9.md` (I-700 onward). Merge notes: `runbooks/backup-and-freeze.md` §2i. Freeze rules: same file, §4.

Status: P9-01 done. P9-02 to P9-06 not started.

## P9-01 Scan engine and Repair console (dry run only)

- Migration `20270112000000_repair_scan_reports`: table of kept reports with a hash check and a guard trigger (no update, delete or truncate). Additive and safe to run twice.
- `repairRules`: 23 read-only rules (RA-1 to RA-7, RB-1 to RB-8, RB-10, RC-1 to RC-7). `repairService`: one repeatable-read transaction, a savepoint per rule, the report with its hash and the control accounts as they stand, an audit entry. Decisions I-700 to I-714.
- `/finance-repair`: `GET /scans`, `GET /scans/:id`, `POST /scans`. Gates `repair.view` (Finance, High Rank) and `repair.scan` (Finance only).
- Screen: Accounting, Repair. Scan list, report by class A, B and C, the entry a repair would post, control accounts and the legacy cash balance before any repair, a fingerprint check, and a plain message for a check that did not finish. "Run a scan" is shown only to those who may scan.
- Tests: `repairRules.test.ts` (35), `repairService.test.ts` (27), `financeRepairRoutes.test.ts` (19), `RepairConsoleTab.test.tsx` (13), all passing. `repairScan.itest.ts` is written, **not run**: it needs the Prisma engine, which the build environment cannot download (the engine host is blocked there). The query text of every rule is therefore proved valid SQL only when you run it on a Neon branch.
- `docs/security/endpoint-inventory.md` regenerated: three routes, two gates, nothing else changed.
- Type-check clean across the app. In this environment the Prisma client was generated with placeholder engine files, which is enough for types and for the mocked unit tests but cannot query a database.
- Two tests in `routeContract.test.ts` fail the same way on `main` (`PATCH /api/students/me/registration` and a `PUT` verb on the gateway). They are not caused by P9-01 and are left alone.

## Left for the owner

1. Run `repairScan.itest.ts` on a Neon branch (command in the file header). Expect every rule to run; if one is reported failed, its error names the column to fix.
2. Do the rolled-back trial of the migration (runbook §2) before merging.
3. After the merge, Finance runs a first scan on a copy of production data and reads it with High Rank. Nothing is changed by that.
