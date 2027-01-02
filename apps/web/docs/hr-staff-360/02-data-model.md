# HR and Staff 360: data model

All HR additions to `schema.prisma` sit in one block at the end, headed `// ===== HR: staff 360 =====`, except columns added to existing models. Migration folders are named `<timestamp>_hr_<name>`; the timestamp must sort after the newest migration on `main` at merge time (Historical Continuity already uses `20270114…`). Money is `Decimal(12,2)`. Calendar dates are `@db.Date`. Days of leave are `Decimal(5,1)`.

There is no real data yet (U-08), but the database is not reset: columns and tables are dropped, and rows already there are handled as "Rows already in the database" in section 3 says. Each migration applies cleanly to an empty database and to one that holds demo rows.

## 1. Changes to existing models

### StaffProfile (HR-1)

```prisma
model StaffProfile {
  // changed
  uid             String?        @unique          // null = no login (U-03)
  email           String?        @unique
  role            StaffRole?                       // null = no system access
  departmentId    String                           // now required
  department      String                           // projection of departmentRef.name
  jobTitle        String                           // projection of the current assignment
  status          StaffStatus    @default(PRE_START)
  dateJoined      DateTime       @db.Date          // first contract start, never moved by a renewal
  contractExpiry  DateTime?      @db.Date          // projection: end date of the current contract
  // added
  contractBasis   ContractBasis?                   // projection
  postalAddress      String?                       // moved from settings hardening ACC-5.3
  residentialAddress String?
  workHours       WorkHours?                       // projection
  version         Int            @default(0)       // optimistic lock for edits
  // removed: employmentType, salaryStructureId, exitReason, exitDate (now on StaffExit)
}

enum StaffRole { admin high_rank finance library lower_rank academic hr exam_officer }  // student removed
enum StaffStatus { PRE_START ACTIVE ON_LEAVE SUSPENDED TERMINATED }
```

`employmentType` and its enum are dropped. Everything that reads it is listed in `06-coverage.md`.

### Payslip (HR-4)

```prisma
model Payslip {
  staffId          String                    // was optional; FK already exists in SQL
  staffUid         String?                   // kept for self-service lookup
  pensionablePay   Decimal  @db.Decimal(12, 2) @default(0)
  daysPaid         Decimal  @db.Decimal(5, 1)  @default(0)
  daysInPeriod     Int      @default(0)
  @@unique([payrollRunId, staffId])          // replaces [payrollRunId, staffUid]
}
```

### LeaveRequest (HR-3)

```prisma
model LeaveRequest {
  id              String       @id @default(cuid())
  staffId         String
  staff           StaffProfile @relation(fields: [staffId], references: [id])
  leaveType       LeaveType
  startDate       DateTime     @db.Date
  endDate         DateTime     @db.Date
  startPortion    DayPortion   @default(FULL)
  endPortion      DayPortion   @default(FULL)
  days            Decimal      @db.Decimal(5, 1)
  fullPayDays     Decimal      @db.Decimal(5, 1) @default(0)
  halfPayDays     Decimal      @db.Decimal(5, 1) @default(0)
  unpaidDays      Decimal      @db.Decimal(5, 1) @default(0)
  reason          String
  status          LeaveStatus  @default(PENDING)
  documentId      String?
  document        StaffDocument? @relation(fields: [documentId], references: [id])
  recordedByUid   String                     // who entered it (self or HR)
  reviewedByUid   String?
  reviewedAt      DateTime?
  reviewNotes     String?
  overrideReason  String?                    // set when a blocking conflict or missing document was overridden
  cancelledByUid  String?
  cancelledAt     DateTime?
  cancelReason    String?
  createdAt       DateTime     @default(now())
  updatedAt       DateTime     @updatedAt
  @@index([staffId, startDate])
  @@index([status, startDate])
  @@map("leave_requests")
}
enum DayPortion { FULL AM PM }
```

