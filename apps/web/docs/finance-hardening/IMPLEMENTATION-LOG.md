# Finance hardening: implementation log

[CHANGE TYPE]: NEW FILE (P0-05). Every task appends an entry here: what was done, files changed, decisions,
what remains, open questions. Newest entries at the bottom. Nothing in this log has been pushed or deployed
(plan D-29).

Entry template:

```
### <task id> <title>  (<date>)
Status: done | partly done | blocked
What was done:
Files:
Verification (what was run, what it showed):
Decisions (I-xx in DECISIONS.md):
Remains / open questions:
```

---

## Phase P0: Foundation (no behaviour change)

Session of 2026-11-24. Worked on a clone of `FAP5iVE/sms-malawi` at `d449520` ("docs: finance overhauling hardening plan documents").
Delivered as a zip and patch, not pushed.

### Pre-phase check V-12: repository against the audited commit  (2026-11-24)
Status: done.
The repository HEAD differs from the audited commit `5c816c0`. The finance files were diffed: the only changes are
MANEB models, email wording and other unrelated items. **No finance logic changed**, so Parts 1 to 6 still describe
the code accurately.
Also seen while here, and relevant to later phases:
- **V-01 (P1)** still true: `accountingService` posts through the global `prisma`, and `postEntry` checks `isPosted` outside its transaction.
- **V-13 (P1)** partly checked: a user with the `superUser` claim passes every `requireRole` gate. How `requirePermission` treats it
  was **not** checked and must be before P1-10. The flag routes below do not depend on this: the proposer-versus-approver check uses the real user id.

### P0-01 Integration-test harness  (2026-11-24)
Status: **done in code; not yet run against your Neon test branch.**
What was done: a real-Postgres test harness. `createTestDb()` creates a throwaway database, applies every migration with
`prisma migrate deploy`, and returns Prisma clients; `runConcurrently(n, fn)` runs `n` workers on separate connections released
together by a barrier; `failpoints` lets a test inject a failure at a named point; `teardown()` drops the database. The suites skip when
`TEST_DATABASE_URL` is not set, so plain `pnpm test` is unaffected. A new `integration` Vitest project runs `*.itest.ts` files one at a time.
Files: `src/server/__integration__/harness.ts`, `harness.itest.ts`; `vitest.config.ts` (new `integration` project); `package.json` (`test:integration`).
Run: `TEST_DATABASE_URL=postgresql://… pnpm --filter web test:integration`. Use the **direct** (non-pooled) connection string of a
throwaway branch; the role needs CREATEDB. The harness refuses to run if `TEST_DATABASE_URL` is the same database as `DATABASE_URL`.
Verification:
- Type-check and lint clean; the project loads and skips cleanly without a URL.
- Prisma's engine could not be downloaded in the working environment, so the harness itself has **not** been executed. What was proven directly
  in a local Postgres 16 instead: (1) all 30 migrations apply to a fresh database (117 tables); (2) two sessions locking one row with
  `SELECT … FOR UPDATE` ran strictly one after the other and the counter ended at 2, not 1; (3) `DROP DATABASE … WITH (FORCE)` removes it.
- Finding that shaped the design (I-06): seven migrations guard enum creation with `pg_type` lookups that ignore schemas. Applying the migrations to
  a new *schema* inside a database that already holds the app failed (`type "ResidenceType" does not exist`), so the harness creates a new *database*.
Remains: run `harness.itest.ts` once on the Neon test branch and record the result here.

### P0-02 Read-only baseline reconciliation  (2026-11-24)
Status: **done in code and verified on synthetic data; the real baseline has NOT been run** (needs a copy of production).
What was done: 46 read-only checks in 8 groups (ledger integrity, journal references, receivables, expenses and budgets, procurement,
library fines, payroll and loans, orphan references), each citing the plan finding it measures and the repair class it feeds (A, B, C, or information).
Output: a Markdown summary and a CSV of exceptions (ids and amounts only). Runs in a `REPEATABLE READ, READ ONLY` transaction and refuses to run
against `DATABASE_URL`.
Files: `tools/finance-baseline/{checks,report,run,fixture}.mts`, `tools/finance-baseline/__tests__/checks.test.mts`,
`src/server/__integration__/baseline.itest.ts`, `docs/finance-hardening/baseline/README.md`; `package.json` (`finance:baseline`, `finance:baseline:test`).
Run: `BASELINE_DATABASE_URL=postgresql://…copy… pnpm --filter web finance:baseline` (reports land in `docs/finance-hardening/baseline/`).
Verification:
- `pnpm finance:baseline:test`: 11 of 11 pass (read-only SQL only, three columns, no personal-data columns, exact cent maths, CSV quoting, fixture coverage).
- Against a local Postgres 16 with the repo's real schema: a synthetic fixture with planted defects was loaded, and **all 46 checks returned exactly the
  expected rows**; the returned records were inspected and are the intended ones. On an **empty** database all 46 return zero rows.
  In a `READ ONLY` transaction an `INSERT` is refused (`cannot execute INSERT in a read-only transaction`).
- One of my own checks was wrong at first (RC-05 would have flagged every overpaid invoice) and was corrected to subtract the credit an overpayment creates.
Remains / open:
- **Run it on a production copy** and attach the report. This is the P0 "done when" and sizes the repair work.
- A check reports; it does not decide the right figure. Several rely on matching a journal entry to its record by reference string, because the code stores
  no link (X-13). Two invoices whose ids share the same last 8 characters would be confused.
- LF-04 (several fines of the same kind on one borrowing, V-08) is only exercised for valid SQL in the fixture, not for detection, because a borrowing needs a book and a borrower to exist.

### P0-03 Feature flags and kill switches  (2026-11-24)
Status: **done in code; unit-tested; not yet exercised against a real database or in a browser.**
What was done:
- Ten flags, all **off** by default: `finance.v2.` + `ledgerEngine`, `accountsRegistry`, `receivables`, `expenses`, `payroll`, `loans`, `fines`, `reconciliation`, `reports`, `permissions`.
  (The first nine are Part 4 §1.8; `permissions` is the P1-10 flip in Part 5 §1.3.)
- `getFinanceV2Flags()` reads all ten in one cached read; `isFinanceV2(module, snapshot?)` answers from a snapshot so a request reads once. Anything other than the boolean
  `true` counts as off, so a bad value falls back to version 1.
- Settings, Finance, **Feature rollout**: shows each module ON/OFF, who changed it and when, and any change waiting for approval. **Finance proposes** (with a reason),
  **High Rank approves or rejects**, the proposer can never decide their own proposal, **Admin** sees it read-only. Approving flips the flag and clears the proposal in one
  transaction. Every step is audited (`finance.flag_proposed`, `finance.flag_approved`, `finance.flag_rejected`).
- The flags are not writable through any of the older settings routes.
- High Rank can now open Settings, Finance preferences, and sees only the Feature rollout tab (the General tab stays Admin and Finance, as before).
Files: `packages/shared/types/settings.ts`, `packages/shared/schemas/settings.ts`, `src/server/services/settingsService.ts`, `src/server/services/auditService.ts`,
`src/server/routes/settings.ts`, `src/components/settings/FinanceSettings.tsx` (now a shell with sub-navigation around the unchanged General form),
`src/components/settings/finance/FeatureRollout.tsx` (new, as Part 5 §4.1 allows), `src/app/(auth)/settings/page.tsx`,
`src/server/services/__tests__/financeV2Flags.test.ts`, `docs/security/endpoint-inventory.md` (regenerated, see below).
Verification:
- `financeV2Flags.test.ts`: 15 of 15 pass (defaults off; malformed value reads as off; snapshot avoids a second read; propose needs a reason and a known module; no-change proposals
  refused; one pending per module; proposer cannot decide; approve flips the flag, clears the proposal and records who and when; reject changes nothing; second decision refused;
  switch back off; a code path branching on the flag runs v1, then v2 after approval).
- Type-check clean; lint clean on every changed file.
- The row lock used for the proposals (`SELECT … FOR UPDATE` on `system_settings`) was proven in Postgres (P0-01 above); the service tests use an in-memory stand-in, so the lock is
  not yet exercised through Prisma.
- `docs/security/endpoint-inventory.md` is checked against the code by an existing test. It was **already out of date** before this work (that test failed on the untouched code), and the three new
  routes widen the gap. It was regenerated with the repo's own renderer. The regenerated file therefore also contains small updates for earlier,
  unrelated changes (guardian and ID-number routes).
Decisions: I-01 to I-04 (confirmed by the owner).
Remains: try it in a browser as Finance, High Rank and Admin; run on the Neon branch.

### P0-04 Backup and freeze procedure  (2026-11-24)
Status: **written; blocked on owner confirmation.**
Files: `docs/finance-hardening/runbooks/backup-and-freeze.md`.
Open: the owner must confirm the items in §1 of that runbook: branching and point-in-time restore on the current Neon plan, the retention window, any independent export, who may authorise a
restore, and **how production migrations are applied today** (the repository has no migrate script and the build does not run migrations).

### P0-05 Documentation scaffold  (2026-11-24)
Status: done.
Files: this log; `docs/finance-hardening/DECISIONS.md` (31 decisions D-01 to D-29 with D-01a and D-01b, and 18 open questions OQ-01 to OQ-18, wording copied from Part 1 by script, plus the six
implementer choices I-01 to I-06).
Remains: nothing for P0-05.

---

## Phase P0 gate

