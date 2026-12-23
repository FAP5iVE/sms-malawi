# Decisions and open questions: status

[CHANGE TYPE]: NEW FILE (P0-05). A mirror of the D-xx decisions and OQ-xx open questions in
`01-verification-and-decisions.md` §6 and §7, with their **current status**. The wording of each decision
and question is copied from Part 1, which stays the source of truth: if the two ever disagree, Part 1 wins and
this file is corrected.

Update the **Status** column (never the wording) when the owner or accountant answers, and add a line to
`IMPLEMENTATION-LOG.md` saying what changed and when.

Last reviewed: 2026-12-06 (P2-07 code done; OQ-01 to OQ-18 answered; I-07 to I-09 and I-61 to I-93 confirmed; I-10 to I-60 still proposed).

## 1. Decisions (D-xx)

| ID | Decision | Source (Part 1) | Status |
|---|---|---|---|
| D-01 | **Accrual architecture**: invoice-time receivables; revenue or deferred-income treatment. | User | Decided by the owner |
| D-01a | **Transition method**: opening *cutover entries* at an accrual cutover date, rather than restating every historical entry. History before the cutover keeps its as-posted basis except verified corrections. | Planner / **OPEN** (accountant) | Decided by the owner 2026-12-06: cutover entries (OQ-02). |
| D-01b | **Revenue recognition mode** is a setting: `TERM_START` (deferred until the term start date, default) or `ON_INVOICE`. | Planner / **OPEN** | Decided by the owner 2026-12-06: recognised at term start, the default. |
| D-02 | **Employer-side statutory costs** (employer pension and other applicable items) recorded separately from employee deductions. | User | Decided by the owner |
| D-03 | **Financial accounts are configurable**, not hardcoded: *Settings → Finance → Payment Accounts*. Cash, bank, Airtel Money, TNM Mpamba, POS and cheque-clearing only where actually used. | User | Decided by the owner |
| D-04 | **Enforce the financial permission matrix.** Finance creates/processes; High Rank oversees/approves; Admin administers the system and users, with no unrestricted finance write. | User | Decided by the owner |
| D-05 | **Historical repair covers the complete available history**; only reliably reconstructable records are corrected; unverifiable differences go to manual review; every adjustment is auditable. | User | Decided by the owner |
| D-06 | **Payment method (how) and financial account (where) are stored separately.** A method is never used as an account. | User | Decided by the owner |
| D-07 | **Staff library fines follow the same payment/account workflow**; library staff cannot receive payment or approve waivers. | User | Decided by the owner |
| D-08 | **Atomic posting is the rule**: the business write, register row, journal entry and balance update commit together. A durable `PENDING/FAILED` posting state plus a recovery queue exists for the cases that cannot be atomic (bulk/long jobs, legacy rows, timeouts). | Planner (satisfies A1-F3, A2-F1) | Planner decision, in force unless the owner objects |
| D-09 | **Central `FinancialTransaction` register** connects domain records to journals; domain models stay. | Audit (adopted) | Adopted from the audits |
| D-10 | **Additive schema only**; legacy columns stay and are documented. | Planner | Planner decision, in force unless the owner objects |
| D-11 | **All finance arithmetic uses `Decimal`** (Prisma runtime), 2 decimal places; rounding **half-up**; allocations use the largest-remainder method. | Planner / **OPEN** (rounding rule, OQ-03) | Decided by the owner 2026-12-06: half-up at 2 dp confirmed (OQ-03). |
| D-12 | **Journal immutability enforced in the database** (triggers) and balances = Σ posted lines; `ChartOfAccount.balance` remains as a cache verified nightly. | Planner | Planner decision, in force unless the owner objects |
| D-13 | **Existing account codes never renumbered.** New accounts are added; posting rules use **AccountMapping keys**, not hardcoded codes. | Planner | Planner decision, in force unless the owner objects |
| D-14 | **`1000 Cash / Bank` is kept as "Unallocated (legacy)".** Historical postings move to real accounts only through approved reclassification entries with evidence. | Planner | Planner decision, in force unless the owner objects |
| D-15 | **One PO per requisition** initially, enforced; multi-PO needs explicit commitment allocation later. | Planner / **OPEN** (OQ-10) | Decided by the owner 2026-12-06: one PO per requisition (OQ-10). |
| D-16 | **One active scholarship per student per academic year**; stacked awards require an explicit later feature. Validate against existing data first. | Planner / **OPEN** | Decided by the owner 2026-12-06: one active scholarship per student per year. |
| D-17 | **Approval ≠ payment** for expenses; payment is a separate record with account and evidence. A combined "Approve & record payment" UI action produces both records atomically. | Planner | Planner decision, in force unless the owner objects |
| D-18 | **Dual control thresholds** are settings (e.g., second approval on expense payments, refunds, transfers above amounts). Manual journals, write-offs, period re-open and historical repair **always** require High Rank approval. | Planner / **OPEN** (amounts, OQ-05) | Decided by the owner 2026-12-06 (OQ-05): one approver at any amount; the thresholds stay settings, so a limit can be added later. |
| D-19 | **Monthly financial periods** with a configurable fiscal-year start. | Planner / **OPEN** (OQ-04) | Decided by the owner 2026-12-06 (OQ-04): the fiscal year starts in **September**; monthly periods. |
| D-20 | **Inventory valuation postings are deferred** until a costing policy exists; large variance write-offs may post to a loss account meanwhile. | Planner / **OPEN** | Owner 2026-12-06: no costing policy yet (OQ-15); valuation postings stay deferred. Still open for a policy. |
| D-21 | **Fixed-asset capitalisation and depreciation are included** but gated on an accountant-approved policy. | Planner / **OPEN** | Owner 2026-12-06: no fixed-asset policy yet (OQ-14); stays gated. Still open for a policy. |
| D-22 | **Refunds** only from an open `StudentCredit` or a reversed payment; always approved; paid from a registered account. | Planner | Planner decision, in force unless the owner objects |
| D-23 | **Staff fine payroll deduction** is optional, **off by default**, needs written/recorded consent + HR approval + a cap; legality to be confirmed. | Planner / **OPEN** (OQ-12) | Decided by the owner 2026-12-06 (OQ-12): the feature stays off. |
| D-24 | **Sponsor receivables are included** (SponsorCharge / SponsorPayment). | Audit (adopted) | Adopted from the audits |
| D-25 | **Integration tests run against a real Postgres (Neon branch)**; concurrency tests are mandatory for every claim/posting path. | Planner | Planner decision, in force unless the owner objects |
| D-26 | **Reports read the ledger or the register**; parallel module calculations are retired or reconciled. | Audit (adopted) | Adopted from the audits |
| D-27 | **Currency: MWK only.** A `currency` field exists on accounts and transactions, but multi-currency/FX posting is out of scope. | Planner | Planner decision, in force unless the owner objects |
| D-28 | **Staged rollout behind feature flags** (SystemSettings keys `finance.v2.*`), module by module, each with a rollback path. | Planner | Planner decision, in force unless the owner objects |
| D-29 | **No deploy/push without explicit authorisation.** | User | Decided by the owner |

