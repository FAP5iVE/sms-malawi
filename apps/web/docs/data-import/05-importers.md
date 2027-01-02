# Importers

`*` required. Aliases start from guesses and must be tuned on real school files.
Every importer: in-file duplicate check, unknown reference is an error, result file, audit.

## Order (the screen enforces prerequisites)
classes -> staff -> subject-teachers -> students -> guardians -> fee-structures -> balances -> marks, attendance, MANEB -> library, assets, stores -> history.

## People and classes
**classes** (`class.create`; CREATE). `name*, form* (1-4), stream, academicYear*, room, classTeacherNo`. Match: name + year. Write: class core. Undo: only if no students, exams or slots.

**staff** (`hr.createStaff`; CREATE, UPDATE; after HR-1 and HR-2). `employeeNo, firstName*, lastName*, sex, email, phone, jobTitle*, department*, basis*, hours*, startDate*, contractEnd, isTeaching, qualifiedSubjects, tcmRegistrationNo, tcmLicenceNo, tcmLicenceExpiry, highestQualification, dateOfBirth, homeDistrict, nrbNumber†, tpin†, endedOn`. † needs `hr.viewStaffSensitive`.
**No role column and no salary.** Each row goes through `employmentService.createStaff`: record, first contract and primary assignment, **no account and no mail**. A row with `endedOn` is a former staff member (an ended contract; never given a login). Teachers follow HR-2's licence rule. Pay comes only through HR-4's proposal and approval. Match: employeeNo, NRB, email.

**subject-teachers** (`class.assignSubject`; UPSERT). `className*, academicYear*, subject*, employeeNo*`. Subject through an alias map to `MALAWI_SUBJECTS` (to `Subject` ids once exam EX-10 has merged) ("Maths", "Chich", "Phy Sci"); unknown is an error. Teacher must be active and teaching, and must already have a login (timetables and marks are keyed to it): give logins first.

**students** (`student.create`, `student.edit`; CREATE, UPDATE). `admissionNo, firstName*, lastName*, otherNames, sex*, dateOfBirth*‡, district*‡, village, traditionalAuthority, address, phone, email, nationality, className‡, academicYear‡, guardianName*‡, guardianPhone*‡, guardianRelation*‡, admissionDate, admissionType, previousSchool, status`. ‡ required when status is ACTIVE or AWAITING_MANEB_RESULTS.
No welfare, medical, religion, orphan status. Phone through `normalizePhone`. Class capacity and form checked. Write: `createStudentRecord` with all effects off except search index. Match: D6. Undo: only with no invoices, marks, attendance, loans, guardians or later edits.

**guardians** (`guardian.backfill`; UPSERT/LINK). `studentNo*, guardianName*, phone*, relationship*, email, isPrimary, paysFees, isEmergencyContact`. Reuse guardian matching and proposal services; links arrive **unverified** and grant no portal access. Shared phone is a hint, not a match.

## Academic
**exam-marks** (`exam.enterOwnClassMarks`; UPSERT; after exam EX-13). Context `examId`. `studentNo*, name (check only), mark, absent, comment`. `ABS` in mark means outcome ABSENT. Blank mark and not absent: row skipped, nothing changed. A student not on the exam's roster is an error. Existing `maxMark`, ownership and locked-state checks, through the exam service. Saves as **draft**; never finalises or releases. Atomic. Undo: restore previous values while the exam is still a draft.

**attendance** (`class.markAttendance`; UPSERT). Context `classId`, date range inside the current year. Grid template: one row per student, one column per school day; `P, A, L`; blank means nothing recorded. Weekends and holidays are not columns. HC-1.2 is built: a changed value goes through its correction rule, so the batch asks for one reason before commit.

**maneb-registrations** and **maneb-results** (`exam.manageManebRecords`). `studentNo*, examType*, academicYear*, candidateNo*, centerNo*, centerName*` plus one column per subject for results, `overallGrade, aggregatePoints`. Registrations write through the registration service. Results write through exam hardening's `manebResultService` (after EX-30) and need approval by a second person, which saves them VERIFIED; this is the only MANEB file upload. Candidate number kept in `ExternalIdentifier` namespace `maneb:<type>:<year>`.

