/**
 * packages/shared/types/permissions.ts
 *
 * [CHANGE TYPE]: TARGETED EDIT
 * [R-PHASE]: R4 — Auth/Security Domain; further edited in R6 — Academics
 *   II (class.markAttendance) and R7 — Academics III: Exam Pipeline Repair
 *   & Grading Engine Unification (exam.computeResults — POST /exams/compute
 *   had no PERMISSIONS_MAP entry at all; added and granted to academic/
 *   exam_officer, the two roles that already hold exam.enterOwnClassMarks/
 *   exam.approveResults respectively for the same class-level workflow).
 * [PURPOSE]: Adds a new 'search.globalSearch' permission (first entry in a
 *   new 'search' domain) and grants it to the six staff UserRole values
 *   with a confirmed legitimate school-wide lookup need: admin, high_rank,
 *   finance, library, academic, hr.
 *   MASTER_ROADMAP.md's R4 change list names this set using the product's
 *   conceptual nine-role model — "admin, headteacher, deputy_headteacher,
 *   teacher, hr, finance, librarian" — which does not match this file's
 *   actual UserRole enum (S/types/roles.ts: admin, high_rank, finance,
 *   library, lower_rank, academic, hr, exam_officer, student — confirmed
 *   by reading roles.ts directly, not assumed). Mapping applied: headteacher
 *   + deputy_headteacher both collapse to the single high_rank role (its
 *   own header comment below confirms "Headteacher, deputy headteacher,
 *   principal" — and a duplicate 'high_rank' object key would be a syntax
 *   error regardless); teacher → academic; librarian → library. The
 *   roadmap's acceptance criteria independently confirms the exclusion
 *   side of this mapping — "returns 403 for student and parent/lower_rank
 *   roles" pairs the roadmap's conceptual "parent" role with this codebase's
 *   actual 'lower_rank' role by name, and lower_rank's own header comment
 *   ("Secretaries, registrars, administrative assistants") confirms it is
 *   correctly excluded regardless of the label mismatch. 'exam_officer' is
 *   named in neither the grant list nor the exclusion list; consistent with
 *   this file's own documented convention (ROLE_PERMISSIONS is a
 *   deliberately curated allowlist, not a blanket grant — confirmed
 *   elsewhere in this audit for the admin block specifically), it is left
 *   ungranted rather than assumed-included.
 *
 *   R9 — Finance I: Invoicing, Fees & the Accounting Ledger Reconnection —
 *   granted 'finance.rejectExpense' (previously a confirmed-dead
 *   permission, held by zero roles) to high_rank, exactly mirroring
 *   'finance.approveExpense''s real grant (verified by reading this file
 *   directly — high_rank only, not also 'finance' as the roadmap's own
 *   prose speculatively suggested) since approve and reject are the same
 *   expense-review workflow's two outcomes and share one authorization
 *   boundary.
 *
 *   R14 — Analytics & Reports Domain — adds
 *   'report.viewAnyStudentPerformance' and grants it to admin, high_rank
 *   and finance. The /analytics/student/* and /reports/student routes
 *   already let those three roles pass an arbitrary studentId and read any
 *   student's performance, subject breakdown or fee statement, but NO
 *   permission in the matrix formally covered that capability — the three
 *   student-scoped report.viewOwn* permissions authorise a student to read
 *   their OWN record and nothing more. Rather than remove an oversight
 *   function the school plausibly needs, R14 names the capability and gates
 *   those routes on it explicitly. finance receives it because its own
 *   fee-statement lookup by studentId is the same capability applied to the
 *   finance domain; no other role does.
 *
 *   [2026-10 — Attendance visibility] adds 'class.viewAttendance' (read-only
 *   view of a class's attendance register) and grants it to every role
 *   that already holds class.viewAnalytics: admin, high_rank, lower_rank,
 *   academic, exam_officer. Previously GET /attendance/class/:id was gated
 *   by class.markAttendance (academic only) PLUS a teacher-ownership check,
 *   so even *viewing* a register 403'd for everyone except that class's own
 *   teacher. Viewing is now separated from marking: class.markAttendance
 *   (and the ownership check on POST) is unchanged.
 * [DEPENDS ON]: none
 */
import type { UserRole } from './roles'

// ─────────────────────────────────────────────────────────
//  PERMISSION UNION TYPE
//  Naming convention: '<domain>.<action>'
//  Domains mirror the application's module structure.
// ─────────────────────────────────────────────────────────

