# Decisions

Each line: the choice, what else was considered, why. The former **[owner]** defaults were decided on 30 December. **Confirmed** means you chose it.

## D1. One engine, adapters per domain
Rejected: a parser per module (rules drift, five security surfaces).

## D2. Parse on the server, from a file stored in R2
Option: parse in the browser and send rows. It avoids server memory and body limits, but the server then cannot prove the rows came from the stored file, which matters for money and marks. With the bounded unzip (B2) server parsing is safe at 4 MB and 5,000 rows.

## D3. The browser drives the commit in chunks; no queue
Options: Vercel Queues or Workflow (new moving parts, plan limits), an outside worker (cost), one long request (dies part way). Chosen: `POST /imports/:id/commit` does one chunk under a lease; the screen calls until done; anyone allowed can resume later. This matches guardian onboarding and survives a dropped connection. The daily cron only cleans up.

## D4. Five tables
`ImportBatch`, `ImportRow`, `ImportRecordLink`, `ExternalIdentifier`, `ImportMappingPreset`. Row issues are JSON on the row, templates live in code, approval and lease are columns on the batch.

## D5. No account and no email during import
Staff records no longer need an account: the HR plan (HR-1, its D-03 and D-04) makes `uid`, `email` and `role` optional and adds `accountService.grantLogin`. Import creates the record through `employmentService.createStaff`; a login is given later (IMP-2.7). The `pend_` placeholder ids this plan proposed are dropped.
Students already work without an account. Invitations are a separate, capped action (IMP-2.7).

## D6. Never match people by name alone
Order: internal registration or employee number, then a stored external identifier, then NRB number. Name plus date of birth plus sex only **suggests** a match, and a person must choose. This is the same rule as Student 360 D-07.

## D7. Student balances move as balances, not history. **Confirmed**
At one cutover date import what each student owes or has in credit. Old invoices and receipts stay in the old records (scan or attach them).
Rejected: replaying years of invoices and payments. It needs a fee structure and number for every old line, posts into closed years, and is where double counting comes from.
How: an invoice with `kind = BROUGHT_FORWARD`, `term = 0`, one per student per cutover year. Term 0 keeps the existing unique key, and the fee input schemas only accept 1 to 3, so nobody can create one by hand. Display code still needs the label (IMP-4.2). Posting: receivable against the transition adjustment (account 3200), the same as finance's own cutover (P9-04, built; I-763 to I-776). **Balances are imported only after that cutover is applied:** it can be applied once, and an invoice imported before it would be posted a second time.

## D8. Old records may be incomplete; current ones may not. **Confirmed**
Date of birth, district and guardian fields become nullable, with a database CHECK that requires them while the status is `ACTIVE` or `AWAITING_MANEB_RESULTS` (still the school's students). Only `GRADUATED` and `ARCHIVED` may be blank. Screens show "Not recorded".
Rejected: placeholder values.

## D9. Keep the school's own numbers **Decided 30 Dec**
A legacy admission number becomes `registrationNo` if it is free and unique. Otherwise the system issues one and keeps the old one in `ExternalIdentifier`. New numbers come from `SequenceCounter`, not a table scan.

## D10. Books get copies. **Confirmed**
Add `BookCopy` (accession number, condition, shelf) and link loans to a copy. With no data yet this is the cheapest it will ever be. Full spec: 08-book-copies.md.

## D11. Historical results are a separate source
`TermResult.source` and `AnnualResult.source`: `COMPUTED` or `IMPORTED`. Imported rows are published once a second person approves the batch, and result computation never overwrites them. The column and the publication rule are built by exam hardening (EX-23), which owns publication; this plan's importer (IMP-6.3) sets it.

## D12. Attendance history
Import daily rows for the current academic year only. Older years are not imported in this plan (database size, low use).

## D13. Formats
`.xlsx` and `.csv`. No `.xls` or `.xlsm`. Dates: real Excel dates are used as they are; text dates need the format chosen on screen (default day/month/year). Never guessed.

## D14. Permissions
`import.run`, `import.approve`, `import.viewAll`. The domain permission is still required, checked at upload **and** at every commit chunk. Anything that moves money, or writes history, needs approval by a different person.

## D15. Undo means reverse what is untouched
A record is removed or restored only if it has not changed since the import and nothing depends on it. Posted money is reversed with reversing entries. Everything else is listed with the reason.

## D16. Retention **Decided 30 Dec**
Staged rows: encrypted, deleted 30 days after the batch closes. Source files: 90 days, except finance, results and migration files, kept 7 years. Seven years is decided and stated in the privacy notice.

## Not imported, on purpose
Announcements, notifications, events and holidays (tens of rows; use the screens), audit and approval records (system made), journal entries and chart of accounts (maker and checker screens), payroll history (statutory; keep as documents), grading and system settings, bank account openings (a handful; existing screen), paper applications (low migration value; revisit after pilot).

## Formats and samples (decided 30 December 2026)
Import uses its own templates for every file type, including MANEB results (exam hardening deletes the old bulk form, so the MANEB template is required by 1 July 2027). Staff email is optional (HR plan). If the school later supplies a real MANEB download, admission register or balance sheet, add its headings as column aliases; a PDF reader for MANEB is added only if a PDF sample arrives.