A single day may be `AM/AM` or `PM/PM` (half a day) or `FULL/FULL`. A range may start `PM` and end `AM`.

`LeaveBalance` is dropped.

### MalawiPublicHoliday (HR-0)

No column change. It becomes part of the working calendar (D-10).

### PerformanceReview (HR-7)

```prisma
model PerformanceReview {
  id            String         @id @default(cuid())
  cycleId       String
  cycle         AppraisalCycle @relation(fields: [cycleId], references: [id])
  staffId       String
  staff         StaffProfile   @relation(fields: [staffId], references: [id])
  reviewerUid   String?
  status        AppraisalStatus @default(PENDING_SELF)
  selfAssessment String?
  strengths     String?
  improvements  String?
  goals         String?
  staffResponse String?
  overallScore  Decimal?       @db.Decimal(3, 2)
  sharedAt      DateTime?
  acknowledgedAt DateTime?
  version       Int            @default(0)
  competencies  PerformanceReviewCompetency[]
  createdAt     DateTime       @default(now())
  updatedAt     DateTime       @updatedAt
  @@unique([staffId, cycleId])
  @@index([cycleId, status])
  @@map("performance_reviews")
}
enum AppraisalStatus { PENDING_SELF PENDING_REVIEW SHARED ACKNOWLEDGED }   // replaces ReviewStatus
```

`PerformanceReviewCompetency` is unchanged; add `@@unique([reviewId, competency])`.

`StaffPromotion` and `StaffPromotionStatus` are dropped in favour of `StaffMovement`.

### Settings, TimetableSlot

`TimetableSlot` gains `covers LessonCover[]`. The settings keys `hr_annual_leave_days`, `hr_sick_leave_days`, `hr_maternity_leave_days`, `hr_paternity_leave_days`, `hr_study_leave_days`, `hr_emergency_leave_days`, `hr_leave_pay_percent` are removed in HR-3. `hr_max_concurrent_leave_pct` stays.

## 2. New models

### HR-1: employment

```prisma
enum ContractBasis { PERMANENT FIXED_TERM }
enum WorkHours { FULL_TIME PART_TIME }
enum ContractStatus { ACTIVE ENDED CANCELLED }
enum ProbationOutcome { CONFIRMED EXTENDED NOT_CONFIRMED }
enum AssignmentReason { HIRE PROMOTION TRANSFER ACTING DEMOTION CORRECTION }

model EmploymentContract {
  id               String           @id @default(cuid())
  staffId          String
  staff            StaffProfile     @relation(fields: [staffId], references: [id], onDelete: Restrict)
  basis            ContractBasis
  hours            WorkHours
  startDate        DateTime         @db.Date
  endDate          DateTime?        @db.Date     // required for FIXED_TERM
  endedOn          DateTime?        @db.Date     // actual last day when ended early
  probationEndDate DateTime?        @db.Date
  probationOutcome ProbationOutcome?
  probationDecidedByUid String?
  probationDecidedAt    DateTime?
  status           ContractStatus   @default(ACTIVE)
  documentId       String?
  document         StaffDocument?   @relation(fields: [documentId], references: [id])
  createdByUid     String
  createdAt        DateTime         @default(now())
  updatedAt        DateTime         @updatedAt
  @@index([staffId, startDate])
  @@index([endDate])
  @@index([probationEndDate])
  @@map("employment_contracts")
}

model StaffAssignment {
  id            String           @id @default(cuid())
  staffId       String
  staff         StaffProfile     @relation(fields: [staffId], references: [id], onDelete: Restrict)
  departmentId  String
  department    Department       @relation(fields: [departmentId], references: [id])
  jobTitle      String
  startDate     DateTime         @db.Date
  endDate       DateTime?        @db.Date
  reason        AssignmentReason
  movementId    String?          @unique
  createdByUid  String
  createdAt     DateTime         @default(now())
  @@index([staffId, startDate])
  @@index([departmentId])
  @@map("staff_assignments")
}
```

