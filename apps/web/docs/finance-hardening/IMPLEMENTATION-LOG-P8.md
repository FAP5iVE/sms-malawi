# Implementation log, Phase P8 (reporting, period close, control centre)

Branch `finance-hardening/p8-reporting-close-control`, from `main` at `acd957a` (P7 merged). Decisions: `DECISIONS-P8.md` (I-600 onward). Merge notes: `runbooks/backup-and-freeze.md` §2h.

Status: P8-01 to P8-04 done. P8-05 (fixed assets) and P8-06 (inventory valuation) are **gated** on the owner's answers to OQ-14 and OQ-15 and are not built (I-620). The final checks and the owner checklist are at the end.

## P8-01 Ledger statements (cffbf61)

- `ledgerStatementService`: trial balance, income statement, balance sheet (equity roll-forward, September fiscal year), direct cash flow, receivables ageing as at today; `controlAccountService`: each control account tied to its subsidiary records.
- Routes at `/finances/reports/...` (`financeReports.ts`); screen `LedgerStatements` under Accounting, Reports. Statements export to Excel and PDF through Reports export; ageing and control accounts are screen and CSV only.
- Decisions I-600 to I-604, I-621.

## P8-02 Operational reports read the ledger and register (bec458b)

- Fee summary, analytics, forecast, statement exports and the register reports now read the ledger or the register; one `budgetPosition` in `budgetService` serves every screen. Decision I-605.

## P8-03 Period close (e104789)

- Migration `20270111000000_period_close_guards` (reopen needs a reason; frozen month-end balances while a month is CLOSED).
- `periodCloseService`: checklist, soft close, close with snapshot, reopen, close report (PDF). Gates `period.softClose`, `period.close`, `period.reopen` (High Rank). Posting into a soft-closed month is a High Rank override with a reason, audited (the mechanism is in `postEntry`; no caller passes it yet because no manual journal service exists).
- Screen: Settings, Finance, Periods: checklist, Start closing, Close month, Reopen, Download close report.
- Decisions I-606 to I-613, I-616.

## P8-04 Control Centre and integrity monitor v2 (85f1e26)

- Integrity monitor accepts computed rules. New: INV-03, INV-09, INV-14, INV-19, INV-24, INV-27, INV-28, INV-29 (I-614). Not implemented, with reasons: I-615.
- `/finance-control`: `summary`, `audit-chain`, `audit-trail`. New gate `auditTrail.view` (Admin, High Rank).
- Screen: Accounting, Control centre: headline cards, the problem list with Mark as seen, Resolve and Retry posting, the audit trail with a chain check and "Load older entries", an Admin technical view (I-617 to I-619).

## P8-05 and P8-06 (gated, not built)

- OQ-14 (fixed assets: threshold, method, rates) and OQ-15 (inventory costing and which stores) have no owner answer, and the owner said both stay gated. No accounts 1400, 1410, 5500 or 5930 were added, so the statements show nothing for them. Library Inventory (1200) is shown as the ledger holds it, at book value, with no valuation rule.

## Final checks (2026-12-20)

- Unit suite (throwaway config): **13 files failed, 32 tests failed, 3708 passed (3740)**. The baseline on `main` at the start of P8 was 13 files failed, 32 tests failed, 3581 passed. The failing files are exactly the baseline ones (settings actions, AdmitStudentDialog, AttendanceSheet, dashboardStructure, FlatSurface, Modal, SearchableSelect, authzNegative, routeContract, assignmentService, guardianSchemaMigration, passwordResetService, riskService). 127 tests added by P8.
- tsc: 1532 errors against 1458 at the start. Every new one is the missing-client class (names not exported from `@prisma/client` and callbacks typed from them), found in the new services; the real errors found along the way (the `FinancialErrorCode` union, field names) were fixed.
- eslint: 0 errors on the 53 changed and new TypeScript files (one warning in `finances.ts`, unused `uploadFile`, not from P8). `hills:test` (108, 79, 13 pass) and `hills:contrast` pass. `hills:ratchets`: breach exactly as on `main` (1 pill in `BudgetTab.tsx`, abbreviation 9, em-dash 11); the new screens add none.
- Security documents regenerated (`endpoint-inventory.md`); `securityDocs`, `financeAccess` and `financeClaimRoutes` tests pass.
- Postgres 16 (local): all migrations apply in order; `20270111000000` applies a second time. Refused as intended: reopening a closed month without a reason, changing or deleting a month-end balance row while its month is CLOSED. The four new SQL integrity rules were run (they parse and return no rows; their behaviour on planted bad data was not tested).

**Not run:** the integration suites (`ledgerStatements.itest.ts` and `periodClose.itest.ts` are new and have never run; they need `TEST_DATABASE_URL`), `prisma validate/generate/migrate diff` (engine blocked), a type check against the generated client, the migration on a Neon branch, and the new screens and PDFs in a browser.

## P8 owner checklist

Branch: `finance-hardening/p8-reporting-close-control`. Not merged. Merging to `main` runs `tools/migrate-deploy.mjs` on production, so `20270111000000_period_close_guards` is applied on that deploy.

1. **Run the integration suites** on a Neon test branch. In Windows PowerShell, from the repository folder:

```powershell
git fetch origin
git switch finance-hardening/p8-reporting-close-control
git pull
pnpm install
pnpm --filter web exec prisma generate
$env:TEST_DATABASE_URL = "<direct connection string of the itest-harness branch>"
pnpm --filter web test:integration ledgerStatements
pnpm --filter web test:integration periodClose
```

   Expect small fixes on the first run (neither suite has run).
2. **Try the migration on a Neon branch first** (additive, safe to run twice). Follow `runbooks/backup-and-freeze.md` §2 and §2h.
3. **Look at the screens in a browser:** Accounting, Reports (the five statements, exports), Accounting, Control centre (cards, problems, audit trail, chain check), Settings, Finance, Periods (checklist, close, reopen, close report PDF).
4. **Decisions waiting for you:** the proposed lines in `DECISIONS-P8.md` (I-600 to I-621), in particular: only the latest closed month can be reopened (I-610); a closer who prepared work in the month must give a reason, not be refused (I-611); marking a problem as seen lets a close go ahead (I-607); direct cash flow (I-602).
5. **Still gated, waiting for you:** OQ-14 fixed-asset policy (P8-05) and OQ-15 inventory costing policy (P8-06).
6. **Before the first close:** read the "Before the first close" list in the runbook §2h. The five payments with no ledger entry are repaired in P9; until then they may keep the earliest month from closing.

Known and not from P8: 32 unit tests fail the same way on `main` (baseline); `hills:ratchets` fails as on `main`.

## Update, 2026-12-23: P8-05 and P8-06 built

The two gated steps were built after the owner lifted the gate on 2026-12-22. See `IMPLEMENTATION-LOG-P9.md` (last section) and `DECISIONS-P9.md` (I-715 to I-741). They supersede I-620 here and I-239 in P4.
