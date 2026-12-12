# Implementation log: phase P5 (payroll, statutory remittances, loans)

[CHANGE TYPE]: NEW FILE (P5). Kept apart from `IMPLEMENTATION-LOG.md` so that P3, P4 and P5, which run in parallel from the same
`main`, do not collide; the chat that merges them folds this in. Decisions are in `DECISIONS-P5.md` (I-300 to I-320, **proposed,
not yet confirmed**).

Branch `finance-hardening/p5-payroll`, from `main` at `62f9997`. Starting checks passed: the seven P2 migrations
(`20261202090000` to `20261204030000`) exist on `main` and the Vercel build of `62f9997` was READY.

## What was built, task by task

**P5-01  Payslip calculation in Decimal, one total per component.** `payrollCalculation.ts` is a pure function: PAYE bracket by
bracket, employee and employer pension, loan deduction capped at the outstanding balance and at the pay left, net never below zero,
every figure rounded half-up to 2 places per payslip, run totals are sums of payslip values. `payrollService.processMonthlyPayrollV2`
saves the run and payslips in one short transaction **with no PDF inside it**; PDFs are made afterwards and a failure only defers that
payslip's file. New: payslip columns (employer pension, employer other, other / fine deduction, rounding, `calcVersion`, `staffId`),
run columns (one total per component), UQ-19, CHK-11 (for `calcVersion` 2). Setting `finance_employer_pension_percent` (default 0) and
Settings → Finance → **Employer costs**. Owner's answer OQ-06 applied: employer pension only. The run detail shows employer pension and fine columns, a check that the payslips add up to the run totals, and a retry for payslip PDFs that are not made yet.

**P5-02  Run versions, void, FAILED instead of delete.** UQ-18 as a pair of indexes; `VOIDED` status; `POST /payroll/runs/:id/void`
(reason; a submitted run only by someone who may approve payroll); the stuck-run discard marks `FAILED` and keeps the rows. A voided
run is shown as Voided, no longer counts as the month's current run, later versions show a version badge, and the button to run the month again says "Generate new version". TRG-08: no row of the payroll, disbursement, remittance or
loan tables can be deleted.

