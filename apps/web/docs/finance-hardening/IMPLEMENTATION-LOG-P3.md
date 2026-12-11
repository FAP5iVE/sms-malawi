# Implementation log: P3 (receivables)

[CHANGE TYPE]: NEW FILE (P3). Kept apart from `IMPLEMENTATION-LOG.md` (parallel chats). Newest task last. Decisions are in `DECISIONS-P3.md` (I-100 onward).
Branch `finance-hardening/p3-receivables`, cut from `main` 62f9997. One commit at the end; nothing here is merged or applied to any database.

## P3-01 / P3-02  Accrual posting, deferred income, fee-to-revenue snapshots  (code done)
- Migrations `20261210000000_receivables_enum_values` (enum values, alone) and `20261210010000_receivables_invoice_accrual` (columns, constraints, UQ-10 when possible).
- `invoiceAccrualService`: pure arithmetic (`computeInvoiceLines`, `recognitionPlan` PR-01/PR-09, `releasePlan` PR-02), `generateInvoiceV2` (one transaction: invoice, lines, register row, entry, audit), the daily release job (`/api/cron/revenue-recognition`, also in `daily-tasks`).
- `feeService.generateInvoice` and `bulkInvoiceService` dispatch to it when `finance.v2.receivables` is on. Fee screen: "Revenue account" per fee. Invoice screen: recognition note.
- Tests: `invoiceAccrualService.test.ts` (37).

## P3-03  Payment v2  (code done)
- Migration `20261210020000_receivables_payments_v2`: payment columns (number, account, credit, normalised reference and namespace, status, verification, reversal fields, idempotency key), allocation applied/excess, UQ-07, UQ-08 (partial), CHK-05, a positive-amount check on numbered payments, TRG-07 (money fields of a numbered payment cannot change), allocation FK RESTRICT.
- `paymentV2Service.recordPaymentV2` (Part 4 §3.1 steps, PR-03, INV-03); `RecordPaymentV2Schema`; `POST /finances/payments` chooses the v2 body when `finance.v2.receivables` is on and then requires the Idempotency-Key.
- `GET /finances/access` also answers `receivablesV2`; the record-payment form shows Receiving account (from `/selectable`), Paid on, Paid by, a required reference unless cash, and a "record it anyway" prompt for a possible duplicate.
- Tests: `paymentV2Service.test.ts` (42).
- Not built here: the Payments list sub-tab and the evidence upload control and ticket route (see I-115); instalments are P3-09.

## P3-04  Student credit as a claimed liability  (code done)
- Migration `20261210030000_receivables_student_credit`: `student_credits` paymentId (backfilled), status, refundedAmount, version, CHK-07 (NOT VALID, validated when possible); tables `credit_applications` and `credit_application_lines`.
- `studentCreditService.applyCreditToInvoice` (claim per credit, application + line per fee, fees and invoice `paidAmount` up, `totalAmount` untouched, PR-04) and `applyCreditManually`.
- `feeService.generateInvoice` (v2) applies open credit inside the invoice transaction; the bulk preview reads only OPEN credits. `POST /finances/invoices/:id/apply-credit` with gate `credit.apply`; the invoice screen shows "Use ... of it on this invoice" when the student has credit.
- Payment v2 now sets `student_credits.paymentId`.
- Tests: `studentCreditService.test.ts` (13), including two invoices for one student interleaved and 200 random invoices (fees add up to the invoice).


