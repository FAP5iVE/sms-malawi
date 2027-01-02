# Backup and freeze procedure

[CHANGE TYPE]: NEW FILE. **Plan task P0-04** (documentation only; no code).
Source: Part 6 §3 (P0-04), §4 (migration order), §5 (historical repair), §7 (rollout gates).

Nothing in this document has been run. It is the procedure to follow, and it is **blocked on one owner
confirmation**: see §1.

## 1. What the owner must confirm first

The plan assumes the database host can take a **point-in-time snapshot or branch** before every change. This
has not been confirmed for the school's account. Please confirm, and write the answers into
`IMPLEMENTATION-LOG.md`:

1. Can a **branch** (copy of production at a moment in time) be created on the current Neon plan, and who can create one?
2. How far back can the database be **restored to a point in time** (the retention window)? This depends on the plan.
3. Is a **separate, periodic export** (for example a nightly `pg_dump` kept outside Neon) in place? If not, who will own that?
4. Who is the named person allowed to authorise a restore?
5. How are migrations applied to production today? (Answered 2026-11-25 from the repository: by the production build on merge to `main`, see §2 step 4; the owner should confirm that is intended.)

Until 1 and 2 are answered, no migration from P1 onward and no historical repair (P9) should be applied to production.

Answers of 2026-12-06: (1) yes, branches can be created; (2) the owner will state the retention window, **not yet given, so the line above still holds**; (3) **no separate export exists: set one up before go-live**; (4) only the owner authorises a restore; (5) confirmed: migrations are applied by the production build on merge to `main`.

## 2. Before every migration (P1 onward)

Every phase adds migrations. All of them are **additive** (plan D-10): nothing is dropped, renamed or rewritten, so
the previous version of the code keeps working. Even so, before each one:

1. Confirm the work was done on a branch copy first and the phase's tests (unit, integration, invariants) are green.
2. Create a **named branch or snapshot** of production. Name it `pre-<task id>-<yyyy-mm-dd>` (for example `pre-P1-06-2026-12-01`).
3. Record in `IMPLEMENTATION-LOG.md`: the branch name, the time, who took it, and the migration folder about to be applied.
4. Apply the migration. **Production migrations are applied by the production build:** `package.json` runs
   `node tools/migrate-deploy.mjs` between `prisma generate` and `next build`, and that script runs `prisma migrate deploy` against
   `DIRECT_URL` when `VERCEL_ENV=production` (added 2026-11-25; if `DIRECT_URL` is missing it only warns and skips; `SKIP_DB_MIGRATE=1`
   turns it off; a failed migration fails the build so the previous deployment keeps serving). Preview and local builds skip it.
   **So merging a branch to `main` is the moment its migrations reach production.** Take the §2 step 2 branch BEFORE that merge.
   Do not hand-edit a migration that has already been applied (`fix-migration-checksum.cjs` exists for the case where that already happened).
5. Run the baseline report (`pnpm finance:baseline`) against the **branch copy of the result** and compare it with the previous baseline: counts must not increase.
6. Keep the branch until the phase gate (§4 below) has passed and at least one full week has run cleanly, then ask the owner before deleting it.

## 2a. Merging P1-05 (`20261126130000_journal_model_immutability`)

Before the merge:
1. The integration suite has passed on the test branch.
2. Take a Neon branch of production named `pre-P1-05-<date>`. The free plan allows 10 branches and previews use them too, so check there is room.
3. Run on production (read-only). It must return 0, or the migration fails and rolls back:
   `SELECT count(*) FROM journal_lines WHERE NOT (debit >= 0 AND credit >= 0 AND debit <> 'NaN' AND credit <> 'NaN' AND (debit = 0 OR credit = 0) AND (debit > 0 OR credit > 0));`
4. Confirm `DIRECT_URL` is set for the Vercel production environment. If it is missing, the build only warns and skips the migration, and the new code
   cannot post any journal entry. Several routes only log that failure.
5. Merge when nobody is recording money.

After the merge:
- Check that `_prisma_migrations` shows the migration with `finished_at` set, then record one test posting and confirm it has an entry number.
- If the build failed on this migration, fix the cause, run `prisma migrate resolve --rolled-back 20261126130000_journal_model_immutability` against
  production (`DIRECT_URL`), and redeploy.