export type Permission =

  // ── STUDENT ──────────────────────────────────────────
  | 'student.view'                   // View any student record
  | 'student.viewOwn'                // Student views own record only
  | 'student.create'                 // Create new student record
  | 'student.edit'                   // Edit any student record
  | 'student.softDelete'             // Soft-delete (queues a pending action)
  | 'student.hardDelete'             // Hard delete — admin only, policy: never use
  | 'student.approvePendingAction'   // Approve pending changes from lower_rank
  | 'student.printProfile'           // Print student profile / ID card
  | 'student.viewFeeStatus'          // See fee status on student record
  | 'student.viewLibraryStatus'      // See library borrowing status on student record
  | 'student.viewAttendance'         // See attendance records for any student
  // [PRODUCTION FIX 2026-07-27] Risk level blends fee-debt %, attendance %,
  // and academic performance (see riskService.ts) — a sensitive pastoral
  // signal that previously had no gate at all, so every role that could
  // reach the student list (including library and HR) saw it. Distinct
  // from viewFeeStatus since risk is broader than just money owed.
  | 'student.viewRiskStatus'         // See computed risk level on student record
  | 'student.manageCases'            // Open, update and add notes to a student case (SIS-5)
  // Welfare data (orphan status, vulnerability, special/learning-support needs).
  // Deliberately its own permission: this is sensitive information about
  // children, so it is NOT folded into viewRiskStatus and is NEVER an input to
  // the risk score (that would label children). Class teachers get none of it;
  // support needs reach them only as an aggregated count (see welfare service).
  | 'student.viewWelfare'            // See orphan/vulnerability/special-needs records
  | 'student.editWelfare'            // Record or change welfare data

  // ── GUARDIAN PORTAL (staff side) ─────────────────────
  // Who may manage parent/guardian ACCESS to students. Distinct from the
  // student.* guardian CONTACT-CARD edits (student.edit): a contact card never
  // grants portal access, only a verified GuardianLink does. Registrar work
  // (lower_rank) is to view, propose and hand over invitations; deciding who gets
  // access to a child (approve / restrict / merge / backfill) is admin + high_rank.
  | 'guardian.view'                  // See guardian profiles, links and invitation status
  | 'guardian.propose'               // Propose a link, record verification evidence
  | 'guardian.invite'                // Issue/reissue a claim invitation for an ACTIVE link
  | 'guardian.approve'               // Approve or reject proposed links, reinstate access
  | 'guardian.restrict'              // Change capabilities, suspend, revoke a link
  | 'guardian.merge'                 // Merge two guardian profiles (also needs a second approver)
  | 'guardian.backfill'              // Run onboarding batches over existing contact cards
  | 'guardian.viewAccessLog'         // See what guardians opened (safeguarding audit)

  // ── CLASS ────────────────────────────────────────────
  | 'class.view'                     // View class data
  | 'class.create'                   // Create a new class
  | 'class.edit'                     // Edit class details
  | 'class.softDelete'               // Soft-delete (queues a pending action)
  | 'class.hardDelete'               // Hard delete — admin only
  | 'class.approvePendingAction'     // Approve pending class changes
  | 'class.assignTeacher'            // Assign class teacher
  | 'class.assignSubject'            // Assign subjects to a class (subject-teacher pairing — ClassSubjectAssignment)
  // [NEW 2026-09-16 — Class Subject Presets] Set/change the list of
  // subjects a class offers (ClassSubjectPreset) — distinct from
  // class.assignSubject above, which pairs a teacher to one already-
  // offered subject. Deliberately its own permission rather than an
  // overload of class.assignSubject: exam_officer holds that permission
  // for subject-teacher pairing but is explicitly NOT one of the roles
  // that may set a class's subject list (admin/high_rank/lower_rank only,
  // per the intended workflow) — reusing class.assignSubject here would
  // have over-granted exam_officer this capability.
  | 'class.manageSubjectPresets'     // Set a class's preset subject list (locks 5 days after first set)
  | 'class.assignRoom'               // Assign a classroom
  | 'class.bookLab'                  // Book lab session for a class
  | 'class.makeAnnouncement'         // Post class-level announcement
  | 'class.giveAssignment'           // Create an assignment for a class
  | 'class.viewAssignments'          // View class assignments
  | 'class.submitAssignment'         // Submit an assignment (student)
  | 'class.viewAnalytics'            // View class analytics panel
  | 'class.markAttendance'           // Mark attendance for a class — the class's own assigned teacher only (per-class ownership is enforced in attendance.ts)
  | 'class.viewAttendance'           // View a class's attendance register, READ-ONLY (no marking) — oversight roles and non-owning teachers

  // ── APPLICATION ──────────────────────────────────────
  | 'application.view'               // View admission applications
  | 'application.review'             // Update application status / add notes
  | 'application.approve'            // Mark application APPROVED
  | 'application.deny'               // Mark application DENIED
  | 'application.convertToStudent'   // Convert approved application to Student record

  // ── ANNOUNCEMENT ─────────────────────────────────────
  | 'announcement.view'              // View all visible announcements
  | 'announcement.create'            // Create announcement (publishes directly)
  | 'announcement.createWithApproval'// Create announcement (requires approval)
  | 'announcement.editOwn'           // Edit own announcements
  | 'announcement.deleteOwn'         // Delete own announcements
  | 'announcement.deleteAny'         // Delete any announcement
  | 'announcement.approvePublish'    // Approve pending announcements from others
  | 'announcement.publishDirect'     // Publish without approval workflow
  | 'announcement.reject'            // Reject/deny a pending announcement
  | 'announcement.schedule'          // Schedule an announcement for future publish

  // ── CALENDAR ─────────────────────────────────────────
  | 'calendar.view'                  // View the calendar
  | 'calendar.createEvent'           // Create calendar events
  | 'calendar.editEvent'             // Edit calendar events
  | 'calendar.deleteEvent'           // Delete calendar events
  | 'calendar.manageAcademicCalendar'// Configure term dates, school year structure
  | 'calendar.viewStaffLeave'        // See staff leave overlaid on calendar

  // ── TIMETABLE ────────────────────────────────────────
  | 'timetable.view'                 // View all timetables (class, exam, lab, MANEB)
  | 'timetable.editWithApproval'     // Edit timetable — changes require approval
  | 'timetable.editDirect'           // Edit timetable — no approval required
  | 'timetable.approve'              // Approve timetable change requests
  | 'timetable.manageLabSchedule'    // Manage lab booking calendar
  | 'timetable.manageManebTimetable' // Add / edit MANEB national exam timetable entries

  // ── REPORT ───────────────────────────────────────────
  | 'report.viewSystemHealth'        // Server uptime, API times, error logs (admin)
  | 'report.viewAuditLogs'           // Full user-activity audit log trail
  | 'report.viewLoginAttempts'       // Successful / failed login attempt logs
  | 'report.viewDatabaseMetrics'     // Database performance and query stats
  | 'report.viewBackupStatus'        // Backup run history and status
  | 'report.viewSchoolPerformance'   // Overall school pass rates, averages (high_rank)
  | 'report.viewTeacherEffectiveness'// Teacher effectiveness analytics
  | 'report.viewFinanceSummary'      // High-level financial summary (high_rank, finance)
  | 'report.viewFeeCollection'       // Fee collection reports (finance)
  | 'report.viewOutstandingBalances' // Outstanding balances per student/class
  | 'report.viewExpenseBreakdown'    // Categorised expense breakdown
  | 'report.viewPayrollSummary'      // Payroll summary and analytics
  | 'report.viewScholarshipSummary'  // Scholarship disbursement summary
  | 'report.viewLibraryUsage'        // Library borrowing usage reports
  | 'report.viewInventoryStatus'     // Library inventory health reports
  | 'report.viewHRReports'           // HR analytics — leave, loans, staffing
  | 'report.viewStudentRegistration' // Student registration and application stats
  | 'report.viewAdmissionTrends'     // Admission trend analytics
  | 'report.viewAttendanceSummary'   // Daily/weekly attendance summaries
  | 'report.viewClassPerformance'    // Class-level performance (academic / exam officer)
  | 'report.viewAssignmentCompletion'// Assignment completion rates per class
  | 'report.viewOwnPerformance'      // Own exam results and performance trend (student)
  | 'report.viewOwnAttendance'       // Own attendance record (student)
  | 'report.viewOwnFeeStatement'     // Own fee statement and payment history (student)
  | 'report.viewAnyStudentPerformance' // [R14] Look up ANY student's performance /
                                     // subject breakdown / fee statement by studentId.
                                     // Formalises an oversight capability the
                                     // /analytics/student/* and /reports/student
                                     // routes already served in practice for
                                     // admin/high_rank/finance, but which no
                                     // permission in the matrix covered — the
                                     // student-scoped report.viewOwn* permissions
                                     // deliberately do NOT authorise reading
                                     // another student's record.
  | 'report.export'                  // Export any permitted report to PDF or XLSX

  // ── FINANCE ──────────────────────────────────────────
  | 'finance.viewSummary'            // View financial dashboard summary
  | 'finance.viewSystemLogs'         // Finance-related system error logs (admin)
  | 'finance.manageFeeStructures'    // Create / edit fee structures
  | 'finance.viewFeeStructures'      // View fee structure definitions
  | 'finance.generateInvoice'        // Generate a single student invoice
  | 'finance.bulkGenerateInvoices'   // Bulk generate invoices for a whole term
  | 'finance.viewInvoices'           // View student invoices
  | 'finance.editInvoice'            // Edit an existing invoice
  | 'finance.recordPayment'          // Record an incoming payment against an invoice
  | 'finance.viewPayments'           // View payment records
  | 'finance.generateReceipt'        // Generate a payment receipt PDF
  | 'finance.addInvoiceNote'         // Add sticky note / comment to an invoice
  | 'finance.createExpense'          // Create an expense record
  | 'finance.viewExpenses'           // View expense records
  | 'finance.approveExpense'         // Approve a pending expense
  | 'finance.rejectExpense'          // Reject a pending expense
  | 'finance.viewBudget'             // View budget allocations
  | 'finance.manageBudget'           // Create / edit budget allocations
  | 'finance.approveBudget'          // Approve budget plans (high_rank)
  | 'finance.viewScholarships'       // View scholarship / bursary records
  | 'finance.manageScholarships'     // Create / edit scholarships
  | 'finance.viewInstallmentPlans'   // View installment plans
  | 'finance.manageInstallmentPlans' // Create / edit installment plans
  | 'finance.viewLibraryFines'       // View library fines in finance module
  | 'finance.clearLibraryFine'       // Mark a library fine as paid
  | 'finance.waiveFine'              // Waive a library fine (finance + library coordination)
  | 'finance.viewOwnStatement'       // View own fee statement (student)
  | 'finance.runPayroll'             // Process monthly payroll run
  | 'finance.approvePayroll'         // Approve a completed payroll run (high_rank)
  | 'finance.lockPayroll'            // Lock approved payroll — prevents further edits
  | 'finance.rollbackPayroll'        // Roll back a payroll run before locking
  | 'finance.viewPayrollRuns'        // View payroll run history
  | 'finance.manageSalaryStructure'  // Set / update staff salary structures
  | 'finance.linkLoanToPayroll'      // Link an HR loan deduction to payroll
  | 'finance.viewForecast'           // View financial forecasting panel
  // [P1-10] Finance hardening (plan Part 5 §1.3, D-04). Finance creates and
  // processes, High Rank oversees and approves. Several keys name work that a
  // later phase of the plan builds; they are declared now so the role mapping
  // is complete in one place.
  | 'finance.viewFinancialAccounts'        // See the payment accounts registry (numbers masked)
  | 'finance.viewFinancialAccountDetails'  // Unmask an account number (audited)
  | 'finance.manageFinancialAccounts'      // Draft / edit financial accounts
  | 'finance.approveFinancialAccounts'     // Activate accounts and approve sensitive edits
  | 'finance.manageAccountMappings'        // Propose posting-map changes
  | 'finance.approveAccountMappings'       // Approve posting-map changes
  | 'finance.manageChartOfAccounts'        // Maintain non-system ledger accounts
  | 'finance.viewLedger'                   // View ledger, journals and statements
  | 'finance.postManualJournal'            // Prepare a manual journal
  | 'finance.approveManualJournal'         // Approve a manual journal
  | 'finance.reverseJournal'               // Reverse a posted journal
  | 'finance.prepareOpeningBalance'        // Prepare an opening balance
  | 'finance.approveOpeningBalance'        // Approve an opening balance
  | 'finance.closePeriod'                  // Close a financial period
  | 'finance.reopenPeriod'                 // Reopen a financial period
  | 'finance.viewControlCentre'            // See integrity checks and posting exceptions
  | 'finance.resolveExceptions'            // Acknowledge, resolve and retry posting exceptions
  | 'finance.viewAuditTrail'               // Read the financial audit trail
  | 'finance.reversePayment'               // Request the reversal of a payment
  | 'finance.approveReversal'              // Approve a payment reversal
  | 'finance.voidInvoice'                  // Void an invoice / raise a credit note
  | 'finance.applyCredit'                  // Apply a student's credit to an invoice
  | 'finance.manageRefunds'                // Request a refund
  | 'finance.approveRefund'                // Approve a refund
  | 'finance.payRefund'                    // Pay an approved refund
  | 'finance.approveScholarship'           // Approve a scholarship
  | 'finance.manageSponsors'               // Maintain sponsors
  | 'finance.recordExpensePayment'         // Record payment of an approved expense
  | 'finance.approveExpensePayment'        // Approve an expense payment
  | 'finance.manageSupplierInvoices'       // Record supplier invoices
  | 'finance.approveSupplierInvoices'      // Approve supplier invoices
  | 'finance.approveAdvanceWriteOff'       // Write off a procurement advance
  | 'finance.approveRollback'              // Approve a payroll rollback
  | 'finance.disbursePayroll'              // Pay out a locked payroll run
  | 'finance.confirmDisbursement'          // Confirm a payroll disbursement
  | 'finance.manageStatutory'              // Record statutory remittances
  | 'finance.disburseLoan'                 // Pay out an approved staff loan
  | 'finance.recordLoanRepayment'          // Record a staff loan repayment
  | 'finance.writeOffLoan'                 // Write off a staff loan
  | 'finance.receiveLibraryFine'           // Receive payment of a library fine
  | 'finance.approveFineWaiver'            // Approve or reject a library fine waiver
  | 'finance.manageTransfers'              // Move money between the school's accounts
  | 'finance.approveTransfers'             // Approve transfers
  | 'finance.importStatements'             // Import bank / mobile money statements
  | 'finance.reconcile'                    // Prepare reconciliations
  | 'finance.approveReconciliation'        // Sign off reconciliations
  | 'finance.viewReports'                  // View and export finance reports
  | 'finance.runHistoricalRepair'          // Scan and dry-run historical repairs
  | 'finance.approveHistoricalRepair'      // Approve historical repairs
  | 'finance.viewFixedAssets'              // [P8-05] See the fixed-asset register, depreciation runs and the policy
  | 'finance.manageFixedAssets'            // [P8-05] Propose a policy, request a capitalisation or disposal, post depreciation
  | 'finance.approveFixedAssets'           // [P8-05] Approve a policy, a capitalisation or a disposal; reverse a depreciation run
  | 'finance.viewInventoryValuation'       // [P8-06] See stock value, the costing policy and goods received not invoiced
  | 'finance.manageInventoryValuation'     // [P8-06] Propose a costing policy, post an opening valuation, write stock off
  | 'finance.approveInventoryValuation'    // [P8-06] Approve a costing policy

  // ── LIBRARY ──────────────────────────────────────────
  | 'library.viewCatalog'            // Search / browse the physical book catalog
  | 'library.manageCatalog'          // Add / edit / remove books from catalog
  | 'library.registerCopies'         // Register multiple physical copies of a title
  | 'library.issueBook'              // Issue a book to a student or staff member
  | 'library.processReturn'          // Process a book return
  | 'library.applyFine'              // Apply an overdue fine to a borrower
  | 'library.clearFine'              // Mark a fine as paid
  | 'library.waiveFine'              // Waive a fine (requires finance coordination)
  | 'library.requestFineWaiver'      // [P1-10] Request a waiver for a borrower; High Rank decides
  | 'library.markLost'               // Mark a copy as lost
  | 'library.markDamaged'            // Mark a copy as damaged
  | 'library.viewDigitalResources'   // View / read digital library resources
  | 'library.uploadDigitalResource'  // Upload a new digital resource
  | 'library.approveDigitalResource' // Approve a pending digital resource upload
  | 'library.manageDigitalResources' // Full digital resource management
  | 'library.manageStorage'          // Manage file storage (admin system access only)
  | 'library.viewUsageReports'       // View borrowing usage reports
  | 'library.viewInventoryReports'   // View inventory health reports
  | 'library.requestBorrow'          // Request to borrow a book
  | 'library.viewOwnBorrowings'      // View own borrowing history and current loans
  | 'library.viewOwnFines'           // View own outstanding and paid fines
  | 'library.viewBorrowingHistory'   // View any borrower's full borrowing history
  | 'library.recommendResource'      // Submit resource recommendation for purchase
  | 'library.approveRecommendation'  // Approve / reject resource recommendations

  // ── ASSETS ───────────────────────────────────────────
  // Non-library physical inventory: furniture, IT/lab/sports/kitchen
  // equipment, vehicles, tools. Deliberately does not overlap with the
  // library.* block above — books/borrowings stay entirely there.
  // Financial valuation/depreciation posting to the GL (mirroring the
  // existing "1200 Library Inventory" ledger line in accountingService.ts)
  // is out of scope this phase — assets.* covers custody/register only.
  | 'assets.viewRegister'            // View the full asset register
  | 'assets.manageRegister'          // Add / edit / remove assets from the register
  | 'assets.allocateItem'            // Assign an asset to a staff member, department, or room
  | 'assets.markCondition'           // Update an asset's condition (incl. marking damaged/lost)
  | 'assets.dispose'                 // Mark an asset disposed (end of its custody lifecycle)
  | 'assets.viewInventoryReports'    // View inventory summary / valuation reports
  | 'assets.requestItem'             // Submit an equipment requisition
  | 'assets.approveRequest'          // Approve / reject / fulfil equipment requisitions
  | 'assets.viewOwnAssigned'         // View assets currently assigned to oneself
  | 'assets.viewAdvances'            // View procurement advances made against requisitions
  | 'assets.manageAdvances'          // Record/reconcile/write off procurement advances

  // ── R22 — Locations, Budget Windows, Procurement, Inventory ────
  // New domain sitting alongside assets.*, not replacing it. AssetRequest/
  // AssetAdvance keep using assets.requestItem/approveRequest/viewAdvances/
  // manageAdvances above unchanged — these are additive.
  | 'location.view'                   // View departments / buildings / rooms
  | 'location.manage'                 // Create/edit departments, buildings, rooms; assign room custodians

  | 'finance.manageBudgetWindows'       // Open/close a budget submission window
  | 'finance.manageBudgetCommitments'   // Release/cancel a budget commitment (reserve/consume happen automatically inside the procurement flow)

  | 'procurement.createRequisition'     // Submit a purchase requisition
  | 'procurement.viewRequisitions'      // View requisitions — service layer scopes to own/department for non-finance roles
  | 'procurement.reviewRequisition'     // Approve / reject / return a submitted requisition
  | 'procurement.manageRFQ'             // Issue RFQs; record and select supplier quotations
  | 'procurement.manageSuppliers'       // Create/edit the supplier register (incl. bank details — restrict at UI level)
  | 'procurement.managePurchaseOrders'  // Create, approve and send purchase orders
  | 'procurement.receiveGoods'          // Record a goods receipt against a purchase order

  | 'inventory.view'                  // View inventory items and transaction history
  | 'inventory.manageItems'           // Create/edit InventoryItem catalog entries
  | 'inventory.receive'               // Record a stock receipt
  | 'inventory.issue'                 // Record a stock issue
  | 'inventory.transfer'              // Record a stock transfer between rooms
  | 'inventory.performStocktake'      // Open a stocktake, record counts, submit for review
  | 'inventory.resolveVariance'       // Resolve or write off a stocktake variance

  // ── HR ───────────────────────────────────────────────
  | 'hr.viewOwnProfile'              // View own staff profile
  | 'hr.editOwnLimitedFields'        // Edit own limited fields (phone, address)
  | 'hr.viewAnyProfile'              // View any staff member's full profile
  | 'hr.createStaff'                 // Create a new staff record
  | 'hr.editStaff'                   // Edit any staff member's details
  | 'hr.terminateStaff'              // Terminate a staff member's employment
  // Staff identity and compliance data (date of birth, NRB, TPIN, next of kin,
  // TCM licence, qualifications, computed retirement date). Held by the roles
  // that manage staff; the HR profile endpoint is already limited to them.
  | 'hr.viewStaffSensitive'          // See staff identity/compliance/retirement data
  | 'hr.assignRole'                  // Assign / change a staff member's role
  | 'hr.promoteStaff'                // Promote or demote a staff member
  | 'hr.applyLeave'                  // Submit own leave request
  | 'hr.viewOwnLeaveHistory'         // View own leave history and balance
  | 'hr.viewAllLeaveRecords'         // View all staff leave records
  | 'hr.approveLeave'                // Approve or reject leave requests
  | 'hr.adjustLeaveBalance'          // Manually adjust leave day balances
  | 'hr.applyLoan'                   // Submit own loan application
  | 'hr.viewOwnLoanStatus'           // View own loan status and repayment schedule
  | 'hr.approveLoan'                 // Approve or reject staff loan applications
  | 'hr.defineLoanRepaymentTerms'    // Define repayment schedule for a loan
  | 'hr.viewOwnPayslips'             // View own monthly payslips
  | 'hr.viewAnyPayslips'             // View any staff member's payslips
  | 'hr.manageSalaryStructure'       // Create and update salary structures
  | 'hr.defineHolidays'              // Define school and public holidays
  | 'hr.viewHRCalendar'              // View leave, holiday, and school calendar
  | 'hr.viewOwnPerformanceNotes'     // View own performance notes and ratings
  | 'hr.addPerformanceNote'          // Add a performance note for a staff member
  | 'hr.viewHRReports'               // View HR analytics, leave usage, loan reports
  | 'hr.manageDiscipline'            // Manage disciplinary records

  // ── EXAM ─────────────────────────────────────────────
  | 'exam.view'                      // View exam schedules and details
  | 'exam.create'                    // Create a new exam
  | 'exam.edit'                      // Edit exam details
  | 'exam.delete'                    // Delete an exam
  | 'exam.enterOwnClassMarks'        // Enter marks for own assigned class / subject
  | 'exam.unlockMarks'               // Unlock finalized marks for re-entry (admin)
  | 'exam.finalizeMarks'             // Submit marks as final (teacher)
  | 'exam.correctMarksInReview'      // Officer/high-rank correct individual marks during review (RW-1)
  | 'exam.approveResults'            // Exam officer approval stage of results release
  | 'exam.authorizeRelease'          // High-rank final authorization to release results
  | 'exam.viewReleasedResults'       // View results once officially released
  | 'exam.viewOwnResults'            // View own results (student — fee gate applies)
  | 'exam.viewAllResults'            // View all students' results (admin / high_rank / exam_officer)
  | 'exam.viewDraftMarks'            // View draft marks before finalization
  | 'exam.runPromotionEngine'        // Trigger student promotion engine at year-end
  | 'exam.manageManebRecords'        // Manage MANEB registration records
  | 'exam.generateReportCard'        // Generate PDF report cards for a class
  | 'exam.configureGradingScales'    // Configure grade boundaries per exam type
  | 'exam.configureExamWeights'      // Configure exam weight percentages
  | 'exam.viewClassAnalytics'        // View class-level exam analytics
  | 'exam.viewSchoolAnalytics'       // View school-wide exam performance analytics
  | 'exam.viewExamAuditLog'          // View who entered / changed / released marks
  | 'exam.manageManebTimetable'      // Manage MANEB national exam timetable entries
  | 'exam.computeResults'            // Trigger term-result computation for a class (R7)

  // ── USER MANAGEMENT ──────────────────────────────────
  | 'userMgmt.createUser'            // Create a new Firebase Auth account + staff record
  | 'userMgmt.editUser'              // Edit user account details
  | 'userMgmt.changeUserRole'        // Change a user's role and Firebase custom claims
  | 'userMgmt.resetUserPassword'     // Trigger password reset email
  | 'userMgmt.suspendUser'           // Suspend a user account (disable login)
  | 'userMgmt.archiveUser'           // Archive a user account permanently
  | 'userMgmt.viewActiveSessions'    // View currently active user sessions
  | 'userMgmt.terminateSession'      // Force-terminate a user's active session
  | 'userMgmt.viewAuditLogs'         // Query the full audit log table
  | 'userMgmt.viewLoginAttempts'     // View successful and failed login events
  | 'userMgmt.viewSystemHealth'      // View server, function, and database health
  | 'userMgmt.viewErrorLogs'         // View Sentry error log summaries
  | 'userMgmt.manageIPBlocking'      // Add / remove IPs from the blocklist
  | 'userMgmt.manageBackups'         // View backup status and configure backup policy
  | 'userMgmt.viewDatabaseMetrics'   // View Neon query stats and connection pool usage
  | 'userMgmt.viewQueueJobs'         // View cron and background job execution history
  | 'userMgmt.manageAPIServices'     // View and manage external API integrations

  // ── SETTINGS ─────────────────────────────────────────
  | 'settings.viewPersonal'          // View and edit own personal settings (all roles)
  | 'settings.updateNotifPrefs'      // Update own notification preferences
  | 'settings.viewSystemConfig'      // View system-wide configuration values
  | 'settings.manageSystemConfig'    // Manage system-wide configuration (admin)
  | 'settings.manageSecurityConfig'  // Manage security settings: IP, sessions (admin)
  | 'settings.manageMonitoringConfig'// Manage Sentry / logging settings (admin)
  | 'settings.manageAcademicPolicy'  // Academic calendar, term structure (high_rank)
  | 'settings.manageReportCardConfig'// Report card template and fields (high_rank)
  | 'settings.manageExamConfig'      // Exam scheduling rules (high_rank / exam_officer)
  | 'settings.manageGradingConfig'   // Grading scale boundaries (high_rank / exam_officer)
  | 'settings.manageSchedulingRules' // Class schedule rules (high_rank / exam_officer)
  | 'settings.manageManebConfig'     // MANEB centre numbers, deadlines (high_rank / exam_officer)
  | 'settings.manageFinanceConfig'   // Finance module preferences (finance)
  | 'settings.managePayrollConfig'   // Payroll preferences (finance)
  | 'settings.manageLibraryConfig'   // Library module settings (library)
  | 'settings.manageHRConfig'        // HR module settings, leave policy (hr)
  | 'settings.manageCommunicationPrefs' // Communication workflow settings (lower_rank)
  | 'settings.manageClassroomPrefs'  // Classroom and teaching preferences (academic)

  // ── SEARCH (new domain) ──────────────────────────────────
  | 'search.globalSearch'           // Unscoped school-wide lookup across students and staff

  // ── PLACEMENT (R18 — university placement & advisory, redesigned to match
  //    the "Malawi Higher Education Placement & Advisory" reference module) ──
  | 'placement.viewOwn'             // A graduated student views their own claim/placement status
  | 'placement.recordOwnChoice'     // A graduated student submits their own placement claim (Student Claim Portal)
  | 'placement.view'                // Run the MSCE Advisory calculator and see the catalogue (ALL roles, incl. student). Does NOT grant the registry — that is placement.viewAnalytics
  | 'placement.viewAnalytics'       // View the cohort placement registry (named candidates, MSCE numbers/points) and cohort analytics (all staff roles — NOT student)
  | 'placement.manage'              // Record an official staff placement entry (Staff Placement Entry tab) (admin, high_rank)
  | 'placement.recordOutcome'       // Record an official staff placement entry (Staff Placement Entry tab) (also lower_rank — admissions-desk clerks)
  | 'placement.verifyOutcome'       // Approve or reject a student's claim (Claims Verification Desk) (admin, high_rank only)

   // ── MONITORING (Sentry-backed admin dashboard) ─────────
  | 'monitoring.view'                // View the Sentry-backed monitoring dashboard (admin/high_rank only)
  | 'monitoring.manage'              // Acknowledge/resolve issues & toggle alerts from our own UI
  | 'monitoring.submitFeedback'      // Submit an in-app "Report a problem" (header / More menu) — granted to EVERY role