## 2. Open questions (OQ-xx)

All 18 were answered by the owner on 2026-12-06 (Status column). Every answer kept the default except OQ-04 (September, not January).
OQ-14 and OQ-15 were answered "no policy yet" (2026-12-06). On 2026-12-22 the owner asked for P8-05 and P8-06 to be built and not gated: they are built with the policy as editable data and labelled implementer defaults (DECISIONS-P9.md, I-715 to I-741). The question wording is unchanged and an accountant should still answer it.

| ID | Question | Needed before | Default if unanswered | Status |
|---|---|---|---|---|
| OQ-01 | Which providers/accounts exist today (banks, wallets, POS, cheque, cash offices)? | P2-04 | Registry starts empty; legacy `1000` remains. | ANSWERED 2026-12-06: Finance registers the accounts in the app; the registry starts empty, legacy 1000 stays (default kept) |
| OQ-02 | Accrual transition: cutover entries (D-01a) or back-dated restatement? Cutover date? Have financial statements already been issued from the system? | P9-04 | Cutover entries at the start of the current term. | ANSWERED 2026-12-06: cutover entries at the start of the current term, history left as posted (default kept) |
| OQ-03 | Rounding rule (half-up vs bankers) and whether tambala (cents) are ever collected. | P1-01 | Half-up, 2 dp. | ANSWERED 2026-12-06: half-up at 2 dp confirmed by the owner (default kept). Earlier note, 2026-11-25: owner accepted half-up at 2 dp as the working default; still open for the accountant. It lives in one constant, `ROUNDING` in `src/lib/money.ts`. |
| OQ-04 | Fiscal year start month; are terms the reporting periods? | P2-05 | Calendar year, monthly periods. | ANSWERED 2026-12-06: fiscal year starts in **September** (not the default January); monthly periods (changes the default) |
| OQ-05 | Approval thresholds (expense payment, refund, transfer, write-off, backdating days). | P4-03 | All payments above MWK 0 need a single approver; configurable. | ANSWERED 2026-12-06: one approver at any amount; thresholds stay settings (default kept) |
| OQ-06 | Employer statutory items and their rules/rates; which remittance bodies. | P5-01 | Employer pension % setting only. | ANSWERED 2026-12-06: employer pension % only (default kept) |
| OQ-07 | Is VAT/withholding tax charged on supplier invoices? | P4-06 | Not modelled; amount fields only. | ANSWERED 2026-12-06: VAT and withholding tax not modelled (default kept) |
| OQ-08 | Term start/end dates: where authoritative? | P3-01 | Use SystemSettings term dates if present **(verify)**. | ANSWERED 2026-12-06: SystemSettings term dates are authoritative (default kept) |
| OQ-09 | Should loan interest be recognised when collected or accrued? | P5-06 | When collected. | ANSWERED 2026-12-06: recognised when collected (default kept) |
| OQ-10 | Are split POs per requisition ever needed? | P4-05 | No (D-15). | ANSWERED 2026-12-06: one PO per requisition (default kept) |
| OQ-11 | Credit expiry/refund policy for student credit. | P3-07 | No expiry; refund by approval. | ANSWERED 2026-12-06: no expiry; a refund needs approval (default kept) |
| OQ-12 | Is salary deduction for library fines lawful/acceptable at the school? | P5-08 | Feature stays off. | ANSWERED 2026-12-06: salary deduction for library fines stays off (default kept) |
| OQ-13 | Cheque handling: when is a cheque "received" vs "cleared"; bounced-cheque fee? | P7-01 | Receive into cheque-clearing account; reclass on clearing. | ANSWERED 2026-12-06: received into a cheque-clearing account, reclassified when cleared; no bounced-cheque fee (default kept) |
| OQ-14 | Fixed-asset policy: capitalisation threshold, depreciation method/rates. | P8-05 | Not started. | ANSWERED 2026-12-06: no policy yet; stays gated until an accountant approves one (still open for a policy) (default kept) |
| OQ-15 | Inventory costing method and which stores are valued. | P8-06 | Not started. | ANSWERED 2026-12-06: no costing policy yet; valuation deferred (still open for a policy) (default kept) |
| OQ-16 | Record retention period for financial history and evidence files. | P8 | 7 years, no auto-purge. | ANSWERED 2026-12-06: 7 years, no auto-purge (default kept) |
| OQ-17 | Staff payment details for payroll disbursement (bank/wallet) — captured where? **(verify)** staff profile fields. | P5-04 | Disbursement records by batch/account, not per staff account. | ANSWERED 2026-12-06: disbursements recorded per batch and paying account; no per-staff bank fields (default kept) |
| OQ-18 | Do student fines ever get added to the next invoice? | P6 | No (deferred). | ANSWERED 2026-12-06: no; student fines are not added to the next invoice (default kept) |

