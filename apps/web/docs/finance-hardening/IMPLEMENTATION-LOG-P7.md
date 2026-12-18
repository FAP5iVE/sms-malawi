# Implementation log, Phase P7 (cash control)

Branch `finance-hardening/p7-cash-control`, from `main` at `424589d`. Decisions: `DECISIONS-P7.md` (I-500 onward). Merge and switch-on notes: `runbooks/backup-and-freeze.md` §2g.

Status: P7-01 to P7-05 done. The closing items are built; the final checks and owner checklist are at the end of this log.

## P7-01 Transfers and settlement (2026-12-14)

What was built:
- Migrations `20270110000000` (enum value `ACCOUNT_TRANSFER`) and `20270110010000` (table `account_transfers`, CHK-16, INV-19, SoD-10, unique live sent reference, guard trigger for TRG-08 and SM-16).
- `accountTransferService`: start, approve, reject, withdraw, send, receive, reverse, list, options. PR-26 direct and in transit; charges to bank charges; every change a claim inside one transaction, audit row last.
- Routes `/api/finances/transfers…` (11), gates `transfer.view` / `.manage` / `.approve`, setting `finance.transfer.approvalThreshold`, transfer advice PDF, Approvals inbox source `account_transfer`.
- Screen: Finances → Cash & banks → Transfers (shown only with cash control on): start, record sending and arrival, approve, reject, withdraw, reverse, filters, paging, and the "Settle to" and "Move cleared cheques to" shortcuts.
- Cheques (OQ-13, PR-34): with cash control on, a cheque is received into a clearing account and moved to the bank by a transfer once it clears (I-509).
- Archiving a payment account is refused while a transfer on it is unfinished.

Two faults found by checking and fixed before commit:
- The screen sent amounts as numbers and the server accepts text, so starting, sending and receiving would all have been refused. The screen tests now pass what the screen sends through the server's own schemas.
- Two requests racing past the reference check would have shown a generic database error. They now get `DUPLICATE_REFERENCE`.

An older fault fixed on the way: the clearing step of four integration suites failed on a migrated database (I-513).

Verification:
- Unit suite (throwaway config): **32 failed, 3308 passed (3340)**. The failing names are exactly those of the baseline on `main` (32 failed, 3271 passed, 3303); none new. 37 tests added.
- tsc: **1348** errors against 1340 before. The 8 new ones are the missing-client class only (names not exported from `@prisma/client`, and callbacks typed from them) in `accountTransferService` and `cashControlAdapters`.
- eslint: 0 errors on the changed and new files. `hills:test`, `finance:baseline:test`, `hills:contrast` pass. `hills:ratchets`: breach exactly as on `main` (1 pill in `BudgetTab.tsx`, abbreviation 9, em-dash 11).
  `hills:inventory:check`: fails as on `main` (117 files), now 119 (the two new front-end files; not regenerated). `hills:logic-diff`: "needs review" for the finance files (expected; no allowlist entry added).
- Security documents regenerated with the renderers in `test/security/docGen.ts`. The script `docs:security` names (`scripts/generate-security-docs.mts`) is not in the repository.
- Postgres 16 (local): all migrations apply in order; both new ones apply a second time. Refused: same account twice, amount 0, a second live use of a reference, approver = initiator, a skipped status, a changed amount, a delete,
  completed without its amounts, rejected without who, reopening a withdrawn one, deleting an account a transfer names. A withdrawn transfer frees its reference.

**Not run:** the integration suite (`accountTransfers.itest.ts` is new and has never run; needs `TEST_DATABASE_URL`), `prisma validate/generate/migrate diff` (engine blocked; the model was compared with the table by hand),
a type check against the generated client, the migrations on a Neon branch, the screen and the PDF in a browser.