- The previous code keeps working against the new schema (I-18), except that a zero-amount line or a one-line entry is now refused. Redeploying
  it needs no database change.
- A script that deletes posted journal rows (for example a demo-data reset) is now refused (I-19).

## 2b. Merging P1-06 (`20261127090000_financial_register`)

P1-06 sits on top of P1-05: merging it also applies the P1-05 migration, so do §2a as well.

Before the merge:
1. The integration suite has passed on the test branch.
2. Run on production (read-only). Both accounts must be listed, or every payment will be refused (I-28); they should also be active:
   `SELECT code, "isActive" FROM chart_of_accounts WHERE code IN ('1000','4000');`

After the merge:
- `_prisma_migrations` shows both migrations with `finished_at` set.
- Record one small real payment. It must have a row in `financial_transactions` with a `TXN-` number, status `POSTED`, and a journal entry.
- If the build failed on this migration, fix the cause, run `prisma migrate resolve --rolled-back 20261127090000_financial_register` against production
  (`DIRECT_URL`), and redeploy.
- The previous code keeps working against the new tables. Redeploying it needs no database change; payments it records have no register row.
- A script that empties the journal with `TRUNCATE` must now empty `financial_transactions` in the same statement, because of the new foreign key.

## 2c. Merging P1-07 to P1-09 (`20261128090000_posting_exceptions`, `20261128150000_staff_loan_claims`)

Before the merge:
1. The integration suite has passed on the test branch.
2. Run on production (read-only). It must return no row, or the second migration stops and the build fails:
   `SELECT "staffId", count(*) FROM staff_loans WHERE status IN ('APPROVED','DISBURSED','REPAYING') GROUP BY 1 HAVING count(*) > 1;`
   (No row on 2026-11-29.)
3. Make sure one budget line covers each category and period. On 2026-11-29, 2026/2027 PROCUREMENT term 1 had three; those approvals will be refused.
4. Accounts `1000`, `2000`, `2100`, `4300` and `5000` to `5900` as used by expenses exist and are active, or approvals, fine payments and payroll locks are
   refused. (All present on 2026-11-29.)
5. Someone other than the requester can approve fine waivers (a second library-role person, or the super user).

After the merge:
- `_prisma_migrations` shows both migrations with `finished_at` set.
- Approve one small expense: it must have a `financial_transactions` row, status `POSTED`, and a journal entry.
- After the next daily run (04:00 UTC, 06:00 in Malawi) the Finance page lists records with no journal entry (75 on 2026-11-29: 69 paid library fines,
  6 fee payments). **Do not post them by hand**; that is the historical repair (§4).
- If the build failed on a migration, fix the cause, run `prisma migrate resolve --rolled-back <migration folder name>` against production (`DIRECT_URL`), and
  redeploy. If the loan migration stopped on duplicate loans, someone must decide which loan is right; the migration changes none.
- The previous code keeps working against the new schema, except that approving a second active loan is refused. Redeploying it needs no database change.

## 2d. Merging P1-10 to P1-13 (`20261130090000_financial_audit_log`)

Before the merge:
1. The integration suite has passed on the test branch, including `financialAudit.itest.ts` and `integrityMonitor.itest.ts`.
2. The migration only adds a table, functions and triggers; it changes no existing data. It is safe to run twice. The previous code ignores the table.
3. **Do not switch on `finance.v2.permissions` as part of this merge.** First give everyone who does finance work a Finance account (Part 5 §1.5); payroll
   needs two such people (SoD-08). With the flag off, access is as before.
4. Nothing may truncate `financial_audit_log` (the trigger refuses it). Restores and test resets must not list it in a TRUNCATE.

After the merge:
- `_prisma_migrations` shows the migration with `finished_at` set.
- Record one small payment: a row appears in `financial_audit_log` with `seq` and a hash.
- After the next daily run (04:00 UTC) the Finance page may list integrity findings (INV-01, 02, 06, 07, 08) beside the missing-journal items. INV-02 will list
  every invoice that used advance credit until P3-04: that is a real mismatch, not a fault of the checker. **Do not repair them by hand** (§4).
- If the build failed on the migration, fix the cause, run `prisma migrate resolve --rolled-back 20261130090000_financial_audit_log` against production
  (`DIRECT_URL`) and redeploy. The previous code keeps working against the new schema; redeploying it needs no database change.

