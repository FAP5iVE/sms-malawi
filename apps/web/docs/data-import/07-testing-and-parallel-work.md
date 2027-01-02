# Testing and fit with other plans

## Test layers
- Unit: readers, `inspectXlsx`, date, phone, number, matching, each adapter's `check` (pure).
- Integration (`vitest.integration.config.ts`, real Postgres): commit, resume, concurrency, constraints, posting.
- Route contract: every new route in `routeContract` and permission tests.
- UI: each state of each screen.
- Manual: Excel on Windows and on a phone, slow or dropped network.

## Release gate for each importer
1. Same file twice makes no duplicates.
2. Every input row ends with an outcome and a reason.
3. No mail, account, notification or publication happens unless asked.
4. A blank cell changes nothing.
5. Permission and ownership hold at check and at commit.
6. Interrupted commit resumes correctly.
7. Every record traces to file and row, and back.
8. Reverse never deletes something used since.
9. Money adapters: ledger equals sub-ledger and control totals.
10. No personal values in logs.

## Ownership

| Lane | Owns | Import rule |
|---|---|---|
| Student 360 (SIS-0 to SIS-7 on `feat/student-360`) | enrolment ledger, status changes, duplicate matching, timeline | Import writes through its services. Share `studentDuplicateService`. No second timeline |
| Historical Continuity (same branch) | terms (`AcademicTerm`), attendance corrections, seals, revisions, documents | Identity updates by import write a revision. Old papers go to HC documents, not an import table |
| Exam hardening | marks saving, roster, publication (including imported results), MANEB rules | Import calls its services; it is the only MANEB upload |
| Assets | stock ledger, asset register, catalogue | Import calls its services; it is the only bulk upload |
| Communications | all email and notifications | Invitations go through its gateway |
| HR | staff records, contracts, logins, pay | Staff import calls `employmentService` and `accountService`; staff import waits for HR-1 and HR-2 |
| Settings hardening | library lending rules (ACC-3.1), settings registry | Keep its rules in book-copy loans; register any new key with a reader |
| Analytics | figures and report screens | Term 0 and book counts go through its definitions |
| Finance hardening (complete, P9-07) | posting, periods, cutover, repair | Import never writes journals itself; balances only after the cutover is applied |
| Guardian portal | claims and verification | Imported links are unverified |
| Hills UI | look and wording | New screens follow the rulebook |

## Shared files (merge with care)
`schema.prisma`, `permissions.ts`, `pageAccess.ts`, `api-app.ts`, `auditService.ts`, `studentService.ts`, `examService.ts`, `attendanceService.ts`. Additive changes, rebase before merge, migrations in the `202708` block.

## Order across lanes
IMP-0.2 and 0.3 now → IMP-1.x in parallel with anything → G0 → IMP-2.x (staff after HR-1, HR-2; subject teachers after logins) → exam EX-13 → IMP-3.1, 3.2, 3.3 → exam EX-30 → IMP-3.4 → finance cutover applied → IMP-4.x → settings ACC-3.1 → IMP-5.1 to 5.3; assets AIH-1/AIH-2 → IMP-5.4 to 5.6 → HC-2 and exam EX-23 → IMP-6.x.