SQL the Prisma schema cannot express (same migration):

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE employment_contracts
  ADD CONSTRAINT employment_contracts_dates CHECK (
    ("endDate" IS NULL OR "endDate" >= "startDate") AND
    ("endedOn" IS NULL OR "endedOn" >= "startDate") AND
    (basis <> 'FIXED_TERM' OR "endDate" IS NOT NULL) AND
    ("probationEndDate" IS NULL OR
      ("probationEndDate" >= "startDate" AND "probationEndDate" <= "startDate" + INTERVAL '12 months'))),
  ADD CONSTRAINT employment_contracts_no_overlap EXCLUDE USING gist (
    "staffId" WITH =,
    daterange("startDate", COALESCE("endedOn", "endDate"), '[]') WITH &&
  ) WHERE (status <> 'CANCELLED');

ALTER TABLE staff_assignments
  ADD CONSTRAINT staff_assignments_dates CHECK ("endDate" IS NULL OR "endDate" >= "startDate"),
  ADD CONSTRAINT staff_assignments_no_overlap EXCLUDE USING gist (
    "staffId" WITH =, daterange("startDate", "endDate", '[]') WITH &&);
```

### HR-2: documents

```prisma
enum StaffDocumentCategory { CONTRACT IDENTITY QUALIFICATION TCM_LICENCE MEDICAL APPRAISAL CASE OTHER }

model StaffDocument {
  id            String                @id @default(cuid())
  staffId       String
  staff         StaffProfile          @relation(fields: [staffId], references: [id], onDelete: Restrict)
  category      StaffDocumentCategory
  title         String
  fileId        String                @unique     // lib/storage file id
  issuedOn      DateTime?             @db.Date
  expiresOn     DateTime?             @db.Date
  uploadedByUid String
  createdAt     DateTime              @default(now())
  archivedAt    DateTime?
  archivedByUid String?
  archiveReason String?
  contracts     EmploymentContract[]
  leaveRequests LeaveRequest[]
  @@index([staffId, category])
  @@index([expiresOn])
  @@map("staff_documents")
}
```

Documents are archived, never deleted.

### HR-3: leave

```prisma
enum LeaveBasis { PER_YEAR PER_OCCURRENCE UNLIMITED }
enum LedgerKind { ENTITLEMENT CARRY_OVER EXPIRY ADJUSTMENT TAKEN REVERSAL }

model LeavePolicy {
  id                  String     @id @default(cuid())
  leaveType           LeaveType
  effectiveFrom       DateTime   @db.Date
  basis               LeaveBasis
  entitlementDays     Decimal    @db.Decimal(5, 1)   // per year or per occurrence; 0 when UNLIMITED
  fullPayDays         Decimal    @db.Decimal(5, 1)
  halfPayDays         Decimal    @db.Decimal(5, 1)
  payPercent          Int                             // applies to the "full" tier; 0..100
  minServiceMonths    Int        @default(0)
  recurrenceMonths    Int?                            // PER_OCCURRENCE: months before it may be taken again
  requiresDocument    Boolean    @default(false)
  prorateOnJoin       Boolean    @default(false)
  carryOverMaxDays    Decimal?   @db.Decimal(5, 1)    // null = no carry-over
  carryOverExpiresOn  String?                         // "MM-DD" in the following year
  createdByUid        String
  createdAt           DateTime   @default(now())
  @@unique([leaveType, effectiveFrom])
  @@map("leave_policies")
}