## 3. Implementer choices made inside the plan's gaps

These are choices the plan does not specify. They were put to the owner, who **confirmed all four** on 2026-11-24
(reply: "yes i confirm"). They apply to P0-03 and are recorded so a later phase can see why the code is shaped this way.

| ID | Choice | Where it applies |
|---|---|---|
| I-01 | Pending flag-change proposals are stored in `SystemSettings` (key `finance.v2.proposals`, one proposal per module, row locked `FOR UPDATE` while it changes). No new table, because P0 allows no schema change (additive migrations start in P1). | `settingsService.ts` |
| I-02 | Only the **Finance** role can propose a flag change and only **High Rank** can approve or reject it; **Admin** can read the screen but not change anything. The proposer can never decide their own proposal. | `routes/settings.ts`, `settingsService.ts` |
| I-03 | A written reason is required on every proposal, 1 to 500 characters. | `settingsService.ts`, `FeatureRollout.tsx` |
| I-04 | The audit row for a flag change is written straight after the change commits, not inside the same transaction. It moves inside the transaction when P1-11 makes financial audit transactional. | `settingsService.ts` |
| I-05 | The baseline checks compare **journal references**, because the code stores no link between a journal entry and the record that caused it (plan X-13). A reversal is matched by `VOID-<reference>`. | `tools/finance-baseline/checks.mts` |
| I-06 | The integration harness creates a throwaway **database** per run (not a schema), because seven existing migrations check for enum types with `pg_type` lookups that ignore schemas and would fail inside a database that already holds the app. | `src/server/__integration__/harness.ts` |

## 4. Implementer choices made during P1