// ─────────────────────────────────────────────────────────
//  ROLE → PERMISSION MAP
//  Each role gets a ReadonlySet<Permission> for O(1) has() checks.
//  Constructed once at module load — never mutated at runtime.
// ─────────────────────────────────────────────────────────

export const ROLE_PERMISSIONS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {

  // ── ADMIN ─────────────────────────────────────────────
  // System / IT administrator. Full control of user accounts, security,
  // system configuration, and audit visibility.
  // Does NOT perform business operations (entering marks, recording
  // payments, issuing books) — those belong to domain roles.
  // Exception: admin.unlockMarks (technical maintenance for exam module).
  admin: new Set<Permission>([
  // Guardian portal (staff side)
    'guardian.view', 'guardian.propose', 'guardian.invite', 'guardian.approve',
    'guardian.restrict', 'guardian.merge', 'guardian.backfill', 'guardian.viewAccessLog',

    // Students — oversight only
    'student.view',                 // View any student record
   'student.viewOwn',                // Student views own record only
   'student.create',                 // Create new student record
   'student.edit',                   // Edit any student record
   'student.softDelete',             // Soft-delete (queues a pending action)
   'student.hardDelete',             // Hard delete — admin only, policy: never use
   'student.approvePendingAction',   // Approve pending changes from lower_rank
   'student.printProfile',           // Print student profile / ID card
   'student.viewFeeStatus',          // See fee status on student record
   'student.viewLibraryStatus',      // See library borrowing status on student record
   'student.viewAttendance',         // See attendance records for any student
   'student.viewRiskStatus',         // See computed risk level on student record
   'student.manageCases',
    'student.viewWelfare',
    'student.editWelfare',

    // Classes — oversight only
    'class.view',
    'class.approvePendingAction',
    'class.assignSubject',   // manage subject-teacher assignments (class structure, not results)
    'class.manageSubjectPresets', // set a class's preset subject list (with high_rank/lower_rank)
    'class.viewAnalytics',
    'class.viewAttendance',

    // Applications — oversight
    'application.view',

    // Announcements — full: publish directly, view, approve/deny (same
    // authority as high_rank per the intended workflow) [SEC-001][N3]
    'announcement.view',
    'announcement.create',
    'announcement.publishDirect',
    'announcement.approvePublish',
    'announcement.reject',
    'announcement.editOwn',
    'announcement.deleteOwn',
    'announcement.deleteAny',

    // Calendar — full
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',
    'calendar.deleteEvent',
    'calendar.manageAcademicCalendar',
    'calendar.viewStaffLeave',

    // Timetable — approval authority and oversight
    'timetable.view',
    'timetable.approve',
    'timetable.manageLabSchedule',

    // Reports — system-level only
    'report.viewSystemHealth',
    'report.viewAuditLogs',
    'report.viewLoginAttempts',
    'report.viewDatabaseMetrics',
    'report.viewBackupStatus',
    'report.viewAnyStudentPerformance',   // [R14] oversight lookup of any student
    'report.export',

    // Finance — system log visibility only (no write operations)
    'finance.viewSummary',
    'finance.viewSystemLogs',
    'finance.viewAuditTrail',        // [P1-10] read-only
    'finance.viewControlCentre',     // [P1-10] technical health only: cannot resolve, approve, post or pay
    'finance.viewFixedAssets',       // [P8-05] view only
    'finance.viewInventoryValuation', // [P8-06] view only

    // Library — storage management only (no business logic)
    'library.manageStorage',
    'library.viewCatalog',
    'library.viewUsageReports',
    'library.viewInventoryReports',

    // Assets — oversight only, same as library above (admin does not
    // perform business operations — see classes.ts's class.create note)
    'assets.viewRegister',
    'assets.viewInventoryReports',
    'assets.viewAdvances',

    // R22 — oversight only, same philosophy as assets.* above
    'location.view',
    'inventory.view',
    'procurement.viewRequisitions',

    // HR — system account management, plus self-service payslip access.
    // [PRODUCTION FIX, user-requested] admin previously held none of the
    // payroll permissions at all, including hr.viewOwnPayslips — the
    // matrix's own comment framed this as "admin doesn't perform business
    // operations," but that's a category error: whether admin *manages*
    // payroll is a business-operation question (rightly no — finance/hr
    // own that); whether an admin/IT staff member *receives* a salary
    // is not a business-operation question at all, it's just a fact about
    // that person's employment. This grants only the self-service view —
    // admin still can't manage salary structures, run payroll, approve,
    // lock, or view anyone else's payslips; none of that changes.
    'hr.viewOwnPayslips',
    'hr.viewAnyProfile',
    'hr.viewHRReports',
    'hr.viewAnyProfile',
    'hr.createStaff',
    'hr.editStaff',
    'hr.terminateStaff',
    'hr.viewStaffSensitive',
    'hr.assignRole',

    // Exams — view / oversight / export only; NO result-editing capability
    // (AC-1: admin sees everything, edits nothing). exam.unlockMarks removed
    // — it rewinds released results (a substantive edit) and now belongs to
    // exam_officer / high_rank.
    'exam.view',
    'exam.viewReleasedResults',
    'exam.viewDraftMarks',
    'exam.viewAllResults',
    'exam.generateReportCard',
    'exam.viewExamAuditLog',
    'exam.viewClassAnalytics',
    'exam.viewSchoolAnalytics',

    // User management — all
    'userMgmt.createUser',
    'userMgmt.editUser',
    'userMgmt.changeUserRole',
    'userMgmt.resetUserPassword',
    'userMgmt.suspendUser',
    'userMgmt.archiveUser',
    'userMgmt.viewActiveSessions',
    'userMgmt.terminateSession',
    'userMgmt.viewAuditLogs',
    'userMgmt.viewLoginAttempts',
    'userMgmt.viewSystemHealth',
    'userMgmt.viewErrorLogs',
    'userMgmt.manageIPBlocking',
    'userMgmt.manageBackups',
    'userMgmt.viewDatabaseMetrics',
    'userMgmt.viewQueueJobs',
    'userMgmt.manageAPIServices',

    // Settings — all system-level
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.viewSystemConfig',
    'settings.manageSystemConfig',
    'settings.manageSecurityConfig',
    'settings.manageMonitoringConfig',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
    'placement.manage',
    'placement.recordOutcome',
    'placement.verifyOutcome',

    // Monitoring — full dashboard access
     'monitoring.view',
     'monitoring.manage',
     'monitoring.submitFeedback',
  ]),

  

  // ── HIGH_RANK ─────────────────────────────────────────
  // Headteacher, deputy headteacher, principal.
  // Business super-users — approve most operations across all modules.
  // Cannot do: record payments, enter marks (business operations that
  // belong strictly to the accountable domain role).
  high_rank: new Set<Permission>([
  // Guardian portal (staff side)
    'guardian.view', 'guardian.propose', 'guardian.invite', 'guardian.approve',
    'guardian.restrict', 'guardian.merge', 'guardian.backfill', 'guardian.viewAccessLog',

    // Students — full management + approvals
    'student.view',
    'student.create',
    'student.edit',
    'student.softDelete',
    'student.approvePendingAction',
    'student.printProfile',
    'student.viewFeeStatus',
    'student.viewLibraryStatus',
    'student.viewAttendance',
    'student.viewRiskStatus',
    'student.manageCases',
    'student.viewWelfare',
    'student.editWelfare',

    // Classes — full management
    'class.view',
    'class.create',
    'class.edit',
    'class.softDelete',
    'class.approvePendingAction',
    'class.assignTeacher',
    'class.assignSubject',
    'class.manageSubjectPresets',
    'class.assignRoom',
    'class.viewAnalytics',
    'class.viewAttendance',

    // Applications — full access
    'application.view',
    'application.review',
    'application.approve',
    'application.deny',
    'application.convertToStudent',

    // Announcements — full management
    'announcement.view',
    'announcement.create',
    'announcement.editOwn',
    'announcement.deleteOwn',
    'announcement.deleteAny',
    'announcement.approvePublish',
    'announcement.reject',
    'announcement.publishDirect',
    'announcement.schedule',

    // Calendar — full
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',
    'calendar.deleteEvent',
    'calendar.manageAcademicCalendar',
    'calendar.viewStaffLeave',

    // Timetable — full management
    'timetable.view',
    'timetable.editDirect',
    'timetable.approve',
    'timetable.manageLabSchedule',
    'timetable.manageManebTimetable',

    // Reports — executive-level
    'report.viewSchoolPerformance',
    'report.viewTeacherEffectiveness',
    'report.viewFinanceSummary',
    'report.viewFeeCollection',
    'report.viewOutstandingBalances',
    'report.viewExpenseBreakdown',
    'report.viewPayrollSummary',
    'report.viewScholarshipSummary',
    'report.viewLibraryUsage',
    'report.viewInventoryStatus',
    'report.viewHRReports',
    'report.viewStudentRegistration',
    'report.viewAdmissionTrends',
    'report.viewAttendanceSummary',
    'report.viewClassPerformance',
    'report.viewAuditLogs',
    'report.viewAnyStudentPerformance',   // [R14] oversight lookup of any student
    'report.export',

    // Finance — view and approve only (no write / transaction rights)
    'finance.viewSummary',
    'finance.viewFeeStructures',
    'finance.viewInvoices',
    'finance.viewPayments',
    'finance.viewExpenses',
    'finance.approveExpense',
    'finance.rejectExpense',
    'finance.viewBudget',
    'finance.approveBudget',
    'finance.viewScholarships',
    'finance.viewInstallmentPlans',
    'finance.viewLibraryFines',
    'finance.viewPayrollRuns',
    'finance.approvePayroll',
    'finance.viewForecast',
    // [P1-10] oversight and approval keys (plan Part 5 §1.3)
    'finance.viewFinancialAccounts',
    'finance.viewFinancialAccountDetails',
    'finance.approveFinancialAccounts',
    'finance.approveAccountMappings',
    'finance.viewLedger',
    'finance.approveManualJournal',
    'finance.reverseJournal',
    'finance.approveOpeningBalance',
    'finance.closePeriod',
    'finance.reopenPeriod',
    'finance.viewControlCentre',
    'finance.viewFixedAssets',
    'finance.approveFixedAssets',
    'finance.viewInventoryValuation',
    'finance.approveInventoryValuation',
    'finance.resolveExceptions',
    'finance.viewAuditTrail',
    'finance.reversePayment',
    'finance.approveReversal',
    'finance.voidInvoice',
    'finance.approveRefund',
    'finance.approveScholarship',
    'finance.approveExpensePayment',
    'finance.approveSupplierInvoices',
    'finance.approveAdvanceWriteOff',
    'finance.approveRollback',
    'finance.confirmDisbursement',
    'finance.writeOffLoan',
    'finance.approveFineWaiver',
    'finance.approveTransfers',
    'finance.approveReconciliation',
    'finance.viewReports',
    'finance.approveHistoricalRepair',

    // Library — view and reports
    'library.viewCatalog',
    'library.viewDigitalResources',
    'library.viewUsageReports',
    'library.viewInventoryReports',
    'library.viewBorrowingHistory',

    // Assets — oversight of the register, plus requisition approval
    // alongside finance (either can approve/reject — see R20 follow-up:
    // "response of approval from finance and high rank")
    'assets.viewRegister',
    'assets.viewInventoryReports',
    'assets.approveRequest',
    'assets.viewAdvances',

    // R22 — reviews requisitions and controls when departments may submit
    // budget bids, same authority level as assets.approveRequest above
    'location.view',
    'inventory.view',
    'procurement.viewRequisitions',
    'procurement.reviewRequisition',
    'finance.manageBudgetWindows',

    // HR — full management authority
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.viewAnyProfile',
    'hr.createStaff',
    'hr.editStaff',
    'hr.terminateStaff',
    'hr.viewStaffSensitive',
    'hr.assignRole',
    'hr.promoteStaff',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.viewAllLeaveRecords',
    'hr.approveLeave',
    'hr.adjustLeaveBalance',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.approveLoan',
    'hr.defineLoanRepaymentTerms',
    'hr.viewOwnPayslips',
    'hr.viewAnyPayslips',
    'hr.manageSalaryStructure',
    'hr.defineHolidays',
    'hr.viewHRCalendar',
    'hr.viewOwnPerformanceNotes',
    'hr.addPerformanceNote',
    'hr.viewHRReports',
    'hr.manageDiscipline',

    // Exams — full management including result release authorization
    'exam.view',
    'exam.create',
    'exam.edit',
    'exam.delete',              // Ownership + lock rules enforced in examService.deleteExam
    'exam.unlockMarks',
    'exam.correctMarksInReview',
    'exam.authorizeRelease',
    'exam.viewReleasedResults',
    'exam.viewAllResults',
    'exam.viewDraftMarks',
    'exam.runPromotionEngine',
    'exam.manageManebRecords',
    'exam.generateReportCard',
    'exam.configureGradingScales',
    'exam.configureExamWeights',
    'exam.viewClassAnalytics',
    'exam.viewSchoolAnalytics',
    'exam.viewExamAuditLog',
    'exam.manageManebTimetable',

    // Settings — institutional and academic policy
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.viewSystemConfig',
    'settings.manageAcademicPolicy',
    'settings.manageReportCardConfig',
    'settings.manageExamConfig',
    'settings.manageGradingConfig',
    'settings.manageSchedulingRules',
    'settings.manageManebConfig',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — full advisory control incl. verification (R18)
    'placement.view',
    'placement.viewAnalytics',
    'placement.manage',
    'placement.recordOutcome',
    'placement.verifyOutcome',

    // Monitoring — full dashboard access
     'monitoring.view',
     'monitoring.manage',
     'monitoring.submitFeedback',
  ]),

  // ── FINANCE ───────────────────────────────────────────
  // Accountants, finance officers. Full financial operations.
  // Has own HR self-service (leave, loans, payslips).
  finance: new Set<Permission>([
    // Students — view and fee status only
    'student.view',
    'student.viewFeeStatus',

    // Classes — view only (for class-based fee analysis)
    'class.view',

    // Announcements — own only
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',

    // Timetable — view only
    'timetable.view',

    // Reports — finance-specific
    // [PRODUCTION FIX] report.viewFinanceSummary was missing — GET
    // /analytics/finance/cash-flow (the Income vs Expense chart every
    // finance-role dashboard depends on) requires this permission and had
    // only ever been granted to high_rank. The finance role could load
    // every other report on this list but got a 403 on its own cash-flow
    // chart, which the frontend then rendered as "no data" rather than an
    // error — looked like empty books, was actually an access gap.
    'report.viewFinanceSummary',
    'report.viewFeeCollection',
    'report.viewOutstandingBalances',
    'report.viewExpenseBreakdown',
    'report.viewPayrollSummary',
    'report.viewScholarshipSummary',
    'report.viewAnyStudentPerformance',   // [R14] any student's fee statement
    'report.export',

    // Finance — full business operations
    'finance.viewSummary',
    'finance.manageFeeStructures',
    'finance.viewFeeStructures',
    'finance.generateInvoice',
    'finance.bulkGenerateInvoices',
    'finance.viewInvoices',
    'finance.editInvoice',
    'finance.recordPayment',
    'finance.viewPayments',
    'finance.generateReceipt',
    'finance.addInvoiceNote',
    'finance.createExpense',
    'finance.viewExpenses',
    'finance.viewBudget',
    'finance.manageBudget',
    'finance.viewScholarships',
    'finance.manageScholarships',
    'finance.viewInstallmentPlans',
    'finance.manageInstallmentPlans',
    'finance.viewLibraryFines',
    'finance.clearLibraryFine',
    'finance.runPayroll',
    'finance.lockPayroll',
    'finance.rollbackPayroll',
    'finance.viewPayrollRuns',
    'finance.manageSalaryStructure',
    'finance.linkLoanToPayroll',
    'finance.viewForecast',
    // [P1-10] create and process keys (plan Part 5 §1.3)
    'finance.viewFinancialAccounts',
    'finance.viewFinancialAccountDetails',
    'finance.manageFinancialAccounts',
    'finance.manageAccountMappings',
    'finance.manageChartOfAccounts',
    'finance.viewLedger',
    'finance.postManualJournal',
    'finance.prepareOpeningBalance',
    'finance.viewControlCentre',
    'finance.viewFixedAssets',
    'finance.manageFixedAssets',
    'finance.viewInventoryValuation',
    'finance.manageInventoryValuation',
    'finance.resolveExceptions',
    'finance.viewAuditTrail',
    'finance.reversePayment',
    'finance.voidInvoice',
    'finance.applyCredit',
    'finance.manageRefunds',
    'finance.payRefund',
    'finance.manageSponsors',
    'finance.recordExpensePayment',
    'finance.manageSupplierInvoices',
    'finance.disbursePayroll',
    'finance.confirmDisbursement',
    'finance.manageStatutory',
    'finance.disburseLoan',
    'finance.recordLoanRepayment',
    'finance.receiveLibraryFine',
    'finance.manageTransfers',
    'finance.importStatements',
    'finance.reconcile',
    'finance.viewReports',
    'finance.runHistoricalRepair',

    // Library — fines access only (§3.14.1.3)
    'library.viewCatalog',
    'library.viewDigitalResources',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',

    // Assets — full operational ownership: custody, condition, disposal,
    // and requisition approval (shared with high_rank — either can
    // approve/reject, not a sequential two-signature chain). See R20's
    // PURPOSE note — this role can be split off to a dedicated `stores`
    // role later without touching any of the assets.* keys themselves,
    // only which role's Set holds them.
    'assets.viewRegister',
    'assets.manageRegister',
    'assets.allocateItem',
    'assets.markCondition',
    'assets.dispose',
    'assets.viewInventoryReports',
    'assets.approveRequest',
    'assets.viewOwnAssigned',
    'assets.viewAdvances',
    'assets.manageAdvances',

    // R22 — finance runs the full Assets/Inventory/Procurement operation,
    // same full-operational-owner role it already has for assets.* above
    'location.view',
    'location.manage',
    'finance.manageBudgetWindows',
    'finance.manageBudgetCommitments',
    'procurement.createRequisition',
    'procurement.viewRequisitions',
    'procurement.reviewRequisition',
    'procurement.manageRFQ',
    'procurement.manageSuppliers',
    'procurement.managePurchaseOrders',
    'procurement.receiveGoods',
    'inventory.view',
    'inventory.manageItems',
    'inventory.receive',
    'inventory.issue',
    'inventory.transfer',
    'inventory.performStocktake',
    'inventory.resolveVariance',

    // HR — self-service, plus viewing any staff member's payslips
    // [PRODUCTION FIX, user-requested] finance already holds
    // finance.manageSalaryStructure and finance.viewPayrollRuns (sees
    // every payroll run's totals), but had no way to drill into one
    // specific person's My Pay view the way hr/high_rank's "Viewing
    // Employee" picker already lets them — a real gap against how finance
    // actually needs to work day to day (a staff member calls about their
    // payslip, finance should be able to just look).
    'hr.viewAnyPayslips',
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.viewOwnPayslips',
    'hr.viewHRCalendar',

    // Exams — no access
    // User management — no access

    // Settings — finance module only
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageFinanceConfig',
    'settings.managePayrollConfig',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
  ]),

  // ── LIBRARY ───────────────────────────────────────────
  // Librarians. Full physical and digital library operations.
  // Has own HR self-service.
  library: new Set<Permission>([
    // Students — view and library status only
    'student.view',
    'student.viewLibraryStatus',

    // Classes — view only
    'class.view',

    // Announcements — own only. [CONFIRMED 2026-08] library requires
    // approval like lower_rank — publishDirect intentionally excluded.
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',

    // Timetable — view only
    'timetable.view',

    // Reports — library-specific
    'report.viewLibraryUsage',
    'report.viewInventoryStatus',
    'report.export',

    // Finance — fines coordination only
    'finance.viewLibraryFines',
    // [P6-02] finance.clearLibraryFine removed: library staff cannot receive or clear a fine payment (D-07).
    // [P6-03] finance.waiveFine removed: library staff ask for a waiver but never approve one (D-07, X-06).

    // Library — full operations
    'library.viewCatalog',
    'library.manageCatalog',
    'library.registerCopies',
    'library.issueBook',
    'library.processReturn',
    'library.applyFine',
    // [P6-02] library.clearFine removed: the Library no longer clears a fine (D-07). Finance records the payment.
    // [P6-03] library.waiveFine removed with finance.waiveFine: High Rank decides waivers and cancellations.
    'library.requestFineWaiver',     // [P1-10]
    'library.markLost',
    'library.markDamaged',
    'library.viewDigitalResources',
    'library.uploadDigitalResource',
    'library.approveDigitalResource',
    'library.manageDigitalResources',
    'library.viewUsageReports',
    'library.viewInventoryReports',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',
    'library.viewBorrowingHistory',
    'library.recommendResource',
    'library.approveRecommendation',
    'assets.viewOwnAssigned',

    // HR — self-service only
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.viewOwnPayslips',
    'hr.viewHRCalendar',

    // Exams — no access
    // User management — no access

    // Settings — library module only
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageLibraryConfig',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
  ]),

  // ── LOWER_RANK ────────────────────────────────────────
  // Secretaries, registrars, administrative assistants.
  // Can initiate many actions but most require approval from
  // admin or high_rank before taking effect.
  lower_rank: new Set<Permission>([
  // Guardian portal (staff side)
    // Registrar work: view, propose and hand over invitations. NOT approve/restrict/merge.
    'guardian.view', 'guardian.propose', 'guardian.invite',

    // Students — create/edit/soft-delete with approval required
    'student.view',
    'student.create',
    'student.edit',
    'student.softDelete',
    'student.viewFeeStatus',
    'student.viewLibraryStatus',
    'student.viewAttendance',
    'student.printProfile',

    // Classes — create/edit/soft-delete with approval required
    'class.view',
    'class.create',
    'class.edit',
    'class.softDelete',
    'class.manageSubjectPresets', // set a class's preset subject list (with admin/high_rank)
    'class.viewAnalytics',
    'class.viewAttendance',

    // Applications — partial access with approval limits
    'application.view',
    'application.review',

    // Announcements — own submissions go to approval; also holds
    // approval authority per the intended workflow (approved by admin
    // or lower_rank staff) [SEC-001][N3]. [CONFIRMED 2026-08] lower_rank
    // must always require approval — publishDirect intentionally excluded.
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.approvePublish',
    'announcement.reject',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',

    // Timetable — edit with approval required
    'timetable.view',
    'timetable.editWithApproval',

    // Reports — registration and administrative focus
    'report.viewStudentRegistration',
    'report.viewAdmissionTrends',
    'report.viewAttendanceSummary',
    'report.export',

    // [P1-10] No finance access. The former 'finance.viewInvoices' grant opened no
    // route or screen, and would have opened the invoice list once routes check
    // permissions (plan Part 5 §1.3: roles not listed hold nothing).

    // Library — no access (§3.14.1.5)

    // Assets — self-service only: can see what's assigned to them
    // (maintenance tools etc.), no register/requisition access
    'assets.viewOwnAssigned',

    // HR — self-service only
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.viewOwnPayslips',
    'hr.viewHRCalendar',

    // Exams — view and released results only
    'exam.view',
    'exam.viewReleasedResults',

    // User management — no access
    // Settings — communication and registration preferences
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageCommunicationPrefs',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
    'placement.recordOutcome',
  ]),

  // ── ACADEMIC ──────────────────────────────────────────
  // Teachers. Manage their own classes, enter marks for their
  // own subjects, library self-service.
  academic: new Set<Permission>([
    // Students — view only (no editing)
    'student.view',
    'student.viewAttendance',
    'student.viewRiskStatus',
    'student.manageCases',
    'student.printProfile',

    // Classes — teaching-specific operations
    'class.view',
    'class.bookLab',
    'class.makeAnnouncement',
    'class.giveAssignment',
    'class.viewAssignments',
    'class.viewAnalytics',
    'class.viewAttendance',
    'class.markAttendance',

    // Applications — no access (§3.8.1.6)

    // Announcements — own plus class approval authority
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',
    'announcement.approvePublish',  // Can approve/deny student announcements to their class
    'announcement.reject',

    // Calendar
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',

    // Timetable — edit with approval required
    'timetable.view',
    'timetable.editWithApproval',

    // Reports — class and academic focus
    'report.viewClassPerformance',
    'report.viewAssignmentCompletion',
    'report.viewAttendanceSummary',
    'report.export',

    // Finance — no access (§3.13.1.6)

    // Library — full staff borrowing + resource upload / recommend
    'library.viewCatalog',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',
    'library.viewDigitalResources',
    'library.uploadDigitalResource',
    'library.recommendResource',

    // Assets — can requisition equipment for their department (mirrors
    // library.recommendResource: suggest, don't approve) and see what's
    // currently assigned to them
    'assets.requestItem',
    'assets.viewOwnAssigned',

    // R22 — HODs/teaching staff can submit departmental purchase
    // requisitions and see their own department's inventory; they do not
    // review, approve, or move stock (that stays with finance)
    'procurement.createRequisition',
    'procurement.viewRequisitions',
    'inventory.view',

    // HR — self-service only
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.viewOwnPayslips',
    'hr.viewHRCalendar',
    'hr.viewOwnPerformanceNotes',

    // Exams — own classes only; cannot see other teachers' draft marks
    'exam.view',
    'exam.create',
    'exam.edit',
    'exam.delete',              // Own (class, subject) only — enforced in examService.deleteExam
    'exam.enterOwnClassMarks',
    'exam.finalizeMarks',
    'exam.computeResults',
    'exam.viewReleasedResults',
    'exam.viewDraftMarks',      // Own draft marks only — enforced at service layer
    'exam.viewClassAnalytics',

    // User management — no access
    // Settings — classroom preferences only
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageClassroomPrefs',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
  ]),

  // ── HR ────────────────────────────────────────────────
  // HR officers. Full HR module management. Self-service for
  // personal records, leave, loans.
  hr: new Set<Permission>([
    // Students — view only
    'student.view',
    'student.viewWelfare',

    // Classes — view only
    'class.view',

    // Announcements — own only, pending approval
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar
    'calendar.view',
    'calendar.createEvent',
    'calendar.editEvent',
    'calendar.viewStaffLeave',

    // Timetable — view only
    'timetable.view',

    // Reports — HR focus
    'report.viewHRReports',
    'report.viewAttendanceSummary',
    'report.export',

    // Finance — salary coordination only
    'finance.viewPayrollRuns',
    'finance.manageSalaryStructure',
    'finance.linkLoanToPayroll',
    'finance.viewOwnStatement',   // HR staff are also employees

    // Library — staff self-service
    'library.viewCatalog',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',
    'library.viewDigitalResources',

    // Assets — self-service only
    'assets.viewOwnAssigned',

    // R22 — HR can raise its own department's requisitions (e.g. office
    // supplies, recruitment costs) but has no review/operational role
    'procurement.createRequisition',

    // HR — full management
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.viewAnyProfile',
    'hr.createStaff',
    'hr.editStaff',
    'hr.terminateStaff',
    'hr.viewStaffSensitive',
    'hr.assignRole',
    'hr.promoteStaff',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.viewAllLeaveRecords',
    'hr.approveLeave',
    'hr.adjustLeaveBalance',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.approveLoan',
    'hr.defineLoanRepaymentTerms',
    'hr.viewOwnPayslips',
    'hr.viewAnyPayslips',
    'hr.manageSalaryStructure',
    'hr.defineHolidays',
    'hr.viewHRCalendar',
    'hr.viewOwnPerformanceNotes',
    'hr.addPerformanceNote',
    'hr.viewHRReports',
    'hr.manageDiscipline',

    // Exams — no access (§3.16)
    // User management — no access

    // Settings — HR module only
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageHRConfig',

    // Search — school-wide lookup
    'search.globalSearch',

    // Placement — advisory view + analytics (R18)
    'placement.view',
    'placement.viewAnalytics',
  ]),

  // ── EXAM_OFFICER ──────────────────────────────────────
  // Dedicated exam management role. Controls full exam lifecycle
  // from scheduling through to the approval stage of results release.
  // Final release authorization is high_rank — not exam_officer.
  exam_officer: new Set<Permission>([
    // Students — view only (for mark entry context)
    'student.view',
    'student.viewAttendance',
    'student.viewRiskStatus',

    // Classes — view and analytics
    'class.view',
    'class.viewAnalytics',
    'class.viewAttendance',
    'class.assignSubject',

    // Announcements — own only, pending approval
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar — view only
    'calendar.view',

    // Timetable — manage exam timetable
    'timetable.view',
    'timetable.editWithApproval',
    'timetable.manageManebTimetable',

    // Reports — academic performance focus
    'report.viewClassPerformance',
    'report.viewSchoolPerformance',
    'report.viewTeacherEffectiveness',
    'report.viewAttendanceSummary',
    'report.export',

    // Finance — no access (§3.13)

    // Library — staff self-service
    'library.viewCatalog',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',
    'library.viewDigitalResources',

    // Assets — self-service only
    'assets.viewOwnAssigned',

    // HR — self-service only
    'hr.viewOwnProfile',
    'hr.editOwnLimitedFields',
    'hr.applyLeave',
    'hr.viewOwnLeaveHistory',
    'hr.applyLoan',
    'hr.viewOwnLoanStatus',
    'hr.viewOwnPayslips',
    'hr.viewHRCalendar',
    'hr.viewOwnPerformanceNotes',

    // Exams — full exam officer operations
    'exam.view',
    'exam.create',
    'exam.edit',
    'exam.delete',
    'exam.viewDraftMarks',
    'exam.approveResults',
    'exam.unlockMarks',
    'exam.correctMarksInReview',
    'exam.computeResults',
    'exam.viewReleasedResults',
    'exam.viewAllResults',
    'exam.runPromotionEngine',
    'exam.manageManebRecords',
    'exam.generateReportCard',
    'exam.configureGradingScales',
    'exam.configureExamWeights',
    'exam.viewClassAnalytics',
    'exam.viewSchoolAnalytics',
    'exam.viewExamAuditLog',
    'exam.manageManebTimetable',

    // User management — no access

    // Settings — exam configuration
    'settings.viewPersonal',
    'settings.updateNotifPrefs',
    'settings.manageExamConfig',
    'settings.manageGradingConfig',
    'settings.manageSchedulingRules',
    'settings.manageManebConfig',

    // Placement — manage + record outcomes; verification is high_rank only (R18)
    'placement.view',
    'placement.viewAnalytics',
  ]),

  // ── STUDENT ───────────────────────────────────────────
  // Enrolled students. Read-only access to their own data.
  // Results visibility is subject to the fee-balance gate enforced
  // at the service layer — this permission map does not capture that;
  // it only defines what the student is structurally allowed to request.
  // Parent / guardian: deliberately EMPTY. A parent's access comes from a verified
  // GuardianLink evaluated per request (never from this table), and the default-deny
  // fence in verifyAuth keeps the account away from every staff and student router.
  // Adding anything here would also widen what a parent token can do on any route
  // that checks permissions, so it needs a security review.
  parent: new Set<Permission>([]),

  student: new Set<Permission>([
    // Students — own record only
    'student.viewOwn',
    'student.printProfile',

    // Classes — view and assignment interaction
    'class.view',
    'class.viewAssignments',
    'class.submitAssignment',

    // Announcements — view all, create for own class (pending teacher approval)
    'announcement.view',
    'monitoring.submitFeedback',     // "Report a problem" — every role, incl. those without monitoring.view
    'announcement.createWithApproval',
    'announcement.editOwn',
    'announcement.deleteOwn',

    // Calendar — view only
    'calendar.view',

    // Timetable — view only
    'timetable.view',

    // Reports — own data only
    'report.viewOwnPerformance',
    'report.viewOwnAttendance',
    'report.viewOwnFeeStatement',
    'report.export',

    // Finance — own statement only
    'finance.viewOwnStatement',

    // Library — catalog, borrowing, digital resources
    'library.viewCatalog',
    'library.requestBorrow',
    'library.viewOwnBorrowings',
    'library.viewOwnFines',
    'library.viewDigitalResources',

    // HR — no access (§3.15.1.7)
    // Exams — own released results only (fee gate enforced at service layer)
    'exam.view',
    'exam.viewOwnResults',
    'exam.viewReleasedResults',

    // User management — no access
    // Settings — personal profile and notification preferences only
    'settings.viewPersonal',
    'settings.updateNotifPrefs',

    // Placement — own placement self-service + the advisory calculator (R18).
    // Deliberately NO 'placement.viewAnalytics': the cohort registry and
    // analytics carry other students' names, MSCE candidate numbers and points,
    // so a student only ever reads their own record (/placements/me and
    // /reporting/student/placement).
    'placement.viewOwn',
    'placement.recordOwnChoice',
    'placement.view',
  ]),
} as const

