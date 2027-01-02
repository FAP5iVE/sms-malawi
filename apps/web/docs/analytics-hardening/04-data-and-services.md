# Data, services and contract

Paths are relative to `apps/web/src` unless they start with `apps/` or `packages/`.

## 1. Migrations

Lane blocks are set in `docs/parallel-delivery/README.md`; this plan uses `202706…` with `_ar_`. `main` is at `20270114010000`, `feat/student-360` at `20270119000000`. **Name these by hand**; `prisma migrate dev` would pick a 2026 name that sorts before them. Put new models and fields in one `[AR]` block in `schema.prisma`.

| Migration | Content | Task |
|---|---|---|
| `20270601000000_ar_assignment_recipients` | `AssignmentRecipient` | AH-3.2 |
| `20270602000000_ar_report_indexes` | indexes | AH-3.5 |

`ExamCandidate` and `CalendarEvent.isNonSchoolDay` were removed on 30 December: exam hardening owns the roster, communications owns the calendar.

```prisma
// [AR] Who an assignment was set for.
model AssignmentRecipient {
  assignmentId String
  assignment   Assignment @relation(fields: [assignmentId], references: [id], onDelete: Cascade)
  studentId    String
  student      Student    @relation(fields: [studentId], references: [id], onDelete: Cascade)
  createdAt    DateTime   @default(now())

  @@id([assignmentId, studentId])
  @@index([studentId])
  @@map("assignment_recipients")
}
```

Back-relations: `Assignment.recipients`, `Student.assignmentsReceived`.

Indexes: `AuditLog([createdAt])`, `AuditLog([action, createdAt])`, `Attendance([date])`, `Payment([status, paidAt])`, `Borrowing([issuedAt])`, `Borrowing([returnedAt])`, `LibraryFine([createdAt])`, `LibraryFine([paidAt])`, `UserSession([loginAt])`.

No backfill. Reset and reseed. The seed scripts under `apps/web/scripts/seed` must create recipients through the same service functions (AH-3.4).

## 2. Services

### `server/services/termCalendarService.ts` (new, OD-3)

```ts
export interface TermWindow { academicYear: string; term: 1 | 2 | 3; from: string; to: string; source: 'entered' | 'default' } // YYYY-MM-DD, inclusive
export async function getTermWindow(academicYear: string, term: number): Promise<TermWindow | null>
export async function getYearWindow(academicYear: string): Promise<{ from: string; to: string } | null>
export async function termForDate(date: Date): Promise<{ academicYear: string; term: 1 | 2 | 3 } | null>
export async function schoolDays(window: { from: string; to: string }): Promise<string[]> // AH-3.3
```

- A thin layer over `server/services/history/academicTerms.ts` (HC-1.1, built): `AcademicTerm` row first, built-in dates second, and it says which.
- It replaces `termWindowFor` (`registerReportingService.ts`), `getTermDates` and the six `term*_start/end` settings keys, and `getTermDateRange` outside the history module.
- `null` only for term `0` or a malformed year. A figure computed from a `default` window carries `quality: 'incomplete'` and the note "Term dates not entered".
- Term validation (no overlap, start before end) already exists in HC's `saveTermCalendar`.

### `server/services/reportingScope.ts` (new, D-07)

```ts
export type ReportingScope =
  | { kind: 'school' }
  | { kind: 'teaching'; uid: string; academicYear: string; classTeacherOf: Set<string>; pairs: Set<string>; classIds: string[] }
  | { kind: 'own'; studentId: string }
  | { kind: 'none' }
export async function resolveReportingScope(user, domain: 'attendance' | 'academic' | 'exams' | 'risk', academicYear: string): Promise<ReportingScope>
export function canSeeClass(s: ReportingScope, classId: string): boolean
export function canSeeSubject(s: ReportingScope, classId: string, subject: string): boolean
```

Built from `resolveScope` (`analytics/academicAnalytics.ts:49`), which moves here. School scope needs: attendance `report.viewSchoolAttendance`; academic and exams `report.viewSchoolPerformance` or `exam.viewSchoolAnalytics`; risk keeps its current rule. A class teacher sees every subject of their class. A subject teacher sees their class and subject pairs. For attendance, teaching either way opens the class.

### Class membership on a past date (D-04)

Use `enrollmentService.classForPeriod` and `notInClassOn` (Student 360 SIS-2, built), and `membersOfClass(classId, date)` (added by whichever of AH-3.2 or exam EX-12 is first). No port of our own.

### `server/services/reporting/financeFacts.ts` (new, D-06)

The only reporting reader of `invoice`, `payment`, `expense`, payroll and scholarship rows.

```ts
export const LIVE_INVOICE = { status: { not: 'VOID' } }
export const LIVE_PAYMENT = { status: { not: 'REVERSED' } }
billing(period, classId?)        // billed, collected, outstanding, rate, difference
collections(window, groupBy)     // 'day' | 'month' | 'method'
outstandingByClass(period)       // grouped by the class the invoice period belongs to (enrollmentService)
expenses(window) / budget(year) / cashFlow(window) / payroll(months) / scholarships(period)
```

It calls existing finance services (`registerReportingService`, ageing, statements) wherever one exists and follows `isFinanceV2('reports')`.

### Recipient functions

In `assignmentService`: `createRecipients(tx, assignmentId)` at posting; `syncOpenRecipients(tx, studentId)` adds open assignments of the new class and removes open, not-submitted ones of the old class. Only caller: `enrollmentService`.

## 3. Figure contract (`packages/shared/types/reporting.ts`)

Add to `ReportKpi`; keep every existing field.

```ts
metricKey: string                       // from the registry
basis: { kind: 'today' | 'term' | 'year' | 'window'; label: string }  // "Term 1, 2026/2027"
quality: 'ok' | 'no-data' | 'incomplete' | 'unavailable'
qualityNote?: string                    // "Registers taken on 31 of 52 school days"
numerator?: number
denominator?: number
threshold?: { watch: number; critical: number }
```

`ReportSectionData` and attention responses gain `unavailable: { key: string; label: string }[]`. No source ids are added.

## 4. Metric registry (`packages/shared/metrics/registry.ts`, new, D-02)

Each entry: `key, label, unit, meaning, numerator, denominator, basisKind, thresholdKey?, domain`. Every `kpi()` call takes a key from here; a test fails on an unknown key or on two entries with the same label and different meanings.

Definitions that must be written exactly:

| Key | Meaning |
|---|---|
| `attendance.rate` | (present + late) / register entries, in the term window |
| `attendance.registers` | class-days with a register / class school days elapsed |
| `attendance.chronic` | pupils absent for at least the set share of their recorded days, with the minimum day count |
| `exam.completion` | roster rows with outcome present or absent / roster rows not exempt (exam hardening D-05) |
| `exam.passRate` | marks at or above the form's pass mark / marks of pupils present (from `gradeService`) |
| `assignment.completion` | recipients with a submission / recipients |
| `fees.collectionRate` | paid on live invoices / billed on live invoices, for the term |
| `fees.outstanding` | balance on live invoices, as at today |
| `students.enrolled` | pupils with a placement in the period (basis shows if current class was used) |
| `students.exits` | pupils whose exit date is in the window |

## 5. Settings and permissions

- Settings: `report_thresholds` (JSON, defaults equal to today's `THRESHOLDS`) and `attendance_min_pct` (default 85), edited by admin and high_rank in Settings. Term dates come from `AcademicTerm`.
- Permission added: `report.viewSchoolAttendance` = high_rank, lower_rank, exam_officer, hr.
- Permission meaning unchanged for everything else. Update the matrix tests and run `docs:security`.