Not specified by the plan. **I-07 to I-09 confirmed by the owner on 2026-11-25** ("I agree with them"); each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-07 | `moneyInput` caps an amount at `MONEY_MAX` = 9,999,999,999.99 (the largest value a `Decimal(12,2)` column holds) unless the caller passes a lower `max`. The plan wants the bound to come from settings; a shared schema cannot read settings, so this is the safe default until the threshold settings exist (OQ-05). `moneyInput` was applied to six fields: payment amount, payment allocation amount, expense amount, library-fine amount, fee-structure create and update. | `packages/shared/schemas/finance.ts` |
| I-08 | `createJournalEntry` keeps its **0.01 balancing tolerance** after P1-01. Exact balancing is task P1-03 (A2-F2, X-10) and a test pins the tolerance so it cannot change by accident. Line amounts are now rounded half-up to the cent first, as the database column would store them. | `accountingService.ts` |
| I-09 | In `feeService`, the money tolerances (`+ 0.01`, `> 0.01`) are replaced by exact comparison, because the tolerance existed only to absorb float error. Result: one cent over a fee's balance is an overpayment. See the behaviour-change list in the log. | `feeService.ts` |
| I-10 | The optional `tx` is the **last** parameter of `createJournalEntry`, `postEntry`, `voidEntry` and `recordPaymentEntry`; the plan writes it first (`fn(tx?, …)`). Trailing keeps every existing call site compiling unchanged; the behaviour is what the plan specifies (use the passed client or open its own). | `accountingService.ts` |
| I-11 | With the balancing tolerance removed (I-08 is **superseded**: the 0.01 tolerance ended in P1-03), `payrollApprovalService.lock` computes deductions exactly (`totalGross - totalNet` with the money utility) and skips the deductions line only when it is zero. Before, it skipped it at `<= 0.01`, which only the tolerance hid. No other caller needed a change. | `payrollApprovalService.ts` |
| I-12 | `accountingService` signals ledger rule breaks with `LedgerError` (`ALREADY_POSTED` 409, `UNBALANCED` 422, `NOT_FOUND` 404) so routes can answer with the plan's codes; messages are unchanged. The claim uses `isPosted` until P1-05 adds `status`. | `accountingService.ts` |
| I-13 | Reversal semantics for P1-04: each posted entry can be reversed at most once (INV-07), **including a reversal entry** (reversing a reversal restores the original effect, once). Reason mandatory, 1 to 500 characters. Existing reversals are **not** back-linked (reference is not unique); that is the P9 repair. The mirror is dated now until period rules exist. | `accountingService.ts` |
| I-14 | The plan's single "M02" is delivered as separate migration folders: `20261126090000_journal_reversal_columns` (P1-04: reversal columns and UQ-02) now, and the remaining journal columns, CHK-01 and triggers with P1-05. Smaller steps are easier to test and to roll back. | `prisma/migrations` |

## 5. Implementer choices made in P1-05

Proposed, **not yet confirmed by the owner**. Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-15 | `sequence_counters` (planned in M01) is created by P1-05, because entry numbers need it. A database trigger assigns `entryNumber` (`JE-{year}-{000000}`, Malawi year, gapless) and the migration numbers existing entries in date order (RA-4 for `JE`). P1-06 must not create the table again; P2-07 reuses it. The year's counter row stays locked until the transaction commits (R-03), so a transaction that posts one entry and then creates another could deadlock with a concurrent one. | migration, `schema.prisma` |
| I-16 | A caller cannot supply or change an entry number. P2-07 must change the trigger function if it wants the application to allocate numbers. | migration |
| I-17 | In the schema, `entryNumber` `""` and `lineNumber` `0` mean "not assigned yet"; the database replaces them on insert. | `schema.prisma`, migration |
| I-18 | Temporary compatibility with the previous application version: setting only `isPosted` moves a draft to POSTED, and setting only `reversedAt` moves a posted entry to REVERSED. The old version can no longer write a zero-amount line or a one-line entry. Remove once no old deployment can run. | migration |
| I-19 | An entry must be inserted as a draft, then given lines, then posted (needed for TRG-03). Scripts that insert posted entries fail, and so does a script that deletes posted journal rows (for example a demo-data reset). | migration, seed scripts |
| I-20 | A posted row allows exactly one change, the reversal (`status`, `reversedAt`, `reversedByUid`, `reversalReason`). A reversed row allows none. A later task that links old entries (`financialTransactionId`, `periodId`, RA-5) has to replace the trigger function in its own migration. | migration |
| I-21 | `TRUNCATE` is not blocked (used to reset throwaway and demo databases), and the table owner can disable triggers. The triggers guard against application and ordinary SQL writes, not against the database owner. | migration, integration test, fixture |
| I-22 | `FinancialSourceType` holds only the values the specification names (PAYMENT, INVOICE, EXPENSE, EXPENSE_PAYMENT, PAYROLL_RUN, LIBRARY_FINE). | migration |
| I-23 | Claims use `status`; reports still read `isPosted`, which a check keeps equal to `status <> DRAFT`. | `accountingService.ts` |
| I-24 | The backfill writes only what follows from stored flags. It does not guess sources, creators or reversal links. | migration |
| I-25 | `createJournalEntry` rejects fewer than two lines or a CHK-01 breach with `VALIDATION_ERROR` 400. In payroll lock a zero amount gets no line, a negative net pay is a debit on salaries payable (the payroll calculation does not stop net pay going below zero), and a run with zero gross and net books no entry. The baseline check PR-01 would list such a run. | `accountingService.ts`, `payrollApprovalService.ts` |
| I-26 | A line write first updates its draft entry, so posting and line edits are serialised at every isolation level. Two transactions editing the lines of one draft may deadlock; the loser can retry. CHK-01 also rejects `NaN`. | migration |

## 6. Implementer choices made in P1-06