## P3-05  Atomic add-line and late penalty  (code done)
- No migration: UQ-10, `latePenalty` and the line `kind` column came with P3-01. New error codes `DUPLICATE_LINE` and `UNBALANCED`.
- `invoiceAdjustmentService`: `addInvoiceLineV2` (lock, duplicate check, line, `increment` on the locked totals, PR-09 posting, INV-02 re-check, audit) and `applyLatePenaltiesV2` (claim per invoice, LATE_PENALTY line on `REVENUE.PENALTY`, PR-08 posting, one transaction each). `feeService.addInvoiceLineItem` and `applyLatePenalties` dispatch to them when `finance.v2.receivables` is on; flag off keeps the old code unchanged.
- `src/lib/invoiceStatus.ts` `derivedInvoiceStatus`; the invoice screen shows OVERDUE from it.
- Lint: the receiving-account default on the payment form (P3-03) is now a derived value, not an effect that set state.
- Tests: `invoiceAdjustmentService.test.ts` (19): totals by increment, PR-09 accounts, deferral, duplicate (check and unique-index), void, NOT_POSTED, INV-02 failure, penalty once / twice / two at once, payment landing before the claim, per-invoice failure. `feeService` and `financeClaims` tests pass with the flag mocked off.
- Not run: the row lock and UQ-10 on a real database (integration suite), the screen in a browser.

## P3-06  Payment reversal, invoice void, credit note  (code done)
- Migration `20261210040000_receivables_reversals`: enums AdjustmentRequestStatus, InvoiceAdjustmentKind; tables `payment_reversal_requests`, `invoice_adjustment_requests` (partial unique: one open reversal per payment, one open void per invoice; SoD CHECK; shape CHECK for void vs credit note). The P3-01 migration's invoice CHECK now allows a VOID invoice.
- `receivablesReversalService`: `requestPaymentReversal` / `approvePaymentReversal` (claims request, then payment RECORDED to REVERSED, takes allocations off fees and invoice, claims the untouched credit or stops naming what used it, reverses the ledger entry once through the register, re-checks INV-02), `requestInvoiceVoid`, `requestCreditNote`, `approveInvoiceAdjustment` (void PR-07 mirror; credit note negative line PR-09), reject and cancel for both.
- Approvals hub: sources `payment_reversal`, `invoice_adjustment` (`approvals/receivablesAdapters.ts`, one "[P3]" block each in shared constants and registry). Routes: `POST /finances/payments/:id/reversal-requests`, `POST /finances/invoices/:id/void-requests`, `POST /finances/invoices/:id/credit-notes`. `GET /finances/balance/:id` (staff) adds `pendingReversal` and `pendingAdjustments`. Gate rows and one new error-free path in the "[P3]" blocks.
- Screen: payment history shows Reversed / waiting for approval and "Request reversal"; invoice list shows "Request void" and "Request credit note" with an inline reason form.
- Tests: `receivablesReversalService.test.ts` (27). Approvals contract tests pass.
- Not run: the real row locks and partial indexes (migration run and integration suite come at the end), the screen in a browser, the full Approvals hub round trip over HTTP.

## P3-07  Refunds  (code done)
- Migration `20261210050000_receivables_refunds`: enums RefundStatus, RefundSource; table `refunds` (amount > 0, SoD CHECKs: approver is not requester, payer is not approver, shape CHECKs for approved / paid, FKs RESTRICT, delete-forbidding trigger).
- `refundService`: `requestRefund`, `approveRefund` (claims the credit with one conditional update, PR-05a), `rejectRefund`, `cancelRefund`, `payRefund` (account re-checked, reference unless cash, period check, PR-05b), `listRefunds`. `refundVoucherService` draws the voucher PDF.
- Routes: `GET /finances/refunds`, `POST /finances/refunds` and `/:id/{approve,reject,cancel,pay}`, `GET /finances/refunds/:id/voucher`. Gate rows `refund.view/request/approve/pay`. Hub source `refund` (approve and reject there).
- Screen: "Credits & refunds" under Billing (`?tab=credits`): student search, credit rows (started with, left, refunded, status), "Request refund" form, refunds list with Requested → Approved → Paid, approve / reject / withdraw / pay, voucher link, and a note of how many approved refunds wait to be paid.
- Tests: `refundService.test.ts` (35): plans, request limits and account rules, approve claim (partial and last of the credit, spent in the meantime, two approvals), requester cannot approve, approver cannot pay, reference rule, pay once, account re-check, date limits.
- Not built: refund of a reversed payment (I-140, open question).
- `refundVoucherService.test.ts` (2): the voucher draws to a real PDF for a paid and an approved refund (data and school identity mocked).
- Not run: the claim statement, CHECKs and delete trigger on a real database (migration run at the end), the voucher with real school data and logo, the screen in a browser.