## 2e. Merging P2-01 to P2-03 (`20261202090000_chart_of_accounts_v2`, `20261202100000_account_mappings`, `20261202110000_financial_accounts_registry`)

Before the merge:
1. The integration suite has passed on the test branch, including `chartOfAccounts.itest.ts`, `accountMappings.itest.ts` and `financialAccounts.itest.ts`.
2. Do the rolled-back trial (§2) of all three on a branch of production data. They are additive: new columns with defaults, three new enums, new tables,
   triggers and checks. M03 **inserts** accounts that do not exist (existing codes, names and balances are untouched) and backfills flags and sections on the rows
   already there. M04 inserts 47 mapping rows. All three are safe to run twice. The previous code ignores the new columns and tables.
3. **Check the trial for TRG-06 on real data:** it refuses a journal line on a heading, and only accounts the migration marks as headings are affected. If any
   existing posting rule uses one of them, the trial will say so on the first post; none should.
4. Do **not** switch on `finance.v2.accountsRegistry` as part of this merge. With it off, every posting uses the codes it always used and the chart, map and
   registry can be read but not changed. Before switching it on: set `FINANCE_DATA_KEY` and `FINANCE_FINGERPRINT_KEY` in the host (`finance-data-key.md`),
   and review the Posting map screen with Finance and High Rank.
5. Nothing may delete from `financial_accounts` or change or delete `financial_account_revisions` (triggers refuse it). Test resets must not list them in a
   DELETE; `TRUNCATE ... CASCADE` of `chart_of_accounts` or `financial_accounts` in a restore must be done knowingly.

After the merge:
- `_prisma_migrations` shows all three with `finished_at` set.
- `SELECT count(*) FROM chart_of_accounts WHERE "statementSection" IS NULL` is 0; `SELECT count(*) FROM account_mappings WHERE status = 'ACTIVE'` is 47;
  `SELECT count(*) FROM financial_providers` is 9; `financial_accounts` is empty.
- Record one small payment: it posts to the same accounts as before.
- If the build failed on a migration, fix the cause, run `prisma migrate resolve --rolled-back <folder>` against production (`DIRECT_URL`) and redeploy.
  The previous code keeps working against the new schema.

## 2f. Merging P2-04 to P2-07 (`20261204000000_financial_periods`, `20261204010000_financial_source_opening_balance`, `20261204020000_opening_balances`, `20261204030000_invoice_number_counter`)

Order matters; they run in the folder order. All four are additive and safe to run twice.

Before the merge:
1. The integration suite has passed on the test branch, including `invoiceNumbering.itest.ts` (written, never run), and the rolled-back trial (§2) has been done on a
   branch of production data.
2. M05 creates `financial_periods`, `account_period_balances` and two triggers (a period's dates never change and one that is not OPEN cannot be deleted; a journal entry going
   from draft to posted must carry the period that holds its date, and not a CLOSED one). It touches no existing row. The previous code ignores it and keeps posting.
3. `20261204010000` only adds a value to an enum. It has to be its own migration; do not merge it into the next one.
4. `20261204020000` adds `opening_balances` and, on `financial_accounts`, a unique index, a foreign key and a guard: `openingEntryId` and `openingBalanceDate`
   cannot change once set. A restore or test reset that deletes journal entries must also clear `opening_balances` and `financial_accounts` (the integration
   TRUNCATE lists already do).
5. `20261204030000` adds an AFTER INSERT trigger on `invoices` and backfills `sequence_counters` for key `INV` from the invoice numbers that exist
   (format `INV-YYYY-n`). Check afterwards that for every year the counter is greater than the highest number issued that year.
6. Nothing in this merge changes posting while `finance.v2.accountsRegistry` is off. Invoice numbering uses the counter at once (it is not behind a flag);
   the number format is unchanged.

Switching `finance.v2.accountsRegistry` on (a separate step, not part of the merge):
- **Generate the current fiscal year first** (Settings → Finance → Periods; choose the start month on the first generation, it cannot be changed afterwards).
  With the flag on, a posting to a date that no period covers is refused. Generate the next year when the screen warns about uncovered months; the daily job
  also does it 60 days before the last period ends. The setting is cached: allow a minute after generating before testing.
