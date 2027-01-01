# Implementation log, Phase P9 (historical repair and go-live)

Branch `finance-hardening/p9-historical-repair`, from `main` at `973ae20` (P8 merged). Decisions: `DECISIONS-P9.md` (I-700 onward). Merge notes: `runbooks/backup-and-freeze.md` §2i. Freeze rules: same file, §4.

Status: P9-01 to P9-05 done. P9-06 built (see the last section). P8-05 and P8-06 built (see the last section; they were gated, and the owner asked on 2026-12-22 for them to be built).

## P9-01 Scan engine and Repair console (dry run only)

- Migration `20270112000000_repair_scan_reports`: table of kept reports with a hash check and a guard trigger (no update, delete or truncate). Additive and safe to run twice.
- `repairRules`: 23 read-only rules (RA-1 to RA-7, RB-1 to RB-8, RB-10, RC-1 to RC-7). `repairService`: one repeatable-read transaction, a savepoint per rule, the report with its hash and the control accounts as they stand, an audit entry. Decisions I-700 to I-714.
- `/finance-repair`: `GET /scans`, `GET /scans/:id`, `POST /scans`. Gates `repair.view` (Finance, High Rank) and `repair.scan` (Finance only).
- Screen: Accounting, Repair. Scan list, report by class A, B and C, the entry a repair would post, control accounts and the legacy cash balance before any repair, a fingerprint check, and a plain message for a check that did not finish. "Run a scan" is shown only to those who may scan.
- Tests: `repairRules.test.ts` (35), `repairService.test.ts` (27), `financeRepairRoutes.test.ts` (19), `RepairConsoleTab.test.tsx` (13), all passing. `repairScan.itest.ts` is written, **not run**: it needs the Prisma engine, which the build environment cannot download (the engine host is blocked there). The query text of every rule is therefore proved valid SQL only when you run it on a Neon branch.
- `docs/security/endpoint-inventory.md` regenerated: three routes, two gates, nothing else changed.
- Type-check clean across the app. In this environment the Prisma client was generated with placeholder engine files, which is enough for types and for the mocked unit tests but cannot query a database.
- Two tests in `routeContract.test.ts` fail the same way on `main` (`PATCH /api/students/me/registration` and a `PUT` verb on the gateway). They are not caused by P9-01 and are left alone.

## P9-02 Repair batches and class A backfills (branch `finance-hardening/p9-repair-apply`, from `main` at `54d48b0`)

Decisions I-742 to I-753. Merge notes: `runbooks/backup-and-freeze.md` §2k.

- Migrations (two, additive, safe to run twice): `20270114000000_repair_source_types` (source types `HISTORICAL_REPAIR`, `ACCRUAL_CUTOVER`), `20270114010000_repair_batches` (batches, items, manual-review list, and the narrow guard exceptions of I-748).
- A batch goes from dry run to approval, apply, verification and reversal (`repairBatchService`). Planners for RA-1 to RA-7. Class B planners and the cutover are not built yet.
- API: `/finance-repair/batches` and `/finance-repair/review-items` (13 routes), gates `repair.prepare|apply|review` (Finance) and `repair.approve|reverse` (High Rank). Screen: Accounting, Repair now has Repair batches and Manual review.
- Tests run and passing: `repairReplay.test.ts` (10), route and console tests, `repairScan.itest.ts` (6, its first run) and `repairApply.itest.ts` (8), the last two on a local Postgres 16 with every migration applied. Not run on Neon.
- Full unit suite: 4043 passed, 22 failed. The same 22 fail on `54d48b0` without these changes.
- Type-check clean; ESLint clean on the repair files. `endpoint-inventory.md` regenerated.
- The screen has not been looked at in a browser.

## P9-03 Class B adjusting entries (same branch)

Decisions I-754 to I-762.

- Planners for RB-1 to RB-8 (`repairPlannersB.ts`), using the same batch flow as class A: prepare, High Rank approval, apply, verify, reverse. No migration and no new route.
- Screen: Accounting, Repair, Repair batches now has "Prepare class B batch": the found rules, and for RB-6 to RB-8 a line per payment with its day, reference and the evidence file.
- One change outside the repair code: a payroll run repaired by RB-6 cannot be disbursed again (I-760).
- Order to repair in: class A; then RB-1, RB-2, RB-3; then RB-4 and RB-5; then RB-6 to RB-8.
- Tests run and passing on a local Postgres 16: `repairClassB.itest.ts` (4), `repairScan.itest.ts` (6), `repairApply.itest.ts` (8). Not run on Neon.
- Full unit suite: 4046 passed, 22 failed, the same 22 as on `54d48b0`. The whole integration suite has failures in this build environment (it uses a driver adapter in place of the Prisma engine); every one of them also fails on `54d48b0`.
- Type-check clean; ESLint clean on the changed files.
- The screen has not been looked at in a browser.

