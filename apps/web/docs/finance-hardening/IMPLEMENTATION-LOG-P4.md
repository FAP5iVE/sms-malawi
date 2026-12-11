# Implementation log: phase P4 (expenses, budgets, procurement, supplier invoices, advances)

[CHANGE TYPE]: NEW FILE. Written by the P4 chat; the shared `IMPLEMENTATION-LOG.md` is not edited here (the chat that merges P3, P4 and P5 folds this in).
Branch `finance-hardening/p4-expenses`, started from `main` at `62f9997` (its Vercel production build was READY). One commit for all of P4, by the owner's instruction.
Decision numbers I-200 to I-299, all "proposed, not yet confirmed" (`DECISIONS-P4.md`). Migration folders `20261220000000` onward.

## P4-01 Budget hardening  (A1-F6, A2-F4; X-28, X-31, X-33)

What was done:
- Migration `20261220000000_budget_hardening`: enum `BudgetApprovalStatus`; `budgets` gains `approvalStatus` (default APPROVED, all existing lines APPROVED), submit and approve
  stamps, `decisionReason`, `version`, a check that the approver is not the creator, a non-negative check (NOT VALID); UQ-14 (index when the data is clean, trigger always);
  `expenses.budgetId`; table `expense_budget_allocations` (UQ-31; written once, never changed or deleted; the expense and the line must be APPROVED; Σ ≤ the expense);
  backfill of the unambiguous approved expenses.
- `budgetService`: `createBudget` (DRAFT while `finance.v2.expenses` is on, duplicate refused), `submitBudget`, `approveBudget`, `rejectBudget` (claims, SoD-01), `budgetPosition`
  (the single source), `getBudgetVsActual` (same function), `getBudgetDetail` (allocations and commitments of one line), `updateBudgetSpent` (exact allocation, rows locked in ascending id order,
  availability check under the flag, High Rank override).
- `expenseApprovalService.approveExpense` passes the split and the actor and audits both kinds of override.
- Routes: `POST /finances/budget/:id/{submit,approve,reject}`, `GET /finances/budget/position`, `GET /finances/budget/:id/detail`; approval accepts `allocations`.
- Analytics read APPROVED budget lines only; the forecast reads APPROVED expenses only. Integrity rule INV-05.
- Screen: Budget tab has a Status column and Send for approval / Approve / Reject buttons by permission.
Files: see the final list at the end of this file.
Tests: `budgetService.test.ts` (new, T-05), `financeClaims.test.ts` (updated), `integrityMonitorService.test.ts` (rule list).
Decisions: I-200 to I-208.
Remains: editing an existing line; the drill-down screen (the endpoint exists); budget windows' transition table (X-33) is untouched (see "What remains").

## P4-02 Expense lifecycle v2  (A1-F8, EV-A; X-08, X-27, X-32)

What was done:
- Migration `20261221000000_expense_lifecycle`: `expenses` gains `payeeName`, `emergency`, `emergencyReason`, `version` and a check that an emergency has a reason.
- New `expenseService.ts`: `createExpense` (named fields only; SALARIES, budget line, supplier, purchase order and goods receipt rules under the flag), `attachExpenseEvidence`
  (new row, old one superseded, `receiptKey` pointer kept), `listExpenseEvidence`, `getExpenseEvidenceUrl`.
- `expenseApprovalService.approveExpense`: under the flag, owed not cash, evidence above the threshold, goods receipt for a purchase order unless emergency, version bump.
- New setting `finance.expense.evidenceThreshold` (shared keys, metadata, schema, Settings route, Finance settings field).
- Routes: `POST /expenses` rebuilt, receipt upload and view go through the evidence rows, `GET /expenses/:id/evidence`; `GET /finances/access` returns `expensesV2`.
- Screens: Expenses tab shows a budget-line picker, hides SALARIES and the "paid" approval while the flag is on, and offers the over-budget override.
Tests: `expenseService.test.ts` (new), `financeClaims.test.ts` (flag-on cases), `ExpensesTab.budgetOverride.test.tsx` (over-budget case).
Decisions: I-209 to I-214.