// ─────────────────────────────────────────────────────────
//  HELPER UTILITIES
//
//  Every helper takes an optional trailing `superUser` flag (the `superUser`
//  Firebase claim — see @shared/constants/superUser). When true the check
//  always passes: the super user (alpha_admin) holds EVERY permission,
//  including any permission that is declared in the `Permission` union but
//  not granted to any role. Callers pass `req.user.superUser` (server) or the
//  auth store's `superUser` (client); omitting it keeps the old behaviour.
// ─────────────────────────────────────────────────────────

/**
 * Check whether a given role has a specific permission.
 * O(1) — uses Set.prototype.has() internally.
 */
export function hasPermission(
  role: UserRole,
  permission: Permission,
  superUser = false
): boolean {
  if (superUser) return true
  return (ROLE_PERMISSIONS[role] as ReadonlySet<Permission>).has(permission)
}

/**
 * Check whether a given role has ALL of the provided permissions.
 * Short-circuits on the first missing permission.
 */
export function hasAllPermissions(
  role: UserRole,
  permissions: readonly Permission[],
  superUser = false
): boolean {
  if (superUser) return true
  const set = ROLE_PERMISSIONS[role] as ReadonlySet<Permission>
  return permissions.every((p) => set.has(p))
}

/**
 * Check whether a given role has AT LEAST ONE of the provided permissions.
 * Short-circuits on the first matching permission.
 */