**Not passed.** Re-checked 2026-11-25 against the committed code (`ed714f9`). P0 is **complete as code and documents**
(P0-01, P0-02, P0-03, P0-05 done; P0-04 written) but its "done when" conditions still need things only the owner can supply
(Part 6 §2):
1. The first **real baseline report** from a production copy. **Open.** The report supplied on 2026-11-24 is
   `SYNTHETIC-demo-baseline-report.md`, generated from the planted-defect fixture, not from school data. It proves the 46 checks
   fire (45 report rows, LF-04 is clean as documented) and shows the report format. It sizes nothing and must not be filed in
   `baseline/` (see that folder's README).
2. The integration harness run once on the Neon test branch. **Open.**
3. The owner's answers in the P0-04 runbook §1. **Open.**
4. Owner authorisation to start P1 (plan D-29 governs any deploy). **Given 2026-11-24** ("start the next phase"), taken as
   authorisation to write P1 **code and tests only**. Nothing is applied to production: runbook §1 (1) and (2) must be
   answered before any P1 migration touches the production database.

## Pre-existing problems found (not caused by, and not fixed in, this work)

Reported so they are not mistaken for regressions:
- The unit project's setup file (`test/setup.ts`) imports `@testing-library/jest-dom`, which is **not declared** in `package.json`, so `vitest run --project unit` fails at startup in a fresh install.
  The plan forbids installing packages, so it was not added. Tests here were run with a throwaway config that omits that setup file.
- 14 existing tests fail identically with and without this work: `settings.actions.test.ts` (7, role `parent`), `guardianSchemaMigration.test.ts` (4), `assignmentService.test.ts` (1),
  `passwordResetService.test.ts` (1), `routeContract.test.ts` (1, gateway verbs against the CORS list).
- `pnpm docs:security` points at `scripts/generate-security-docs.mts`, which does not exist in the repository.
- `tools/hills/handler-inventory.mts --check` already reports other people's files as changed or new; the new `FeatureRollout.tsx` shows as "new" in it. The inventory was left alone so it does not absorb unrelated changes.

---

## Phase P1: Ledger core, immediate safeguards, permissions

Session of 2026-11-25. Worked on a clone of `FAP5iVE/sms-malawi` at `ed714f9` (the P0 commit). Not committed, not pushed.
Order of work follows Part 6 §3 (one task at a time).
Pushed 2026-11-25 on branch `finance-hardening/p1-01-money-utility`, applied on `main` at `9499ae6` (PR #2, Sentry fixes). That PR changed
`feeService.ts` only to build the Algolia search record (`toAlgoliaInvoice`) and let bulk generation defer indexing; it has no money arithmetic, so
it does not interact with P1-01. The new and related tests were re-run on the merged tree (28 files, 428 tests, all passing).

### Pre-phase check V-12: repository against the audited commit  (2026-11-25)
Status: done.
HEAD is `ed714f9`; the audited commit is `5c816c0`. Diffed the finance files (`accountingService`, `feeService`, `payroll*`,
`expenseApprovalService`, `budgetService`, `hrService`, `library*`, `bulkInvoiceService`, `routes/{finances,payroll,hr,library}`,
`schema.prisma`, shared finance schemas and permissions). **No posting, claim or permission logic changed.** What did change:
- `feeService.listStudentBillingStanding()` and `GET /finances/billing-standing`: a new **read-only** list (2026-11-24). It reads
  invoice balances with `Number(...)`; it moves no money and is left for the P3 receivables rewrite.
- `StaffProfile.payrollNo` removed from the schema and the HR routes (relevant to V-09 / OQ-17: staff payment-detail fields).
- Everything else is unrelated (MANEB, signatures, report cards, settings, student service).
Parts 1 to 6 still describe the code accurately.

### P1-01 Money utility and Zod money validators  (2026-11-25)
Status: **done in code; unit-tested; not run against a real database** (no schema change in this task).
What was done:
- `src/lib/money.ts` (new, justified in the file header): `money` (strict gate for outside values: at most 2 dp),
  `round2` (**half-up**), `add`, `sub`, `mul`, `percentOf`, `sum`, `min`, `max`, `nonNegative`, `compare`, `eq/gt/gte/lt/lte`,
  `isZero`, `allocate` (**largest remainder**, done in BigInt so the shares are exact), `toNumber`, `MONEY_MAX`, `MoneyError`.
  Comparisons have **no tolerance**.
- `packages/shared/schemas/finance.ts`: `moneyInput({min, max, allowZero, label})` and `hasAtMostTwoDecimals`. Now used by
  `RecordPaymentSchema.amount`, `PaymentAllocationSchema.amount`, `CreateExpenseSchema.amount`, `CreateLibraryFineSchema.amount`,
  `CreateFeeStructureSchema.amount`, `UpdateFeeStructureSchema.amount`. Existing wording ("Amount must be positive") is kept.
- `accountingService.ts`: line amounts rounded half-up to the cent before the balance test and before storing; balance deltas,
  the income statement, trial balance and ledger running balance are exact Decimals (converted to numbers once, at the end).
- `feeService.ts`: `computeInvoiceCharges` (subtotal, scholarship share, manual discount, credit), `recordPayment` (duplicate guard,
  allocation total, overpayment, line and invoice balances), `applyLatePenalties`, `repairMissingLatePenaltyLineItems`,
  `addInvoiceLineItem` and the billing-standing rounding helper now use the utility. Every `Math.round(n * 100) / 100` in the file is gone.
Files: `src/lib/money.ts`, `src/lib/__tests__/money.test.ts`, `src/lib/__tests__/moneyInput.test.ts`,
`src/server/services/accountingService.ts`, `src/server/services/feeService.ts`,
`src/server/services/__tests__/{feeService.money,accountingService.money}.test.ts`, `packages/shared/schemas/finance.ts`.
Verification:
- New tests: 63 (money 26, moneyInput 11, feeService 17, accountingService 9). All pass.
- Full unit suite (run with a config that omits `test/setup.ts`, see the pre-existing problems below): **1924 pass, 17 fail**; before this task
  1861 pass, 17 fail. The failing test names are **identical** before and after, so nothing regressed.
- The `feeService` tests were also run against the original `feeService.ts`: 8 of 17 fail there (one cent over an overpayment, 1.005 rounding,
  exact allocation limit, duplicate window by cent, rounded penalty, and others), so they do detect the old behaviour. Some of those 8 fail only
  because the old code hands Prisma a number where the new code hands a Decimal.
- `tsc`: no error in any file added or changed by this task. The 1,000-odd existing errors come from the Prisma client not being generated
  here (engine download blocked) and are unchanged in kind; two old implicit-`any` errors in these files disappeared.
- eslint: no error and no new warning on the changed files.
Decisions (I-07 to I-09 in DECISIONS.md, **confirmed by the owner 2026-11-25**): upper bound defaults to the column maximum; the 0.01 balancing tolerance is **kept** until P1-03;
exact comparisons now replace the money tolerances in `feeService`. Owner also accepted half-up at 2 dp as the working default for OQ-03 (still open for the accountant).
Behaviour changes a reviewer should know about (all follow from "no tolerance, exact cents"):
1. A payment that is **one cent over** a fee line's balance is now an overpayment (confirmation and a 0.01 credit). Before, up to 0.01 was ignored.
2. Allocations may not exceed the payment by even one cent. Before, 0.01 over was allowed.
3. The duplicate-payment guard treats amounts as the same only when equal to the cent (before: within 0.01).
4. A percentage scholarship is rounded to the cent first, so the line shares and the invoice total always agree. Before, the total used the unrounded figure.
5. A late penalty is rounded to the cent. Before it was an unrounded float written to three columns.
6. API clients that send an amount with more than 2 decimal places (or a float artefact such as `0.1 + 0.2`) are now refused with a clear message on the six fields above.
Remains / open questions:
- **OQ-03** (half-up versus bankers rounding, whether tambala are collected) is still open; half-up at 2 dp is the stated default and lives in one constant (`ROUNDING` in `money.ts`).
- The maximum per amount should come from settings (Part 3 §2.1); a shared schema cannot read settings, so callers with a lower business limit pass `max`. Wiring that is for the phase that adds the threshold settings (OQ-05).
- Other services still use float arithmetic and migrate with their phase, as the plan says: payroll, budgets, loans, library fines, `bulkInvoiceService`, `reportService`.
  `listStudentBillingStanding` still accumulates `Number(...)` totals before its final rounding.
- Not yet exercised in a browser: the client forms were not changed, but a form that sends more than 2 decimals will now see the validation message.

### P1-02 Transaction-aware accounting service  (2026-11-25)
Status: **code done; wiring unit-tested; the real-database proof is written but NOT yet run.** Branch
`finance-hardening/p1-02-transaction-aware-accounting`, stacked on the P1-01 branch.
What was done (`accountingService.ts`, modified in place; no new file):
- `createJournalEntry`, `postEntry`, `voidEntry` and `recordPaymentEntry` take an optional trailing `tx` (the client of the caller's open
  transaction, type `LedgerTx = Prisma.TransactionClient`). With `tx`, every read and write goes through it and no transaction is opened
  here, so the entry commits or rolls back with the caller's own writes. This removes the root cause of A1-F3 ("payment saved, journal lost")
  for callers that adopt it; the callers themselves are converted in P1-06/P1-08 (unchanged here: `feeService`, `payrollApprovalService`,
  `expenseApprovalService`, `routes/finances.ts`).
- Without `tx`, existing callers behave as before, except `postEntry`, `voidEntry` and `recordPaymentEntry` now run in **one transaction of their
  own** (an interactive transaction replaces the array form), so a failure partway no longer leaves an orphan draft (check LG-03) or a reversal
  that was created but not posted. `createJournalEntry` alone opens none (one nested create is already atomic).
- Reports (`getTrialBalance`, ledger, income statement) are untouched.
Tests:
- `src/server/services/__tests__/accountingService.tx.test.ts` (11, Prisma mocked): which client each call uses, that a caller's `tx` is the only client
  touched, that no transaction is opened when one is passed, and that the own-transaction path runs create and post inside one. Against the
  **old** service 8 of the 11 fail, so they detect the change. They prove wiring, not rollback.
- `src/server/__integration__/accountingService.itest.ts` (7, real Postgres, **not run**): commit with the caller; rollback undoes the entry, the balances AND a
  business write together; the entry is invisible to other connections until commit; void inside a caller transaction rolls back and commits with it;
  without a caller transaction, create+post commit together, and a posting failure (balance overflow on `Decimal(14,2)`) leaves no orphan draft.
  The test replaces the app's global Prisma client with one bound to the throwaway database and **throws if it is used outside it**.
- Full unit suite: 1937 pass, 17 fail; the 17 are the same pre-existing failures (identical names).
- `tsc` and eslint: nothing new beyond the untyped-Prisma noise (the client cannot be generated here). One genuine type error in the P1-01
  `feeService.money.test.ts` (a mock cast) was found and fixed in this branch.
Decision I-10 (DECISIONS.md): `tx` is the last parameter, not the first as the plan writes it.
Still open by design:
- The "already posted" check is not yet an atomic claim, and the 0.01 tolerance is still there: **P1-03**. Reversal is not yet once-only: **P1-04**.
- Balance updates still run in line order, not a fixed account order: P1-03 (deadlock avoidance).
- **Run the itest before relying on this** (`TEST_DATABASE_URL=… pnpm --filter web test:integration`) and record the result here.

### Neon facts observed through the connector (2026-11-25), runbook §1 partly answered
Read from the Neon API and one read-only query on a preview branch. **These are observations, not owner confirmations.**
- Project `sms-malawi` (`long-fire-80218178`), organisation on the **free plan**, Postgres 16, region aws-eu-west-2.
- §1 (1) Branches: **yes**. Vercel already creates a `preview/<git branch>` branch per pushed branch (including both P1 branches), each a copy of production data. Who may create one by hand: not checked.
- §1 (2) Point-in-time restore window: **history_retention_seconds = 21600, i.e. 6 hours**. A mistake found later than that cannot be restored from Neon itself. This makes a named pre-migration branch (§2 step 2) and a separate export (§1 (3)) more important, not optional.
- The `production` branch is flagged `protected: false` (it cannot be deleted because Vercel uses it).
- §1 (3) separate export, (4) restore authoriser, (5) how production migrations are applied: **still unanswered; owner to confirm.**
- Schema check on the P1-02 preview branch: `chart_of_accounts.balance`, `journal_lines.debit` and `credit` are `numeric(14,2)`, which is the premise of the overflow test in `accountingService.itest.ts`; accounts `1000` (ASSET) and `4000` (REVENUE) exist.
- The integration harness still has **not** been run: this build environment cannot reach the Prisma engine download or the Neon Postgres host. It needs a machine that can (your computer, or CI). Nothing was written to any Neon branch.

### P1-03 Atomic post claim, exact balancing, ordered balance updates  (2026-11-25)
Status: **code done; unit-tested; the real-database proof (T-03) is written but NOT yet run.** Branch
`finance-hardening/p1-03-atomic-posting`, stacked on the P1-02 branch.
What was done (`accountingService.ts`):
- **Atomic claim (A1-F1, A2-F2).** `postEntry` claims the entry with one conditional write,
  `updateMany where id AND isPosted = false`, and requires a row count of exactly 1. A second concurrent post waits on the
  first one's row lock, re-checks the condition when it commits, finds 0 rows and gets `ALREADY_POSTED` (409). Before, both read
  "not posted", both passed, and every balance moved twice. The claim uses `isPosted` because the `status` column arrives with P1-05.
- **Exact balancing (X-10).** The 0.01 tolerance is gone from `createJournalEntry`, and `postEntry` re-checks the stored lines
  exactly, so an old draft that is a cent out cannot be posted. Both fail as `UNBALANCED` (422). Amounts are still rounded
  half-up to the cent first (P1-01).
- **Ordered, atomic balance updates.** One write per account (net signed delta, exact `Decimal`, `increment`), accounts in
  ascending id, so two postings that touch the same accounts always lock in the same order and cannot deadlock.
- **Order inside `postEntry`:** read and validate, then claim, then move balances. Nothing after the claim can fail in JavaScript,
  so a caller that catches an error and keeps its own transaction cannot be left with a claimed entry whose balances never moved.
- `LedgerError` (`code`, `status`: `ALREADY_POSTED` 409, `UNBALANCED` 422, `NOT_FOUND` 404). The messages are the old texts.
  An uncaught posting error now carries a 4xx instead of a generic 500 (visible today only on payroll `lock`; the expense,
  mark-paid and library-fine routes catch posting errors and log them, unchanged).
Companion change (needed by the rule above): `payrollApprovalService.lock` computed deductions as `gross - net` in floats and
skipped the line when it was `<= 0.01`. At exactly 0.01 that left a 0.01 imbalance which only the old tolerance hid. Deductions
are now exact (`sub`) and the line is skipped only when there is nothing to book (decision I-11). Every other caller already
balanced by construction (same amount on both sides, or the mirror image in `voidEntry`).
Tests:
- `accountingService.post.test.ts` (13, Prisma mocked): the claim's condition, claim before any balance write, the loser gets 409 and moves
  nothing, ascending id order for any line order, one write per account with the exact net delta, one-cent imbalance refused on create and on
  post (before claiming), unknown entry 404.
- `payrollApprovalService.lockBalance.test.ts` (4): 0.01 deductions booked, float-unfriendly amounts exact, no deductions, net above gross refused.
  The 0.01 case fails against the old payroll code.
- Existing tests changed on purpose: the test that pinned the 0.01 tolerance (I-08) now pins that a cent imbalance is rejected;
  `postEntry` mocks read via `findUnique` and claim via `updateMany`; the per-line update expectation became per-account.
- `accountingService.itest.ts` (+4, real Postgres, **not run**): **T-03** six simultaneous posts of one draft, five rounds, exactly one
  success each, balances moved once; a deterministic version (A holds its transaction open after claiming, B must stay blocked, then loses with
  `ALREADY_POSTED`); 24 postings listing the same two accounts in opposite orders, none deadlock; a one-cent imbalance refused with nothing written.
- Full unit suite: 17 failed, 1954 passed. The 17 failures are the same pre-existing ones (same 9 files, none finance); 17 new tests pass.
  eslint clean; `tsc` adds only the untyped-Prisma noise.
Data check (read-only, on the P1-02 preview branch, a copy of production taken 2026-11-25 07:45 UTC): 1,012 journal entries,
**0 unbalanced** (1,011 posted, 1 balanced draft). Removing the tolerance blocks nothing that exists today.
Not done by design: reversal is not yet once-only (**P1-04**); callers still post outside their own transactions (P1-06, P1-08);
no migration was needed or written.
**Run before relying on it:** `TEST_DATABASE_URL=… pnpm --filter web test:integration`, then record the result here.
T-03 is the whole point of this task and mocks cannot prove it.

### First integration-harness run (2026-11-25, run by the owner on Windows)  -  FAILED, cause found and fixed
Result: `harness.itest.ts` 2 passed, 2 failed; `baseline.itest.ts` and `accountingService.itest.ts` (all 11 tests, including T-03) **skipped**
because their `beforeAll` failed. So **P1-02 and P1-03 are still not proven on a real database.**
Cause: `prisma/schema.prisma` declares `directUrl = env("DIRECT_URL")` and `prisma migrate deploy` prefers it. The harness overrode only
`DATABASE_URL`, so the migrations went to whatever `DIRECT_URL` points at and the throwaway `it_…` database stayed empty
("table public.chart_of_accounts does not exist"). Fix (this commit): the harness now sets `DIRECT_URL` as well, refuses to run when
`TEST_DATABASE_URL` equals `DIRECT_URL`, and checks that the schema really exists in the new database before any test runs.
What the run touched (checked through the Neon connector): the run used the **production branch's** endpoint. That is allowed by design (the harness
creates and drops its own database) and teardown left no `it_…` database behind. Production's latest applied migration is still
`20261123100000_user_signatures` (24 Nov), so **this run applied no migration to production**; whether `DIRECT_URL` pointed at production
could not be confirmed from here. Two `prisma_migrate_shadow_db_*` databases from earlier local `migrate dev` runs exist on the production branch;
they are harmless but can be dropped.
Going forward: use the dedicated Neon branch `itest-harness` (a copy of production taken 2026-11-25 19:46 UTC) for all harness runs.
Owner note 2026-11-25: all current data is demo seed data and may be reset freely; this removes the "do not touch existing data" worry for the
migrations and repairs in later tasks (the production-safety gates in the runbook still apply to a real go-live).

### Second integration-harness run (2026-11-25, owner, Neon branch `itest-harness`)  -  harness proven, accounting suites still unrun
Result: `harness.itest.ts` **4 of 4 passed**, so the DIRECT_URL fix works: migrations apply into the throwaway database, seeding works, two parallel
transactions serialise, teardown drops the database. `accountingService.itest.ts` failed in `beforeAll` ("Can't reach database server") and
`baseline.itest.ts` hit the 180 s hook limit, so **neither ran a test; P1-02 and P1-03 are still not proven on a real database.**
Causes (checked: the branch was healthy, 11 connections, no leftover `it_` database): (1) the branch compute had suspended and a Neon cold start
outlasts Prisma's 5 s default connect timeout; (2) `prisma migrate deploy` of 32 migrations over the network from a laptop takes well over 100 s
for every test file.
Fix (harness only): connections get `connect_timeout=30`; `createTestDb` first waits for the server to answer; the migrations now run ONCE per set of
migrations into a template database `it_tpl_<hash of the migration files>` (kept between runs, marked ready with a database comment, rebuilt if a build was
interrupted), and every test database is a server-side `CREATE DATABASE … TEMPLATE` copy of it; integration `hookTimeout` is 600 s for the one-off template build.
Template cloning was checked on Neon with a probe. The new code itself could not be run in the build environment; the next owner run is its first.
Housekeeping on `itest-harness`: two empty probe databases (`it_tpl_probe`, `it_clone_probe`) and two old `prisma_migrate_shadow_db_*` databases can be dropped.

### Third integration-harness run (2026-11-25, owner)  -  P0-02 proven; accounting tests failed on latency
`baseline.itest.ts` **47 of 47 passed** on a real Postgres: every baseline check reports exactly its planted defects (P0-02 verified).
`harness.itest.ts` 3 of 4 (the lock-serialisation test hit Prisma's default 5 s transaction limit). `accountingService.itest.ts` 4 of 11 passed
(void rollback, create+post without a caller transaction, **no orphan draft on a posting failure (LG-03)**, one-cent imbalance refused); 7 failed with
Prisma P2028 "transaction expired / unable to start" because each statement from the owner's laptop to Neon takes about a second. No assertion about
ledger behaviour failed. Fix (test code only): test clients get `transactionOptions` (30 s / 120 s), the file a 240 s timeout, drafts are created in parallel,
and the deterministic T-03 test now waits until `pg_stat_activity` shows a session blocked on a lock instead of sleeping.
**P1-02 and P1-03 remain unproven until the next run shows those 11 tests green.**

### Type-check fix: accountingService.money.test.ts  (2026-11-25)
Status: **done**. `pnpm --filter web exec tsc --noEmit` reported TS7006 (implicit `any`) twice in `postEntry > moves each balance by an exact Decimal delta`.
Cause: `h.prisma` is deliberately `any` (a mock), so `mock.calls.map((c) => ...)` had an untyped parameter and returned `any`, which left the next `.map((u) => ...)` untyped too.
Fix: a local `BalanceUpdate` type, `(c: unknown[])` on the first callback, and the result annotated as `BalanceUpdate[]`. Test logic and assertions are unchanged.
File: `src/server/services/__tests__/accountingService.money.test.ts`.

### P1-04 One-time reversal  (2026-11-26)
Status: **code done; unit-tested; the real-database proof (T-04) is written but NOT yet run.** Branch `finance-hardening/p1-04-one-time-reversal`,
stacked on the P1-03 branch. **Needs `prisma generate`** after pulling (the schema gained fields).
What was done:
- **Migration `20261126090000_journal_reversal_columns`** (first M02 piece): four NULLABLE columns on `journal_entries` (`reversalOfId`, `reversedAt`,
  `reversedByUid`, `reversalReason`), a UNIQUE index on `reversalOfId` (UQ-02) and a self foreign key (`ON DELETE RESTRICT`). Additive and idempotent,
  nothing read or rewritten. Written and checked against Prisma's own schema parser (and a broken copy is rejected), **never applied anywhere except by
  the test harness into throwaway databases.** `schema.prisma` has the matching fields.
- **`voidEntry(entryId, actorUid, reason, tx?)`**: reason is mandatory (trimmed, 1 to 500 characters, else `REASON_REQUIRED` 422). Inside one transaction it
  validates, then CLAIMS the original with `updateMany where id AND isPosted AND reversedAt IS NULL` (row count must be 1, else `ALREADY_REVERSED` 409),
  then creates the mirror with `reversalOfId` set and posts it. A duplicate `reversalOfId` (unique violation) is mapped to the same 409. `reversedAt`,
  `reversedByUid`, `reversalReason` are stored on the original. Everything that can be refused is refused before the claim.
- `payrollApprovalService.rollback` passes its existing `reason`. `LedgerError` gains `NOT_POSTED`, `ALREADY_REVERSED`, `REASON_REQUIRED`.
Tests: `accountingService.reversal.test.ts` (13, mocked: reason rules, claim condition and who/when/why, claim before create, mirror link, loser gets 409
and creates nothing, unique-index fallback, unposted, one-cent-out original refused before the claim, a reversal reversed once); existing voidEntry tests
updated for the new argument. `accountingService.itest.ts` +5, **not run**: **T-04** second reversal rejected and balances not reversed twice; six
simultaneous reversals give exactly one success and one mirror (3 rounds); the unique index alone refuses a second mirror with the claim bypassed;
who/when/why stored and mirror linked; no reason leaves everything unchanged; the rollback test also checks the original is not marked reversed.
Full unit suite: 17 failed, 1967 passed; the 17 are the same pre-existing failures (same 9 files, none finance). eslint clean; `tsc` adds nothing.
Not done by design: existing reversals (`VOID-` references, 1 in the demo data) are not linked to their originals, because `reference` is not unique
(885 distinct values in 1,013 entries) and matching on it would be a guess; that is the historical repair (P9). `status` (POSTED/REVERSED) arrives with P1-05, so the
claims use `isPosted` and `reversedAt`. The mirror is still dated now (caller-chosen dates arrive with the period rules).
**IMPORTANT (found while writing this task):** production migrations are applied by the production build (`tools/migrate-deploy.mjs`, added 2026-11-25).
**Merging a P1 branch to `main` applies its migrations to production.** The runbook is corrected. Take the pre-migration Neon branch before merging this one.
Preview builds skip migrations, so a preview of this branch lacks the new columns until a migration is run against it.

### P1-05 Journal model columns and immutability triggers  (2026-11-27)
Status: **code done; unit-tested; the SQL proven on local Postgres 16 and on a Neon test branch; the integration suite is written but NOT yet run.**
Branch `finance-hardening/p1-05-journal-immutability`, on `main` at `ac77473`. Not merged, so production is unchanged. **Needs `prisma generate`.**
What was done:
- **Migration `20261126130000_journal_model_immutability`** (rest of M02; one transaction, additive, safe to run twice):
  - four enum types; eight new columns on `journal_entries`, seven on `journal_lines`; table `sequence_counters`; indexes;
  - backfill of the new columns only: `status` from `isPosted`/`reversedAt`, `entryKind` REVERSAL where `reversalOfId` is set, `entryNumber`
    `JE-{year}-{000000}` in date order by Malawi year (counters initialised), `lineNumber`;
  - check `isPosted` ⇔ `status` ≠ DRAFT; **CHK-01** (one side only, above zero, not NaN);
  - **TRG-01** posted rows allow only the one POSTED → REVERSED change, reversed rows none, neither can be deleted; **TRG-02** no line can be added,
    changed or removed unless its entry is a draft; **TRG-03** posting needs at least two lines and exact debits = credits;
  - the database assigns entry numbers and line numbers.
- `accountingService`: `createJournalEntry` refuses fewer than two lines and any CHK-01 breach (`VALIDATION_ERROR` 400), stores `createdByUid` (X-09),
  `entryKind`, `lineNumber`, source and line dimensions; `postEntry` claims on `status = DRAFT`; `voidEntry` claims on `status = POSTED`, sets
  REVERSED, and the mirror is `entryKind = REVERSAL` with the original's source and dimensions.
- `payrollApprovalService`: because zero lines are now refused, a zero gross or net gets no line, a negative net pay is booked as a debit on
  salaries payable, and a run with nothing to book locks without a journal entry (a warning is logged); `rollback` matches (I-25).
- `tools/finance-baseline/fixture.mts` builds entries as draft, lines, post. Its two deliberately broken entries switch the entry trigger off for that one step.
Independent review before commit found five defects, all fixed and tested: negative net pay left a payroll run unable to lock; a REPEATABLE READ or
SERIALIZABLE poster with an old snapshot could post lines it had not seen; a caller-supplied entry number could block numbering for a year;
concurrent line inserts could get the same line number; `NaN` passed CHK-01.
Integration tests: 9 new cases in `accountingService.itest.ts`; the ledger is now emptied with `TRUNCATE` between tests (throwaway database only). **Not run.**
Verification:
- Unit: 33 failed, 2032 passed (2065), run with a throwaway config without the setup file. The failing test names are the same as on `main` at
  `dd3282a` without this work. 19 new unit tests.
- eslint clean on the changed files. `tsc`: 1005 errors against 994 at `dd3282a`; 5 come from `tools/r2/migrate-appwrite-to-r2.ts` (already on
  `main`), 6 from this work, all caused by the Prisma client not being generated here (3 enum imports, 3 implicit `any` in the integration test).
- `finance:baseline:test`, `hills:test`, `hills:contrast` pass. `hills:inventory:check` and `hills:ratchets` fail for files this task does not touch.
  `hills:logic-diff` flags the finance files as frozen or undeclared changes (expected for a finance task; no allowlist entry added).
- Local Postgres 16: backfill of old-shaped data left old columns unchanged; second run changes nothing; 84 of 84 trigger checks; 48 of 48 two-session
  checks (including REPEATABLE READ and SERIALIZABLE); data holding a zero line makes the whole migration roll back; all 34 migrations apply to an
  empty database; the baseline checks give the same results on the old and new fixture (46 of 46).
- **V-03, Neon branch `itest-harness`, 2026-11-27:** the P1-04 and P1-05 statements plus checks, inside one transaction that was rolled back.
  1,013 entries and 2,062 lines; entry, line and balance fingerprints unchanged; 1,012 POSTED and 1 DRAFT; no duplicate or missing numbers; ten forbidden
  operations refused; schema fingerprints equal to the local ones; the branch was read afterwards and is unchanged. This ran the SQL through the Neon API,
  **not** through `prisma migrate deploy`; the first integration-harness run covers that.
Production, read-only, 2026-11-27 (nothing written):
- The P1-04 migration is applied (finished 2026-11-26 08:30:07 UTC). P1-05 is not. 1,013 entries, 2,062 lines, **0 CHK-01 violations**.
- Payments `cmwwtsqgj0001jp07bhd9jid1` (97,900) and `cmwwuwtub0001jn07eekpslkv` (200,000) have **no journal entry**; the latest entry is dated
  2026-11-25 11:19 UTC. The cause is not confirmed (possibly posting failed while the code was ahead of the schema). For the owner to check; P9 repair covers it.
Files: the migration folder; `prisma/schema.prisma`; `accountingService.ts`; `payrollApprovalService.ts`; six service test files;
`accountingService.itest.ts`; `tools/finance-baseline/fixture.mts`; these documents.
Decisions (I-xx in DECISIONS.md): I-15 to I-26.
Not done by design: the check that an account is active and postable (P2-01); callers filling `sourceType`/`sourceId` (P1-06); foreign keys for
`financialTransactionId` and `periodId` (P1-06, P2-05); reports still read `isPosted`; linking old reversals to originals (P9).
Remains / open questions:
- **Run the integration suite** against the `itest-harness` branch and record the result here. It covers P1-02 to P1-05, none yet shown fully green.
- Before merging, follow the runbook (§2 and §2a): merging applies the migration to production.
- `postEntry` computes balance changes from the lines read before its claim. Nothing edits draft lines today; manual journals must re-read after the claim.

### P1-06 Financial register, idempotency, unit of work  (2026-11-28)
Status: **code done; unit-tested; the SQL proven on local Postgres 16; the integration suite is written but NOT yet run; no Neon trial; no independent review.**
Branch `finance-hardening/p1-06-to-p1-13`, on top of the P1-05 commit `0607c6e`. Not merged, so production is unchanged. **Needs `prisma generate`.**
What was done:
- **Migration `20261127090000_financial_register`** (first part of M01; one transaction, additive, safe to run twice): tables `financial_transactions`
  (the register), `idempotency_records`, `job_runs`, `financial_evidence`; five enum types; **UQ-04** (source type, source id, event), **UQ-05**
  (transaction number), **UQ-06** (scope, key), one job run per name and window; **CHK-17** (a posted row names its journal entry); amount not
  negative and not NaN; foreign keys, including `journal_entries.financialTransactionId`; the database assigns `TXN-{year}-{000000}`; **TRG-06**
  makes evidence append-only. No existing row is written. `sequence_counters` is reused from P1-05, not created again.
- **`server/lib/financialUnitOfWork.ts`** (new): `runFinancialTransaction` (claim the idempotency key, do the work, store the answer, in one
  transaction), `FinancialError` with codes, `financialIdempotency` and `replayAwareStatus` for routes. Database connection failures answer
  503 `RETRYABLE`; nothing is retried by the server.
- **`services/financialRegisterService.ts`** (new): `record`, `markPosted`, `postRegistered`, `recordAndPost`, `reverseAndPost`.
- `accountingService`: entries can carry `financialTransactionId`; `voidEntry` accepts the reversal's register link; the payment posting rule is now
  `paymentPostingPlan` (same lines as before).
- **Payment recording** (`feeService.recordPayment`, `POST /finances/payments`) now writes the payment, allocations, credit, invoice balances, register
  row, journal entry and account balances as **one transaction** (closes A1-F3 for payments). A repeat with the same key returns the first answer, with
  no second receipt or log. The route also has the existing Redis `idempotent()` filter.
- `sendError` returns `code` and `details` for finance and ledger errors; `idempotency-core` answers carry `code` too.
- Screen side: the record-payment action keeps one key per invoice until the server confirms it, and explains a key reused with different details
  (`lib/api-client.ts`, `hooks/useFinances.ts`). No visual change.
Verification:
- Unit: 33 failed, 2071 passed (2104), run with a throwaway config without the setup file. The failing test names are the same as on `main` at
  `dd3282a` without this work. 39 new unit tests.
- eslint clean on the changed files. `tsc`: 1011 errors against 1005 after P1-05 (7 new, 1 gone); the new ones are all caused by the Prisma client not
  being generated here.
- `finance:baseline:test`, `hills:test`, `hills:contrast` pass. `hills:inventory:check` and `hills:ratchets` fail with the same output as before this
  task. `hills:logic-diff` flags the finance files (expected; no allowlist entry added).
- Local Postgres 16: all 35 migrations apply to an empty database; this migration runs a second time without error and leaves data unchanged; on
  data upgraded from the old shape the P1-05 checks still pass (84 of 84 trigger, 48 of 48 two-session) and 39 of 39 new register checks pass,
  including the key lock and 40 concurrent transaction numbers without a gap; `schema.prisma` against the database: 22 comparisons, no difference.
- Production, read-only, 2026-11-28: the latest applied migration is P1-04's; accounts `1000` and `4000` exist and are active; nothing written.
- Vercel preview build of commit `6baf467`: success (it generates the Prisma client and builds with type errors enforced; it does not migrate).
Integration tests: `financialRegister.itest.ts` (new, 10 cases, including **T-02**); `accountingService.itest.ts` now also empties the register between
tests. **Not run.**
Files: the migration folder; `prisma/schema.prisma`; `server/lib/financialUnitOfWork.ts`; `server/services/financialRegisterService.ts`;
`accountingService.ts`; `feeService.ts`; `server/routes/finances.ts`; `server/lib/sendError.ts`; `lib/idempotency-core.ts`; `lib/api-client.ts`;
`hooks/useFinances.ts`; tests `financialUnitOfWork.test.ts`, `financialRegisterService.test.ts`, `actionKeys.test.ts`, `feeService.money.test.ts`,
`financialRegister.itest.ts`, `accountingService.itest.ts`; these documents.
Decisions (I-xx in DECISIONS.md): I-27 to I-36.
Not done by design: other money actions still post the old way (expense approve and mark-paid, library fine pay, payroll lock and rollback move to the
register in P1-08); the retry queue for entries that could not be posted (P1-07); no job deletes expired idempotency records; nothing uploads
financial evidence yet.
Remains / open questions:
- **Run the integration suite** on the `itest-harness` branch (it covers P1-02 to P1-06) and record the result here.
- Neon rolled-back trial of this migration, as done for P1-05.
- Before merging, follow the runbook (§2, §2a, §2b): merging applies the migrations to production.

### P1-07 Posting exceptions and recovery worker  (2026-11-29)
Status: **code done; unit-tested; the SQL proven on local Postgres 16; the integration cases are written but NOT run; no Neon trial; no independent review.**
Branch `finance-hardening/p1-06-to-p1-13`. P1-07, P1-08 and P1-09 are **one commit** (owner's instruction of 2026-11-28). Not merged. **Needs `prisma generate`.**
What was done:
- **Migration `20261128090000_posting_exceptions`** (next part of M01; one transaction, additive, safe to run twice): three enum types, table
  `posting_exceptions`, one unresolved row per fingerprint (partial unique index), a closed row names who and when, an accepted row has a note. No row is written.
- **`services/postingRecoveryService.ts`** (new): the queue (list, acknowledge, resolve or accept); "Retry now" and a worker for register rows in
  `PENDING_POSTING` / `POSTING_FAILED` with a stored posting plan (5 attempts, waits of 15, 60, 360 and 1440 minutes, then CRITICAL); a check that **lists**
  payments, expenses, expense settlements, paid fines and locked payroll runs with no journal entry. Nothing is posted for those (P9, D-05).
- Routes: `GET /finances/exceptions`, `POST /finances/exceptions/:id/acknowledge` and `/resolve`, `POST /finances/transactions/:id/retry-posting`.
- The daily cron runs `posting-recovery`; `runJobOnce` (in `financialUnitOfWork.ts`) stops overlapping runs.
- Screen: the Finance page shows "N items need attention", by kind, to Finance, Admin and High Rank. Nothing when there is none.
Decisions: I-37 to I-42. Not done by design: the list screen and its actions (Control Centre, P8-04); other exception kinds (P1-13 onward).

### P1-08 Claims on every read-then-update  (2026-11-29)
Status: as P1-07.
What was done:
- **Migration `20261128150000_staff_loan_claims`** (additive, one transaction, safe to run twice): `staff_loans.disbursedByUid` and **UQ-16** (one
  APPROVED, DISBURSED or REPAYING loan per staff member). It **stops, changing nothing**, if a staff member already has two.
- Expense **approve**: claim, budget, register row, journal entry and (for an override) the audit row in one transaction. **Mark paid**: one transaction.
  A posting failure now refuses the action; before, the record changed and the entry was silently missing.
- **Budget guard**: more than one covering budget line is `AMBIGUOUS_BUDGET`; none is `NO_BUDGET` unless High Rank gives a reason. The Expenses tab asks
  High Rank for it.
- Library **fine payment** moved into `libraryWorkflowService.payLibraryFine` (claim and posting together). Waiver request, approval and rejection are claims.
- **Late penalties**: one transaction per invoice with a claim, once per school day (`job_runs`).
- **Payroll** submit, approve, return: claims. Lock and rollback: register rows `RECOGNITION:vN` / `REVERSAL:vN` with the journal entry in the same transaction.
- **Staff loans**: request (staff row locked), approve, reject, disburse, repay. **Asset advances**: reconcile and write off.
- Routes answer refusals with their status, message and code. The money actions listed in I-48 take an `Idempotency-Key`; their screens send one per
  record (`apiAction` in `lib/api-client.ts`) and reload after a refusal.
Decisions: I-43 to I-49.
Behaviour changes to expect: mark-paid of an expense that is not approved answers 409 (was 400); an approval with two covering budget lines or none is
refused; disbursing records who did it; a second daily penalty run does nothing.

### P1-09 Fine bypasses closed  (2026-11-29)
Status: as P1-07.
What was done:
- `PATCH /library/fines/:id/clear` and `PATCH /finances/library-fines/:id/waive` answer **410 `GONE`** with guidance. `libraryService.clearFine` is kept, unused by routes.
- Library ledger: "Mark paid" became **Send to Finance**; "Waive" became **Request waiver**. Finance's library fines tab: "Request waiver".
- A fine now becomes PAID only through the guarded pay route, and WAIVED only through an approved waiver request.
Decisions: I-50.

### P1-07 to P1-09 files and verification  (2026-11-29)
Files: both migration folders; `prisma/schema.prisma`; services `postingRecoveryService` (new), `auditService`, `budgetService`, `expenseApprovalService`,
`libraryWorkflowService`, `feeService`, `payrollApprovalService`, `hrService`, `assetService`, `approvals/hrAdapters`; `lib/financialUnitOfWork`;
`jobs/latePenaltiesJob`; routes `finances`, `library`, `payroll`, `hr`, `assets`, cron `daily-tasks`; `lib/api-client`; hooks `useFinances`, `useLibrary`,
`usePayroll`, `useHR`, `useAssets`; screens `finances/page`, `library/page`, `ExpensesTab`, `LibraryFinesTab`, `MyLibrary`; shared `schemas/finance` and
`types/api`; tests (new: `postingRecoveryService`, `financeClaims`, `financeClaimRoutes`, `ExpensesTab.budgetOverride`, `financeClaims.itest`; updated:
`approvalParity`, `payrollApprovalService.lockBalance`, `feeService.money`, `actionKeys`; `harness.ts` gains `patient()`); these documents.
Verification:
- Unit: **33 failed, 2185 passed (2218)**, run with a throwaway config without the setup file. The failing test names are the same as before this work.
  114 tests added. Removing six key guards one at a time made at least one test fail each time.
- eslint clean on the changed files under `apps/web` (the two files in `packages/shared` are outside its base path). `tsc`: 1030 errors against 1006
  before (25 new, 1 gone); all new ones are missing Prisma types or implicit `any` that follows from them. The check also found two audit entries with the
  wrong metadata shape in the new service; fixed.
- `finance:baseline:test`, `hills:test`, `hills:contrast` pass. `hills:ratchets` output is unchanged. `hills:inventory:check` failed before and now also lists
  the screens and hooks changed here (not regenerated). `hills:logic-diff` flags the finance files (expected; no allowlist entry added).
- Local Postgres 16: all 37 migration folders apply to an empty database; both new ones run twice; data in the old shape upgrades unchanged; the UQ-16 guard
  stops on duplicate loans and leaves no column or index; the new constraints refuse bad SQL; two sessions behaved as intended for loan approval, row
  claims, repayments, the staff lock, listing the same problem and the job claim; the missing-journal queries, run from the real service, listed exactly the
  expected records. `schema.prisma` agrees with the database for the new table, enums and column.
- **Not run:** the integration suite (including `financeClaims.itest.ts`, 24 cases, with **T-06**); anything through a real Prisma client; the screens in a browser.
Production, read-only, 2026-11-29 (nothing written):
- Migrations through `20261127090000_financial_register` are applied (P1-05 and P1-06 are in `main`).
- No staff member has two active loans. Accounts 1000, 2000, 2100, 4300, 5000, 5100, 5200, 5300 and 5900 exist and are active.
- **2026/2027 PROCUREMENT term 1 is covered by 3 budget lines**, so such approvals will be refused until one line remains.
- The missing-journal queries find **69 paid library fines (MWK 199,350.00)** and **6 fee payments (MWK 1,355,400.00)**; no expense or payroll run. No
  entry on account 4300 exists. Five payments have no entry; one (`cmuml84x300d1ig6or6ywygy1`, 210,500) has an entry still in DRAFT. They include
  `cmwwtsqgj0001jp07bhd9jid1` (97,900) and `cmwwuwtub0001jn07eekpslkv` (200,000). The Finance banner will show these after the first run.
Remains / open questions:
- **Run the integration suite** on the `itest-harness` branch (it covers P1-02 to P1-09) and record the result here.
- Neon rolled-back trial of the two new migrations; independent review of P1-06 to P1-09; screen check on the preview.
- Only the library role holds `finance.waiveFine` and `library.waiveFine`, and nobody approves their own request: a waiver needs a second library-role
  person or the super user. Until P1-10 the library role can also record a fine payment through the Finance route.
- Before merging, follow the runbook (§2 and §2c): merging applies the migrations to production.

### P1-10 Permission alignment  (2026-12-02)
Status: written and unit-tested; **not merged, not run against a real database or in a browser.** All of P1-10 to P1-13 is in one commit by the owner's
instruction.
What was done:
- `packages/shared/types/permissions.ts` has the Part 5 §1.3 keys and the role mapping, `FINANCE_GATES` and `canPassFinanceGate`. `verifyPermission.ts`:
  `requireFinancePermission` and `mayDoFinance`. `GET /settings/finance/access` tells the screens what the signed-in person may do (`useFinanceAccess()`).
- Routes `finances`, `payroll`, `hr` (loans), `library` (fines), `assets` (advances) and `settings` use the gates. With `finance.v2.permissions` **off**
  they answer exactly as before; the new rules apply only when it is on.
- `lib/selfReview.ts`: SoD rules and `assertSegregation`, refusing inside the transaction (`SEGREGATION_VIOLATION`, 403). Applied to fine payment and waiver
  (SoD-07, SoD-14), loan disburse (SoD-05, SoD-14), advance reconcile and write-off, payroll lock (SoD-08) and expense approval.
- Screens hide or disable what the person may not do, only while the flag is on (`offers(gate, before)`).
Decisions: I-51 to I-53.
What the owner must know before switching the flag on:
- Everyone who does finance work needs a **Finance account** (Part 5 §1.5). Admin is refused finance writes; High Rank cannot record payments.
- SoD-08 (payroll) needs **two** finance people: the one who submits cannot lock.

### P1-11 Financial audit  (2026-12-02)
Status: as P1-10.
What was done:
- Migration `20261130090000_financial_audit_log`: table `financial_audit_log`, append-only (TRG-05) with a hash chain computed by triggers. Errors
  `AUDIT_APPEND_ONLY` and `AUDIT_CHAIN_BROKEN`. No foreign keys on purpose; the table must never be in a TRUNCATE list.
- `auditService.recordFinancial(tx, …)`, `verifyFinancialAuditChain`, `maskForAudit`, `canonicalJson`, `logAfterCommit`, request context. The row is the **last**
  write of the transaction, under the school-wide audit lock (lock order is written in `financialUnitOfWork.ts`).
- Wired into fee payment and invoices, expense approval and payment, budget, installments, library fines and waivers, loans, advances, payroll
  (run, submit, approve, lock, rollback), posting recovery and `PATCH /settings/finance` (now one transaction, all or nothing).
- The general `AuditLog` stays as an after-commit mirror.
Decisions: I-54, I-55.
Not covered (listed so nobody assumes it is): procurement requisition and order, budget commit/reserve/consume, invoice notes, receipt and payslip file keys,
`markOverdueInstallments`, the missing-journal scan, chart seed, budget remap in `mappingService`, the dead `libraryService.clearFine`.
The verifier exists but is **not scheduled**, and cannot see rows cut off the end of the chain.

### P1-12 Retry policy  (2026-12-02)
Status: as P1-10.
What was done:
- `lib/prisma.ts`: `withRetry` is documented as for reads and idempotent work only. Money services use the unit of work, which never retries on the server;
  a 503 `RETRYABLE` tells the screen to send again with the same key.
- `useRunPayroll` sends a key per month (`payroll-run:Y-M`); `useBulkGenerateInvoices` per year, term and class for real runs (a preview sends none).
Decisions: I-56.

### P1-13 Integrity checker v1  (2026-12-02)
Status: as P1-10.
What was done:
- New `integrityMonitorService.ts`: twelve read-only, set-based rules for INV-01, 02, 06, 07 and 08, written to the posting-exception queue (fingerprint
  `INV:<rule>:<id>`). An accepted problem is left alone; a repaired one is closed by `system:integrity-monitor`; nothing is closed when a rule hit its
  2,000-row limit or failed. Runs with the daily tasks, at most once per hour (`job_runs`). `postingRecoveryService.closeBySystem` is now exported.
- Tests: `integrityMonitorService.test.ts` (also proves every rule only reads), `integrityMonitor.itest.ts` (the P0-02 planted-defect fixture; 14 findings
  expected; rerun, accept and repair; records the application writes raise nothing; an entry written around the register is listed).
Decisions: I-57, I-58.
Proof on a local Postgres 16 with a temporary test (since removed): the P0-02 checks LG-01 to LG-04, JR-01, JR-02, RC-02, RC-04, RC-06, RC-07, PR-02 and
LF-02 are listed, and RC-01, EX-01, LF-01 and PR-01 through the P1-07 scan; a second run lists nothing new; accept, update and close work.
Not covered by v1 (they belong to later invariants): the other P0-02 checks (RC-03, RC-05, RC-08 to RC-14, EX-02 to EX-07, PO-*, LF-03, LF-04, PR-03 to
PR-09, OR-*, LG-05). Comparisons are exact. INV-02 lists every invoice that used advance credit until P3-04 (a real mismatch today).

### Independent review of P1-06 to P1-13  (2026-12-02)
A separate agent read the work and traced the code. It found sound: the server money paths and lock order, no loss of access with the flags off, the
migrations (apply to an empty database and run twice), the integrity SQL and its itests. Findings and what was done:
1. **High** (P1-06, payments already live; extended by P1-08 and P1-12): a key kept after a lost answer could make a later, identical payment, repayment or
   payroll lock return the old result while the screen said "recorded" and nothing was saved. **Fixed:** the client reads `Idempotent-Replay` /
   `Idempotent-Replayed`; a replayed answer releases the key and is shown as "This was already recorded earlier, so nothing new was added", with the
   screens refreshed (`ReplayedActionError`, `apiAction`, `useRecordPayment`, `QueryProvider`; `Idempotent-Replay` is now an exposed header). I-59.
2. **Medium** (P1-13): INV-06.entry would have listed expense, fine and payroll entries posted between the P1-06 and P1-08 deployments. **Fixed:** payment
   entries are held to the first register row, other entries to the first register row of another kind; checked on local Postgres and added to the itest. I-58.
3. **Medium** (before this work): two allocation rows for the same fee on one payment corrupted it. **Fixed:** `RecordPaymentSchema` rejects a repeated
   `lineItemId`. I-60.
4. **Medium, left for its planned task:** adding a line to an invoice reads the invoice outside the transaction, so a payment made at the same moment can be
   lost (X-20, **P3-05**); the student credit is written as an absolute value read outside the transaction (X-18, **P3-04**). The new audit row for such a change
   can therefore carry a stale "before". Not changed here.
5. **Low** (P1-10): with the permissions flag on, a Finance user could record repayments on their own loan. **Fixed:** SoD-14 in `recordLoanRepayment` (only
   when a person acts; the payroll run is not one).
Not examined by the reviewer: most of the screens, the unit tests themselves, the bodies of the `financialRegister` and `accountingService` itests, the old
application against the new schema, these documents, the installment and budget-window services.
Seen, not finance, **not changed**: `studentService.createFromApplication` wraps a create that cannot safely be repeated in `withRetry`. If the commit
succeeded but the answer was lost, the retry can collide on the login id and end by removing the new student's login (with no login account, a duplicate
student can be created). It should be looked at separately.

### P1-10 to P1-13 files and verification  (2026-12-02)
Files: migration `20261130090000_financial_audit_log`; `prisma/schema.prisma`; `packages/shared` (`types/permissions`, `schemas/finance`); services
`integrityMonitorService` (new), `auditService`, `postingRecoveryService`, `approvalHubService`, `feeService`, `expenseApprovalService`, `budgetService`,
`installmentService`, `libraryWorkflowService`, `hrService`, `assetService`, `payrollApprovalService`, `payrollService`, `settingsService` callers;
`lib/selfReview` (SoD), `lib/financialUnitOfWork`, `lib/prisma`, `lib/api-client`, `lib/api-app`, `middleware/verifyPermission`, `sendError`; routes `finances`,
`payroll`, `hr`, `library`, `assets`, `settings`, cron `daily-tasks`; hooks `useFinances`, `usePayroll`, `usePermissions`; `QueryProvider`; the finance, library,
payroll and HR screens; regenerated security documents; tests (new: `financeAccess`, `financeSegregation`, `financialAudit`, `integrityMonitorService`,
`moneyRetryKeys`, `financialAudit.itest`, `integrityMonitor.itest`; updated: `financialUnitOfWork`, `actionKeys`, `moneyInput`, route contract tests,
`financeClaims.itest`); these documents.
Verification (last run 2026-12-02, after the review fixes):
- Unit: **32 failed, 2291 passed (2323)** with the throwaway config. The 13 failing files are the same as before this work; **no new failing test name**
  (baseline at `c3272b7`: 33 failed, 2185 passed).
- `tsc`: 1077 error lines against 1030; every new line is a missing Prisma type or an implicit `any` that follows from it (the client is not generated here).
  The Vercel build, which generates the client, is the real type check.
- eslint clean on the 78 changed files under `apps/web`; Prisma-key check: 754 files, 124 models, 0 findings.
- `hills:test`, `finance:baseline:test`, `hills:contrast` pass. `hills:ratchets` output unchanged. `hills:inventory:check` failed before and still does (it
  lists more changed screens; not regenerated). `hills:logic-diff` says "needs review" for the finance files (no allowlist entry added).
- **Not run:** the integration suite (owner), P1-13 on a copy of production data (its "done when"), the Prisma type check, the screens in a browser.

### Screen check list for the owner  (P1-10 to P1-13)
With `finance.v2.permissions` **off** (as now), nothing should look different except where marked.
1. Finance, Invoices: record a payment. It says "Payment recorded", and the balance updates. Record the same payment again at once: it is a **new** payment (the key
   was released).
2. Turn the browser offline just after pressing "Record payment", turn it back on and press again: you should see "This was already recorded earlier, so nothing new
   was added" and the payment listed once.
3. Payment form: put the same fee in two allocation rows. The form must refuse it ("Each fee can be allocated only once").
4. Payroll: run a month, lock it, roll back, run again. Each step works; the second run is a new run.
5. Finance page: the banner "N items need attention" lists the old records with no journal entry; after the next daily run (04:00 UTC) integrity findings
   appear in the same list (accept one with a note: it stays accepted).
6. Library: a fine goes to Finance ("Send to Finance"); Finance records the payment; "Request waiver" asks a second person.
7. Switch the flag on **in the preview only**: an Admin account cannot record payments; a High Rank account cannot record payments; the same Finance
   person cannot submit and lock one payroll run; the borrower cannot record a repayment on their own loan.
8. Settings, Finance: save a change; the audit entry is written with it. A change that fails changes nothing.

## Phase P2: Chart of accounts and the payment-accounts registry

All of P2-01 to P2-03 is in one commit by the owner's instruction (no commit between sub-phases). Branch `finance-hardening/p2-01-to-p2-03`, **not pushed**.
Everything below is **written and unit-tested; the integration suite, the Prisma type check and the screens in a browser have not been run.**

### P2-01 Chart of accounts v2  (2026-12-02)
What was done:
- Migration `20261202090000_chart_of_accounts_v2`: enum `StatementSection`; columns `isSystem`, `isPostable`, `parentId`, `statementSection`, `deactivatedAt`;
  the 46 accounts of Part 3 §5.1 inserted only where missing (existing accounts keep their names and balances) and backfilled; TRG-06 refuses a journal line on
  a heading (`LEDGER_ACCOUNT_NOT_POSTABLE`); checks: no own parent, deactivated-consistent (added **after** the backfill, see "Found by running it").
- `packages/shared/constants/chartOfAccounts.ts` is the one list (chart, ranges, posting-map keys). `chartOfAccountsSeed.test.ts` parses the migration SQL and
  fails if SQL and TypeScript disagree.
- `chartOfAccountsService`: list, get, create, update, deactivate, reactivate. A system account cannot be renamed, retyped or switched off; switching off needs
  zero balance, no draft lines, no active child, no ACTIVE or PENDING mapping, no live payment account. Codes in the cash, bank, mobile-money and clearing
  ranges belong to the registry (P2-03).
- `accountingService` refuses postings to a heading (`ACCOUNT_NOT_POSTABLE`) or a switched-off account (`ACCOUNT_INACTIVE`); `voidEntry` is allowed to use a
  switched-off account (it reverses history).
- Routes `/finance-ledger/chart…`; Settings → Finance → "Chart of accounts" screen.
Decisions: I-61, I-62.

### P2-02 Posting map  (2026-12-02)
What was done:
- Migration `20261202100000_account_mappings`: enum `AccountMappingStatus`, table `account_mappings`, the 47 initial ACTIVE rows (the codes the application
  always used), UQ-22 (one ACTIVE and at most one PENDING per key, partial unique indexes), a history trigger (no delete; key and account never change; a
  decided row never goes back to PENDING), and `fee_structures."revenueMappingKey"` (nullable, format-checked).
- `accountMappingService`: `createMappingResolver(tx)` (flag off: legacy codes, **no database read**; flag on: the ACTIVE mapping, `NOT_CONFIGURED` if missing
  or unusable); propose and decide (SoD-13 for everyone, claim-then-act, supersede first).
- `expenseApprovalService`, `libraryWorkflowService`, `payrollApprovalService` and `feeService` ask the resolver for their accounts instead of constants.
  `postingRecoveryService` is **unchanged** (it still names the legacy codes).
- Routes `/finance-ledger/mappings…`; Settings → Finance → "Posting map" screen. A fee structure can name its revenue key.
Decisions: I-63, I-64.

### P2-03 Payment-accounts registry (backend)  (2026-12-03)
What was done:
- Migration `20261202110000_financial_accounts_registry`: enums `FinancialAccountCategory`, `FinancialAccountStatus`, `FinancialAccountUse`; tables
  `financial_providers` (9 suggested names), `financial_accounts`, `financial_account_revisions`. The database holds: the code `FA-001…` (counter `FA`, given
  on insert, never changes, nor does the category); UQ-20 (one ledger account per payment account); UQ-21 (one live registration per number, partial unique index
  on the fingerprint); a live account has an approver who is not the creator; a bank or wallet account past draft has its number; TRG-08 (no delete); TRG-09
  (the ledger account is an ASSET that takes postings); TRG-10 (the ledger link cannot move once the ledger account has lines); an archived account is read-only;
  revisions are append-only.
- `lib/fieldCrypto.ts`: AES-256-GCM (`FINANCE_DATA_KEY`, optional `FINANCE_DATA_KEY_PREVIOUS`), keyed fingerprint (`FINANCE_FINGERPRINT_KEY`), number
  normalisation and masking. A missing key means NOT_CONFIGURED, never plain text. Runbook: `runbooks/finance-data-key.md`.
- `financialAccountService`: create (with its ledger account, or an existing free asset account), edit, submit, approve or send back, deactivate, activate,
  archive (with blockers), pending changes, revisions, masked reads, the audited details call, duplicate pre-check, and the selectable list.
- Routes at `/finances/financial-accounts…` (own file `routes/financeAccounts.ts`), all writes need `finance.v2.accountsRegistry`.
- `.env.example` has the three new settings. `assertRegistryOn` moved into `accountMappingService` and is shared by both routers.
- No screen yet: the registry screens are P2-04, and the payment forms do not use `/selectable` yet (P2-05).
Decisions: I-65 to I-72.

### P2-01 to P2-03 files and verification  (2026-12-03)
Files: migrations `20261202090000_chart_of_accounts_v2`, `20261202100000_account_mappings`, `20261202110000_financial_accounts_registry`; `prisma/schema.prisma`;
`packages/shared` (`constants/chartOfAccounts` new, `schemas/finance`, `types/permissions`); services `chartOfAccountsService`, `accountMappingService`,
`financialAccountService` (new), `accountingService`, `expenseApprovalService`, `libraryWorkflowService`, `payrollApprovalService`, `feeService`;
`lib/fieldCrypto` (new), `lib/financialUnitOfWork` (3 error codes), `lib/api-app`; routes `financeLedger`, `financeAccounts` (new), `finances`; hook
`useFinanceLedger`; screens `ChartOfAccounts`, `PostingMap`, `FinanceSettings`; regenerated `docs/security/endpoint-inventory.md`; tests (new: `chartOfAccountsService`
32, `chartOfAccountsSeed` 11, `accountMappingService` 26, `financialAccountService` 43, `fieldCrypto` 17, and three `.itest.ts` files; updated: `financeAccess`,
`accountingService`, `feeService.money`, `harness.ts` comment); these documents.
Verification (2026-12-03):
- Unit: **32 failed, 2425 passed (2457)** with the throwaway config. The failing tests are **exactly the same names** as the baseline (13 files); no new failure.
  (Before P2: 32 failed, 2291 passed.)
- Local Postgres 16: all 41 migrations apply in order to a fresh database; the three P2 migrations apply **twice** without error; every rule in the P2-03
  list above was provoked and refused with its own message (also the self-parent, deactivated-consistent, TRG-06 and the mapping history rules for P2-01 and P2-02),
  and a legacy database with real rows kept every name and balance. Every column of the six touched models in `schema.prisma` matches the database.
- `tsc`: only the missing-Prisma-type noise (no generated client here) plus one `accountMappingService.ts(183)` line that follows from it; the Vercel build is the
  real type check. eslint clean on the new and changed files under `apps/web`.
- Mutation check on the service tests: removing the duplicate pre-check makes `refuses the same number…` fail; the tests do catch regressions.
- **Not run:** the three integration suites (owner), `prisma validate` / `format` / `migrate diff` (engine blocked), the migration on a Neon branch, the screens in
  a browser, `docs:security` through its own script (the script file is not in this checkout; the same renderers were run and the two files rewritten),
  a real deployment with `FINANCE_DATA_KEY` set.
- Found by running it: M03 first added the deactivated-consistent check before the backfill, which failed on rows already switched off. Fixed by adding it after.
  While designing archive, the "live account has an approver" check refused archiving a draft that was never approved; it now allows ARCHIVED.
  The type check found that the update schema inherited a required `displayName`, which would have refused every edit that did not repeat it; fixed.

### Screen check list for the owner  (P2-01 to P2-03)
With `finance.v2.accountsRegistry` **off** (as now), nothing should look different, except that Settings → Finance has two new items.
1. Settings → Finance → Chart of accounts: the list shows the 46 accounts; headings are marked; nothing can be edited while the registry flag is off (it says why).
2. Settings → Finance → Posting map: 47 keys, each pointing at the account the application always used.
3. Record a payment, an expense payment and a payroll run exactly as before: same accounts, same amounts.
4. Switch the flag on **in the preview only**: add an account to the chart, propose a map change as one Finance person, approve it as a High Rank person (the same
   person cannot), post an expense and see it land in the new account; then try to post with a key whose account you switched off and read the refusal.
5. Registry API (no screen until P2-04): with the flag on and `FINANCE_DATA_KEY` set, create a bank account, submit it, approve it as someone else, and read
   `/api/finances/financial-accounts/selectable?use=RECEIVE_STUDENT_PAYMENTS`. The number shows as `••••1234`; only `/details` shows it in full.

### P2-04 Payment Accounts UI  (2026-12-04)
What was done: Settings → Finance → **Payment Accounts** (sub-navigation entry, `?view=accounts`). List grouped by Bank, Mobile money, Cash, Clearing with search and
filters (kind, bank or operator, status), masked number, ledger account, status chip, ledger balance, "Last reconciled" (shows "Not yet", P7). Category-adaptive add and
edit form (bank, mobile money, cash with custodian picker, clearing) with the duplicate pre-check as soon as a number is typed. Submit for approval; review (full diff of a
draft or a pending change) with approve or send back; deactivate and activate with a reason; archive with the blockers listed in words; history with who and when;
the masked number with an audited "Show number" (hides again after 30 seconds) for people with the details right; the opening-balance entry point. "Finance data key not set" is a plain message
(`NOT_CONFIGURED`), not a crash. Drafts and pending changes also appear in the Approvals hub.
Files: `components/settings/finance/PaymentAccounts{,Shared,Form,FormModel,Facts,Dialogs,Detail}.tsx` (new), `hooks/useFinancialAccounts.ts` (new),
`components/settings/FinanceSettings.tsx`, `hooks/useApprovals.ts`, `server/services/approvals/{registry,registryAdapters}.ts` (adapter new), `packages/shared/constants/approvals.ts`,
`financialAccountService.ts` (two view fields, `listTransactions`), `routes/financeAccounts.ts` (`GET /:id/transactions`, revision author names).
Tests: `PaymentAccounts.test.tsx`, `registryAdapters.test.ts` (new).
Decisions: I-73 to I-76.
Remains: the picker `/selectable` is not yet used by the payment forms (P3-03, P4-03). Reconciliation status is a placeholder until P7.

### P2-05 Financial periods  (2026-12-04)
What was done: migration `20261204000000_financial_periods` (enum, `financial_periods`, `account_period_balances`, `journal_entries.periodId`, guard on periods, TRG-04).
`financialPeriodService`: `resolvePeriodForPosting` (called by `accountingService.postEntry` for every posting), `assertDateOpen`, generation from the fiscal-year setting
(`finance.fiscalYearStartMonth`, OQ-04), `getPeriodOverview`, `ensureUpcomingPeriods` (daily job). Routes `GET /finance-ledger/periods`, `POST /finance-ledger/periods/generate`;
gates `period.view`, `period.generate`. Screen Settings → Finance → **Periods** (years, months with open or lock marks, generate with a confirmation, warning for uncovered months).
**Flag:** the existing `finance.v2.accountsRegistry`; no new flag was added. Flag off: the resolver returns without reading anything and posting is exactly as today.
Files: migration; `schema.prisma`; `financialPeriodService.ts` (new); `accountingService.ts`; `financialUnitOfWork.ts` (code `PERIOD_CLOSED`); `routes/financeLedger.ts`;
`app/api/cron/daily-tasks/route.ts`; `hooks/useFinanceLedger.ts`; `FinancialPeriods.tsx` (new); `FinanceSettings.tsx`; `packages/shared` (permissions, settings types and schema, `GeneratePeriodsSchema`).
Tests: `financialPeriodService.test.ts` (new); period cases in `accountingService.post.test.ts`; the five `accountingService*.test.ts` files mock the service.
Decisions: I-77 to I-82.
Remains: close, soft close and reopen, and filling `account_period_balances` (P8-03); closed dates disabled in date pickers (needs the close).

### P2-06 Opening balances  (2026-12-04)
What was done: migrations `20261204010000_financial_source_opening_balance` (enum value) and `20261204020000_opening_balances` (table with CHECKs: not zero, decided says who,
approved is posted, not your own approval; one live request per account; guard trigger; unique and foreign key on `financial_accounts.openingEntryId`; guard making
`openingEntryId` and `openingBalanceDate` immutable once set). `openingBalanceService`: prepare (evidence file, validations) and decide (approve posts PR-28 in one transaction,
reject needs a reason). Routes `/finances/opening-balances` (GET, POST multipart, `:id/approve`, `:id/reject`) with idempotency keys that include the file hash. The Opening balance
dialog in the account's detail (form with as-of date, amount, evidence; the request list with evidence links and the resulting journal entry number; approve or reject for
someone other than the preparer). Pending requests appear in the Approvals hub. Archiving is refused while one waits; the opening date cannot be edited after posting.
Files: two migrations; `schema.prisma`; `openingBalanceService.ts`, `routes/openingBalances.ts`, `hooks/useOpeningBalances.ts`, `PaymentAccountsOpeningBalance.tsx` (all new);
`lib/api-app.ts`, `lib/storage.ts` (prefix `finance_evidence`), `financialRegisterService.ts` (`entryKind` on a posting plan), `financialAccountService.ts`, approvals source `opening_balance`,
`PaymentAccounts.tsx`, `PaymentAccountsDetail.tsx`, `packages/shared/schemas/finance.ts`.
Tests: `openingBalanceService.test.ts`, `PaymentAccountsOpeningBalance.test.tsx` (new); extended `registryAdapters`, `PaymentAccounts`, `financialAccountService` tests.
Decisions: I-83 to I-90.
Remains: reversing a posted opening balance (the database refuses it on purpose, I-89); a real upload to the storage bucket; the preparer's evidence is not visible in the Approvals hub (names only).

### P2-07 Sequential numbering  (2026-12-05)
What was done: migration `20261204030000_invoice_number_counter` (trigger on `invoices` that keeps the `INV` counter ahead of any number inserted, and a backfill).
`invoiceNumberService.nextNumber(tx, key, scope)` (one atomic `INSERT ... ON CONFLICT DO UPDATE`, so the number lives and dies with the transaction) and
`nextInvoiceNumber(tx, academicYear)`; `feeService.generateInvoice` takes its number inside the invoice transaction; the retry loop and `withInvoiceNumber` are gone.
Files: migration; `invoiceNumberService.ts`; `feeService.ts`; tests `invoiceNumberService.test.ts` (new), `feeService.money.test.ts`, integration `invoiceNumbering.itest.ts` (new, **not run**);
the integration TRUNCATE lists of `financeClaims`, `financialRegister`, `chartOfAccounts` and `accountingService` gained the new tables (the new foreign keys would have broken them).
Decisions: I-91 to I-93.
Remains: receipt numbers on the counter (P3-10); the other generators that still use `sequenceNumbers` (procurement, stocktake) are untouched.

### P2-04 to P2-07 verification  (2026-12-06)
- Unit suite (throwaway config, whole `apps/web`): baseline made before any change **32 failed, 2425 passed (2457)**; now **32 failed, 2489 passed (2521)**. The failing names are
  **exactly the same 34 (13 files)**; none new, none gone. None of the baseline failure messages names a new route (they are the missing Prisma client, the parent role, jsdom and the
  `PATCH /api/students/me/registration` finding).
- Security documents: `endpoint-inventory.md` regenerated with the renderers in `test/security/docGen.ts` (665 to 672 endpoints; the 7 new ones and 5 new gates listed);
  `role-resource-matrix.md` rendered identically. `securityDocs.test.ts` passes. The script `scripts/generate-security-docs.mts` is still missing from the checkout.
- Postgres 16, a fresh database: all 45 migrations apply in order; the seven from P2-01 on apply a second time without error. A **full** second pass fails on 19 older migrations
  (up to `20261123100000`, Prisma-generated, "already exists"); none from `20261126` onward fail. Each new rule was provoked and refused with its own message: month shape, unique
  start, wrong or closed period (including the Blantyre midnight boundary), period dates fixed, closed period not deletable, zero or second live opening request, changed amount,
  approval without a journal entry, own approval, delete, `openingEntryId` and date immutable, a bogus `openingEntryId`; and the counter: 20 sessions x 50 transactions (about a
  quarter rolled back) gave 764 saved invoices numbered 1 to 764, none repeated, counter at 765; the trigger moves the counter past an inserted `INV-2032-0017`, and a lower or odd
  number moves nothing; re-running the migration restores a deleted counter row.
- eslint: 0 errors on the changed and new files under `apps/web` (after removing one unused import). The five changed `packages/shared` files are ignored by the web eslint
  configuration, so they were not linted.
- **Not run:** the integration suite (including `invoiceNumbering.itest.ts`), `prisma validate`, `format`, `generate` and `migrate diff` (engine blocked), a type check against the
  generated client, the migrations on a Neon branch, any screen in a browser, a real upload to the storage bucket, a deployment with `FINANCE_DATA_KEY` set, a run with the
  flag on in a preview.
- Found by running it: the accounting tests failed to import after the period resolver was added (it pulls the Prisma runtime through the audit service), so those tests mock it;
  a trigger test failed because the entry number is assigned by the database; the integration TRUNCATE lists broke on the new foreign keys; the endpoint inventory does not see routes
  registered in a loop (the reject route is written as its own line).

### Screen check list for the owner  (P2-04 to P2-07)
With `finance.v2.accountsRegistry` **off** nothing about posting changes; the new screens can be read and the registry says it is not switched on. Use a preview with the flag on, `FINANCE_DATA_KEY` and `FINANCE_FINGERPRINT_KEY` set.
1. Settings → Finance → **Periods**: no periods, a message and a button for the current fiscal year; pick the start month, generate it; twelve open months appear.
   With the registry flag on, any posting dated outside the generated year is refused with "No financial period covers…" (try a payment or expense dated in an earlier year, if the form allows it).
2. Settings → Finance → **Payment Accounts** as Finance: add a bank account (type a number already used: the duplicate warning appears), a mobile money, a cash (custodian) and a clearing account;
   submit each. With the key unset the message says so and nothing crashes.
3. As High Rank: Approvals inbox shows the drafts; approve one (the person who created or submitted it cannot); send another back and see it return to draft.
4. Open an active account: details show the number masked; "Show number" works for High Rank and leaves an audit entry; history lists each step; try Archive on an account with a balance and read the blockers.
5. Make a change to a bank number of an active account: it becomes a pending change that someone else approves.
6. **Opening balance** on an active account as Finance: date, amount, a PDF; the account then shows "Waiting for approval". Try to approve it as the same person: not offered. Approve as High Rank:
   the journal entry number is shown, the ledger balance equals the amount, the Opening balance button now only shows the record. A cash count works the same way; a negative amount is refused except for a bank account.
7. Generate an invoice for a student; the number is the next one in the year. Generate two at once (two browsers): different, consecutive numbers.
8. Check that `GET /api/finances/financial-accounts/selectable?use=RECEIVE_STUDENT_PAYMENTS` lists the approved accounts.

### Next in order
P3 (receivables), P4 (spending) and P5 (payroll) start from `main` after the owner merges this branch; the payment forms adopt the account picker there. Before merging P2-04 to P2-07: run the integration suite,
the rolled-back trial of the four new migrations on a Neon branch (runbook §2f), set the two data keys, and **generate the first fiscal year before switching the registry flag on**.

### Owner's answers to the open questions  (2026-12-06)
All open questions were put to the owner and answered; `DECISIONS.md` Status columns are updated (wording unchanged).
- Changes a default: **OQ-04 fiscal year starts in September.** On the first generation under Settings → Finance → Periods choose September (it cannot be changed afterwards).
- Kept the default: OQ-01, 02, 03, 05, 06, 07, 08, 09, 10, 11, 12, 13, 16, 17, 18 and D-01b, D-15, D-16, D-23; OQ-14 and OQ-15 answered "no policy yet" (still open for an accountant's policy).
- **I-61 to I-93 confirmed** as written. I-10 to I-60 were not part of this round and stay proposed.
- I-89 (a posted opening balance cannot be reversed): left to a later phase. The five payments without a ledger entry and the one stuck in draft (P1-09): repaired in the P9 historical repair.
- Runbook `backup-and-freeze.md` §1: (1) branches are available and the owner will state the point-in-time restore window, **not yet given**; (3) **no independent periodic export exists, one must be set up before go-live**;
  (4) only the owner authorises a restore; (5) production migrations are applied by the production build on merge to `main`, as intended.
- Still needed from the owner: the restore window (until it is known, no production migration).

### Earlier "Next in order" (end of P1)
P1 is complete in code. What is left is on the owner: run the integration suite, the rolled-back trial of `20261130090000_financial_audit_log` (the only
migration new since `main`; runbook §2d), the screen check above, then merge. P2 starts only on the owner's instruction.

## 2027-01-01 — Gaps close-out: two bugs, and removal of the historical repair

Branch `finance-gaps/closeout`, from `main` `5e4cc22`.

- Debts and loans: an expense paid in full now records when and by whom; the debts list pays by voucher when
  `finance.v2.expenses` is on.
- Removed the historical repair and accrual cutover (Repair tab, routes, services, permissions, tests). The database is
  being reset, so there is no old history to repair. **Manual journals and reversals (Corrections) stay.**
- Migration `20270117000000_remove_historical_repair` **deletes** the four repair tables and their data, drops
  `expense_budget_allocations.repairBatchId`, and restores four guard functions to their pre-repair definitions.
- Go-live checks: the three repair checks are gone; one new blocker, "Every invoice is in the ledger".
- Control accounts (INV-09): an exception when the receivables switch is on (was: after an applied cutover).
- Reversing a payment or fine receipt no longer posts a restatement; that step only applied after a cutover.
- Consequence: an invoice created while the receivables switch is off is never posted to the ledger later. Switch the
  finance rules on before creating invoices.