## P4-03 Expense payment vouchers  (A1-F9, CT-04/05; PR-12; UQ-24; INV-21)

What was done:
- Migration `20261222000000_expense_payments`: enums `ExpensePaidStatus`, `ExpensePaymentStatus`; `expenses.paymentStatus/paidTotal/heldTotal` (+ checks, backfill of expenses
  version 1 marked paid); tables `expense_payments` and `expense_payment_allocations` with UQ-24, SoD-04 check, TRG-08 (never deleted; fixed once written) and immutable allocations.
- New `expensePaymentService.ts`: `recordExpensePayment`, `approveExpensePayment`, `rejectExpensePayment`, lists; PR-12 booking through the register.
- Routes: `POST /expenses/:id/payments` (multipart), `GET /expenses/:id/payments`, `GET /expense-payments`, `POST /expense-payments/:id/{approve,reject}`; `mark-paid` is 410 under the flag.
- Setting `finance.expensePayment.approvalThreshold` (default 0); gates `expensePayment.{view,record,approve}`; integrity rule INV-21.
- Screens: `ExpensePaymentDialog.tsx` and `ExpensePaymentsPanel.tsx` (new), wired into the Expenses tab.
Tests: `expensePaymentService.test.ts` (new), `financeClaims.test.ts` (mark-paid keeps payment columns, 410 under the flag), `expensePayments.itest.ts` (new, not run).
Decisions: I-215 to I-222.

## P4-04 Commitment lifecycle  (A1-F7, OP-11; X-29; UQ-11, UQ-12)

What was done:
- Migration `20261223000000_commitment_lifecycle`: `budget_commitments` gains `consumedAmount`, `releasedAmount`, release reason/who/when and two checks; table `budget_consumptions`
  (never changed or deleted); UQ-11 and UQ-12 (indexes when the data is clean); backfill of consumed and released commitments.
- `budgetWindowService`: reserve (locked, approved line, availability from the one definition), resize, commit (claim), consume in parts, release with a reason; `getBudgetAvailability`
  now reads the budget position. `budgetService.budgetPosition` and the expense availability check count only what commitments still hold.
- `procurementService`: requisition and order cancellation release the commitment; order creation resizes the reservation; order approval is a claim and refuses a missing reservation
  under the flag; new `closePurchaseOrder`. `expenseApprovalService` consumes the order's commitment under the flag.
- Route: `POST /procurement/purchase-orders/:id/close`.
Tests: `budgetWindowService.test.ts` (new), `commitmentLifecycle.itest.ts` (new, not run), `financeClaims.test.ts` mock extended.
Decisions: I-223 to I-230.

## P4-05 Purchase order guards  (A1-§10B, OP-12; X-34; UQ-13; D-15, OQ-10)

What was done:
- Migration `20261224000000_po_guards`: UQ-13 (partial unique index when the data is clean) and a `total = subtotal + tax` check (only if existing orders satisfy it). No backfill was
  needed: `purchaseRequisitionId` is already NOT NULL.
- `procurementService.createPurchaseOrder`: requisition row lock, one live order per requisition, totals from `computePurchaseOrderTotals`, mapping of the UQ-13 refusal.
Tests: `procurementPoGuards.test.ts` (new; also covers the P4-04 procurement paths).
Decisions: I-231 to I-233.

## P4-06 and P4-07 Supplier invoices, three-way match, bridge to expenses  (A1-F7, A2-MC-08; X-46; C-03; UQ-23; INV-22)

What was done:
- Migration `20261225000000_supplier_invoices`: enums; `supplier_invoices` and `supplier_invoice_lines` (amount, SoD and status checks, UQ-23, never deleted, fixed once approved, lines fixed after matching);
  `expenses.supplierInvoiceId` (unique); `supplier_payment_details` (encrypted number, one live row per number, SoD).