- Set `FINANCE_DATA_KEY` and `FINANCE_FINGERPRINT_KEY` (see 2e and `finance-data-key.md`) before Finance registers accounts.
- Opening-balance evidence goes to the **finance** bucket, folder `evidence` (new prefix `finance_evidence`). Check the bucket exists and the application's
  storage credentials can write there. Nothing was uploaded to a real bucket in testing.

After the merge:
- `_prisma_migrations` shows all four with `finished_at` set.
- `SELECT count(*) FROM financial_periods` is 0 and `opening_balances` is empty until Finance acts.
- `SELECT "key", "scope", "nextValue" FROM sequence_counters WHERE "key" = 'INV'` has one row per invoice year.
- Generate one invoice: its number is the next one in that year, with no gap.
- If the build failed on a migration: fix the cause, `prisma migrate resolve --rolled-back <folder>` against production (`DIRECT_URL`), redeploy. The previous code
  keeps working against the new schema, except that an invoice created by the old code does not move the counter by itself (the trigger does, for numbers
  in the `INV-YYYY-n` format).

## 2g. Merging P7-01 (`20270110000000_financial_source_account_transfer`, `20270110010000_account_transfers`)

Both are additive and safe to run twice. The first only adds `ACCOUNT_TRANSFER` to an enum and has to stay its own migration. The second adds two enums, the table
`account_transfers` and a guard trigger. No existing row is touched, and the previous application version never reads the new table.

Before the merge: the integration suite has passed on the test branch, including `accountTransfers.itest.ts` (written, never run), and the rolled-back trial (§2) has been done.

Switching "Cash control" on (`finance.v2.reconciliation`, a separate step, not part of the merge). It does nothing unless `finance.v2.accountsRegistry` is on as well.
**Do not switch it on until Phase P7 is complete** (statements, reconciliation, cashbook).
- **Create a cheque clearing account first** (Settings → Finance → Payment accounts: category Clearing, method Cheque, the receiving uses). From the moment the switch is on,
  a cheque can only be received into a clearing account, so with none a cheque receipt cannot be recorded.
- Give the Transfers use to every account money moves between (bank, wallets, cash boxes, the cheque clearing account).
- Set each wallet's settlement account, delay in days and expected charge; the "Settle to" shortcut reads them.
- `finance.transfer.approvalThreshold` is 0: every transfer waits for High Rank.

After the merge: `_prisma_migrations` shows both with `finished_at` set, and `SELECT count(*) FROM account_transfers` is 0.

### 2g (continued). Merging P7-02 (`20270110020000_financial_source_reconciliation`, `20270110030000_statement_imports`)

Both are additive and safe to run twice. The first only adds `RECONCILIATION` to an enum and has to stay its own migration. The second adds five enums, the column `financial_accounts.statementMapping` (empty), four tables and three guard triggers.
No existing row is touched, and the previous application version never reads the new tables or column.

Before the merge: `reconciliation.itest.ts` has passed on the test branch (written, never run), and the rolled-back trial (§2) has been done.

When cash control is switched on (after all of Phase P7):
- Statements are imported per bank or mobile money account; the first import of an account asks for the column choice, then remembers it.
- `reconciliation.matchDateWindowDays` is 3 (days either side of a statement line within which a single movement of the same amount is matched by itself).
- An account with a statement line not yet matched cannot be archived.

After the merge: `_prisma_migrations` shows both with `finished_at` set, and `SELECT count(*) FROM statement_imports` is 0.

### 2g (continued). Merging P7-03 (`20270110040000_reconciliation_signoff`)

Additive and safe to run twice. Adds one enum, the table `reconciliations`, one function and the lock triggers on `statement_lines`, `reconciliation_matches`, `reconciliation_adjustments`, `statement_imports` and `financial_transactions`. It also replaces two existing guard functions (`statement_lines_guard`, `statement_imports_guard`) with versions that do the same plus one more refusal.
No existing row is touched. The previous application version never creates a reconciliation, so the new triggers never fire for it (nothing is locked until a reconciliation is approved).

Before the merge: the rolled-back trial (§2) has been done, and `reconciliation.itest.ts` has passed on the test branch.

When cash control is switched on:
- Finance sends each statement for approval; a different High Rank person approves, which locks it.
- A locked statement and the movements it counts cannot be changed or reversed until High Rank reopens it with a reason.
- Reconciliations show in the Approvals inbox.

