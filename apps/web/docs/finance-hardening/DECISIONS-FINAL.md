# Decision register: every open item settled (P9-06, 2026-12-31)

The owner asked for every question and pending decision to be debated against standard finance practice, settled and
implemented. This file is the settlement. Where it differs from an older row, **this file wins**.

**Rule used.** Every row marked "proposed, not yet confirmed" in DECISIONS.md and DECISIONS-P3.md to -P9.md is
**confirmed as written**, except the rows named below. Those confirmed as a batch are implementation details with no
competing industry practice worth a debate; they were reviewed, not re-argued one by one. OQ-01 to OQ-18 were already
answered by the owner.

"Confirmed" means confirmed as this system's working rule. It does **not** mean an accountant or lawyer has approved
it. The items that still need one are listed in section 4.

## 1. Changed and implemented now

| ID | Question | Case for leaving it | Case for changing | Verdict |
|---|---|---|---|---|
| I-136 | Can a term be billed again after its invoice is voided? | One row per student and term is simple and blocks double billing. | Void and re-issue is how billing errors are corrected; a void that blocks the term forces manual database work. | **Allow.** The database holds one *live* invoice per student and term. |
| I-509 | Does a staff-loan repayment by cheque need clearing? | It is internal money and rare. | A cheque is not money until it clears, whoever wrote it. | **Yes**, into the cheque clearing account. |
| I-320 | May one person create and confirm a salary batch? | The plan names no rule; small offices are short of hands. | Maker and checker on money leaving is the most basic payment control. | **No.** Someone else confirms. |
| I-431 | Segregation on fine waivers only when the permissions flag is on? | The flag is how new controls are phased in. | Nobody should forgive a charge they raised or owe; a control that can be switched off is weak. | **Always on.** |
| I-417 | Back-dating of library fine payments | Counter staff sometimes enter yesterday's slips. | Unlimited back-dating lets cash be hidden in an old date; fee payments already have a limit. | **Same limit as fees.** High Rank may go further back. |
| I-441 | Is the borrower told about a fine assessed by hand? | The "My library" page shows it. | People should be told of a charge and how to pay it. | **Notify**, with the payment instructions. |
| I-313 | Employer pension default 0% | The school may not have a scheme yet. | The Pensions Act 2023 requires at least 10% from the employer and 5% from the employee. A silent 0% under-records a legal cost. | **Default 10%.** |
| I-30 | Expired duplicate-protection keys | Harmless rows. | Unbounded growth. | **Purged daily** after their 90 days. |
| I-207 | Rejection reasons typed into a browser prompt | It works. | Prompts are unstyled, blockable and poor for screen readers. | **Dialog.** |
| I-425, I-442 | Check that a fine's paid figure matches its payments | The fine report already ties to the ledger. | The ledger tie cannot name the wrong fine. | **Rule INV-06.fine-payments added.** |

## 2. P9-06 build decisions (I-784 to I-792)

| ID | Decision | Why |
|---|---|---|
| I-784 | Go-live is signed by Finance, then High Rank, by a different person. Admin and others can read it only. | Part 6 §7; maker and checker. |
| I-785 | A sign-off is refused while any blocker stands, stores the checks it was made against with their hash, is never edited, and can only be withdrawn. Withdrawing Finance's withdraws High Rank's. | The signature must mean what was on screen. |
| I-786 | Blockers: integrity errors, unvalidated constraints, no payment account for fees, current month not open, broken posting map, no active Finance or High Rank user, a module flag off, a repair batch waiting, invoices not brought across. | Each one would make the books wrong or unusable on day one. |
| I-787 | Warnings, not blockers: unconfirmed asset and stock policies, duplicate budget lines, legacy cash balance, manual-review items, integrity warnings. | Real, but someone must judge them; they do not corrupt new entries. |
| I-788 | The five NOT VALID constraints are validated. A constraint that still had bad rows would stay NOT VALID and block sign-off; the deployment would not fail. | A deploy must not fail on old data. |
| I-789 | Demo awards stored as PERCENTAGE above 100 become FIXED_AMOUNT, with a note on each. | They are clearly kwacha amounts; the data is seed data. |
| I-790 | No "numbered payment needs an account" constraint. | RB-10 numbers legacy payments that have no account. |
| I-791 | INV-04 is two rules: more credit left than possible is an error; credit used without a record is a warning (two such rows exist from before credit applications were recorded). | The first can be spent twice; the second is history. |
| I-792 | INV-15, 16, 17, 18 and 30 have no nightly query. They are held by unique indexes, checks, triggers and the write path, each with its own tests. | A query cannot find what the database refuses to store. |