Remains in P7: statement import and matching (P7-02); reconciliation sign-off and lock, which must also refuse reversing a transfer inside a locked period (P7-03); cashbook and cash counts (P7-04); verification status (P7-05);
the integrity check left open by P6 (I-442); `postingRecoveryService`'s locked-payroll scan should also accept a `PAYROLL_RECOGNITION` register row (note from P5).

Question for the owner: should a staff loan repaid by cheque also wait in the clearing account (I-509)?

## P7-02 Statement import and matching (2026-12-15)

What was built:
- Migrations `20270110020000` (enum value `RECONCILIATION`) and `20270110030000` (enums, `financial_accounts.statementMapping`, tables `statement_imports`, `statement_lines`, `reconciliation_matches`, `reconciliation_adjustments`, UQ-25, UQ-26, one-side and reversed checks, three guard triggers).
- `lib/statementFile` (reader, columns, amounts, dates, add-up check), `lib/statementMatching` (automatic match and suggestions), `reconciliationService` (preview, import, rematch, match, unmatch, divide, exclude, restore, book a bank charge or an unidentified receipt, undo, remove, summary, listings).
- Routes `/api/finances/reconciliation/...` (18), gates `statement.view`, `statement.import`, `statement.match`, setting `reconciliation.matchDateWindowDays`.
- Screen: Finances, Cash & banks, Reconciliation (shown only with cash control on): import dialog with the saved column choice, statements list, the statement's lines with the summary box, match, divide, exclude, book, undo, remove, paging, mobile layout.
- Payments matched on a statement become verified (MATCHED) and go back when a match is removed (I-523).

Verification:
- Unit suite (throwaway config), after regenerating the security documents: **32 failed**, the same names as the baseline on `main` (32 failed, 3271 passed, 3303); none new. 96 tests added since P7-01 (statement reader, matcher, service, screen, and the account archive blockers).
- tsc: all new errors are the missing-client class (names not exported from `@prisma/client`, callbacks typed from them) in `reconciliationService`, `statementFile`, `statementMatching` and the screen's hook. One real error (a duplicate key in a test mock) was found and fixed.
- eslint: 0 errors on all changed and new files (one `set-state-in-effect` error in the screen was found and fixed). `hills:test`, `finance:baseline:test`, `hills:contrast` pass. `hills:ratchets`: breach exactly as on `main`. `hills:inventory:check`: fails as on `main`, two more files listed (the new screen and hook; not regenerated).
- Security documents regenerated (`endpoint-inventory.md`: 795 endpoints, 18 new, all gated); `securityDocs` and `accessPolicy` tests pass.
- Postgres 16 (local): both migrations apply twice. Refused as intended: delete of a line, an import or a booking; a changed line, import or booking; both sides or neither side of a line; the same line hash twice; the same file live twice; a reversed period; removal without who and why; a second live booking on one line; a reversal without its fields; reversing twice. A removed statement frees its file.

**Not run:** the integration suite (`reconciliation.itest.ts` is new and has never run; needs `TEST_DATABASE_URL`), `prisma validate/generate/migrate diff`, a type check against the generated client, the migrations on a Neon branch, the screen and the import in a browser, a real bank CSV and an XLSX file through the screen.

Remains in P7: sign-off and lock (P7-03), cashbook and cash counts (P7-04), verification status in reports (P7-05), the closing items listed under P7-01.

## P7-03 Reconciliation sign-off and lock (2026-12-16)

What was built:
- Migration `20270110040000_reconciliation_signoff`: enum `ReconciliationStatus`, table `reconciliations` (UQ-27, SoD-09, locked, closed and difference checks, a guard trigger that allows only IN_REVIEW to LOCKED, REJECTED or CANCELLED and LOCKED to REOPENED), `statement_is_locked()`, and lock triggers on statement lines, matches, bookings, imports and on reversing a counted movement.
- `reconciliationSignOffService` (send, approve and lock, reject, withdraw, reopen, list, readiness), `reconciliationReportService` (PDF), `assertStatementOpen` in the statement service, the register's message for a refused reversal.
- Approvals hub entry `reconciliation`; routes `/api/finances/reconciliations/...` (9) and `/reconciliation/imports/:id/sign-off`; gates `reconciliation.view`, `reconciliation.prepare`, `reconciliation.approve`.
- Screen: the sign-off panel on a statement (send for approval with a reason for any difference, approve and lock, reject, withdraw, reopen, report), matching switched off while in review or locked, and a Sign-offs list on the Reconciliation tab.