After the merge: `_prisma_migrations` shows it with `finished_at` set, and `SELECT count(*) FROM reconciliations` is 0.

### 2g (continued). Merging P7-04 (`20270110050000_financial_source_cash_count`, `20270110060000_cash_counts`)

Both are additive and safe to run twice. The first only adds `CASH_COUNT` to an enum and has to stay its own migration. The second adds one enum, the table `cash_counts` and a guard trigger.
No existing row is touched, and the previous application version never reads the new table.

Before the merge: the rolled-back trial (§2) has been done, and `cashCounts.itest.ts` has passed on the test branch (written, never run).

When cash control is switched on:
- Finance counts a cash box with a witness. A count that differs from the books waits for High Rank, who may not be the counter or the witness; approving posts the difference to Reconciliation Differences.
- A cash box with a count waiting cannot be archived.
- Every cash box needs a custodian before it can go live (unchanged).

After the merge: `_prisma_migrations` shows both with `finished_at` set, and `SELECT count(*) FROM cash_counts` is 0.

### 2g (continued). Merging P7-05 (`20270110070000_payment_dispute`)

Additive and safe to run twice. It adds three empty columns to `payments`, a check that a DISPUTED payment has a reason, a time and a person (added NOT VALID, so it cannot fail on old rows), and a small index. No existing row is touched, and the previous application version ignores the new columns.

Before the merge: the rolled-back trial (§2) has been done, and `paymentVerification.itest.ts` has passed on the test branch (written, never run).

When cash control is switched on:
- Finance can mark a recorded payment as disputed (with a reason) and clear it later. The payment keeps paying the invoice. Families do not see the dispute.
- New receipts carry a line saying the receipt records the payment and is not proof the bank has settled it.

After the merge: `_prisma_migrations` shows it with `finished_at` set, and `SELECT count(*) FROM payments WHERE "verificationStatus" = 'DISPUTED'` is 0.

## 2h. Merging P8-03 (`20270111000000_period_close_guards`)

Additive and safe to run twice. One transaction. It adds a check that a reopen record says who and why (added NOT VALID, so no old row is scanned and none can fail), replaces the function behind the period guard trigger so that a closed month cannot go back to open without a reopen time, person and reason, and adds a second trigger that freezes the saved month-end balances (`account_period_balances`) while their month is closed. No existing row is touched. The previous application version never closes or reopens a month, so it is not affected.

Before the merge: the rolled-back trial (§2) has been done on a Neon branch, and `periodClose.itest.ts` and `ledgerStatements.itest.ts` have passed on the test branch (both written, never run).

Switching on: there is no new switch. The statements and the Control Centre are shown by permission, and the checklist items for reconciliation, receivables and payroll are marked "not in use" while the matching switch (accounts registry, receivables, payroll) is off. Nothing changes for users until a High Rank person opens Settings, Finance, Periods and starts closing a month. **Before the first close:**
- Reconcile every live bank and mobile money account to the month end (Cash & banks, Reconciliation). While the accounts registry is off, the item is shown as not in use.
- Look at the Control Centre: no open serious problem should remain, and the trial balance and balance sheet should both say balanced.
- Remember that closing locks the month for everyone, including direct database changes. Reopening needs a reason and only the latest closed month can be reopened.
- The five payments with no ledger entry are repaired in P9; until then the "no open serious problems" item may block the close of the month they belong to. Mark them as seen only if you accept that.

After the merge: `_prisma_migrations` shows it with `finished_at` set; `SELECT count(*) FROM account_period_balances` is 0 until the first close.

## 2i. Merging P9-01 (`20270112000000_repair_scan_reports`)

> **Removed on 2027-01-01:** the historical repair and the accrual cutover are no longer in the app (migration
> `20270123000000_remove_historical_repair`). What this section says about running them is history only.

Additive and safe to run twice. One transaction. It creates the table that keeps repair scan reports, a check that each report has a 64-character hash and is a JSON object, and a trigger that refuses UPDATE, DELETE and TRUNCATE on that table (`REPAIR_REPORT_KEPT`). No existing table or row is touched, and the previous application version does not know the table.

Before the merge: the rolled-back trial (§2) has been done on a Neon branch, and `repairScan.itest.ts` has passed on the test branch (written, never run).