- New `supplierInvoiceService.ts`: record, `computeMatch` (pure), match, dispute, void, approve (creates the expense), lists, awaiting-invoice, supplier ageing, payment details.
- Routes in `routes/procurement.ts`: `/procurement/supplier-invoices` (list, awaiting, ageing, get, record, `:id/{match,dispute,void,approve}`), `/procurement/suppliers/:id/payment-details`, `/procurement/supplier-payment-details/:id/{approve,retire}`.
- Settings `procurement.match.qtyTolerancePercent` and `.priceTolerancePercent`; gate `supplierInvoice.view`.
- Screens: Supplier invoices tab (new `SupplierInvoicesTab.tsx`, `useSupplierInvoices.ts`) under Spending: awaiting-invoice list, record dialog, match result, check, dispute, void, approve or accept with reason.
- An invoice turns PAID when its expense is paid in full (`expensePaymentService`).
Tests: `supplierInvoiceService.test.ts` (new), `expensePaymentService.test.ts` (invoice PAID), `supplierInvoices.itest.ts` (new, not run).
Decisions: I-234 to I-242. Not built: the screen for supplier payment details; the "awaiting invoice" marker inside the Procurement workspace.

## P4-08 Asset advances v2  (A1-EV-B, OP-16/17; X-43; PR-14, PR-15; INV-18; SM-14; SoD-08)