Verification:
- Unit tests (throwaway config): 22 sign-off service, 4 report, 13 hub adapter, 14 new screen tests, 1 new statement-service test (statement refuses changes in review and when locked), all pass. The report page was rendered and looked at.
- Local Postgres 16: the migration applies twice. Refused as intended: a second live reconciliation for an account and day; a difference without a reason; approver = preparer; locked without lock time; rejected or reopened without a reason; delete; change of the saved figures, summary or preparer; every step not on the allowed list (LOCKED to IN_REVIEW, CANCELLED or REJECTED; REJECTED or REOPENED to LOCKED); while LOCKED: line change, exclusion, new line, match removed, added or changed, booking and undoing a booking, statement removal, reversing a counted movement (message names REC-number). Allowed as intended: work on a statement while IN_REVIEW at the database level (the service refuses it), the difference write-off booking while IN_REVIEW, reversing an uncounted movement, a new reconciliation after a rejection or withdrawal, and everything again after reopen. A booking entry alone is not blocked at the database; it is only reversed together with its booking, which is.
- Full unit suite (throwaway config): **32 failed**, the same 13 files as the baseline on `main` (32 failed, 3271 passed); 3458 passed now, 187 more than on `main`. tsc: new errors are the missing-client class only (names not exported from `@prisma/client`); a real type check needs the generated client. eslint: 0 errors on all changed and new files. `hills:test` (108), `finance:baseline:test` (79) and `hills:contrast` pass; `hills:ratchets` breach exactly as on `main` (1 pill, abbreviation 9, em-dash 11); `hills:inventory:check` fails as on `main` (new files listed, not regenerated). Security documents regenerated (`endpoint-inventory.md`: 805 endpoints, 10 new, all gated); `securityDocs` and `accessPolicy` pass inside the full run.

**Not run:** the integration suite (`reconciliation.itest.ts` has no sign-off cases yet; add them with the P7 closing items), `prisma validate/generate/migrate diff`, a type check against the generated client, the migration on a Neon branch, the screen in a browser, the PDF from a real database row.

Remains in P7: cashbook and cash counts (P7-04), verification status in reports (P7-05), the closing items listed under P7-01 (including the sign-off integration cases and the "reconciliation overdue" notification).

## P7-04 Cashbook and cash counts (2026-12-18)

What was built:
- Migrations `20270110050000_financial_source_cash_count` (enum value `CASH_COUNT`, its own migration) and `20270110060000_cash_counts` (enum `CashCountStatus`, table `cash_counts` with the arithmetic, witness, approver and close checks, one waiting count per box, and a guard trigger for edit, delete and status moves).
- `cashbookService` (accounts, one page with running balance, the lines of a period for the download) and `cashCountService` (record, approve, reject, withdraw, list, form options). Approval posts the difference against Reconciliation Differences (5990) and is refused if the books moved since the count.
- Routes `/api/finances/cashbook/...` (3) and `/api/finances/cash-counts/...` (7); gates `cashbook.view`, `cashCount.view`, `cashCount.record`, `cashCount.approve`; Approvals inbox source `cash_count`; archiving a box is refused while a count waits.
- Screen: Finances, Cash & banks, Cashbook: account and period, balances at start and end, lines with balance, CSV download; and Cash counts: count the cash (witness, reason when it differs), approve, reject, withdraw.