## P9-04 Accrual cutover (same branch)

Decisions I-763 to I-776. No migration (the batch table already has the class and the date).

- 2026-12-28: changed before the first use (I-767). Fees already paid for a term that has not started now move to deferred income, as the owner's accountant requires. The unit test and the integration test cover it, including money from an earlier financial year, an old overpayment and the reversal of an advance receipt.
- Planner `accrualCutoverPlan.ts` (rule RB-9) and `accrualCutoverService.ts`; approval, apply and reverse are the repair batch flow. New action `accrue-invoices`.
- API: `GET` and `POST /finance-repair/cutover`. Screen: Accounting, Repair, Repair batches: "Check readiness", the checks, "Prepare cutover", and the effect on each account and control account before approval.
- Behaviour changes outside the repair code: reversing an old receipt restates the receivable (I-771); two void refusals (I-772); flags held on (I-774); two more control-account ties (I-776).
- Also fixed: an unreadable date in a repair request answered 500 instead of 400.
- Tests run and passing: `accrualCutoverPlan.test.ts`, the route, flag, reversal, fine and statement tests, and `accrualCutover.itest.ts` (4) on a local Postgres 16 with every migration applied. Not run on Neon.
- Full unit suite: 4068 passed, 23 failed, the same files and tests as without these changes. `@testing-library/jest-dom` is imported by the unit setup but is not in `package.json`; it had to be added by hand for the suite to start.
- The integration suite in this build environment (driver adapter in place of the Prisma engine) has failures; the whole suite was compared before and after, and none comes from this change.
- Type-check clean; ESLint clean on the changed files. `endpoint-inventory.md` regenerated. `pnpm docs:security` points at `scripts/generate-security-docs.mts`, which is not in the repository.
- The screen has not been looked at in a browser. Applying a very large cutover within the host's request time limit has not been tried.

## P9-05 Legacy cash reclassification (branch `finance-hardening/p9-05-legacy-cash`, from `main` at `8727a5d`)

Decisions I-777 to I-783. No migration and no new route. Merge notes: `runbooks/backup-and-freeze.md` §2l.

- `legacyCashService` (how much may be moved, and why not), planner RB-10 in `repairPlannersB`, apply-time action `expect-movable-cash`.
- Screen: Accounting, Repair, Repair batches, "Prepare class B batch": an RB-10 line per account with amount, day and reference, and the evidence file.
- Changes outside the repair code: an opening balance is refused where it would count moved money twice (I-781); reconciliation does not list a moved amount as outstanding (I-782).
- Tests run and passing on a local Postgres 16: `repairLegacyCash.itest.ts` (6), `repairClassB` (4), `repairScan` (6), `repairApply` (8), `reconciliation` (9). Not run on Neon.
- Full unit suite: 23 tests fail, the same ones as on `main` at `8727a5d`.
- Full integration suite (driver adapter in place of the Prisma engine): 26 failures and several suites that do not start, the same failures as on `main` at `8727a5d`. They include 3 of 5 tests in `reconciliationSignOff.itest.ts`, so sign-off is **not** verified end to end here. Both suites were compared before the last change (I-779); the affected tests were run again after it.
- Type-check clean; ESLint clean on the changed files.
- The screen has not been looked at in a browser.

## P8-05 Fixed assets and P8-06 Inventory valuation (branch `finance-hardening/p8-05-06-assets-inventory`, stacked on the P9-01 commit)

Decisions I-715 to I-741 in this folder's `DECISIONS-P9.md`. Merge notes: `runbooks/backup-and-freeze.md` §2j. **Merge P9-01 first.**