What was done:
- Migration `20261226000000_asset_advances_v2` (the plan's M11): enum values `PARTIALLY_RECONCILED` and `ASSET_ADVANCE`; `asset_advances` gains payment account, method, reference, proof, supplier, purchase order,
  register link and the three accounted totals with checks (INV-18) and a backfill; table `asset_advance_reconciliations` (never changed or deleted); CASCADE to RESTRICT on the request link; unique reference per payment account.
- New `assetAdvanceService.ts`: `recordAdvanceV2` (proof, payment account, cap, PR-14), `reconcileAdvanceItems` (spent, returned, written off; PR-15; claims; SoD-08), `advanceBalance`.
- Routes: `POST /assets/requests/:id/advances` branches on the flag (form with proof when on); `POST` and `GET /assets/advances/:id/reconciliations`; gate `advance.reconcileItems`.
- `assetService.resolveAdvance` no longer closes an advance that has a ledger entry. Setting `assets.advance.maxPercentOfRequest`.
- Screens: `AdvanceDialogsV2.tsx` (record with proof, account for in steps), `useAdvancesV2.ts`, Assets page wiring.
Tests: `assetAdvanceService.test.ts` (new), `financeClaims.test.ts` (older routes refuse a posted advance), `assetAdvances.itest.ts` (new, not run).
Decisions: I-243 to I-249.

## Verification (what was run, and what was not)

Run, on a fresh local PostgreSQL 16 (installed from the Ubuntu archive in the session):
- Every migration in `prisma/migrations`, in order, from the first one to `20261226000000`: applied with no error. My seven migrations (`20261220000000` to `20261226000000`) were then run **twice more** on the same database: no error, no change.
- Each new database rule was exercised with SQL that must be refused or allowed, and each behaved as intended (about 90 checks): UQ-14 and the budget trigger, allocation guards and immutability, expense emergency check, expense payment totals and status check, voucher reference uniqueness, SoD-04 check, voucher and allocation immutability, commitment checks and UQ-11, consumption immutability, UQ-13 and the purchase order total check, supplier invoice number, amount, approver and status checks, invoice and line immutability, one expense per invoice, supplier payment detail rules, advance totals and checks, advance reference uniqueness, reconciliation checks and immutability, and RESTRICT on deleting a request that has an advance.
- The backfills, on a database stopped just before my migrations and seeded with old-style rows: an approved expense with exactly one matching budget line got its allocation; an expense matching two lines was **not** guessed; `budgets.spent` was not changed; legacy PAID expenses, CONSUMED and CANCELLED commitments, and RECONCILED and WRITTEN_OFF advances were backfilled correctly.
- The SQL of the two new integrity rules (INV-05, INV-21) runs and finds the inconsistencies planted for it.
- The security documents (`docs/security/endpoint-inventory.md`, `role-resource-matrix.md`) were regenerated with the renderers in `test/security/docGen.ts` (the generator was first run on untouched main and reproduced the committed files exactly). Only the endpoint inventory changed. The merging chat regenerates them again.
- A hand re-read of every changed source file for `noUncheckedIndexedAccess` (no unguarded `rows[0].x`, `const [row] = ...; row.x`) and for string values in Prisma enum filters (typed or cast).

**Not run** (nothing here can run them): the unit suite and its baseline comparison, eslint, `prisma validate` and `prisma generate`, the TypeScript type check, the integration suite (the new `*.itest.ts` files were written, not run), the browser screens, Neon, real file storage, and a Vercel build. The new unit tests were traced by hand against the code; expect some to need small fixes when first run. A heuristic search for unused imports found none.

## Switching on (owner)

Everything new is behind `finance.v2.expenses`, and vouchers and advances also need `finance.v2.accountsRegistry` (the payment accounts). With both off, behaviour is as before, with these exceptions that apply always and only make things stricter or more exact: expense approval writes exact budget allocations; a purchase order total over its reservation needs High Rank and available budget; commitments are released with a reason when a requisition or order is cancelled; an advance that has a ledger entry is not closed by the older routes; the forecast and analytics read approved data only.
Settings to review before switching on (all in Settings, Finance or defaults in code): `finance.expense.evidenceThreshold` (default 50,000, proposed), `finance.expensePayment.approvalThreshold` (0: every payment needs an approver), `procurement.match.qtyTolerancePercent` and `.priceTolerancePercent` (0, proposed), `assets.advance.maxPercentOfRequest` (100, proposed).

## What remains, and open questions

- Not built: a screen for supplier payment details (endpoints exist); a payment voucher does not yet read them; the combined "Approve and pay" action; reversal of an expense (PR-13) and of a payment voucher; a screen to split one expense across budget lines at approval (the API takes the split); editing an existing budget line; the "awaiting invoice" marker inside the Procurement workspace; voucher PDF; a database rule for X-32 (Salaries) and the X-27 contract step; the INV-22 and AP-ageing-to-ledger tie checks.
- Rejection reasons for budgets, vouchers and invoices use the browser prompt dialog for now.
- Open questions for the owner: the four proposed defaults above; whether advances without a purchase order should have a cap (they have none); whether fixed assets and inventory (OQ-14, OQ-15) are to be capitalised; whether a second approver is wanted above some payment amount (D-18); whether `PROCUREMENT` is the right expense category for expenses created from supplier invoices and for advance spending with no linked expense.
- For the merging chat: shared files touched in marked `[P4]` places: `schema.prisma` (new block at the end plus small in-place field additions to Budget, Expense, BudgetCommitment, AssetAdvance, and relation lines on Supplier, PurchaseOrder, PurchaseOrderLine, GoodsReceipt, FinancialAccount, FinancialEvidence, FinancialTransaction), `permissions.ts` (one block at the end of `FINANCE_GATES`), `settings.ts` types and schema (keys in the finance area), `schemas/finance.ts` (end), `financialUnitOfWork.ts` (one error code), `FinanceSettings.tsx` (one field), `routes/settings.ts` (one value in GET and PATCH), the finances page (one tab), `useFinances.ts`, `api.ts`, `integrityMonitorService.ts` (two rules at the end), `financeAccess.test.ts` (one line). The approvals hub source list was not changed.

## Files in this change

- `apps/web/docs/finance-hardening/DECISIONS-P4.md`
- `apps/web/docs/finance-hardening/IMPLEMENTATION-LOG-P4.md`
- `apps/web/docs/security/endpoint-inventory.md`
- `apps/web/prisma/migrations/20261220000000_budget_hardening/migration.sql`
- `apps/web/prisma/migrations/20261221000000_expense_lifecycle/migration.sql`
- `apps/web/prisma/migrations/20261222000000_expense_payments/migration.sql`
- `apps/web/prisma/migrations/20261223000000_commitment_lifecycle/migration.sql`
- `apps/web/prisma/migrations/20261224000000_po_guards/migration.sql`
- `apps/web/prisma/migrations/20261225000000_supplier_invoices/migration.sql`
- `apps/web/prisma/migrations/20261226000000_asset_advances_v2/migration.sql`
- `apps/web/prisma/schema.prisma`
- `apps/web/src/app/(auth)/assets/page.tsx`
- `apps/web/src/app/(auth)/finances/page.tsx`
- `apps/web/src/components/assets/AdvanceDialogsV2.tsx`
- `apps/web/src/components/finances/BudgetTab.tsx`
- `apps/web/src/components/finances/ExpensePaymentDialog.tsx`
- `apps/web/src/components/finances/ExpensePaymentsPanel.tsx`
- `apps/web/src/components/finances/ExpensesTab.tsx`
- `apps/web/src/components/finances/SupplierInvoicesTab.tsx`
- `apps/web/src/components/finances/__tests__/ExpensesTab.budgetOverride.test.tsx`
- `apps/web/src/components/settings/FinanceSettings.tsx`
- `apps/web/src/hooks/useAdvancesV2.ts`
- `apps/web/src/hooks/useFinances.ts`
- `apps/web/src/hooks/usePermissions.ts`
- `apps/web/src/hooks/useSupplierInvoices.ts`
- `apps/web/src/server/__integration__/assetAdvances.itest.ts`
- `apps/web/src/server/__integration__/budgetHardening.itest.ts`
- `apps/web/src/server/__integration__/commitmentLifecycle.itest.ts`
- `apps/web/src/server/__integration__/expensePayments.itest.ts`
- `apps/web/src/server/__integration__/supplierInvoices.itest.ts`
- `apps/web/src/server/lib/financialUnitOfWork.ts`
- `apps/web/src/server/routes/__tests__/financeAccess.test.ts`
- `apps/web/src/server/routes/__tests__/financeClaimRoutes.test.ts`
- `apps/web/src/server/routes/assets.ts`
- `apps/web/src/server/routes/finances.ts`
- `apps/web/src/server/routes/procurement.ts`
- `apps/web/src/server/routes/settings.ts`
- `apps/web/src/server/services/__tests__/assetAdvanceService.test.ts`
- `apps/web/src/server/services/__tests__/budgetService.test.ts`
- `apps/web/src/server/services/__tests__/budgetWindowService.test.ts`
- `apps/web/src/server/services/__tests__/expensePaymentService.test.ts`
- `apps/web/src/server/services/__tests__/expenseService.test.ts`
- `apps/web/src/server/services/__tests__/financeClaims.test.ts`
- `apps/web/src/server/services/__tests__/integrityMonitorService.test.ts`
- `apps/web/src/server/services/__tests__/procurementPoGuards.test.ts`
- `apps/web/src/server/services/__tests__/supplierInvoiceService.test.ts`
- `apps/web/src/server/services/analytics/financeAnalytics.ts`
- `apps/web/src/server/services/assetAdvanceService.ts`
- `apps/web/src/server/services/assetService.ts`
- `apps/web/src/server/services/budgetService.ts`
- `apps/web/src/server/services/budgetWindowService.ts`
- `apps/web/src/server/services/expenseApprovalService.ts`
- `apps/web/src/server/services/expensePaymentService.ts`
- `apps/web/src/server/services/expenseService.ts`
- `apps/web/src/server/services/forecastService.ts`
- `apps/web/src/server/services/integrityMonitorService.ts`
- `apps/web/src/server/services/procurementService.ts`
- `apps/web/src/server/services/supplierInvoiceService.ts`
- `packages/shared/schemas/finance.ts`
- `packages/shared/schemas/settings.ts`
- `packages/shared/types/api.ts`
- `packages/shared/types/permissions.ts`
- `packages/shared/types/settings.ts`