model LeaveLedgerEntry {
  id          String       @id @default(cuid())
  staffId     String
  staff       StaffProfile @relation(fields: [staffId], references: [id], onDelete: Restrict)
  leaveType   LeaveType
  leaveYear   Int
  kind        LedgerKind
  days        Decimal      @db.Decimal(5, 1)     // signed: credits positive, use negative
  requestId   String?
  reason      String?
  actorUid    String                              // "system" for jobs
  createdAt   DateTime     @default(now())
  @@index([staffId, leaveType, leaveYear])
  @@index([requestId])
  @@map("leave_ledger_entries")
}
```

Same migration:

```sql
ALTER TABLE leave_requests
  ADD CONSTRAINT leave_requests_dates CHECK (
    "endDate" >= "startDate" AND
    ("startDate" <> "endDate" OR "startPortion" = "endPortion") AND
    ("startDate" = "endDate" OR ("startPortion" <> 'AM' AND "endPortion" <> 'PM'))),
  ADD CONSTRAINT leave_requests_no_overlap EXCLUDE USING gist (
    "staffId" WITH =,
    int4range(
      (("startDate" - DATE '2000-01-01') * 2) + CASE WHEN "startPortion" = 'PM' THEN 1 ELSE 0 END,
      (("endDate"   - DATE '2000-01-01') * 2) + CASE WHEN "endPortion"   = 'AM' THEN 0 ELSE 1 END,
      '[]') WITH &&
  ) WHERE (status IN ('PENDING', 'APPROVED'));

CREATE UNIQUE INDEX leave_ledger_one_per_year ON leave_ledger_entries ("staffId", "leaveType", "leaveYear", kind)
  WHERE kind IN ('ENTITLEMENT', 'CARRY_OVER', 'EXPIRY');

CREATE FUNCTION leave_ledger_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'leave_ledger_entries is append-only'; END $$;
CREATE TRIGGER leave_ledger_no_change BEFORE UPDATE OR DELETE ON leave_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION leave_ledger_is_append_only();
```

The same migration inserts the default `LeavePolicy` rows from `03-rules.md` section 3 with `effectiveFrom = '2000-01-01'` and `createdByUid = 'system'`.

### HR-4: pay

```prisma
enum PayChangeKind { SALARY ALLOWANCE_ADD ALLOWANCE_END }
enum PayChangeStatus { PROPOSED APPROVED REJECTED CANCELLED }

model PayChangeRequest {
  id                String          @id @default(cuid())
  staffId           String
  staff             StaffProfile    @relation(fields: [staffId], references: [id], onDelete: Restrict)
  kind              PayChangeKind
  effectiveFrom     DateTime        @db.Date      // for ALLOWANCE_END: the last day it is paid
  baseSalary        Decimal?        @db.Decimal(12, 2)
  allowanceLabel    String?
  amount            Decimal?        @db.Decimal(12, 2)
  pensionable       Boolean         @default(false)
  recurring         Boolean         @default(true)
  payMonth          Int?
  payYear           Int?
  targetAllowanceId String?
  reason            String
  status            PayChangeStatus @default(PROPOSED)
  proposedByUid     String
  proposedAt        DateTime        @default(now())
  decidedByUid      String?
  decidedAt         DateTime?
  decisionNote      String?
  movementId        String?
  version           Int             @default(0)
  @@index([status])
  @@index([staffId, proposedAt])
  @@map("pay_change_requests")
}

model SalaryPeriod {
  id              String       @id @default(cuid())
  staffId         String
  staff           StaffProfile @relation(fields: [staffId], references: [id], onDelete: Restrict)
  baseSalary      Decimal      @db.Decimal(12, 2)
  effectiveFrom   DateTime     @db.Date
  effectiveTo     DateTime?    @db.Date
  changeRequestId String       @unique
  createdAt       DateTime     @default(now())
  @@index([staffId, effectiveFrom])
  @@map("salary_periods")
}