export function hasAnyPermission(
  role: UserRole,
  permissions: readonly Permission[],
  superUser = false
): boolean {
  if (superUser) return true
  const set = ROLE_PERMISSIONS[role] as ReadonlySet<Permission>
  return permissions.some((p) => set.has(p))
}

/**
 * Every permission granted to at least one role — the union of all nine
 * role sets. Used to list what the super user holds. (The super user also
 * passes checks for permissions in no role's set; see hasPermission.)
 */
export const ALL_GRANTED_PERMISSIONS: readonly Permission[] = Array.from(
  new Set<Permission>(
    (Object.values(ROLE_PERMISSIONS) as ReadonlySet<Permission>[]).flatMap((set) =>
      Array.from(set)
    )
  )
)

/**
 * Return the full permission set for a role as a plain array.
 * Useful for debugging and audit log enrichment — not for runtime checks
 * (use hasPermission / hasAllPermissions / hasAnyPermission instead).
 * For the super user this is the union of every role's permissions.
 */
export function getPermissionsForRole(role: UserRole, superUser = false): Permission[] {
  if (superUser) return [...ALL_GRANTED_PERMISSIONS]
  return Array.from(ROLE_PERMISSIONS[role] as ReadonlySet<Permission>)
}

// ─────────────────────────────────────────────────────────
//  FINANCE ACCESS TABLE  [P1-10] (D-04, X-01; plan Part 5 §1)
//
//  One row per finance action, used by the server (requireFinancePermission)
//  and by the screens, so the two cannot disagree. Which side of a row applies
//  is decided by the `finance.v2.permissions` flag:
//
//    off → `before`: exactly the check the route had before P1-10 (the super
//          user passes, as it does everywhere else).
//    on  → `permissions`: any one of these. The super user is judged by the
//          account's own role (plan V-13), so it cannot do finance work that
//          an Admin cannot.
//
//  `ownRecordRoles` also pass with the flag on, FOR THEIR OWN RECORD ONLY: the
//  handler must check ownership for those roles.
// ─────────────────────────────────────────────────────────

