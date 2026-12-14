# Decisions made in Phase P7 (cash control): I-500 to I-599

[CHANGE TYPE]: NEW FILE (P7-01). Every line is **proposed, not yet confirmed** until the owner says otherwise. The owner
decisions and spec points that bind P7 are OQ-05 (one approver at any amount), OQ-13 (cheques wait in a clearing account),
D-29 (no production change without the owner) and SoD-09 / SoD-10 (see `DECISIONS.md` and documents 03 to 05).

Last updated: 2026-12-14 (P7-01).

| ID | Decision | Why | Where |
|---|---|---|---|
| I-500 | A transfer has no saved draft. It starts as PENDING_APPROVAL, or as APPROVED when its amount is at or below `finance.transfer.approvalThreshold` (0, the default, means every transfer waits). The `DRAFT` status stays in the type and is not used. | SM-16 lists a draft, but a two-field form needs none, and a draft is one more thing left open on an account. | `accountTransferService.createTransfer` |
| I-501 | A CANCELLED status is added (withdrawn by Finance before money moved), beside REJECTED (refused by High Rank). | SM-16 has no word for "the person who started it took it back", and calling that a rejection misstates who decided. | `account_transfers`, `/transfers/:id/cancel`, `/reject` |
| I-502 | The kind (settlement, cash deposit, withdrawal, funding, cheque clearing) is worked out from the two accounts, never chosen. | A chosen label could contradict the accounts. | `transferKindFor` |
| I-503 | A transfer needs both accounts ACTIVE, in MWK, with the Transfers use. Nothing is transferred into a clearing account. | A clearing account is filled by receipts only; a transfer into it would claim money is waiting that was never received. | `accountTransferService` |
| I-504 | A transfer larger than the source account's ledger balance is not blocked; the form warns. | The ledger can lag the bank (receipts not yet entered), and reconciliation is what finds a wrong balance. | `TransfersTab` |
| I-505 | A reference is required to record a transfer, except between two cash boxes. No file is uploaded with a transfer. One live transfer per sent reference on a source account; a rejected, withdrawn or reversed transfer frees its reference. | PR-26 names the reference as the proof; the statement match in P7-02 is the check. | service, `account_transfers_sent_reference_key` |
| I-506 | The expected charge comes from the source account's fee rule and can be changed when starting. The actual charge is amount sent minus amount received, and more than was sent cannot be received. | INV-19. | `expectedFeeOf`, `receiveTransfer` |
| I-507 | A sent or completed transfer is reversed by High Rank, not by the person who started it, with a reason. Both postings are reversed once, arrival first. | SM-16 names REVERSED but not who does it. | `reverseTransfer` |
| I-508 | Money already in transit can be received into an account that has since been switched off. It cannot be sent from or to one. | The money has arrived whatever the registry says; refusing would leave it in transit for ever. | `receiveTransfer` |
| I-509 | While cash control is on, a cheque from a student, for a library fine or from a sponsor is received only into a clearing account (CHEQUE was added to the methods a clearing account can support), and no payment out by cheque uses a clearing account. Staff loan repayments and the version 1 payment paths are not covered. | OQ-13. **Open question:** should a loan repaid by cheque also wait in clearing? | `lib/chequeClearing`, `listSelectable` |
| I-510 | A transfer holds a shared lock on its two accounts while it is written. | So neither can be switched off or archived under it, without making postings wait. | `lockAccounts` |
| I-511 | A transfer approved automatically (at or below the threshold) is not listed in the Approvals inbox. | Nobody decided it. | `approvals/cashControlAdapters` |
| I-512 | Files added that the plan does not list: `accountTransferService`, `transferAdviceService`, `approvals/cashControlAdapters`, `lib/chequeClearing`, `useAccountTransfers`, `TransfersTab`, and their tests. `routes/financeReconciliation.ts` is the plan's file. | The plan lists a reconciliation service for P7-02 only; transfers have their own rules. | listed |
| I-513 | The clearing step of four older integration suites now uses `TRUNCATE … CASCADE`. | Their hand-kept table lists had not named tables added in later phases (payments, expense payments, asset advances and others), so the statement failed on a migrated database. It runs only in the throwaway test database. | `accountingService`, `chartOfAccounts`, `financeClaims`, `financialRegister` `.itest.ts` |