model AllowancePeriod {
  id              String       @id @default(cuid())
  staffId         String
  staff           StaffProfile @relation(fields: [staffId], references: [id], onDelete: Restrict)
  label           String
  amount          Decimal      @db.Decimal(12, 2)
  pensionable     Boolean      @default(false)
  recurring       Boolean      @default(true)
  effectiveFrom   DateTime     @db.Date
  effectiveTo     DateTime?    @db.Date
  payMonth        Int?
  payYear         Int?
  changeRequestId String       @unique
  createdAt       DateTime     @default(now())
  @@index([staffId, effectiveFrom])
  @@map("allowance_periods")
}
```

```sql
ALTER TABLE salary_periods ADD CONSTRAINT salary_periods_no_overlap EXCLUDE USING gist (
  "staffId" WITH =, daterange("effectiveFrom", "effectiveTo", '[]') WITH &&);
ALTER TABLE salary_periods ADD CONSTRAINT salary_periods_positive CHECK ("baseSalary" > 0);
ALTER TABLE allowance_periods ADD CONSTRAINT allowance_periods_shape CHECK (
  amount > 0 AND (recurring OR ("payMonth" BETWEEN 1 AND 12 AND "payYear" IS NOT NULL)));
```

`SalaryStructure` and `StaffAllowance` are dropped. The loan deduction is no longer copied onto a salary row: payroll reads `StaffLoan.monthlyDeduction` of the staff member's loan in `DISBURSED` or `REPAYING`.

### HR-5: exit

```prisma
enum ExitStatus { SCHEDULED EFFECTIVE CANCELLED }
enum ChecklistKind { ONBOARDING EXIT }

model StaffExit {
  id               String          @id @default(cuid())
  staffId          String
  staff            StaffProfile    @relation(fields: [staffId], references: [id], onDelete: Restrict)
  contractId       String
  reason           StaffExitReason
  lastWorkingDate  DateTime        @db.Date
  noticeGivenOn    DateTime?       @db.Date
  notes            String?
  caseId           String?                        // dismissal from a case (HR-8)
  status           ExitStatus      @default(SCHEDULED)
  recordedByUid    String
  effectiveAt      DateTime?
  cancelledByUid   String?
  cancelledAt      DateTime?
  createdAt        DateTime        @default(now())
  checklist        StaffChecklistItem[]
  @@index([staffId])
  @@index([status, lastWorkingDate])
  @@map("staff_exits")
}

model StaffChecklistItem {
  id         String        @id @default(cuid())
  staffId    String
  staff      StaffProfile  @relation(fields: [staffId], references: [id], onDelete: Restrict)
  kind       ChecklistKind
  exitId     String?
  exit       StaffExit?    @relation(fields: [exitId], references: [id])
  key        String
  title      String
  ownerRole  StaffRole
  dueOn      DateTime?     @db.Date
  doneAt     DateTime?
  doneByUid  String?
  note       String?
  @@index([staffId, kind])
  @@map("staff_checklist_items")
}
```

`CREATE UNIQUE INDEX staff_exits_one_open ON staff_exits ("staffId") WHERE status = 'SCHEDULED';`

### HR-6: attendance and cover

```prisma
enum StaffAttendanceStatus { PRESENT LATE ABSENT OFFICIAL_DUTY ON_LEAVE }
enum CoverStatus { UNASSIGNED ASSIGNED NOT_NEEDED }
enum CoverCause { LEAVE ABSENCE EXIT }

model StaffAttendance {
  id             String                @id @default(cuid())
  staffId        String
  staff          StaffProfile          @relation(fields: [staffId], references: [id], onDelete: Restrict)
  date           DateTime              @db.Date
  status         StaffAttendanceStatus
  portion        DayPortion            @default(FULL)   // AM/PM: status covers that half, the other half is leave
  arrivalTime    String?                                 // "HH:mm", only for LATE
  note           String?
  leaveRequestId String?
  markedByUid    String
  markedAt       DateTime              @default(now())
  updatedAt      DateTime              @updatedAt
  version        Int                   @default(0)
  corrections    StaffAttendanceCorrection[]
  @@unique([staffId, date])
  @@index([date])
  @@map("staff_attendance")
}