## P3-08  Scholarships with approval, and sponsors  (code done)
- Migration `20261210060000_receivables_scholarships_sponsors`: enums ScholarshipFunding, ScholarshipApproval, SponsorChargeStatus; table `sponsors`; new `scholarships` columns (funding, sponsor, approval status defaulting to APPROVED for old rows, preparer/approver/rejecter, notes, endsAt, version) with CHECKs (funding shape, approver is not preparer, rejected is inactive, percentage at most 100) and the UQ-15 partial unique index; FKs scholarships→students and invoices→scholarships (added only when the data is clean); tables `sponsor_charges`, `sponsor_payments`, `sponsor_payment_allocations` with CHECKs, the unique account+reference index, and delete-forbidding triggers.
- `scholarshipService` (create, agreement upload, submit, approve, reject, withdraw, end, list), `sponsorService` (sponsors, statement, payment with PR-10 posting, advance allocation, void of a charge). Invoice generation (`invoiceAccrualService`) uses only approved awards and creates the sponsor charge; the legacy `feeService` lookup also filters on approved. `approveInvoiceAdjustment` (void) now voids the sponsor charge.
- Approvals hub: source `scholarship`. Routes: scholarship `submit/approve/reject/withdraw/end`, `agreement` (upload and view); `GET/POST /finances/sponsors`, `PATCH /finances/sponsors/:id`, `GET /finances/sponsors/:id`, `POST /finances/sponsors/:id/payments`, `POST /finances/sponsor-payments/:id/allocate`. Gate rows in the "[P3]" block.
- Screens: Scholarships (status, who pays, sponsor picker, add or replace agreement, send for approval, approve, reject with reason, withdraw, end award) and a new Sponsors tab (list with what each owes and what was sent ahead, statement, record payment, use an advance on open charges).
- Tests: `scholarshipService.test.ts` (13), `sponsorService.test.ts` (23), sponsor-charge cases added to `invoiceAccrualService.test.ts` (39) and `receivablesReversalService.test.ts` (29).
- Not run: migration `060000` on PostgreSQL (done with the other migrations at the end), the claim statements, CHECKs and triggers on a real database, the screens in a browser, the agreement upload against real storage, a test for the hub adapter itself.

## P3-09  Instalment reconciliation  (code done)
- Migration `20261210070000_receivables_instalments`: `installments.paidAmount`, backfill for rows marked PAID, CHECKs for the paid range and for status against paid amount (added NOT VALID and validated only if the data is clean), table `installment_allocations` (one source per row, unique per instalment and source, positive amount), delete-forbidding trigger. The PARTIAL status came with the first P3 migration.
- `installmentReconciliationService`: `splitPlan`, `planInstallmentAllocation`, `allocateToInstallments`, `reverseInstallmentAllocations`, `statusAfterReversal`, `planAddsUp`. Called from payment v2 (after the fee allocation), credit application, and payment reversal. `createInstallmentPlan` and the nightly job in `installmentService` follow the flag; with it off they are as before.
- Screen: `InstallmentPanel` on the student's payment history (schedule with paid, still owed, status; create a plan).
- Tests: `installmentReconciliationService.test.ts` (22), one hook test added to `paymentV2Service.test.ts` (43), fakes updated in the credit and reversal tests (still pass).
- Not run: migration `070000` on PostgreSQL, the overdue SQL statement and the CHECKs on a real database, the panel in a browser, a test for the changed `createInstallmentPlan`, the part of the reversal test that actually has allocations (covered at service level only).