Switching on: there is no new switch. Finance (and High Rank, to read) see Accounting, Repair. Running a scan only reads the books and writes its own report and one audit entry. **Before the first scan on production:** take a branch named `pre-P9-01-<date>` (§4). Scans do not need the freeze; applying a repair does.

Because a kept report cannot be deleted, a scan run by mistake stays on the list. That is intended: the list is the record of what was looked at and when.

After the merge: `_prisma_migrations` shows it with `finished_at` set; `SELECT count(*) FROM repair_scan_reports` is 0 until the first scan.

## 2j. Merging P8-05 and P8-06 (three migrations: `20270113000000`, `20270113010000`, `20270113020000`)

Merge P9-01 (§2i) first: this branch is built on top of it. All three are additive and safe to run twice. They add accounts 1400, 1410, 4950, 4960, 5500, 5510, 1210, 2400, 5310 and 5930 and their mapping keys, new tables for the fixed-asset policy, register, disposals, depreciation runs, the inventory costing policy, valuation entries and goods-received-not-invoiced lines, a delete guard on the fixed-asset tables and an append-only guard on valuation entries. The first migration adds three values to `FinancialSourceType` and is deliberately alone; do not combine it with the others. No existing row is changed.

Before the merge: the rolled-back trial (§2) on a Neon branch for **all three**, and `fixedAssetsAndStock.itest.ts` passed on the test branch (written, never run). Then `SELECT revision, label, status FROM fixed_asset_policies` and the same for `inventory_policies` must each show one ACTIVE default row.

Switching on: there is no new switch. Fixed assets work as soon as the code is live. **Stock valuation only runs while `finance.v2.expenses` is ON** and does nothing while it is off.

Before relying on either:
1. **The accountant confirms the defaults** (Fixed assets, Policy; Stock value, Costing policy). Finance proposes a revision; High Rank approves it. Until then both screens say the figures are not confirmed.
2. **Existing assets** are put on the register by Finance (Fixed assets, Register, "Put an asset the school already has on the register"), approved by High Rank. Depreciation does not start for an asset until it is approved.
3. **Opening stock** is valued by High Rank (Stock value, Opening valuation). Take a Neon branch named `pre-P8-06-<date>` first (§4); this posts to equity.
4. **First depreciation run:** preview the month, read it with the accountant, then post. Months are posted in order.

Because the supplier-invoice approval now splits its debit side, check the first few invoices after the merge: an invoice for an asset above the threshold should show Dr 1400 on its journal entry, and an invoice for received stock should show Dr 2400.

After the merge: `_prisma_migrations` shows all three with `finished_at` set; `SELECT count(*) FROM fixed_asset_records` and `... FROM inventory_valuation_entries` are 0 until the first approval.

## 2k. Merging P9-02 (`20270114000000_repair_source_types`, `20270114010000_repair_batches`)

> **Removed on 2027-01-01:** the historical repair and the accrual cutover are no longer in the app (migration
> `20270123000000_remove_historical_repair`). What this section says about running them is history only.

- Both only add: two source types, three tables, one nullable column (`expense_budget_allocations.repairBatchId`), and guard functions replaced so that an approved batch can write (I-748). No existing row changes on deploy.
- Nothing is repaired by deploying. To repair: Finance runs a scan and prepares a batch; High Rank approves it; take a Neon branch `pre-P9-02-<date>` (§4); Finance applies it, typing that branch name; read the checks shown on the batch.
- If a result is wrong, High Rank reverses the batch from the same screen. Restore from the branch only if reversal is refused, and only the owner authorises a restore (§6).
- Class B (P9-03) needs no migration. Order: class A first; then RB-1, RB-2 and RB-3; then RB-4 and RB-5; then RB-6 to RB-8. Scan again before each step, and take a new branch before each apply.
- RB-6 to RB-8 need the bank or mobile-wallet statement or voucher for each line ticked (§5). Leave a line unticked if there is no proof; it stays on the list, and for tax and pension the control-account report keeps showing the difference.

## 2l. Merging P9-05 (no migration)