model StaffAttendanceCorrection {
  id             String                @id @default(cuid())
  attendanceId   String
  attendance     StaffAttendance       @relation(fields: [attendanceId], references: [id], onDelete: Restrict)
  previousStatus StaffAttendanceStatus
  newStatus      StaffAttendanceStatus
  reason         String
  correctedByUid String
  correctedAt    DateTime              @default(now())
  @@index([attendanceId])
  @@map("staff_attendance_corrections")
}

model LessonCover {
  id              String        @id @default(cuid())
  date            DateTime      @db.Date
  timetableSlotId String
  timetableSlot   TimetableSlot @relation(fields: [timetableSlotId], references: [id], onDelete: Cascade)
  absentStaffId   String
  coverStaffId    String?
  status          CoverStatus   @default(UNASSIGNED)
  cause           CoverCause
  note            String?
  assignedByUid   String?
  assignedAt      DateTime?
  version         Int           @default(0)
  @@unique([date, timetableSlotId])
  @@index([date, status])
  @@index([coverStaffId, date])
  @@map("lesson_covers")
}
```

### HR-7: appraisals and movements

```prisma
enum CycleStatus { DRAFT OPEN CLOSED }
enum MovementType { PROMOTION TRANSFER ACTING DEMOTION }
enum MovementStatus { PROPOSED APPROVED REJECTED APPLIED CANCELLED }

model AppraisalCycle {
  id           String      @id @default(cuid())
  name         String
  academicYear String
  term         Int?
  opensOn      DateTime    @db.Date
  selfDueOn    DateTime    @db.Date
  reviewDueOn  DateTime    @db.Date
  status       CycleStatus @default(DRAFT)
  criteria     Json        // [{ key, label, description }] fixed when the cycle opens
  createdByUid String
  createdAt    DateTime    @default(now())
  reviews      PerformanceReview[]
  @@unique([name, academicYear])
  @@map("appraisal_cycles")
}

model StaffMovement {
  id               String         @id @default(cuid())
  staffId          String
  staff            StaffProfile   @relation(fields: [staffId], references: [id], onDelete: Restrict)
  type             MovementType
  fromJobTitle     String
  toJobTitle       String
  fromDepartmentId String
  toDepartmentId   String
  effectiveDate    DateTime       @db.Date
  endDate          DateTime?      @db.Date      // ACTING only
  reason           String
  status           MovementStatus @default(PROPOSED)
  proposedByUid    String
  decidedByUid     String?
  decidedAt        DateTime?
  decisionNote     String?
  appliedAt        DateTime?
  createdAt        DateTime       @default(now())
  version          Int            @default(0)
  @@index([staffId, status])
  @@index([status, effectiveDate])
  @@map("staff_movements")
}
```

### HR-8: cases

```prisma
enum CaseType { DISCIPLINARY GRIEVANCE }
enum CaseStatus { OPEN INVESTIGATING HEARING_SCHEDULED DECIDED APPEALED CLOSED WITHDRAWN }
enum CaseEventType { NOTE NOTICE_SENT RESPONSE HEARING HEARING_DECLINED DECISION APPEAL APPEAL_DECISION SUSPENSION SUSPENSION_LIFTED }
enum CaseOutcome { NO_ACTION VERBAL_WARNING WRITTEN_WARNING FINAL_WARNING DISMISSAL GRIEVANCE_UPHELD GRIEVANCE_PARTLY_UPHELD GRIEVANCE_NOT_UPHELD }