Proposed, **not yet confirmed by the owner**. Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-27 | M01 is delivered as one migration folder per task (as I-14): `20261127090000_financial_register` now (register, idempotency, job runs, evidence); `posting_exceptions` with P1-07, UQ-16 with P1-08, `financial_audit_log` and TRG-05 with P1-11. | `prisma/migrations` |
| I-28 | A payment and its journal entry now commit together (D-08). If posting fails, for example because account `1000` or `4000` is missing, the payment is refused instead of being saved without an entry. The posting rule is unchanged (DR 1000, CR 4000); P3-03 replaces it. | `feeService.ts`, `accountingService.ts` |
| I-29 | Only payment recording uses the register in P1-06. Expense approve and mark-paid, library fine pay and payroll lock and rollback move to it in P1-08. `recordPaymentEntry` is kept, now used only by the integration test. | services |
| I-30 | A second request with a key that is being processed gets 409 `IN_PROGRESS` at once (no waiting). The same key with a different request, or from another person, gets 422. Only finished operations are stored: a failed one leaves nothing, so the same key can be sent again (status `FAILED` is unused). Records expire after 90 days; no job removes them yet. | `financialUnitOfWork.ts` |
| I-31 | The key is honoured whenever it is sent and required (400 `IDEMPOTENCY_KEY_REQUIRED`) only while `finance.v2.ledgerEngine` is on, so older screens keep working. A replay from the database answers 200 with `Idempotent-Replay: true` and the stored body, without receipt, log or search update. | `financialUnitOfWork.ts`, route |
| I-32 | The Redis `idempotent()` filter on the payment route stays in front: for 24 hours it repeats a successful answer with its first status and header `Idempotent-Replayed: true`. It stores successes only. The database record is the guarantee when Redis is unavailable or has forgotten. | `middleware/idempotency.ts`, `routes/finances.ts` |
| I-33 | Transaction numbers `TXN-{year}-{000000}` are assigned by a database trigger from the business date in Malawi time, gapless, and cannot be supplied or changed (as I-15, I-16). The year's counter row stays locked until commit. | migration |
| I-34 | The register's `occurredAt` becomes the journal entry date (X-14). A payment uses its `paidAt`, which is still the time of recording; business dates entered by people arrive with the P3 and P4 posting rules. | `financialRegisterService.ts` |
| I-35 | A reversal of an entry made before the register existed is registered without `reversalOfId`; the journal's own once-only rule (UQ-02) still applies. | `financialRegisterService.ts` |
| I-36 | The screen keeps one key per invoice in the browser session until the server confirms the payment. If the key turns out to be used by an earlier, different payment, the screen reloads finance data and asks the user to check before recording again. | `api-client.ts`, `useFinances.ts` |

## 7. Implementer choices made in P1-07 to P1-09

Proposed, **not yet confirmed by the owner**. Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-37 | The queue and the retry worker are in one new file the plan does not list, so the register service stays free of scheduling and listing. | `postingRecoveryService.ts` |
| I-38 | `acknowledgedByUid` and `acknowledgedAt` are added beyond the specification. An ACCEPTED problem is never listed again (and its row is not retried); a RESOLVED one is listed again if it is still there. Resolving needs a note. | migration, service |
| I-39 | Automatic retry stops after 5 failures, with waits of 15, 60, 360 and 1440 minutes; `postingAttempts` counts failures only. "Retry now" stays possible. A retry that fails again answers 200 with `posted: false`, because the failure was recorded. | service, route |
| I-40 | Records with no journal entry are listed, never posted. They are matched by the reference the old code built (fee payments also by amount, since payments on one invoice share it). An item closes itself when the record is covered. If one kind has more than 2,000, nothing of that kind is closed. | service |
| I-41 | The check runs with the daily tasks (04:00 UTC), at most once per hour. There is no "scan now" endpoint, so the first listing appears after the next daily run. | cron, service |
| I-42 | Until P1-10 the routes use role lists that follow Part 5 §1.3: Admin, High Rank and Finance read; Finance and High Rank act. The banner counts everything unresolved. | `routes/finances.ts`, `finances/page.tsx` |
| I-43 | Expense approval and mark-paid are all or nothing: if the entry cannot be posted the action is refused. A zero amount books nothing. Mark-paid of an expense that is not approved answers 409 (was 400). | `expenseApprovalService.ts` |
| I-44 | A budget line covers an expense when year and category match and its term is the expense's or full-year. More than one: refused. None: refused unless High Rank (or the super user) gives a reason of 1 to 500 characters, audited in the same transaction; no line moves. The Approvals Hub cannot give a reason. | `budgetService.ts`, `ExpensesTab.tsx` |
| I-45 | Fine payment moved from the route into `libraryWorkflowService` (DR 1000, CR 4300, as before). P6 replaces the posting rule. | service |
| I-46 | Late penalties: one transaction per invoice; one run per school day, shared by the cron and the single-task route; a failed run gives the day back; the count is of penalties actually applied. | `feeService.ts`, `latePenaltiesJob.ts` |
| I-47 | A loan request locks the staff row, which also stops two PENDING requests; UQ-16 covers APPROVED, DISBURSED and REPAYING. The approver may also disburse (segregation of duties is P1-10). No new upper limit on repayments (P5-06). Loans and advances still post nothing to the ledger. | `hrService.ts`, migration |
| I-48 | Idempotency keys: expense approve and mark-paid, fine pay, waiver approve, payroll lock and rollback, loan approve, disburse and repay, advance reconcile and write-off. Other steps rely on their claims. The Approvals Hub calls without keys. A key kept after a lost answer can replay an old lock result if the run was rolled back since, in the same browser session. | routes, hooks |
| I-49 | Payroll register events are `RECOGNITION:vN` and `REVERSAL:vN`; a run locked before the register is reversed as `REVERSAL:{entryId}`. Discarding a stuck run is unchanged. | `payrollApprovalService.ts` |
| I-50 | The two closed fine routes keep their permission checks and answer 410 naming the replacement. "Send to Finance" shows instructions and records nothing. | routes, library screens |