export interface FinanceGateRule {
  permissions: readonly Permission[]
  ownRecordRoles?: readonly UserRole[]
  before: { roles: readonly UserRole[] } | { anyOf: readonly Permission[] }
}

const roles = (...list: UserRole[]) => ({ roles: list }) as const
const anyOf = (...list: Permission[]) => ({ anyOf: list }) as const

/** The same permission with the flag on and off: only the super-user bypass differs. */
const unchanged = (...list: Permission[]): FinanceGateRule => ({ permissions: list, before: { anyOf: list } })

export const FINANCE_GATES = {
  // Overview and receivables
  'summary.view':          { permissions: ['finance.viewSummary'], before: roles('admin', 'high_rank', 'finance') },
  'feeStructure.view':     { permissions: ['finance.viewFeeStructures'], ownRecordRoles: ['student'], before: roles('admin', 'high_rank', 'finance', 'student') },
  'feeStructure.manage':   { permissions: ['finance.manageFeeStructures'], before: roles('admin', 'finance') },
  'feeCommitment.view':    { permissions: ['finance.viewFeeStructures'], before: roles('admin', 'high_rank', 'finance') },
  'feeCommitment.manage':  { permissions: ['finance.manageFeeStructures'], before: roles('admin', 'finance') },
  'invoice.list':          { permissions: ['finance.viewInvoices'], before: roles('admin', 'high_rank', 'finance') },
  'invoice.view':          { permissions: ['finance.viewInvoices'], ownRecordRoles: ['student'], before: roles('admin', 'high_rank', 'finance', 'student') },
  'invoice.generate':      { permissions: ['finance.generateInvoice'], before: roles('admin', 'finance') },
  'invoice.edit':          { permissions: ['finance.editInvoice'], before: roles('admin', 'finance') },
  'invoice.bulkGenerate':  { permissions: ['finance.bulkGenerateInvoices'], before: roles('admin', 'finance') },
  'invoiceNote.view':      { permissions: ['finance.viewInvoices'], before: roles('admin', 'high_rank', 'finance') },
  'invoiceNote.add':       { permissions: ['finance.addInvoiceNote'], before: roles('admin', 'finance') },
  'balance.view':          { permissions: ['finance.viewInvoices'], ownRecordRoles: ['student'], before: roles('admin', 'high_rank', 'finance', 'student') },
  'credit.view':           { permissions: ['finance.viewPayments'], ownRecordRoles: ['student'], before: roles('admin', 'high_rank', 'finance', 'student') },
  'payment.record':        { permissions: ['finance.recordPayment'], before: roles('admin', 'finance') },
  'receipt.view':          { permissions: ['finance.viewPayments'], ownRecordRoles: ['student'], before: roles('admin', 'high_rank', 'finance', 'student') },
  'installment.manage':    { permissions: ['finance.manageInstallmentPlans'], before: roles('admin', 'finance') },
  'installment.view':      { permissions: ['finance.viewInstallmentPlans'], ownRecordRoles: ['student'], before: roles('admin', 'finance', 'student') },
  'scholarship.view':      { permissions: ['finance.viewScholarships'], before: roles('admin', 'high_rank', 'finance') },
  'scholarship.manage':    { permissions: ['finance.manageScholarships'], before: roles('admin', 'finance') },

  // Spending and budgets
  'expense.view':          { permissions: ['finance.viewExpenses'], before: roles('admin', 'high_rank', 'finance') },
  'expense.create':        { permissions: ['finance.createExpense'], before: roles('admin', 'finance') },
  'expenseReceipt.view':   { permissions: ['finance.viewExpenses'], before: roles('admin', 'finance') },
  'expense.approve':       { permissions: ['finance.approveExpense'], before: roles('admin', 'high_rank') },
  'expense.reject':        unchanged('finance.rejectExpense'),
  'expense.markPaid':      { permissions: ['finance.recordExpensePayment'], before: roles('admin', 'finance') },
  'budget.view':           { permissions: ['finance.viewBudget'], before: roles('admin', 'high_rank', 'finance') },
  'budget.manage':         { permissions: ['finance.manageBudget'], before: roles('admin', 'high_rank', 'finance') },
  'budgetWindow.view':     unchanged('finance.viewBudget', 'procurement.createRequisition'),
  'budgetWindow.manage':   unchanged('finance.manageBudgetWindows'),
  'advance.record':        unchanged('assets.manageAdvances'),
  'advance.reconcile':     unchanged('assets.manageAdvances'),
  'advance.writeOff':      { permissions: ['finance.approveAdvanceWriteOff'], before: anyOf('assets.manageAdvances') },

  // Ledger, control and reports
  'ledger.view':           { permissions: ['finance.viewLedger'], before: roles('admin', 'high_rank', 'finance') },
  'forecast.view':         { permissions: ['finance.viewForecast'], before: roles('admin', 'high_rank', 'finance') },
  'controlCentre.view':    { permissions: ['finance.viewControlCentre'], before: roles('admin', 'high_rank', 'finance') },
  'exception.resolve':     { permissions: ['finance.resolveExceptions'], before: roles('high_rank', 'finance') },
  'financeReport.view':    { permissions: ['finance.viewReports'], before: roles('admin', 'high_rank', 'finance') },
  'financeConfig.manage':  { permissions: ['settings.manageFinanceConfig'], before: roles('admin', 'finance') },

  // [P2] Chart of accounts, posting map and payment-accounts registry (plan Part 5 §1.3). These screens and routes are
  // new in P2: with `finance.v2.permissions` off they stay as narrow as the old finance roles (`before`).
  'chart.view':            { permissions: ['finance.viewLedger'], before: roles('admin', 'high_rank', 'finance') },
  'chart.manage':          { permissions: ['finance.manageChartOfAccounts'], before: roles('admin', 'finance') },
  'mapping.view':          { permissions: ['finance.viewLedger'], before: roles('admin', 'high_rank', 'finance') },
  'mapping.propose':       { permissions: ['finance.manageAccountMappings'], before: roles('admin', 'finance') },
  'mapping.decide':        { permissions: ['finance.approveAccountMappings'], before: roles('admin', 'high_rank') },
  // [P2-05] Financial periods. Generating months changes what dates can be posted to.
  'period.view':           { permissions: ['finance.viewLedger'], before: roles('admin', 'high_rank', 'finance') },
  'period.generate':       { permissions: ['finance.manageChartOfAccounts', 'finance.closePeriod'], before: roles('admin', 'high_rank', 'finance') },
  // [P9-01] Historical repair. Finance scans (dry run only) and High Rank approves later; both may read the reports. Admin has no part.
  'repair.view':           { permissions: ['finance.runHistoricalRepair', 'finance.approveHistoricalRepair'], before: roles('high_rank', 'finance') },
  'repair.scan':           { permissions: ['finance.runHistoricalRepair'], before: roles('finance') },
  // [P9-02..05] Finance prepares and applies a batch and works the manual-review list; High Rank approves it and may
  // reverse it. Nobody approves a batch they prepared or a scan they ran (SoD-12, checked by the service).
  'repair.prepare':        { permissions: ['finance.runHistoricalRepair'], before: roles('finance') },
  'repair.apply':          { permissions: ['finance.runHistoricalRepair'], before: roles('finance') },
  'repair.review':         { permissions: ['finance.runHistoricalRepair'], before: roles('finance') },
  'repair.approve':        { permissions: ['finance.approveHistoricalRepair'], before: roles('high_rank') },
  'repair.reverse':        { permissions: ['finance.approveHistoricalRepair'], before: roles('high_rank') },
  // [P9-06] Go-live readiness and UAT sign-off. Finance signs, then High Rank; the service refuses every other role.
  'goLive.view':           { permissions: ['finance.viewControlCentre'], before: roles('admin', 'high_rank', 'finance') },
  'goLive.sign':           { permissions: ['finance.viewControlCentre'], before: roles('high_rank', 'finance') },
  // [P9-07] Corrections: Finance asks, High Rank decides (never the person who asked).
  'correction.view':       { permissions: ['finance.viewControlCentre'], before: roles('admin', 'high_rank', 'finance') },
  'correction.reverse':    { permissions: ['finance.reversePayment'], before: roles('high_rank', 'finance') },
  'journal.request':       { permissions: ['finance.postManualJournal'], before: roles('finance') },
  'correction.approve':    { permissions: ['finance.approveManualJournal'], before: roles('high_rank') },
  // [P8-05] Fixed assets: Finance proposes and requests, High Rank approves; Admin may look.
  'fixedAsset.view':       { permissions: ['finance.viewFixedAssets'], before: roles('admin', 'high_rank', 'finance') },
  'fixedAsset.manage':     { permissions: ['finance.manageFixedAssets'], before: roles('finance') },
  'fixedAsset.approve':    { permissions: ['finance.approveFixedAssets'], before: roles('high_rank') },
  // [P8-06] Inventory valuation, the same split.
  'stockValue.view':       { permissions: ['finance.viewInventoryValuation'], before: roles('admin', 'high_rank', 'finance') },
  'stockValue.manage':     { permissions: ['finance.manageInventoryValuation'], before: roles('finance') },
  'stockValue.approve':    { permissions: ['finance.approveInventoryValuation'], before: roles('high_rank') },
  // [P8-04] The financial audit trail (Admin may look, High Rank may look; nobody edits it).
  'auditTrail.view':       { permissions: ['finance.viewAuditTrail'], before: roles('admin', 'high_rank') },
  // [P8-03] Closing a month, and reopening it. Only High Rank holds these (Part 4 §12.2; SM-19).
  'period.softClose':      { permissions: ['finance.closePeriod'], before: roles('high_rank') },
  'period.close':          { permissions: ['finance.closePeriod'], before: roles('high_rank') },
  'period.reopen':         { permissions: ['finance.reopenPeriod'], before: roles('high_rank') },
  // [P2-06] Opening balances: Finance prepares, High Rank approves, never the same person (SoD-01).
  'openingBalance.view':    { permissions: ['finance.viewFinancialAccounts'], before: roles('admin', 'high_rank', 'finance') },
  'openingBalance.prepare': { permissions: ['finance.prepareOpeningBalance'], before: roles('admin', 'finance') },
  'openingBalance.approve': { permissions: ['finance.approveOpeningBalance'], before: roles('admin', 'high_rank') },
  'financialAccount.view': { permissions: ['finance.viewFinancialAccounts'], before: roles('admin', 'high_rank', 'finance') },
  'financialAccount.viewDetails': { permissions: ['finance.viewFinancialAccountDetails'], before: roles('admin', 'high_rank', 'finance') },
  'financialAccount.manage':  { permissions: ['finance.manageFinancialAccounts'], before: roles('admin', 'finance') },
  'financialAccount.approve': { permissions: ['finance.approveFinancialAccounts'], before: roles('admin', 'high_rank') },
  // The pick-list a payment screen reads: anyone who may take a payment or pay an expense may list the accounts
  // that are open for it (numbers masked).
  'financialAccount.select': { permissions: ['finance.recordPayment', 'finance.recordExpensePayment', 'finance.viewFinancialAccounts'], before: roles('admin', 'high_rank', 'finance') },

  // Payroll and staff loans
  'payroll.view':          unchanged('finance.viewPayrollRuns'),
  'payroll.run':           unchanged('finance.runPayroll'),
  'payroll.approve':       unchanged('finance.approvePayroll'),
  'payroll.lock':          unchanged('finance.lockPayroll'),
  'payroll.rollback':      unchanged('finance.rollbackPayroll'),
  'salaryStructure.manage': unchanged('hr.manageSalaryStructure', 'finance.manageSalaryStructure'),
  'loan.list':             { permissions: ['hr.approveLoan', 'finance.disburseLoan', 'finance.recordLoanRepayment'], before: roles('admin', 'hr', 'finance', 'high_rank') },
  'loan.decide':           unchanged('hr.approveLoan'),
  'loan.disburse':         { permissions: ['finance.disburseLoan'], before: roles('admin', 'finance') },
  'loan.recordRepayment':  { permissions: ['finance.recordLoanRepayment'], before: roles('admin', 'finance', 'hr') },

  // Library fines
  'libraryFine.list':      { permissions: ['finance.viewLibraryFines'], before: roles('high_rank', 'finance', 'library') },
  'libraryFine.report':    { permissions: ['finance.viewLibraryFines'], before: anyOf('library.viewInventoryReports', 'library.clearFine', 'library.applyFine') },
  'libraryFine.assess':    { permissions: ['library.applyFine'], before: roles('admin', 'library') },
  // [P6-02] The Library no longer takes a fine's payment (D-07): Finance only, with the flag on or off.
  'libraryFine.receive':   { permissions: ['finance.receiveLibraryFine'], before: roles('finance') },
  'libraryFine.clearClosed': { permissions: ['library.applyFine'], before: anyOf('library.clearFine', 'library.applyFine') },
  'libraryFine.waiveClosed': { permissions: ['library.requestFineWaiver'], before: roles('library') },
  // [P6-03] Waivers and cancellations are decided by High Rank only (D-07, X-06), with the flag on or off. The Library
  // asks (library.requestFineWaiver) and sees its own requests.
  'fineWaiver.list':       { permissions: ['finance.viewLibraryFines'], before: anyOf('library.requestFineWaiver', 'finance.approveFineWaiver') },
  'fineWaiver.requestForOthers': { permissions: ['library.requestFineWaiver'], before: anyOf('library.requestFineWaiver') },
  'fineWaiver.decide':     { permissions: ['finance.approveFineWaiver'], before: anyOf('finance.approveFineWaiver') },
  'libraryFine.requestCancel': { permissions: ['library.applyFine'], before: roles('library') },
  // [P6-04] HR's exit check of a staff member's open fines, and the Finance fine reports. Both only read.
  'libraryFine.staffClearance': unchanged('finance.viewLibraryFines', 'hr.viewAnyProfile'),
  'libraryFine.fineReports':   { permissions: ['finance.viewReports'], before: roles('admin', 'high_rank', 'finance') },
  // [P6-02] The new payment workflow (finance.v2.fines): Finance receives and asks for a reversal, High Rank decides.
  'libraryFine.receivePayment': { permissions: ['finance.receiveLibraryFine'], before: roles('finance') },
  'libraryFine.reversePayment': { permissions: ['finance.reversePayment'], before: roles('finance') },
  'libraryFine.decideReversal': { permissions: ['finance.approveReversal'], before: roles('high_rank') },

  // [P3] Receivables: payments v2, credits, refunds, sponsors (Finance Hardening Plan, phase P3). New rows are added here, at the end.
  'credit.apply':          { permissions: ['finance.applyCredit'], before: roles('admin', 'finance') },
  // [P3-06] Reversing a payment, voiding an invoice, a credit note. Asking is Finance's; deciding is High Rank's, never the same person.
  // A void and a credit note are decided under finance.approveReversal: finance.voidInvoice is held by the people who ask.
  'paymentReversal.request': { permissions: ['finance.reversePayment'], before: roles('admin', 'high_rank', 'finance') },
  'paymentReversal.approve': { permissions: ['finance.approveReversal'], before: roles('admin', 'high_rank') },
  'invoiceAdjustment.request': { permissions: ['finance.voidInvoice'], before: roles('admin', 'high_rank', 'finance') },
  'invoiceAdjustment.approve': { permissions: ['finance.approveReversal'], before: roles('admin', 'high_rank') },
  // [P3-07] Refunds of student credit: Finance asks and pays, High Rank approves; nobody does two of the three on one refund (SoD-03).
  'refund.view':    { permissions: ['finance.manageRefunds', 'finance.approveRefund', 'finance.payRefund'], before: roles('admin', 'high_rank', 'finance') },
  'refund.request': { permissions: ['finance.manageRefunds'], before: roles('admin', 'finance') },
  'refund.approve': { permissions: ['finance.approveRefund'], before: roles('admin', 'high_rank') },
  'refund.pay':     { permissions: ['finance.payRefund'], before: roles('admin', 'finance') },
  // [P3-08] Scholarships need a second person to approve; sponsors are the third party that pays for some of them.
  'scholarship.submit':  { permissions: ['finance.manageScholarships'], before: roles('admin', 'finance') },
  'scholarship.approve': { permissions: ['finance.approveScholarship'], before: roles('admin', 'high_rank') },
  'sponsor.view':        { permissions: ['finance.viewScholarships', 'finance.manageSponsors'], before: roles('admin', 'high_rank', 'finance') },
  'sponsor.manage':      { permissions: ['finance.manageSponsors'], before: roles('admin', 'finance') },
  'sponsor.payment':     { permissions: ['finance.recordPayment', 'finance.manageSponsors'], before: roles('admin', 'finance') },
  // [P3-F3] Giving a sponsor's advance back: same three roles and permissions as a student refund (Finance asks and pays, High Rank approves).
  'sponsorRefund.view':    { permissions: ['finance.manageRefunds', 'finance.approveRefund', 'finance.payRefund'], before: roles('admin', 'high_rank', 'finance') },
  'sponsorRefund.request': { permissions: ['finance.manageRefunds'], before: roles('admin', 'finance') },
  'sponsorRefund.approve': { permissions: ['finance.approveRefund'], before: roles('admin', 'high_rank') },
  'sponsorRefund.pay':     { permissions: ['finance.payRefund'], before: roles('admin', 'finance') },

  // [P4] Spending, budgets, procurement. New rows are appended here, one block, so the three phases merge cleanly.
  'budget.submit':         { permissions: ['finance.manageBudget'], before: roles('admin', 'high_rank', 'finance') },
  'budget.approve':        { permissions: ['finance.approveBudget'], before: roles('admin', 'high_rank') },
  'expensePayment.view':   { permissions: ['finance.viewExpenses'], before: roles('admin', 'high_rank', 'finance') },
  'expensePayment.record': { permissions: ['finance.recordExpensePayment'], before: roles('admin', 'finance') },
  'expensePayment.approve': { permissions: ['finance.approveExpensePayment'], before: roles('admin', 'high_rank') },
  'supplierInvoice.view':  { permissions: ['finance.manageSupplierInvoices'], before: roles('admin', 'high_rank', 'finance') },
  // Itemised closing of an advance: Finance records what was spent or returned; High Rank writes off (the service checks which).
  'advance.reconcileItems': { permissions: ['assets.manageAdvances', 'finance.approveAdvanceWriteOff'], before: anyOf('assets.manageAdvances') },

  // [P5] Payroll payments, statutory remittances and staff loans. Same permissions as before; a void of a run that was
  // already submitted is limited further inside the service.
  'payroll.void':                unchanged('finance.runPayroll'),
  'payroll.disburse':            unchanged('finance.disbursePayroll'),
  'payroll.confirmDisbursement': unchanged('finance.confirmDisbursement'),
  'statutory.view':              unchanged('finance.viewPayrollRuns'),
  'statutory.pay':               unchanged('finance.manageStatutory'),
  'loan.writeOff':               unchanged('finance.writeOffLoan'),
  // Library fines taken from salary (P5-08, off): Finance records the consent, HR approves it.
  // HR's approval permission is the one HR already uses for staff money approvals (Admin does not hold it).
  'fineDeduction.view':          { permissions: ['finance.receiveLibraryFine', 'hr.approveLoan'], before: anyOf('finance.receiveLibraryFine', 'hr.approveLoan') },
  'fineDeduction.record':        unchanged('finance.receiveLibraryFine'),
  'fineDeduction.approve':       unchanged('hr.approveLoan'),
  'fineDeduction.revoke':        { permissions: ['finance.receiveLibraryFine', 'hr.approveLoan'], before: anyOf('finance.receiveLibraryFine', 'hr.approveLoan') },
  // A rollback is asked for by Finance and decided by High Rank. `payroll.rollback` (existing) stays the request.
  'payroll.rollbackDecide':      { permissions: ['finance.rollbackPayroll', 'finance.approveRollback'], before: anyOf('finance.rollbackPayroll') },

  // [P7] Cash control. New rows are appended here, one block. Finance moves and records money; High Rank approves.
  // Transfers between payment accounts: the person who starts one cannot approve it (SoD-10, checked in the service).
  'transfer.view':    { permissions: ['finance.manageTransfers', 'finance.approveTransfers'], before: roles('admin', 'high_rank', 'finance') },
  'transfer.manage':  { permissions: ['finance.manageTransfers'], before: roles('admin', 'finance') },
  'transfer.approve': { permissions: ['finance.approveTransfers'], before: roles('admin', 'high_rank') },
  // [P7-02] Statements and matching. High Rank can read them to sign a reconciliation off; only Finance imports and matches.
  'statement.view':   { permissions: ['finance.importStatements', 'finance.reconcile', 'finance.approveReconciliation'], before: roles('admin', 'high_rank', 'finance') },
  'statement.import': { permissions: ['finance.importStatements'], before: roles('admin', 'finance') },
  'statement.match':  { permissions: ['finance.reconcile'], before: roles('admin', 'finance') },
  // [P7-03] Sign-off. Finance sends a reconciliation for review; High Rank approves it, which locks the statement.
  'reconciliation.view':    { permissions: ['finance.reconcile', 'finance.approveReconciliation'], before: roles('admin', 'high_rank', 'finance') },
  'reconciliation.prepare': { permissions: ['finance.reconcile'], before: roles('admin', 'finance') },
  'reconciliation.approve': { permissions: ['finance.approveReconciliation'], before: roles('admin', 'high_rank') },
  // [P7-04] Cashbook (reading the ledger of one payment account) and cash counts. Finance counts; High Rank decides a variance.
  'cashbook.view':     { permissions: ['finance.viewLedger'], before: roles('admin', 'high_rank', 'finance') },
  'cashCount.view':    { permissions: ['finance.reconcile', 'finance.approveReconciliation'], before: roles('admin', 'high_rank', 'finance') },
  'cashCount.record':  { permissions: ['finance.reconcile'], before: roles('admin', 'finance') },
  'cashCount.approve': { permissions: ['finance.approveReconciliation'], before: roles('admin', 'high_rank') },
  // [P7-05] Payment verification: who sees what is recorded, verified and disputed, and who raises or clears a dispute.
  'paymentVerification.view':    { permissions: ['finance.reconcile', 'finance.approveReconciliation'], before: roles('admin', 'high_rank', 'finance') },
  'paymentVerification.dispute': { permissions: ['finance.reconcile'], before: roles('admin', 'finance') },
} as const satisfies Record<string, FinanceGateRule>

export type FinanceGate = keyof typeof FINANCE_GATES

/** May this signed-in person do this finance action? See the table above. */
export function canPassFinanceGate(
  gate: FinanceGate,
  who: { role: UserRole; superUser?: boolean | undefined },
  permissionsV2: boolean,
): boolean {
  const rule: FinanceGateRule = FINANCE_GATES[gate]
  if (permissionsV2) {
    return hasAnyPermission(who.role, rule.permissions) || (rule.ownRecordRoles?.includes(who.role) ?? false)
  }
  if (who.superUser === true) return true
  return 'roles' in rule.before
    ? rule.before.roles.includes(who.role)
    : hasAnyPermission(who.role, rule.before.anyOf)
}
