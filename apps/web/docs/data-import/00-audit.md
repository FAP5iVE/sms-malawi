# Audit

## How this was checked
Code reading of `main` (routes, services, schema, shared types, sibling plans), a unit-test run, and two small reproductions.
Not done: the app was not run end to end, no database was used (the Prisma engine download is blocked here), and no screen was clicked. Findings marked **[run]** were reproduced; **[read]** come from code reading.

Unit run on a clean install: the suite needs `@testing-library/jest-dom`, which `main` does not declare (the `historical-continuity/hc-0` branch adds it). With it added: 3,866 passed, 22 failed in 15 files. Those failures were not traced; the Prisma client could not be generated here, so do not treat them as known-good or known-bad.

## A. The GPT report

Verdict: the direction is right (one engine, per-domain rules, staging, provenance, historical mode). Several facts are wrong or missing, and the data model it proposes is larger than needed.

| GPT claim | Result |
|---|---|
| Bank and mobile money statement import with mapping, preview, hashing, duplicates, balances | Confirmed |
| MANEB results: bulk form, 200-row limit | Partly wrong. The form cannot reach 200 rows: see B3 |
| MANEB candidate bulk registration and pasted numbers | Confirmed |
| Marks: batch save | Confirmed. Validation is good (max mark, class members, locked states). Blank handling is not: B6 |
| Attendance: class-scoped batch | Confirmed. Only PRESENT, ABSENT, LATE exist |
| Guardian backfill: dry run, resume, rollback | Confirmed. Best precedent in the repo |
| No general student or applicant importer | Confirmed |
| Two CSV exporters skip formula protection | Confirmed (library page twice, `ManebRegistrationPanel`) |
| Reuse the ExcelJS parser (4 MB, 5,000 rows) | Unsafe as it stands: B2 |
| `openingBalances` routes are part of student balance migration | Wrong. They are for bank, cash and mobile money accounts. Finance rules say receivable and payable openings are never typed; they come from sub-ledgers |
| Import excused absences | No such status |
| Import staff attendance | No model |
| Import individual book copies and accession numbers | No model. `Book` holds only `totalCopies` and `availableCopies` |
| Import a subject catalogue and library categories | Subjects are a code constant; book category is an enum |
| Historical results need an importer | Incomplete. Imported results would stay hidden: B8 |
| Eleven new tables and eleven permissions | More than needed. The engine here uses 5 tables and 3 permissions |
| Maturity scores (4/10 and so on) | No method behind them. Ignore them |
| Student 360 owns the derived timeline | Confirmed |

## B. Findings the report missed

### B1. Critical: HR can create a System Administrator [read]
`POST /hr` allows roles `admin` and `hr`. `CreateStaffSchema.role` accepts every role except `parent`, and `hrService.createStaff` puts it straight into the Firebase claims. It then **returns the temporary password in the response** and emails it to the address the caller typed. `POST /users` is admin-only, so this route goes around it. This path does not call the role change policy, which would only block `parent` anyway. `hr.assignRole` is held by hr too, so checking that permission alone would not fix it.
Fix: HR plan task HR-0 T2 (was IMP-0.1). An importer with a role column would have turned this into a bulk problem.

### B2. High: a small spreadsheet can exhaust server memory [run]
`parseStatementXlsx` calls `workbook.xlsx.load` and checks the row limit afterwards. A 3.56 MB workbook (inside the 4 MB cap) with 250,000 repetitive rows took about 4.5 s and 600 MB of extra memory. `exceljs` 4.4.0 also has published resource-exhaustion advisories (CVE-2026-78206, CVE-2026-128346), and I found no fixed upstream release.
The live bank statement import is exposed to anyone who can import statements. Fix: IMP-0.2. A check using only `node:zlib` rejected the same file in 42 ms (+28 MB) and passed a normal 5,000-row, 20-column file.

### B3. High: the MANEB bulk form fails on large classes [run]
`express.json` is capped at 50 KB for every route. 180 results with 9 subjects is 51,661 bytes and returns **413**; 150 rows passes. The form allows 200 and the service allows 500. Fix: IMP-0.4. The same cap rules out sending any large import as JSON.

### B4. Medium: spreadsheet formula injection in two exports [read]
Fix: IMP-0.3.

### B5. High for imports: creating a person creates a login and sends mail [read]
- Staff creation always makes an enabled Firebase account and emails a password. `StaffProfile.uid` and `email` are required and unique, so a former cook with no email cannot be recorded.
- Student creation with an email does the same, and also proposes a guardian portal link.
- Resend's free plan allows 100 emails a day and 3,000 a month, shared with password resets. Old email addresses bounce, and a high bounce rate can suspend the account.

So 300 students through the current service would send mail nobody asked for, fail part way, and use up the day's quota.

### B6. High for imports: a blank cell would erase a mark or comment [read]
`markUpserts` writes `mark: e.mark ?? null` and `comment: e.comment ?? null`. Fine for the screen, which sends the full row. A file without a comment column would wipe every comment.

### B7. High for migration: there is no way to bring in what a student already owes [read]
Invoices are generated only from fee structures. The owner's first question on day one ("who still owes?") cannot be answered by any current screen or route.

### B8. High for migration: imported results would be invisible [read]
The Student 360 plan (D-13) derives "published" from exam status. A historical `TermResult` has no exam. `TermResult` also needs a `classId`, so past years need class rows.

### B9. Records require facts old registers often lack [read]
`Student` requires date of birth, district and all three guardian fields. Inventing them to get a row accepted would poison reports and guardian matching.

### B10. Legacy numbers have nowhere to go [read]
No external identifier table. Student creation does not accept a registration number, and the next number is found by scanning every existing one.

### B11. Platform limits that shape the design
- The only cron runs once a day. There is no queue or worker.
- Vercel Hobby: 300 s and 2 GB per function, 4.5 MB request body, and **non-commercial use only** (https://vercel.com/docs/limits/fair-use-guidelines). If a school pays for this system or relies on it commercially, the hosting plan must change. This is your call, outside the code.
- Neon free: 1 GB per project and a 6-hour restore window. Four years of daily attendance for 2,000 students is about 1.44 million rows; at an estimated 350 bytes each with indexes that is near 500 MB, half the database. Not measured.

### B12. Excel CSV loses Chichewa letters
Excel's plain "CSV (Comma delimited)" uses the Windows code page, which has no **ŵ**. Names can arrive with `?`. XLSX is the primary format; CSV needs a check.

### B13. Library copy counts can go wrong today [read]
The last copy can be issued twice, archiving ignores loans, and the "borrowed" figure is understated. Details and fix: 08-book-copies.md.

## C. Strengths to build on
- Money: `runFinancialTransaction`, stored idempotency, posting rules, maker and checker. Imports should use these, not go round them.
- `guardian` onboarding: dry run, chunked resume, rollback of untouched rows only.
- Direct private uploads to R2 (`lib/directUpload.ts`), which avoid the request body limit.
- `examService` marks checks and locked states; MANEB bulk reuses the single-record rule.
- `lib/csv.ts` protection, `lib/guardian/phone.ts`, `fieldCrypto`, `auditService.log(entry, tx)`.
- A large unit suite and written sibling plans with clear ownership.
