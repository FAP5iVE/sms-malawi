# Implementation log, Phase P7 (cash control)

Branch `finance-hardening/p7-cash-control`, from `main` at `424589d`. Decisions: `DECISIONS-P7.md` (I-500 onward). Merge and switch-on notes: `runbooks/backup-and-freeze.md` §2g.

Status: P7-01 done. P7-02 to P7-05 not started.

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