**P5-03  Lock posts per component (PR-16), loans repaid at lock, rollback requested by Finance and approved by High Rank.** `payrollLockService.lockV2`, inside the
existing lock transaction: one balanced entry with a line per component; each loan on a payslip repaid from the payslip with the
principal / interest split; remittance rows created. Rollback refuses once a salary or tax payment exists, otherwise reverses the
entry as before and also reverses the loan repayments, restores the loans and cancels the remittance rows. The lock refuses the person
who submitted the run (I-300: the owner's "SoD-08" is built under SoD-06). The lock screen shows the journal lines before locking (`lock-preview`). Rollback is requested by Finance and approved by someone else who may approve rollbacks, in the Approvals hub (I-314); a locked run is also locked once only (T-11, unit test and database test).

**P5-04  Salary payments per batch and paying account (OQ-17).** `payrollDisbursementService`: create a batch (registry account open
for `PAY_PAYROLL`, method, reference, evidence), confirm payments as PAID or FAILED (the paid ones are posted Dr 2100 / Cr the
account, PR-18), mark a paid salary RETURNED (own reversing entry), per-run payout summary (INV-20). A payslip can be waiting or paid
in only one batch (partial unique index). Screen: Payroll → run → "Salary payments".

**P5-05  Statutory remittances.** Due rows (PAYE, employee pension, employer pension) per locked run; `statutoryRemittanceService.pay`
posts Dr the liability / Cr the paying account (PR-19, account open for `PAY_STATUTORY`), part payments allowed, evidence required;
overdue rows are marked when the list is read (I-304). Screen: Payroll → "Tax and pension payments".

**P5-06  Loan disbursement with a money record.** `staffLoanService.disburse`: registry account (`DISBURSE_LOANS`), method, reference,
evidence; posts principal only (OQ-09: interest is income when collected); one disbursement row per loan. `interestAmount` stored on
the loan. The old one-click routes answer 410 while `finance.v2.loans` is on.

**P5-07  Repayments and write-off.** Repayment rows (payroll, manual, carried-over, write-off) with the split and the balance after;
`recordRepayment` posts Dr account / Cr receivable (principal) / Cr loan interest (interest); `writeOff` (High Rank) books the unpaid
principal to bad debt (PR-22); INV-11; UQ-17; the database refuses a repayment above the balance and any change to a repayment except
one reversal. Screens: HR → Loans and Finance → Debts & loans → Disburse, Record repayment, Write off, Statement (shown instead of the old buttons while loans v2
is on); the statement shows the payroll run of each repayment and opens as a PDF.

**P5-08  Library fines from salary: built, OFF** (OQ-12, D-23). Consent table (approver cannot be the recorder), two settings (off / 10 %),
routes and the tab "Fines from salary", the planning in payroll generation, settlement of the fine at lock and its reversal at rollback
(I-316). It works only when the setting, `finance.v2.payroll` and `finance.v2.fines` are all on, and takes a fine whole, never above the
cap on net pay. With everything off, payroll calls nothing of it.

Integrity rules added to the nightly monitor: INV-10 (run totals), INV-20 (salary payments), INV-26 (remittance rows, and due amounts
against the payslips), INV-11 (loan balances). `INV-06.payroll-not-locked` now ignores voided and failed runs.

## Migrations (all hand-written, idempotent, one transaction each)

| Folder | What |
|---|---|
| `20261230000000_p5_enum_values` | `PayrollStatus` + `VOIDED`; `FinancialSourceType` + `STAFF_LOAN` |
| `20261230010000_payroll_v2` | run and payslip columns, UQ-18, UQ-19, CHK-11, disbursement / payment / remittance tables, TRG-08 |
| `20261230020000_staff_loans_v2` | loan columns (backfilled), disbursement and repayment tables, UQ-17, repayment guard, TRG-08 |
| `20261230030000_fine_deduction_consent` | P5-08 consent table |
| `20261230040000_payroll_rollback_request` | rollback request and decision columns on the run, approver ≠ requester |
| `20261230050000_fine_deduction_applied` | which run and payslip used a fine consent |

Expand only; nothing dropped except the old unique index (month, year), replaced by the two UQ-18 indexes. The previous version of the
application keeps working against the new schema. Backfills: run component totals from payslips; `payslips.staffId`; loan
`interestAmount`; one `SETTLEMENT` repayment row for a loan that already had money repaid.

## Verification (what ran, what did not)

Ran:
- **All 51 migrations in order on a fresh local Postgres 16**, and each of the six P5 migrations a second time: no error.
- **Upgrade of an old-shaped database with data** (a locked run with two payslips, a loan with money repaid): backfills produced the
  expected totals, `staffId`, `interestAmount` 125.00 and a 300.00 `SETTLEMENT` row; a second run changed nothing.
- **Every new database rule exercised in SQL** (`ALL RULES BEHAVED`): UQ-17, UQ-18, UQ-19, CHK-11 (and that an old payslip can still be
  updated), the salary-payment guard, the repayment guard (too large, wrong split, payroll without payslip, reversal once, no delete),
  one live remittance row per run and kind, consent approver ≠ recorder, TRG-08 on every table.
- **Concurrency on the database** with two sessions at once: a salary in two batches, a payslip repaying a loan twice, two live PAYE
  rows: exactly one wins each time. (The same cases are in `payrollP5.itest.ts`, written but **not run**.)
- **The four new integrity rules** run on the database and flag deliberately inconsistent rows; they are quiet on consistent data.
- `schema.prisma` compared with the migrated database for the nine changed or new models and the five new enums: columns,
  nullability, defaults and enum values agree (a script of mine, not `prisma validate`).
- **Unit suite: 32 failing, 2,562 passing, identical failing names to the baseline** (made before any change: 32 failing, 2,489
  passing). 68 tests added in eight new files; the existing lock test's mocks were extended for the new rollback queries.
- eslint on every changed file: clean.
- `tsc`: 1,195 errors against a baseline of 1,106. Every error is of the kind the missing generated Prisma client causes (callback
  parameters and results of Prisma calls typed `any` or `{}`); two real ones were found and fixed (an unknown error code, a record
  index that could be undefined). The two lessons from P2 were applied by re-reading every changed file: no unguarded `rows[0].x`,
  `const [row] = …; row.x`, or `match[1].x`; every enum value used in a filter is typed inline or as a declared enum array.
- Security documents regenerated with the renderers in `test/security/docGen.ts`; `securityDocs.test.ts` passes (14 tests).

**Not run:** the integration suite (including `payrollP5.itest.ts`); `prisma validate` and `prisma generate` (engine download is
blocked); the type check against a generated client; any screen in a browser; Neon (only a read-only listing of the organisation and project was made to confirm
the connection; no branch or data was touched); real storage (evidence upload is covered by mocks only); payslip PDF generation (never run; the loan statement PDF builder was run on stand-in data and its page checked by eye, see `loanStatementPdf.test.ts`); the migrations against production data.

## What the merging chat needs to know

- Conflict points, each kept to a marked block: `schema.prisma` (my models are the last block, `[P5]`; the models `PayrollRun`,
  `Payslip`, `StaffLoan` were edited in place, nobody else should touch them; two enum values added with `[P5-…]` comments);
  `packages/shared/types/permissions.ts` (twelve `FINANCE_GATES` rows at the end of the list, `[P5]`); `FinanceSettings.tsx` (one section
  id, one tab entry, one render line, each `[P5-01]`); shared settings types and schemas (three keys, `[P5-01]`, `[P5-08]`);
  `packages/shared/schemas/finance.ts` (a `[P5]` block at the end). The approvals hub gets one new source: `payroll_rollback` (one `[P5-03]` line in `packages/shared/constants/approvals.ts`
  and one in `server/services/approvals/registry.ts`, plus the new file `approvals/payrollRollbackAdapter.ts`; `registryAdapters.ts`,
  `financeAdapters.ts`, `useApprovals.ts` and the payment forms are untouched).
- Two existing tests assume things a new block at the end of the schema or a new rule breaks (I-318). Make the same two edits for P3
  and P4's additions: the guardian test now stops at the next `// [P…]` marker; the integrity prefix list grows.
- `docs/security/endpoint-inventory.md` is regenerated in this branch (the new routes are listed below); regenerate it again after the
  merge rather than merging it by hand. `role-resource-matrix.md` did not change.
- New routes: `POST /payroll/runs/:id/void`, `POST /payroll/runs/:id/rollback-request`, `POST /payroll/runs/:id/rollback-reject`, `GET /payroll/runs/:id/lock-preview`, `POST /payroll/runs/:id/payslip-pdfs`, `GET|POST /payroll/fine-deductions`, `POST /payroll/fine-deductions/:id/approve|revoke`, `GET /hr/loans/:id/statement-pdf`, and:
  `POST /payroll/runs/:id/void`, `GET /payroll/runs/:id/payout`, `POST /payroll/runs/:id/disbursements`,
  `POST /payroll/disbursements/:id/confirm`, `POST /payroll/payments/:id/return`, `GET /payroll/remittances`,
  `POST /payroll/remittances/:id/pay`, `GET|PATCH /payroll/employer-costs`, `GET /hr/loans/money-mode`, `GET /hr/loans/:id/statement`,
  `POST /hr/loans/:id/disbursement`, `POST /hr/loans/:id/repayments`, `POST /hr/loans/:id/write-off`.
- Counter keys `PD` and `REM` (JE, TXN, FA, INV untouched). Evidence prefix `finance_evidence` unchanged; four new owner types.
- **`postingRecoveryService`:** its "locked payroll run with no journal entry" scan (`PAYROLL_RUN`) asks only whether the run has *any*
  register row. A salary disbursement or remittance is also a `PAYROLL_RUN` register row, so a run that lost its recognition entry but
  has a disbursement would be hidden from that scan. P5 does not change it; it should add `t."type" = 'PAYROLL_RECOGNITION'` to the
  `NOT EXISTS`. Its scans for payments and expenses name the old cash code `1000` and payables `2000`; P5 postings use the registry
  account's own ledger code and `LIAB.*` mappings, so they do not appear there.
- `payrollApprovalService.lock` still asks the resolver for `EXPENSE.PAYROLL`, `LIAB.SALARIES`, `LIAB.AP` on the old three-line path
  (runs made by the old calculation); the P5 path asks for each key it needs, and only for non-zero lines.
- Left as decided, not as the plan words it: the old loan routes answer 410 only while the loans flag is on (I-325); a salary batch can
  be created and confirmed by the same person (I-320); overdue remittances are marked when the list is read, not by a scheduled
  job (I-304).

## Turning it on (owner)

1. Merge; production migrations are applied by the production build, **after the owner has given the restore window** (runbook
   `backup-and-freeze.md` §1 and §2f; the four P5 migrations are expand-only and the only index replaced is UQ-18's).
2. Set Settings → Finance → **Employer costs** if the school pays an employer pension (default 0).
3. Turn on, in this order: *Accounts registry* (already planned), *Payroll*, then *Loans*. Loans need the other two.
4. Make sure a payment account open for **Pay payroll**, **Pay statutory** and **Disburse loans** exists (Settings → Finance → Payment
   Accounts), and that opening balances are in.
5. Library fines from salary: leave off.
6. With the permission rules on, rollbacks need a request (Finance) and an approval (High Rank): check that the two roles exist.

## Screen check list for the owner (P5)

1. Settings → Finance → Employer costs: set 10; save; it shows 10 after a reload.
2. Payroll → Payroll Runs: generate a month; the run appears Completed with its payslips (the PDFs may take a moment).
3. Open a Completed run → Void run (reason). It shows Voided; generate the month again.
4. Submit → approve (another person) → lock (a **third or at least not the submitter**: the submitter is refused).
5. Tax and pension payments: three rows due on the 14th of next month; Record payment on one: account, method, reference, file;
   a part payment leaves it Partial; paying the rest makes it Paid.
6. Open the locked run: "Salary payments"; pay unpaid salaries (account, method, reference, file); mark some Paid, one Failed; confirm.
   The ledger shows one Dr Salaries payable / Cr bank entry for the paid ones. Mark one Returned and see the entry reversed.
7. Try Request rollback on that run: refused with a message. On another run with nothing paid, request it as Finance; as High Rank
   open Approvals → Payroll rollback → Approve: the loans are restored and the due rows cancelled. Try approving as the same person: refused.
   Before locking an approved run, check the journal preview.
8. HR → Loans: with a staff loan approved, Disburse (the old one-click button is gone); then Record repayment, check the Statement
   shows principal and interest; Write off a loan as High Rank.
9. A loan with a payroll deduction: after locking, its Statement shows a Payroll row with the split.