## P3-10  Receipts and student statement  (code done)
- Migration `20261210080000_receivables_receipts`: `payments.receiptNumber`, `receiptAccountName`, `receiptAccountLast4`, `reversedReceiptKey`; partial unique index on the receipt number; CHECKs for the number format (`RCT-YYYY-` plus 6 or more digits) and for last four digits.
- Numbering: `lib/receiptNumber.ts`; `paymentV2Service` takes `RCT` from `nextNumber` in the payment's transaction and writes the account snapshot.
- Receipt PDF (`receiptService`): "Received into" line, "Reversed" stamp, REVERSED mark; `receiptV2Service.ensureReceiptV2` returns stored files, draws the reversed copy separately, numbers old payments on first draw. `GET /finances/payments/:id/receipt` and the record-payment response use it under v2; legacy path unchanged with the flag off for payments without a payment number.
- Student statement: `GET /finances/credits/:studentId/refunds` (safe fields), `useStudentRefunds`, and on the statement tab a "Credit and refunds" block and a "Reversed" label on reversed payments (flag on only).
- Tests: `receiptV2Service.test.ts` (14).
- Not run: migration `080000` on PostgreSQL, receipt PDF with the real logo and school data, real storage, the statement screen in a browser, a test for the new refunds route (gated and ownership-checked like `/credits/:studentId`).

## P3 follow-up  Open questions answered (I-140, I-153, I-159, I-165)  (code done)
- Decisions I-140, I-153, I-159 and I-165 changed from open questions to proposed answers; I-166..I-169 added. Still proposed, not confirmed by the owner. I-136 (voided invoice keeps its term slot) was not part of this request and stays open.
- I-140 refund of a reversed payment: migration `20261210090000_receivables_reversal_refund` (request columns, CHECK, FK, partial unique index). `refundService.openRefundForReversal` and `reversalRefundHoldPlan`; `receivablesReversalService` accepts and stores the refund choice and opens the refund on approval; screen: reversal form with "Also pay the money back to the payer"; hub detail row.
- I-153 sponsor refund of advance: migration `20261210100000_receivables_sponsor_refunds` (`sponsor_payments.refundedAmount` with cap CHECK, table `sponsor_refunds` with SoD, reference and status CHECKs, delete trigger). `sponsorRefundService` (request, approve, reject, withdraw, pay, list); `sponsorService` advance maths now subtracts refunded money; routes `/finances/sponsor-refunds` (list, request, approve, reject, cancel, pay); gates `sponsorRefund.*` in a [P3-F3] block at the end of FINANCE_GATES; hub source `sponsor_refund`; Sponsors screen (give back on a payment, list with approve, reject, withdraw, pay).
- I-159 instalment resync: migration `20261210110000_receivables_instalment_resync` (`amount >= 0`). `planResync` and `resyncInstallmentPlan`, called from add-line, late penalty, void and credit note.
- I-165 statement: `studentStatementService` (pure `buildStatementRows`, data loader, PDF), route `GET /finances/statements/:studentId`, `StatementDownloadButton` on the student tab and the staff invoice page. Shown and served only with the receivables flag on.
- Docs: `docs/security/endpoint-inventory.md` regenerated (role matrix unchanged).
- Tests added or changed: `sponsorRefundService.test.ts` (32), `studentStatementService.test.ts` (14), `receivablesReversalService.test.ts`, `refundService.test.ts` (75 across the two), `installmentReconciliationService.test.ts` (33), `invoiceAdjustmentService.test.ts`, `sponsorService.test.ts` (one new case). Full unit suite: 2,846 tests, 32 failing, every one in the baseline list (no new failures). ESLint clean on every changed web file.
- Run: all 57 migrations applied in order on a fresh PostgreSQL 16 database; the three new ones applied twice with no error. About 50 rule checks on the new constraints all behaved as intended (sponsor refund SoD, cap on advance, reference rule, delete trigger, FKs; reversal refund CHECK and FK; one reversal refund per payment while normal credit refunds stay free; instalment amount 0 allowed, negative refused).
- Not run: the integration suite (`*.itest.ts`), `prisma validate` and `prisma generate` (engine download is blocked, so type-check errors from the missing client remain and are the same kind as before), the new screens and PDF in a browser, the statement with real school data and logo, anything on Neon or real storage. The sponsor-refund claim statement is exercised by a fake, not by a real database transaction; the resync was not run against a real plan.