model StaffCase {
  id               String       @id @default(cuid())
  caseNo           String       @unique
  type             CaseType
  subjectStaffId   String                        // disciplinary: the person; grievance: who filed it
  subject          StaffProfile @relation(fields: [subjectStaffId], references: [id], onDelete: Restrict)
  againstStaffId   String?                       // grievance about a person
  category         String
  summary          String
  status           CaseStatus   @default(OPEN)
  outcome          CaseOutcome?
  outcomeNote      String?
  decidedByUid     String?
  decidedAt        DateTime?
  warningExpiresOn DateTime?    @db.Date
  suspendedFrom    DateTime?    @db.Date
  suspendedTo      DateTime?    @db.Date
  suspensionPaid   Boolean      @default(true)
  filedByUid       String
  closedAt         DateTime?
  createdAt        DateTime     @default(now())
  updatedAt        DateTime     @updatedAt
  version          Int          @default(0)
  events           StaffCaseEvent[]
  @@index([subjectStaffId])
  @@index([status])
  @@map("staff_cases")
}

model StaffCaseEvent {
  id               String        @id @default(cuid())
  caseId           String
  case             StaffCase     @relation(fields: [caseId], references: [id], onDelete: Restrict)
  type             CaseEventType
  occurredOn       DateTime      @db.Date
  details          String
  documentId       String?
  visibleToSubject Boolean       @default(false)
  createdByUid     String
  createdAt        DateTime      @default(now())
  @@index([caseId, createdAt])
  @@map("staff_case_events")
}
```

Events are append-only (same trigger pattern as the leave ledger).

### HR-9: recruitment

```prisma
enum VacancyStatus { DRAFT OPEN CLOSED FILLED CANCELLED }
enum ApplicationSource { ONLINE OFFICE }
enum ApplicationStage { RECEIVED SHORTLISTED INTERVIEW OFFERED HIRED REJECTED WITHDRAWN }

model Vacancy {
  id              String        @id @default(cuid())
  reference       String        @unique          // VAC-2027-001
  title           String
  departmentId    String
  department      Department    @relation(fields: [departmentId], references: [id])
  basis           ContractBasis
  hours           WorkHours
  openings        Int           @default(1)
  summary         String                          // one paragraph, public
  description     String
  requirements    String
  closesOn        DateTime      @db.Date
  status          VacancyStatus @default(DRAFT)
  isPublic        Boolean       @default(false)
  acceptsOnline   Boolean       @default(false)
  publishedAt     DateTime?
  createdByUid    String
  createdAt       DateTime      @default(now())
  updatedAt       DateTime      @updatedAt
  applications    VacancyApplication[]
  @@index([status, isPublic, closesOn])
  @@map("vacancies")
}

model VacancyApplication {
  id             String            @id @default(cuid())
  vacancyId      String
  vacancy        Vacancy           @relation(fields: [vacancyId], references: [id], onDelete: Restrict)
  firstName      String
  lastName       String
  email          String?
  phone          String
  coverNote      String?
  source         ApplicationSource
  stage          ApplicationStage  @default(RECEIVED)
  consentAt      DateTime?                        // required for ONLINE
  rejectedReason String?
  hiredStaffId   String?           @unique
  anonymisedAt   DateTime?
  createdAt      DateTime          @default(now())
  updatedAt      DateTime          @updatedAt
  files          VacancyApplicationFile[]
  interviews     Interview[]
  @@index([vacancyId, stage])
  @@map("vacancy_applications")
}

model VacancyApplicationFile {
  id            String             @id @default(cuid())
  applicationId String
  application   VacancyApplication @relation(fields: [applicationId], references: [id], onDelete: Cascade)
  fileId        String             @unique
  label         String
  createdAt     DateTime           @default(now())
  @@map("vacancy_application_files")
}

model Interview {
  id            String             @id @default(cuid())
  applicationId String
  application   VacancyApplication @relation(fields: [applicationId], references: [id], onDelete: Cascade)
  scheduledAt   DateTime
  location      String
  panelStaffIds String[]
  score         Int?               // 1..5
  notes         String?
  recordedByUid String
  createdAt     DateTime           @default(now())
  @@map("interviews")
}
```

`CHECK (NOT "acceptsOnline" OR "isPublic")` on `vacancies`. `CREATE UNIQUE INDEX vacancy_applications_one_per_email ON vacancy_applications ("vacancyId", lower(email)) WHERE email IS NOT NULL AND stage <> 'WITHDRAWN';`

### HR-10: alerts

```prisma
enum HrAlertKind { CONTRACT_END LICENCE_EXPIRY PROBATION_END DOCUMENT_EXPIRY WARNING_EXPIRY }