**timetable** (`timetable.editDirect`; CREATE). Context year, term. `className*, day*, periodStart*, periodEnd*, subject*, employeeNo*, room, type`. The whole file is checked for teacher, room and class clashes against itself and existing slots; all or nothing.

## Money (all need approval by a second person; context `cutoverDate`)
**fee-structures** (`finance.manageFeeStructures`). `code*, name*, category*, amount*, mandatory*, schedule*, className, academicYear*, term, description`.

**student-balances** (prepare and approve with the `openingBalance` gates; CUTOVER; only after finance's accrual cutover is applied). `studentNo*, amountOwed, creditAmount, note`. Exactly one of owed or credit above zero. Owed: brought-forward invoice (D7) due on the cutover date so it is paid first. Credit: `studentCreditService`. Posts through `postingService` only. One per student per cutover. Needs the accrual posting flag on and the period open. Control totals must match the typed figure. Undo: mirror the import's own entry against 3200 (not an income void), only if no payment or credit use.

**supplier-bills** (`finance.manageSupplierInvoices` / `approveSupplierInvoices`; CUTOVER). `supplierCode*, invoiceNumber*, invoiceDate*, dueDate, outstanding*, description`. Unpaid amount only, posted against `EQUITY.TRANSITION`, no expense in the current year.

**staff-loan-balances** (openingBalance gates; CUTOVER). `employeeNo*, balance*, monthlyDeduction*, reason*`. Loan record without a disbursement posting; receivable against transition equity; payroll picks up the deduction.

Bank and cash openings stay on the existing screen. Payroll history and manual journals are not importable.

## Library, assets, stores
**books** (`library.manageCatalog`). `isbn, title*, author*, category*, publisher, publishedYear, shelf`. One row per title. Match ISBN, else title + author + year (ask).
**book-copies** (`library.registerCopies`). `accessionNo*, isbn or title*, condition* (Good, Damaged), shelf, acquiredOn`. Writes through `bookCopyService`; damaged copies are not lendable.
**current-loans** (`library.issueBook`). `accessionNo*, studentNo or employeeNo*, issuedOn*, dueOn*`. No notices and no retroactive fines; fines accrue from import day unless the library says otherwise. Old unpaid fines: finance lane decides the posting before they are added.
**assets** (`assets.manageRegister`; after assets AIH-2). One row per physical asset: `name*, categoryCode*, classification*, serialNumber, condition*, departmentCode, roomCode*, acquisitionDate, acquisitionCost, supplier, warrantyExpiry, notes, oldNumber`. No quantity (countable items are stock). The system assigns the tag; the old number is kept in `ExternalIdentifier`. Written through `assetService`; capitalisation stays in the fixed asset screen.
**suppliers** (`procurement.manageSuppliers`). `supplierCode*, name*, contactPerson, phone, email, address, taxNumber`. No bank details.
**inventory-items** (`inventory.manageItems`; after assets AIH-1). `name*, categoryCode*, unitOfMeasure*, reorderLevel, reorderQuantity, oldCode`. The system assigns the item code and the category fixes the tracking class.
**opening-stock** (`inventory.receive`, value approval `finance.approveInventoryValuation`; CUTOVER; after assets AIH-1). `itemCode or oldCode*, quantity*, unitCost*, roomCode*`. Written through the assets ledger (`stockCommandService`), once per item and place; never overwrites a quantity. This is the only bulk opening-stock upload.
Rooms, buildings and departments: needed as references. Add them on screen (small sets).

## History (need approval; HISTORY mode)
**former-students**: the students importer with status GRADUATED or ARCHIVED, `exitDate, exitReason`. No accounts.
**enrolments** (SIS-2 is built; after G0): `studentNo*, className*, academicYear*, from*, to, endReason`. Written by `enrollmentService`; no overlaps; current class unchanged. Only years present in the file.
**past-results** (after HC-2.1 and exam EX-23, which adds the `source` column): `studentNo*, className*, academicYear*, term*`, one column per subject, `average, grade, position, passStatus, attendanceDays, absentDays`. `source=IMPORTED`, stored as given, not recalculated with today's grading. Creates no exams.
**placements** (after the students and MANEB importers): arrives as recorded, not verified.