## 3. Debated and kept

| ID | Verdict |
|---|---|
| I-18 | Keep the compatibility triggers for this release. Removing them is a separate "contract" step once no old version can run. |
| I-106, I-211, I-216, I-236, I-244 | Keep the defaults (thresholds, tolerances, advance cap). They are settings the school can change; zero approval threshold is the strict choice. |
| I-221 | No combined "Approve and pay": with SoD-04 one person cannot do both, so the button would have no user. |
| I-300 | Keep: the person who submits payroll cannot lock it (built as SoD-06). |
| I-304 | Keep the 14th of the following month as the remittance due date (pension: the date reported for the 2023 Act). |
| I-428 | Keep: a part-paid fine is corrected by reversing the payment, then cancelling. |
| I-757 | Keep: employer pension is not calculated back into old payroll runs. |
| D-29 | Stands: merging and deploying need the owner's say each time. |

## 4. Still needs a person (software cannot settle these)

- **Accountant:** fixed-asset policy (I-715) and stock valuation method (I-733) stay labelled unconfirmed until Finance
  proposes and High Rank approves revision 2; PAYE bands and due date; the pension settings.
- **Lawyer:** whether library fines may be deducted from salary. The feature stays off (OQ-12).
- **Owner:** the database restore window has not been given, and there is no independent periodic backup export.

## 5. Correction tools (P9-07) and what is still not built

Books are corrected by new entries, never by editing old ones. P9-07 builds the three corrections that had no screen or
endpoint: expense reversal (PR-13, I-204), payment voucher reversal (I-221) and manual journals with approval and
reversal (Part 5 item 35, I-612). They are under Finances, Accounting, Corrections.

| ID | Decision | Why |
|---|---|---|
| I-793 | A correction is asked for by one person and decided by another (SoD-01). The decision and the posting are one transaction. A decided request is never edited or deleted. | Maker and checker; the request is part of the audit trail. |
| I-794 | Finance or High Rank asks for a reversal. Only Finance writes a manual journal. Only High Rank approves. | The roles already set in Part 5. |
| I-795 | An expense cannot be reversed while a voucher on it is waiting or booked, when it settles an asset advance, or when its invoice added fixed assets or cleared goods received. | Each of those has its own record, which would be left pointing at nothing. |
| I-796 | Reversing an expense marks it REVERSED, gives its budget lines back and voids its supplier invoice, so a corrected one can be recorded. Purchase commitments it used are not reopened. | The order was fulfilled; a new commitment needs its own approval. |
| I-797 | A manual journal may not use an account that is tied to a record (receivables, payables and the other control accounts), legacy cash, a heading or inactive account, a clearing account or a date inside a signed-off reconciliation. It cannot be dated in the future. | A control account must equal the records behind it. |
| I-798 | A journal in a closed month is refused unless High Rank overrides it and says why. | The same rule as any other posting. |
| I-799 | Only approved manual journals are reversed from the Corrections screen. Every other entry is reversed where it was made. | One way to undo each thing. |

Still not built:

| Item | Verdict |
|---|---|
| Approver chooses the budget line of an ambiguous expense (I-214) | Wanted. The recorder can choose it today. |
| Goods-received accrual for assets (I-728) | Deferred until assets are bought on credit often enough to matter. |
| Screen for supplier payment details (I-241) | Wanted. |

## Sources

- Pensions Act 2023: https://www.issa.int/sites/default/files/documents/2026-02/Malawi.pdf and
  https://mwnation.com/a-glimpse-at-the-new-pension-act/