- Code only. Nothing is moved by deploying.
- To move legacy cash: Finance runs a scan, then prepares a class B batch with a line per payment account (amount, day, statement or cash-count reference) and attaches the evidence. High Rank approves; take a Neon branch (§4); Finance applies it, naming the branch.
- Do class A and RB-1 to RB-8 first: they also post to account 1000.
- Set an account's opening balance **before** moving legacy cash to it, or leave the opening balance out. Afterwards it is refused on any day when legacy cash held money (I-781).
- What no statement or count supports stays on account 1000.

### 2m. P9-06 enforcement (`20270115000000_p9_06_enforcement`)
Branch the database first. The migration swaps one unique constraint for a partial index, rewrites a few demo
scholarship rows, validates constraints and re-creates four foreign keys (brief table locks). It is one transaction and
safe to run twice. The previous app version keeps working against it, so rolling the app back needs no database change.

### 2n. P9-07 corrections (`20270116000000_p9_07_corrections`)
Branch the database first. The migration only adds: one table and two enum values. It is safe to run twice. The
previous app version keeps working until a correction is approved; after that it cannot read the reversed expense or the
journal's register row, so do not roll the app back past this release. Fix forward.

## 3. Rolling a migration back

Because migrations are additive, the first response to a problem is **to switch the module's flag off**
(Settings, Finance, Feature rollout: Finance proposes, High Rank approves). Version 1 code then runs again
against the same database.

Restoring the database from the branch or snapshot is a last resort and loses everything written after it was
taken. Only the person named in §1 (4) may authorise it, and only after the owner has been told what would be lost.

Entries already posted under the new rules remain valid after a flag is switched off. They are not undone; they are
reconciled afterwards (plan Part 6 §7). Once version 2 postings exist, fixing forward is preferred to rolling back.

## 4. Freeze rules for the historical repair (P9)

> **Removed on 2027-01-01:** the historical repair and the accrual cutover are no longer in the app (migration
> `20270123000000_remove_historical_repair`). What this section says about running them is history only.

The repair (plan D-05, classes A, B, C) must run against data that is not moving underneath it.

1. **Announce a maintenance window** to Finance, High Rank and the Library in advance. The owner picks the date.
2. During the window **no money is recorded**: no payments, expenses, payroll runs, loan or fine changes, no bulk imports.
   Reading and reporting stay available.
3. **Take a branch** (§2, step 2) at the start of the window, named `pre-P9-<step>-<date>`.
4. Run the repair in **dry-run first**: the report of what would change is reviewed and signed by Finance and approved by High Rank.
5. Apply only the approved steps. Every adjustment is a new, auditable record; nothing posted is edited or deleted.
6. Run the baseline report again. Every class A item should be gone, every class B item should have its approved adjusting entry,
   and class C items should be listed for manual review with an owner.
7. Reopen the system only when High Rank has signed the window as closed.

## 5. Evidence to gather before the accrual cutover (P9-04 and OQ-02)

> **Removed on 2027-01-01:** the historical repair and the accrual cutover are no longer in the app (migration
> `20270123000000_remove_historical_repair`). What this section says about running them is history only.

Collected by Finance, not by the system: bank and mobile-wallet statements and a cash count dated at the cutover date,
so opening balances can be attested rather than assumed.

Order on the day, inside the freeze window of §4:

1. Switch on accounts registry, receivables, fines, payroll and loans (Settings, Finance, Rollout).
2. Scan; apply class A, then class B (RB-1 to RB-3, then RB-4 and RB-5). Nothing may be left waiting.
3. Take the backup branch. Accounting, Repair, Repair batches: check readiness, prepare the cutover.
4. High Rank reads the effect on every account and approves; Finance applies, naming the backup. Expect income
   (4000) to go down by what was already paid this financial year for a term that has not started: it is now
   deferred and comes back as income when the term starts (I-767).
5. Compare the control accounts. Once term fees are released or an old receipt is reversed, the cutover can no
   longer be reversed (I-775); going back then means restoring the branch.

## 6. Who does what

| Step | Does it | Approves |
|---|---|---|
| Create the branch or snapshot | Whoever the owner names in §1 (4) | n/a |
| Apply a migration | The implementer, after the branch exists | The owner authorises the deploy (plan D-29) |
| Switch a flag | Finance proposes | High Rank approves (never the proposer) |
| Restore from a branch | The person named in §1 (4) | The owner |
| Open or close the repair window | High Rank | The owner |