## 8. Implementer choices made in P1-10 to P1-13

Proposed, **not yet confirmed by the owner**. Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-51 | With `finance.v2.permissions` on, the super user is judged by their own role for finance gates (V-13), not waved through. With it off, every route keeps its old role list; the refusal text differs from before. | `verifyPermission.ts`, routes |
| I-52 | `lower_rank` loses `finance.viewInvoices`. Library keeps the old fine keys while the flag is off. Salary-structure writes are gated; salary reads, procurement, reports and rollout routes are unchanged. The admin cron route for late penalties stays. High Rank views expense receipts under v2. Screens keep the old rules while the flag is off. | `permissions.ts`, routes, screens |
| I-53 | Segregation of duties (SoD-05, 06, 07, 08, 14) is enforced only with the flag on, inside the transaction. SoD-08 needs two finance people. Recording a loan repayment on one's own loan is SoD-14; the payroll run is not a person. `settingsService` is imported lazily in the permission helper to avoid a cycle. | `selfReview.ts`, services |
| I-54 | `financial_audit_log`: no foreign keys (a row must outlive what it describes); TRUNCATE is blocked; `seq` is INTEGER; the row is the last write of the transaction and holds the school-wide audit lock to commit; the actor's role falls back to the stored one; secret-looking keys are masked (`maskForAudit`); the general `AuditLog` remains as an after-commit mirror. | migration, `auditService.ts` |
| I-55 | `verifyFinancialAuditChain` exists but is not scheduled and cannot detect rows cut off the end. `PATCH /settings/finance` is one transaction, all or nothing. Areas not yet audited are listed in the log (procurement, budget commit/reserve/consume, invoice notes, file keys, `markOverdueInstallments`, missing-journal scan, chart seed, budget remap, dead `clearFine`). | service, route |
| I-56 | Payroll run is keyed per month; real bulk invoice runs per year, term and class (a preview sends no key); the Approvals Hub sends no key (as I-48); forms that create non-money records are not keyed. | hooks |
| I-57 | Integrity checker v1: INV-01, 02, 06, 07, 08 only, exact comparisons (no tolerance), 2,000 rows per rule (more means nothing of that rule is closed), run hourly at most with the daily tasks, not behind a flag, no manual trigger (the cron endpoint runs all daily tasks). A failing rule makes the task fail; no `JOB_FAILURE` item. Records with no journal entry stay with the P1-07 scan. Entries before the register are history (P9). | `integrityMonitorService.ts` |
| I-58 | "Entry with no register row" (INV-06.entry): a student-payment entry (reference `PAY-` and 8 characters) is held to the first register row; any other entry to the first register row of another kind, because the register took over in two deployments (P1-06, P1-08). | `integrityMonitorService.ts` |
| I-59 | An answer the server replays from an earlier request is never shown as a success: the key is released, finance data is reloaded, and the person is told nothing new was added. This applies to payments and to every money action sent through `apiAction`. Replaces the lost-answer caveat in I-48 and extends I-36. | `api-client.ts`, `useFinances.ts`, `QueryProvider.tsx` |
| I-60 | A payment cannot allocate the same fee (`lineItemId`) twice; the schema refuses it. This closes a corruption that existed before this work. | `packages/shared/schemas/finance.ts` |

## 9. Implementer choices made in P2-01 to P2-03