- Migrations (three, in order, each additive): `20270113000000_financial_source_assets_inventory` (three new source types, alone in its own migration because an enum value must exist before code uses it), `20270113010000_fixed_assets` (accounts 1400, 1410, 4950, 4960, 5500, 5510; mapping keys; policy, register, disposal, run and line tables; delete guard), `20270113020000_inventory_valuation` (accounts 1210, 2400, 5310, 5930; mapping keys; policy, valuation entry and accrual tables; append-only guard).
- Fixed assets: policy as data with a labelled default, register, capitalisation by hand, disposal, monthly depreciation with preview, post and reverse. Assets the school buys are capitalised when their supplier invoice is approved (`procurementPostingService`), which replaces the refusal of I-239.
- Inventory valuation: receipts, issues, write-offs and stock-take losses are valued at cost inside the same transaction as the movement; goods received not invoiced is cleared by the supplier invoice; an opening valuation for stock that has none; the stock report is compared with account 1210. Runs only while `finance.v2.expenses` is ON.
- API: `/finance-assets` (17 routes) and `/finance-stock-value` (9 routes), gates `fixedAsset.*` and `stockValue.*`. Screens: Accounting, Fixed assets (register, waiting for approval, depreciation, policy) and Accounting, Stock value.
- Behaviour changes to existing code: supplier-invoice approval now splits the debit side (I-723 to I-727); `issueStock`, `adjustStock` and goods receipt value their movement (I-737); a stock-take write-off now reduces stock (I-738); the control-account report has four more ties (I-739).
- Tests, all passing: `depreciationMath` (18), `inventoryCosting`, `fixedAssetService` (17), `depreciationService` (16), `procurementPostingService` (12), `inventoryValuationService` (14), `financeAssetsRoutes` (35), `FixedAssetsTab` and `StockValueTab` (20). `fixedAssetsAndStock.itest.ts` is written and **not run** (needs the Prisma engine, as above).
- Type-check clean; ESLint clean on every file added or changed. `endpoint-inventory.md` and `role-resource-matrix.md` regenerated.
- Not changed: the same two `routeContract` failures and seven services-suite failures that fail identically on `main`.
- The screens have not been looked at in a browser.

**What the school must still decide (nothing here is an accountant's ruling):** the capitalisation threshold (MWK 100,000), the life and residual of each category, straight line against reducing balance, and weighted average against first in, first out. All are rows the school edits on screen; the screen says they are unconfirmed until revision 2 replaces them.

## Left for the owner

0. For P8-05 and P8-06: run `fixedAssetsAndStock.itest.ts` on a Neon branch, do the rolled-back migration trial for all three new migrations, and have the accountant confirm the policy defaults (runbook §2j).
1. Run `repairScan.itest.ts` on a Neon branch (command in the file header). Expect every rule to run; if one is reported failed, its error names the column to fix.
2. Do the rolled-back trial of the migration (runbook §2) before merging.
3. After the merge, Finance runs a first scan on a copy of production data and reads it with High Rank. Nothing is changed by that.

## P9-06: final verification, sign-off and enforcement (2026-12-31)

Branch `finance-hardening/p9-06-verification-decisions`.

- Migration `20270115000000_p9_06_enforcement`: live-invoice uniqueness, demo award fix, constraint validation,
  no cascading finance deletes, `golive_signoffs`.
- Go-live readiness and UAT sign-off (service, three routes, panel in the Control centre).
- Integrity rules INV-04, 06.fine-payments, 13, 22, 23, 25.
- The decisions of [DECISIONS-FINAL.md](DECISIONS-FINAL.md); UAT scripts in `runbooks/uat-scripts.md`.
- Feature flags: not changed. All ten `finance.v2.*` flags have been on in production since 2026-11-24.

**Verification** (local Postgres 16, Prisma's engine-free client because the engine download is blocked here):
type check clean; unit failures are the ones `main` already has; integration failures match `main`, plus one transfer
test that fails the same way on `main` when run alone. Not tested on Neon; the new panel and dialog were not viewed in a
browser.

**Not done here:** UAT and the sign-offs (people), the accrual cutover (Finance prepares, High Rank approves),
registering payment accounts.

## P9-07: reversals and manual journals (2026-12-31)

Branch `finance-hardening/p9-07-corrections`.

- Migration `20270116000000_p9_07_corrections`: `finance_corrections` with its guards, expense status `REVERSED`,
  register source `MANUAL_JOURNAL`.
- Service, nine routes, Approvals Hub adapter, Finances tab "Corrections", "Ask to reverse" on approved expenses and
  booked payments.
- Budget totals and INV-05 leave out reversed expenses.
- Decisions I-793 to I-799 in [DECISIONS-FINAL.md](DECISIONS-FINAL.md) §5.
- **Fixed, a defect from P4:** approving a payment voucher set it RECORDED before it had a register row, which the
  database check `expense_payments_recorded_has_register` refuses. Every approval would have failed. The unit tests
  mock the database, so only an integration run shows it.

**Verification** (local Postgres 16, engine-free Prisma client): type check and lint clean; unit failures are the 33
`main` already has; integration failures match `main`, plus the same transfer test as in P9-06; five new integration
tests pass. Not tested on Neon; the screens were not viewed in a browser.