Verification:
- Unit suite (throwaway config): **40 failed, 3537 passed** on the first run after the change. 8 of the 40 were new and are fixed (the account archive test mock lacked cash counts, and the generated endpoint inventory was stale). The other 32 are the baseline names on `main`. Tests added for the cash count service, the cashbook service, the hub adapter and the screen (24).
- tsc: new errors are the missing-client class only (callbacks typed from the Prisma client), plus the same two patterns the adapter test already had. eslint: 0 errors on the changed and new files.
- Security documents regenerated with the renderers in `test/security/docGen.ts` (815 endpoints, 10 new, all gated). `securityDocs` passes.
- Local Postgres 16: both migrations apply twice. Refused as intended: wrong difference arithmetic, a difference without a reason, BALANCED with a difference, witness = counter, a negative count, inserting as APPROVED, a second waiting count for one box, editing a count, approving without a posting, rejecting without a reason, deleting, reopening a rejected one, approver = counter or witness, deleting a box that has counts. The cashbook query was run on real rows: opening balance, running balance on a later page, Malawi midnight and the exclusion of a draft.

**Not run:** the integration suite (`cashCounts.itest.ts` is new and has never run; needs `TEST_DATABASE_URL`), `prisma validate/generate/migrate diff`, a type check against the generated client, the migrations on a Neon branch, the screen in a browser, the cashbook against a large real ledger (the 10,000 line limit is untested for speed).

Remains in P7: verification status in reports (P7-05), the closing items listed under P7-01 (sign-off integration cases, the "reconciliation overdue" notification, the I-442 check, the payroll recovery scan).

## P7-05 Verification propagation (2026-12-18)

What was built:
- Migration `20270110070000_payment_dispute`: three nullable columns on `payments` (`disputeReason`, `disputedAt`, `disputedByUid`), the check `payments_dispute_check` (added NOT VALID), and a partial index on disputed payments. Additive; safe to run twice.
- `paymentVerificationService`: dispute, clear a dispute (back to MATCHED or UNVERIFIED), and the verification report. `paymentMatchedInFull` added to `reconciliationService`. `withoutVerification` in `server/lib/paymentVisibility.ts` keeps the state away from families.
- Routes `GET /api/finances/payment-verification`, `POST /api/finances/payments/:id/dispute` and `/clear-dispute`; gates `paymentVerification.view` and `paymentVerification.dispute`.
- Screen: a status chip with Dispute and Clear dispute on each payment in the invoice's payment history; on Reconciliation a "Payment verification" report (period, five totals, one row per account, open disputes).
- Receipts: the line "Payment recorded by the school. This receipt is not proof that the bank or mobile money provider has settled it." under the title (new receipts only).

Verification:
- Unit and screen tests (throwaway config): 26 new tests for the service and screen, 1 new receipt test; all pass. A receipt was drawn to a PDF and looked at: one page, the line sits centred under the title.
- Full unit suite: **32 failed**, the same names as the baseline on `main`; none new. eslint: 0 errors on the changed and new files (one old unused-import warning in `finances.ts` is not from this change). tsc: new errors are the missing-client class only. `hills:test`, `finance:baseline:test` and `hills:contrast` pass; `hills:ratchets` fails exactly as `main` does.
- Security documents regenerated (3 new endpoints, all gated); `securityDocs` passes.
- Local Postgres 16: the migration applies twice; refused as intended: DISPUTED with no reason, a 1-character reason, wiping the reason while disputed; a full dispute and a clear are accepted.

**Not run:** the integration suite (`paymentVerification.itest.ts` is new and has never run; needs `TEST_DATABASE_URL`), `prisma validate/generate/migrate diff`, a type check against the generated client, the migration on a Neon branch, the screens in a browser.

Remains in P7: the closing items listed under P7-01 (sign-off integration cases, the "reconciliation overdue" notification, the I-442 check, the payroll recovery scan).

## P7 closing items (2026-12-18)