**Confirmed by the owner on 2026-12-06** ("Confirm all"). Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-61 | Chart v2: 46 accounts, defined once in `packages/shared/constants/chartOfAccounts.ts` and copied into the migration (a test fails if they differ). Existing accounts keep their name and balance. `isSystem` accounts (wired into posting rules) cannot be renamed, retyped or switched off by hand. A heading takes no postings (TRG-06). A switched-off account takes no new postings, but a reversal may still use it. | migration, `chartOfAccountsService`, `accountingService` |
| I-62 | Changes to the chart, the posting map and the registry need `finance.v2.accountsRegistry` on; reading never does. Codes 1010-1049, 1050-1099, 1300-1339, 1340-1379 are reserved for payment accounts. | routes, `assertRegistryOn` |
| I-63 | Posting map: 47 keys. Flag off: the resolver returns the old codes and reads nothing. Flag on: the ACTIVE mapping, and a key with no usable account refuses the posting (`NOT_CONFIGURED`), never a guess. An approved change affects only later postings. SoD-13 applies to everyone, the super user too. There is no key for manual "salaries" expenses (they use `EXPENSE.PAYROLL`). `postingRecoveryService` still names the old codes. | `accountMappingService.ts` |
| I-64 | `fee_structures.revenueMappingKey` is a new nullable column; an empty one means the fee's category decides, as before. | migration, `feeService.ts` |
| I-65 | The registry lives in its own router at `/finances/financial-accounts` (registered before `/finances`) with its own gates: view, view details, manage, approve, select. Anyone who may record a payment or an expense payment may read the masked pick-list. | `routes/financeAccounts.ts`, `permissions.ts` |
| I-66 | Account numbers: AES-256-GCM, a token that names its key, the context bound in. The duplicate check uses a keyed fingerprint of bank + number (a phone number ignores the operator's name). A bank typed two ways ("FDH" and "FDH Bank") is two banks to the check; picking from the suggested list avoids this. A missing key refuses the save. Rotation by `FINANCE_DATA_KEY_PREVIOUS`; pin `FINANCE_FINGERPRINT_KEY` before rotating. | `lib/fieldCrypto.ts`, runbook |
| I-67 | Creating an account makes its ledger account in the same transaction: the lowest free code in the category's range, under a lock, named like the account. While the registry made it, renaming the payment account renames the ledger account. The chart service writes no audit row when joined to this transaction (the audit row must be the last write); the payment-account audit row names the ledger account. | `financialAccountService.ts` |
| I-68 | Sensitive details of a live account (number, provider, ledger link, methods, uses) become a pending change, one at a time, approved by someone other than the proposer (SoD-01). Other details change at once. Editing a submitted draft takes it back to unsubmitted. Moving the ledger link is refused once the ledger account has postings. | service |
| I-69 | Lifecycle: submit (manage) → approve (approve gate, not the creator and not the submitter) → ACTIVE ⇄ INACTIVE (activating again is an approval, so not the creator) → ARCHIVED, only from DRAFT or INACTIVE. A draft never approved can be archived (discarded). Archive is refused while the ledger balance is not zero, a draft entry touches the ledger account, a change is pending, or another account settles into it. P7 adds statement lines and settlements in transit. | service, migration |
| I-70 | Before submit: a bank or wallet account needs provider, number and registered name; cash needs a custodian; clearing needs the account it settles into; every account needs a method and a use. Methods are limited by kind (bank: transfer, cheque, card; wallet: the three wallet methods; cash: cash). | `schemas/finance.ts`, service |
| I-71 | The pick-list shows only ACTIVE accounts open for the workflow, the method and the currency (default MWK). Nothing calls it yet: the payment forms keep their current account until P2-05. | `listSelectable` |
| I-72 | Revisions keep masked values only. An archived account is read-only in the database, its revisions and ledger link stay for good. The first 9 suggested providers are Malawi banks and the two mobile-money operators; they are suggestions and can be switched off. | migration |


## 10. Implementer choices made in P2-04 to P2-07

**Confirmed by the owner on 2026-12-06** ("Confirm all"). Each states the default taken so it can be reversed.

| ID | Choice | Where it applies |
|---|---|---|
| I-73 | Payment Accounts is a sub-navigation entry in Settings → Finance, and `?view=<section>` opens a section first (the Approvals inbox links to it). Opening an account shows a modal, not a side drawer; the list row only offers Review or Submit and View, every other action is in the modal. | `FinanceSettings.tsx`, `PaymentAccounts*.tsx` |
| I-74 | Drafts and pending changes of payment accounts appear in the Approvals hub as one source, `financial_account`. A draft sent back returns to draft. | `approvals/registry.ts`, `registryAdapters.ts` |
| I-75 | The detail view needed three small backend additions: `GET /finances/financial-accounts/:id/transactions` (posted lines on the ledger account), `openingEntryId` and `submittedByUid` on the account view, and the name of who made each revision. Reconciliation shows "Not yet" until P7. | `financialAccountService.ts`, `routes/financeAccounts.ts` |
| I-76 | The registry routes take no idempotency keys (a repeat is refused by the state rules instead); the opening-balance routes do. | `useFinancialAccounts.ts` |
| I-77 | Periods reuse `finance.v2.accountsRegistry`; no new flag. Flag off: no period is read and posting is exactly as before. On with no period ever generated: as before. On with periods: the school-time (Blantyre) day of the entry must fall in an OPEN period; a day no period covers is `NOT_CONFIGURED`, a closed or being-closed one `PERIOD_CLOSED`. TRG-04 backs this in the database when an entry goes from draft to posted: it refuses a CLOSED period and an entry that carries a period other than the one holding its date (`PERIOD_MISMATCH`); only the service refuses SOFT_CLOSED. | `financialPeriodService.ts`, migration M05 |
| I-78 | A SOFT_CLOSED period is refused like a closed one until the High Rank override arrives with the period close (P8-03). Nothing closes a period yet, so no period leaves OPEN in P2. | service |
| I-79 | A period must be exactly one calendar month (CHECK) and `startDate` is unique; no exclusion constraint on overlaps (the month-shape check plus unique start already rule overlap out). A period that is not OPEN cannot be deleted; the dates and fiscal year of a period never change. | migration M05 |
| I-80 | Generating periods is allowed with the flag off. Runbook: generate the current fiscal year **before** switching the registry on, because enforcement starts the moment periods exist and the flag is on. The setting is cached, so the start month is read through `settingsService`. | `generatePeriods`, runbook §2f |
| I-81 | Generated years are one contiguous run and the first includes today, so generating can never lock out today's work. The fiscal-year start month (`finance.fiscalYearStartMonth`, default 1) can be set only with the first generation, through the periods route. A fiscal year is named by the calendar year it starts in (shown "2026/27" when it starts after January). | service, screen |
| I-82 | The daily job generates the next fiscal year when the last period ends within 60 days. The Periods screen is under Settings → Finance (the spec says Finance → Control → Periods; that menu does not exist yet). No close or reopen, and `account_period_balances` is created but left empty until P8-03. | cron route, `FinancialPeriods.tsx` |
| I-83 | An opening balance is its own request table (`opening_balances`), not a draft journal entry, so a rejected or abandoned request leaves no gap in the entry numbers. | migration, `openingBalanceService.ts` |
| I-84 | `FinancialSourceType` gets the value `OPENING_BALANCE` in its own migration (a new enum value cannot be used in the transaction that adds it). | migration `20261204010000` |
| I-85 | Evidence is required: a statement for bank and wallet accounts, a signed cash count for cash. It goes through the API as multipart (4 MB; PDF, JPEG, PNG, WebP), under the new storage prefix `finance_evidence` (finance bucket, folder `evidence`; readable by admin, finance, high rank). The server computes the SHA-256. The file is uploaded before the database transaction, so a failed save can leave one orphan file. | `lib/storage.ts`, service |
| I-86 | One request may be waiting or approved per account (partial unique index). The preparer can neither approve nor reject their own request (no withdraw). The account must be ACTIVE; the date cannot be in the future; a negative balance is allowed only for a bank account (overdraft). | service, migration |
| I-87 | An opening balance is refused when the **net** of posted lines on the ledger account up to that date is not zero (net, so a reversed pair does not block it); otherwise the statement figure would be counted twice. The period is checked when preparing and again when approving. | service |
| I-88 | Posting: entry type and source type `OPENING_BALANCE`, event key `OPENING`, direction NONE, absolute amount, noon of the as-of day in Blantyre, `entryKind = OPENING`, the other side `EQUITY.OPENING` through `createMappingResolver`, reference `OB-FA-nnn`. The account row is claimed by its version before posting; a revision `opening_balance` is written; the audit row is last. | service, `financialRegisterService.ts` |
| I-89 | The database makes `openingEntryId` and `openingBalanceDate` immutable once set. So an opening balance cannot be reversed in P2; a later phase that needs it must replace that guard knowingly. Editing the opening date after posting is refused; a waiting request blocks archiving. | migration `20261204020000`, `financialAccountService.ts` |
| I-90 | Two routes beyond the spec's list: reject, and a read of the requests of one account. The Approvals hub shows the evidence file names only and says to open the account first. | `routes/openingBalances.ts` |
| I-91 | `nextNumber(tx, key, scope)` returns the number as an integer. It refuses the keys `JE`, `TXN` and `FA` (used by the ledger and the registry) and an empty key or scope. It is not behind a flag. Invoice numbers use key `INV`, scope = the year the academic year opens in, and keep the format `INV-YYYY-0001`. | `invoiceNumberService.ts` |
| I-92 | A trigger on `invoices` and a backfill keep the `INV` counter ahead of every number already issued, so old code and seed data cannot make the counter hand out a used number. Rollout-only edge: while old and new code run side by side, a race for one number could fail one request, which is then retried by the user. | migration `20261204030000` |
| I-93 | The invoice number is taken after the credit updates, inside the invoice's own transaction (so a rollback returns it); that transaction has longer limits (wait 10 s, run 20 s). The old retry-on-unique-violation loop is removed. Receipt numbers are left to P3-10 (`nextNumber(tx, 'RCT', year)`). | `feeService.ts` |
