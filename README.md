# SMS Malawi

A school management system for secondary schools in Malawi. It puts the school's public website, admissions, teaching,
exams, money, staff and library in one web application, with a separate view for each person who uses it.

It is built around how schools here work: Forms 1 to 4, three terms, JCE and MSCE grading, MANEB registration,
amounts in Malawi Kwacha (MWK) and Malawi payroll tax.

**Status:** in active development. Some parts are built and others are still being hardened before real school data
goes in. See [the delivery plans](apps/web/docs/parallel-delivery/README.md).

## Who uses it

| Person | What they use it for |
|---|---|
| Visitors and applicants | School website, news and events, gallery, admissions and online application, vacancies |
| Students | Results, timetable, assignments, fees, library |
| Parents and guardians | Their children's released results, fees and attendance |
| Teachers | Classes, attendance, marks, assignments |
| Examinations officer | Exams, grading, report cards, transcripts, MANEB registration |
| Finance | Fees, invoices, payments, accounting, budgets, payroll |
| Human resources | Staff records, leave, loans |
| Librarian | Catalogue, borrowing, fines, digital resources |
| School leadership | Approvals, reports and dashboards |
| Administrator | Accounts, roles and school settings |

## What it covers

- **Public website:** home, academics, admissions, leadership, student life, news, events, notices, gallery.
- **Admissions and students:** applications, student records, guardians, class placement and promotion, discipline and
  welfare cases, clearance, record history.
- **Teaching and attendance:** classes, subjects, timetable, assignments, daily attendance, at-risk alerts.
- **Exams and results:** mark entry, grading, result release, report cards, transcripts, placement results.
- **Finance:** fee structures, invoicing, payment verification, receipts, instalments, scholarships and sponsors,
  expenses, procurement, ledger, cashbook, bank reconciliation, fixed assets, financial reports.
- **Staff:** profiles, leave, payroll, staff loans.
- **Library and assets:** books and borrowing, fines, digital resources, inventory, stocktakes, locations.
- **Communication and control:** announcements, calendar, notifications and email, approvals, audit log, data checks.

## Built with

| Part | Technology |
|---|---|
| Web app | Next.js, React, TypeScript, Tailwind CSS |
| API | Express, running inside the Next.js app |
| Database | PostgreSQL on Neon, with Prisma |
| Sign-in | Firebase Authentication |
| Files, email, search | Cloudflare R2, Resend, Algolia |
| Hosting and monitoring | Vercel, Sentry |

## Where things are

| Path | Contents |
|---|---|
| `apps/web` | The application: pages, components, API and database schema |
| `packages/shared` | Types, permissions and rules used by both screens and API |
| `apps/web/docs` | Design notes and implementation plans |