What was built:
- `reconciliationOverdueJob` and the daily cron task `reconciliation-overdue` (I-563).
- Integrity rule `INV-12.fine-paid` (I-564, closes I-442) and the tighter locked-payroll scan in `postingRecoveryService` (I-565).
- A fix to P7-03: only the sender can withdraw a reconciliation (I-566), with a test.
- `reconciliationSignOff.itest.ts`: the sign-off cases for T-12 on a real database (open lines block sending, a difference needs a reason, the sender cannot approve in the service or the database, only the sender withdraws, rejection and withdrawal allow a new send, two approvers make one lock, a locked statement refuses changes, reopening).

Verification:
- Unit tests (throwaway config): 7 new for the overdue job, 1 new for the payroll scan, 1 more case in the sign-off tests, the rule list test updated; all pass. eslint: 0 errors on the changed and new files. tsc: new errors are the missing-client class only.
- Local Postgres 16: the INV-12 query was run on five planted fines in a rolled-back transaction and listed exactly the two wrong ones (a part-paid fine whose total is too high; a paid fine with a payment record that does not cover it), and left a fine with a reversed payment and a fine with no payment records alone.

**Not run:** `reconciliationSignOff.itest.ts` (new, never run; amounts and wording may need a small change on the first run), `paymentVerification.itest.ts`, `cashCounts.itest.ts`, and the other integration suites; the overdue job against a real database and the push in a browser; `prisma validate/generate`; the migrations on a Neon branch.

## P7 owner checklist (end of phase)

Branch: `finance-hardening/p7-cash-control`. On 2026-12-18 the owner asked for the branch to be merged to `main` (the rule in D-29 was lifted for this merge by that message). Merging to `main` runs `tools/migrate-deploy.mjs` on production, so the eight P7 migrations are applied there on that deploy. All P7 switches are off by default, so nothing changes for users until you switch cash control on.

1. **Preview build.** The Vercel build runs a full type check that includes test files. It failed twice on test-file type errors that the workspace could not see (it has no Prisma client). They were fixed in commit 6f5e20f, and that commit's preview build completed.
2. **Run the integration suites** on a Neon test branch (none of the P7 suites has ever run; expect small fixes on the first run). In Windows PowerShell, from the repository folder:

```powershell
git fetch origin
git switch finance-hardening/p7-cash-control
git pull
pnpm install
pnpm --filter web exec prisma generate
$env:TEST_DATABASE_URL = "<direct connection string of the itest-harness branch>"
pnpm --filter web test:integration
```

   To run only the new P7 suites, add a name at the end, one at a time: `pnpm --filter web test:integration reconciliation`, `... cashCounts`, `... paymentVerification`, `... reconciliationSignOff`, `... accountTransfers`.
3. **Migrations to try on a Neon branch first** (all additive, safe to run twice): `20270110000000` to `20270110070000` for P7 (transfers, reconciliation, statements, sign-off, cash counts, payment dispute). Follow `runbooks/backup-and-freeze.md` §2 and the "2g (continued)" notes.
4. **Switch on, in this order, only after the above:** Accounts registry, then Cash control (Settings, Finance, Rollout). Every cash box needs a custodian before it can go live.
5. **Decisions waiting for you:** the proposed lines in `DECISIONS-P7.md` (I-500 to I-566), in particular: every transfer waits for approval (OQ-05); the 35-day overdue limit (I-563); a count's book balance is shown to the counter (I-545; a blind count is your choice); and **I-509**: should a staff loan repaid by cheque also wait in the clearing account?
6. **Look at the screens in a browser** (Cash & banks: Cashbook, Cash counts, Reconciliation with sign-off and the Payment verification report; Invoices payment history with the Dispute button). No screen has been looked at in a browser; the report page and a receipt were drawn to PDF and looked at.

Known and not from P7: 32 unit tests fail the same way on `main` (baseline); `hills:ratchets` fails as on `main`.