model HrAlert {
  id            String      @id @default(cuid())
  kind          HrAlertKind
  subjectId     String                  // contract, staff, document or case id
  staffId       String
  dueDate       DateTime    @db.Date
  thresholdDays Int
  sentAt        DateTime    @default(now())
  @@unique([kind, subjectId, dueDate, thresholdDays])
  @@map("hr_alerts")
}
```

## 3. Migration list

Full folder names are `202710<phase>000000` plus the name below, for example `20271001000000_hr_employment_backbone`.

| Phase | Migration | Contents |
|---|---|---|
| HR-0 | none | No schema change |
| HR-1 | `_hr_employment_backbone` | `btree_gist`; enums; `staff_profiles` changes (including the two address columns); `StaffRole` recreated without `student`; `employment_contracts`, `staff_assignments` |
| HR-2 | `_hr_documents` | `staff_documents`; `employment_contracts.documentId` FK |
| HR-3 | `_hr_leave_ledger` | `leave_requests` reshaped; `leave_policies`, `leave_ledger_entries`; drop `leave_balances`; default policies |
| HR-4 | `_hr_pay_periods` | pay tables; `payslips` changes; drop `salary_structures`, `staff_allowances` |
| HR-5 | `_hr_exit` | `staff_exits`, `staff_checklist_items`; drop `staff_profiles.exitReason`, `exitDate` |
| HR-6 | `_hr_attendance_cover` | `staff_attendance`, corrections, `lesson_covers` |
| HR-7 | `_hr_appraisals` | `appraisal_cycles`, `performance_reviews` reshaped, `staff_movements`; drop `staff_promotions` |
| HR-8 | `_hr_cases` | `staff_cases`, `staff_case_events`; `staff_exits.caseId` FK |
| HR-9 | `_hr_recruitment` | four recruitment tables |
| HR-10 | `_hr_alerts` | `hr_alerts` |

`exitReason` and `exitDate` stay on `staff_profiles` from HR-1 until HR-5 replaces them.

### Rows already in the database

A required column cannot be added to a table that has rows, and Postgres will not let a script use an enum value that the same script added (both tried on Postgres 16). Each migration does this, in this order:

| Migration | Before it enforces anything |
|---|---|
| HR-1 | Give `StaffStatus` its `PRE_START` value by creating the new type and moving the column to it, as for `StaffRole`; `ADD VALUE` followed by the new default fails. Set `role = NULL` on any row with role `student`. Fill `departmentId` from the department whose name matches `department`, ignoring case; rows still empty go to a department "Unassigned" that the migration creates only if it needs it. Give every staff row one contract and one assignment from its current columns: start `dateJoined`; `FIXED_TERM` ending on `contractExpiry` when there is one on or after the start, else `PERMANENT`; `PART_TIME` hours for `PART_TIME`, else `FULL_TIME`; `endedOn` for `TERMINATED` rows from `exitDate` (the start date if that is empty or earlier); `createdByUid = 'system'`. Without these rows nobody counts as employed |
| HR-3 | Delete `leave_requests` rows, then reshape |
| HR-4 | Fill `payslips.staffId` from `staffUid`; delete no payslip. If a row still has none, the migration fails and names how many. Salary and allowance rows go with their tables: salaries are entered again and approved, and payroll pays nobody until they are |
| HR-7 | Delete `PerformanceReviewCompetency` then `performance_reviews` rows, then reshape |

The others only add tables, or drop columns, and need no step.
