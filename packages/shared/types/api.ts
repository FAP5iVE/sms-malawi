/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: packages/shared/types/api.ts
 * [R-PHASE]: R5 (ApiStudent/ApiConvertApplicationResult); further edited in
 *   R6 — Academics II: Classes, Assignments & the Attendance Rebuild; and
 *   R7 — Academics III: Exam Pipeline Repair & Grading Engine Unification;
 *   and R8 — Academics IV: Report Cards, Transcripts, Promotion & Risk
 *   Assessment
 * [PURPOSE]: R6 adds `status` to ApiClass (the new archive/restore flow),
 *   `submissions` to ApiAssignment (GET /classes/:classId/assignments
 *   already includes this via Prisma but the client-facing type never
 *   declared it), and a new ApiAttendanceRecord type for the Postgres-
 *   backed attendance hooks. R7 adds ApiExamMark for the new GET
 *   /exams/:id/marks route (MarksEntrySheet.tsx's draft-restore fix). R8
 *   adds className/totalStudents/feeBlockedCount/marksEntered to ApiExam
 *   (examService.listExams()'s extension for ResultsReleaseWorkflow.tsx).
 *
 *   R14 — Analytics & Reports Domain — corrects ApiBudgetVsActualRow's key
 *   field from `department` to `category` (the Budget-to-Expense join key
 *   is Budget.category, now the ExpenseCategory enum — `department` is free
 *   text on Budget and does not exist on Expense at all, which is why the
 *   budget-vs-actual report never matched a live expense), and adds the
 *   response types for R14's newly-implemented endpoints:
 *   ApiScholarshipSummary (report.viewScholarshipSummary),
 *   ApiAttendanceSummaryRow / ApiOwnAttendanceSummary
 *   (report.viewAttendanceSummary / report.viewOwnAttendance),
 *   ApiLibraryDigitalStats, ApiHRReport and ApiAcademicReport (the last two
 *   back useReports.ts hooks that were built but had no frontend consumer
 *   and therefore no declared response type).
 * [DEPENDS ON]: none
 */

// Lightweight API response types shared between frontend hooks and backend routes
// These do NOT need to match Prisma types exactly — just the fields the frontend uses

/** Which module owns a risk factor — drives the deep link on the risk card. */
import type { ApiExitRecord } from './clearance'
import type { SupportNeedTypeValue } from '../constants/malawi/demographics'
import type { TimelineChapter } from '../schemas/studentTimeline'
import type { CaseDomain, CaseOutcomeType, CaseSource, CaseStatus } from '../constants/studentCases'
export type ApiRiskDomain = 'FEES' | 'ACADEMICS' | 'ATTENDANCE' | 'LIBRARY'

export interface ApiRiskFactor {
  id: string
  domain: ApiRiskDomain
  severity: 'HIGH' | 'MEDIUM' | 'LOW'
  detail: string
}

export interface ApiStudent {
  id: string
  registrationNo: string
  firstName: string
  lastName: string
  otherNames?: string
  dateOfBirth: string
  sex: 'MALE' | 'FEMALE'
  nationality: string
  district: string
  village?: string
  address?: string
  email?: string
  phone?: string
  guardianName: string
  guardianPhone: string
  guardianRelation: string
  // Demographics (present on the detail endpoint; null/undefined when not recorded)
  nrbNumber?: string | null
  traditionalAuthority?: string | null
  religion?: string | null
  homeLanguage?: string | null
  /** Where the student currently stays (free text). `address` is the postal address. */
  physicalAddress?: string | null
  admissionType?: 'NEW_INTAKE' | 'TRANSFER_IN' | 'RETURNEE'
  previousSchool?: string | null
  reasonForTransfer?: string | null
  exitReason?: 'TRANSFERRED_OUT' | 'DROPPED_OUT' | 'DISMISSED' | 'DECEASED' | 'WITHDRAWN' | 'OTHER' | null
  exitDate?: string | null
  /** Detail view, archived students, staff only (SIS-4). */
  exitRecord?: ApiExitRecord | null
  /** Detail view, for those who can record an exit: the login did not follow the last status change. */
  loginSyncFailed?: boolean
  yearOutcomes?: Array<{ academicYear: string; form: number; outcome: 'PROMOTED' | 'REPEATED' | 'GRADUATED' | 'AWAITING_MANEB' }>
  // Detail view only: the class as flat fields (the endpoints never return a nested `class`),
  // and the MANEB registration state for the exam this student's form sits.
  className?: string | null
  classForm?: number | null
  classStream?: string | null
  classStreamCount?: number | null
  maneb?: { examType: 'JCE' | 'MSCE'; academicYear: string; registered: boolean; candidateNo: string | null; resultsEntered: boolean } | null
  status: string
  classId?: string
  class?: { id: string; name: string; form: number }
  /** Detail view only: the open row of the placement ledger (null when the student is in no class). */
  placement?: ApiStudentPlacement | null
  feeBalance?: number
  riskLevel?: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH'
  /** 0-100 composite from the unified risk engine (riskService). */
  riskScore?: number
  riskFactors?: ApiRiskFactor[]
  /** Cross-module observations, e.g. "fee arrears together with absence…". */
  riskInsights?: string[]
  /** Detail view only: when the record last changed. */
  updatedAt?: string
}

/** One stretch of time in one class. It covers [startDate, endDate); endDate is null while it is open. */
export interface ApiStudentPlacement {
  id: string
  classId: string
  className: string
  classStream: string | null
  academicYear: string
  form: number
  startDate: string
  endDate: string | null
  startReason: 'ADMISSION' | 'PROMOTION' | 'REPEAT' | 'CLASS_CHANGE' | 'REACTIVATION' | 'CORRECTION'
  endReason: 'PROMOTED' | 'REPEATED' | 'CLASS_CHANGE' | 'EXITED' | 'GRADUATED' | 'CORRECTION' | null
}

/** PATCH /students/:id answers the student plus this when the edit moved them to another class. */
export interface ApiStudentUpdateResult extends ApiStudent {
  /** True when the invoices already raised may not match what the new class is charged. Nothing was changed. */
  feeStructureDiffers?: boolean
}

/** Response shape of POST /applications/:id/convert and POST /students/from-application/:id */
export interface ApiConvertApplicationResult {
  student: ApiStudent
  firebaseUid: string | null
  firebaseAccountCreated: boolean
  tempPasswordSet: boolean
  /** True when a student who had left was brought back instead of a new record being created (SIS-3.5). */
  reactivated: boolean
}

/** An existing student who may be the same person as an applicant or a new record (SIS-3.4). */
export interface ApiDuplicateMatch {
  studentId: string
  registrationNo: string
  firstName: string
  lastName: string
  /** YYYY-MM-DD */
  dateOfBirth: string
  status: 'ACTIVE' | 'AWAITING_MANEB_RESULTS' | 'GRADUATED' | 'ARCHIVED'
  matchedOn: Array<'NRB' | 'NAME_AND_BIRTH_DATE'>
  /** Both hold an NRB number and the numbers are different. */
  nrbDiffers: boolean
  exitDate: string | null
  exitReason: ApiStudent['exitReason']
  /** null when the viewer may not see fees. */
  hasOutstandingFees: boolean | null
  /** Decimal text; null when nothing is owed or the viewer may not see amounts. */
  outstandingBalance: string | null
}

export interface ApiDuplicateCheck {
  duplicates: ApiDuplicateMatch[]
}

/** The `code` of a 409 from conversion or student creation that concerns an existing record. */
export type ApiDuplicateCode =
  | 'DUPLICATE_NRB'
  | 'DUPLICATE_RESOLUTION_REQUIRED'
  | 'OUTSTANDING_FEES'

export interface ApiStudentListResponse {
  students: ApiStudent[]
  total: number
  page: number
  pages: number
}

/** GET /students/at-risk — see riskService.getHighRiskStudents(). */
export interface ApiHighRiskStudent {
  id: string
  firstName: string
  lastName: string
  className: string | null
  riskLevel: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH'
  riskScore?: number
  topFactor: string | null
  domains?: ApiRiskDomain[]
  /** SIS-5.4: cases not yet closed (never welfare cases). */
  openCases?: ApiOpenCaseLabel[]
}

/** "Case open · owner" beside a risk flag. */
export interface ApiOpenCaseLabel {
  id: string
  domain: CaseDomain
  ownerName: string
}

/** A student case as listed (SIS-5). Days are "YYYY-MM-DD"; instants are ISO strings. */
export interface ApiStudentCase {
  id: string
  studentId: string
  studentName: string
  registrationNo: string
  domain: CaseDomain
  source: CaseSource
  status: CaseStatus
  title: string
  ownerUid: string
  ownerName: string
  openedByName: string
  openedAt: string
  dueDate: string | null
  /** Past its due date and not closed; worked out when read. */
  overdue: boolean
  closedAt: string | null
  outcomeType: CaseOutcomeType | null
  outcome: string | null
  academicYear: string
  term: number
  /** Whether this viewer may add notes to it and change it. */
  canWrite: boolean
}

export interface ApiCaseNote {
  id: string
  authorName: string
  authorRole: string
  body: string
  createdAt: string
}

export interface ApiCaseRiskSnapshot {
  level: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH'
  score: number
  factors: ApiRiskFactor[]
}

export interface ApiStudentCaseDetail extends ApiStudentCase {
  /** The risk picture when the case was opened; null when this viewer may not see risk, or none was recorded. */
  riskSnapshot: ApiCaseRiskSnapshot | null
  closedByName: string | null
  notes: ApiCaseNote[]
}

export interface ApiStudentCaseListResponse {
  cases: ApiStudentCase[]
  total: number
  page: number
  pages: number
}

/** Who may be given a case. */
export interface ApiCaseOwner {
  uid: string
  name: string
  jobTitle: string
  /** False for someone who cannot be given a welfare case. */
  welfare: boolean
}

export interface ApiHighRiskStudentsResponse {
  students: ApiHighRiskStudent[]
}

export interface ApiAssignmentSubmission {
  studentId: string
  status: 'SUBMITTED' | 'LATE' | 'MISSING'
  /** Student's own hand-in: the instant. Teacher-recorded: noon of the day the teacher entered. */
  submittedAt: string
  /** The private storage key is never sent - open the file through the authorised endpoint. */
  hasFile: boolean
  fileName?: string | null
  note?: string | null
  /** True when a teacher recorded this hand-in (rather than the student sending it). */
  recordedByTeacher: boolean
  /** Session marks - only when the teacher chose marks AND entered one. Never feeds exams or C.A. */
  marks?: number | null
  /** Shown to the student only together with a mark. */
  feedback?: string | null
  markedAt?: string | null
  /** Version for stale-edit detection. */
  updatedAt: string
}

export interface ApiAssignmentAttachment {
  id: string
  /** Storage id of a PRIVATE (FILE) or public-image (IMAGE) object; access is authorised by the file proxy. */
  fileKey: string
  fileName: string
  mimeType: string
  sizeBytes: number
  kind: 'FILE' | 'IMAGE'
  /** Ready-to-use URL: direct view URL for IMAGE, same-origin /api/files proxy path for FILE. */
  url: string
}

/** Per-student state shown in the roster. */
export type ApiAssignmentStudentStatus = 'NOT_SUBMITTED' | 'SUBMITTED' | 'LATE'

/** What a student sees (shared/utils/assignment.ts studentAssignmentState). The tab badge counts PENDING. */
export type ApiAssignmentStudentState = 'PENDING' | 'OVERDUE' | 'SUBMITTED' | 'LATE'

export interface ApiAssignmentStats {
  totalStudents: number
  viewed: number
  submitted: number   // on time
  late: number
  notSubmitted: number
  marked: number
}

export interface ApiAssignment {
  id: string
  title: string
  /** Task content - sanitised rich-text HTML (legacy plain text is converted on read). */
  description?: string | null
  /** What the student must hand in - sanitised rich-text HTML. */
  requirements?: string | null
  subject: string
  classId: string
  dueDate: string
  createdByUid: string
  createdByName?: string | null
  createdAt: string
  /** Also the edit version: send it back as expectedUpdatedAt when saving. */
  updatedAt: string
  marksEnabled?: boolean
  maxMarks?: number | null
  attachmentCount?: number
  /** True when the signed-in viewer may edit/mark/delete this assignment. */
  canManage?: boolean
  /** Staff viewers: class-wide progress counts. */
  stats?: ApiAssignmentStats
  /** Student viewer: their own state. `mine` is null until they hand in. */
  mine?: ApiAssignmentSubmission | null
  myStatus?: ApiAssignmentStudentStatus
  myState?: ApiAssignmentStudentState
  /** Student viewer: when they first opened it (null = never opened = show "New"). */
  viewedAt?: string | null
  /** Student viewers only: their own row (kept for older callers). */
  submissions?: ApiAssignmentSubmission[]
}

/** GET /classes/:classId/assignments/:id */
export interface ApiAssignmentDetail extends ApiAssignment {
  attachments: ApiAssignmentAttachment[]
}

/** One class-list row of GET /classes/:classId/assignments/:id/roster */
export interface ApiAssignmentRosterRow {
  studentId: string
  firstName: string
  lastName: string
  registrationNo: string
  viewedAt: string | null
  lastViewedAt: string | null
  viewCount: number
  status: ApiAssignmentStudentStatus
  submittedAt: string | null
  hasFile: boolean
  fileName: string | null
  note: string | null
  recordedByTeacher: boolean
  marks: number | null
  feedback: string | null
  markedAt: string | null
  /** null = no record yet. Send back as expectedUpdatedAt when saving. */
  updatedAt: string | null
}

export interface ApiAssignmentRoster {
  assignment: Pick<ApiAssignment, 'id' | 'title' | 'subject' | 'dueDate' | 'marksEnabled' | 'maxMarks' | 'canManage'> & { postedAt: string }
  stats: ApiAssignmentStats
  rows: ApiAssignmentRosterRow[]
}

export interface ApiClass {
  id: string
  name: string
  form: number
  stream?: string
  room?: string
  teacherId?: string
  // [MAINT 2026-09-16 — Class Subject Presets / class teacher display]
  // Application-level join onto StaffProfile by teacherId (a plain Firebase
  // UID string — no DB-level FK is possible, matching the established
  // pattern in hrService.ts) — populated by classService's
  // attachTeacherNames() helper on every read path (listClasses/getClass),
  // never a second client-side fetch. Null when teacherId is unset, or set
  // but the staff record can't be resolved.
  teacherName?: string | null
  status: 'ACTIVE' | 'ARCHIVED'
  academicYear: string
  // Null = subject presets never set for this class yet (see
  // ClassSubjectsMeta.locked for the derived 5-day lock state).
  subjectsSetAt?: string | null
  students?: ApiStudent[]
  _count?: { students: number }
  // Only populated by GET /classes/:id (classService.getClass()'s include) — list endpoints omit this
  assignments?: ApiAssignment[]
}

/** Response shape of GET /classes/:id/subject-assignments and
 *  GET /classes/subject-assignments/mine (ClassSubjectAssignment rows). */
export interface ApiSubjectAssignment {
  id: string
  classId: string
  subject: string
  teacherUid: string
  academicYear: string
}

/**
 * Response shape of GET /classes/:id/subjects (classService.
 * getClassSubjectsMeta) and the return value of PUT /classes/:id/subjects
 * (classService.setClassSubjectPresets) — the class's preset subject list
 * plus the derived 5-day edit-window lock state. `subjects: []` with
 * `subjectsSetAt: null` means presets were never configured for this class
 * (the transition-bridge state classService.assertSubjectOfferedByClass()
 * also reads — every subject is accepted until a first preset is set).
 */
export interface ApiClassSubjectsMeta {
  classId: string
  academicYear: string
  subjects: string[]
  subjectsSetAt: string | null
  /** subjectsSetAt + 5 days — null until subjectsSetAt is set. */
  lockedAt: string | null
  /** true once now() has passed lockedAt — the list can no longer change
   *  for the rest of this Class row's academicYear. */
  locked: boolean
}

/** Response shape of GET /attendance/class/:classId and GET /attendance/student/:studentId */
export interface ApiAttendanceRecord {
  id: string
  studentId: string
  classId: string
  date: string
  status: 'PRESENT' | 'ABSENT' | 'LATE'
  markedBy: string
  createdAt: string
}

export interface ApiTimetableSlot {
  id: string
  classId: string
  day: string
  periodStart: string
  periodEnd: string
  subject: string
  teacherUid: string
  room?: string
  type: string
  approvedAt?: string | null
  approvedByUid?: string | null
  /** Only populated by GET /classes/my-timetable/today. */
  class?: { name: string }
}

export interface ApiApplication {
  id: string
  firstName: string
  lastName: string
  otherNames?: string | null
  dateOfBirth: string
  sex: 'MALE' | 'FEMALE'
  nationality: string
  district: string
  village?: string | null
  traditionalAuthority?: string | null
  religion?: string | null
  homeLanguage?: string | null
  nrbNumber?: string | null
  address?: string | null
  phone?: string | null
  email?: string | null
  guardianName: string
  guardianPhone: string
  guardianRelation: string
  guardianEmail?: string | null
  guardianAddress?: string | null
  applyingForForm: number
  academicYear?: string | null
  // Home & Admission
  physicalAddress?: string | null
  admissionType?: 'NEW_INTAKE' | 'TRANSFER_IN' | 'RETURNEE' | null
  previousSchool?: string | null
  reasonForTransfer?: string | null
  /** Welfare, health and special needs. SENSITIVE: the API omits these unless the
   *  viewer holds student.viewWelfare, so they are absent (undefined) for other roles. */
  orphanStatus?: ApiStudentWelfare['orphanStatus']
  isVulnerable?: boolean
  vulnerabilityNote?: string | null
  medicalAlert?: string | null
  supportNeeds?: Array<{ type: ApiSupportNeed['type']; accommodation?: string; assistiveDevice?: string }> | null
  status: string
  createdAt: string
  notes?: string
}

/**
 * Response shape of GET /applications (R15 — the list gained real
 * pagination; it previously returned every matching row unbounded).
 */
export interface ApiApplicationListResponse {
  applications: ApiApplication[]
  total: number
  page: number
  pages: number
}

// ─── FINANCE API TYPES ────────────────────────────────────

// [PRODUCTION FIX] One row per fee type on an invoice -- see
// InvoiceLineItem in schema.prisma.
export interface ApiInvoiceLineItem {
  id: string
  invoiceId: string
  feeStructureId: string | null
  feeName: string
  amount: number
  paidAmount: number
  balance: number
}

export interface ApiInvoice {
  id: string
  invoiceNumber: string
  studentId: string
  academicYear: string
  term: number
  subtotal: number
  discount: number
  latePenalty: number
  totalAmount: number
  paidAmount: number
  balance: number
  status: string
  dueDate: string
  /** [P3-01] Where the invoice stands in the ledger. NOT_POSTED = raised before the accrual posting existed. */
  recognitionStatus?: 'NOT_POSTED' | 'POSTED' | 'DEFERRED'
  /** [P3-01] The day the fees become revenue (YYYY-MM-DD at midnight UTC), when recognition is by term start. */
  recognitionDate?: string | null
  /** [P3-04] Credit from the student's account used on this invoice. */
  creditApplied?: number
  /** [P3-06] */
  voidedAt?: string | null
  voidReason?: string | null
  /** [P3-06] Staff only: void or credit-note requests waiting for approval. */
  pendingAdjustments?: Array<{ id: string; kind: 'VOID' | 'CREDIT_NOTE'; amount?: number | null; requestedByUid: string; requestedAt: string; reason: string }>
  payments?: ApiPayment[]
  /** Joined from Invoice.student — R9: replaces the raw studentId truncation the UI previously showed. */
  student?: { firstName: string; lastName: string }
  // [PRODUCTION FIX] The fee-type breakdown this invoice covers — see
  // ApiInvoiceLineItem above. Always present now; an invoice with no line
  // items is not a valid state under the new generation flow.
  lineItems: ApiInvoiceLineItem[]
}

// [PRODUCTION FIX] A student's unapplied credit from a prior overpayment
// -- see StudentCredit in schema.prisma. Auto-applied to their next
// invoice at generation time; shown read-only here for transparency.
export interface ApiStudentCredit {
  id: string
  studentId: string
  amount: number
  originalAmount: number
  reason: string | null
  createdAt: string
  lastAppliedAt: string | null
  /** [P3-04] OPEN while there is money left; the other states only appear with finance.v2.receivables. */
  status?: 'OPEN' | 'EXHAUSTED' | 'REFUNDED' | 'REVERSED'
  refundedAmount?: number
}

// [P3-10] What a student sees of their own refunds.
export interface ApiStudentRefund {
  id: string
  refundNumber: string
  amount: number
  method: string
  status: ApiRefundStatus
  requestedAt: string
  approvedAt: string | null
  paidAt: string | null
}

// [P3-07] A refund of student credit: requested, approved by someone else, then paid by someone who did not approve.
export type ApiRefundStatus = 'REQUESTED' | 'APPROVED' | 'PAID' | 'REJECTED' | 'CANCELLED'
export interface ApiRefund {
  id: string
  refundNumber: string
  studentId: string
  studentName: string
  source: 'CREDIT' | 'PAYMENT_REVERSAL'
  studentCreditId: string | null
  amount: number
  method: string
  financialAccountId: string
  financialAccountName: string
  reference: string | null
  reason: string
  status: ApiRefundStatus
  requestedByUid: string
  requestedAt: string
  approvedByUid: string | null
  approvedAt: string | null
  paidByUid: string | null
  paidAt: string | null
  decisionNotes: string | null
}

// [PRODUCTION FIX] Was declared ad hoc inside useFinances.ts with none
// of the 2026-09-05 fee-catalog fields -- moved here alongside every
// other finance Api* type and extended to match FeeStructure's real
// shape (code/category/mandatory/schedule/description), so every new
// consumer (Settings & Fee Catalog, Finance Fee Structure, Invoice
// Entry, Bulk Invoice Generator) shares one definition instead of each
// re-declaring its own partial copy.
export interface ApiFeeStructure {
  id: string
  name: string
  code: string
  category: string
  amount: number
  mandatory: boolean
  schedule: string
  description: string | null
  classId: string | null
  academicYear: string
  term: number | null
  isActive: boolean
  /** [P3-02] The posting-map key the fee's income goes to; null = the key of its category. */
  revenueMappingKey?: string | null
}

// [NEW] A student's opt-in to an OPTIONAL fee type for a given academic
// year -- see StudentFeeCommitment in schema.prisma. `feeStructure` is
// joined server-side wherever a list of a student's commitments is
// returned (the Finance Fee Structure workstation always needs the
// fee's own name/category/amount alongside the commitment row).
export interface ApiStudentFeeCommitment {
  id: string
  studentId: string
  feeStructureId: string
  academicYear: string
  status: 'COMMITTED' | 'WAIVED'
  notes: string | null
  createdByUid: string
  createdAt: string
  updatedAt: string
  feeStructure?: Pick<ApiFeeStructure, 'id' | 'name' | 'category' | 'amount' | 'mandatory' | 'schedule'>
}

// [NEW] Per-student outcome row and overall summary for POST
// /finances/invoices/bulk-generate -- see bulkInvoiceService.ts. Mirrors
// that service's internal StudentInvoiceResult/BulkInvoiceResult types,
// plus the dry-run-only fields (scholarshipAbsorbed/advanceCreditConsumed/
// priorArrears) the Bulk Invoice Generator's roster preview displays
// before anything is actually committed.
export interface ApiBulkInvoiceStudentResult {
  studentId: string
  registrationNo: string
  fullName: string
  classId: string
  className: string
  outcome: 'CREATED' | 'EXISTING' | 'SKIPPED' | 'ERROR'
  invoiceId?: string
  totalAmount?: number
  discount?: number
  scholarshipAbsorbed?: number
  advanceCreditConsumed?: number
  priorArrears?: number
  lineItemCount?: number
  /** [P3-01] Fees before any discount. */
  billed?: number
  /** [P3-08] The part of the discount a sponsor pays. */
  sponsorFunded?: number
  /** [P3-01] DEFERRED: recognised as revenue when the term starts. POSTED: recognised now. Absent while receivables v2 is off. */
  recognition?: 'POSTED' | 'DEFERRED'
  error?: string
}

export interface ApiBulkInvoiceResult {
  academicYear: string
  term: number
  created: number
  existing: number
  skipped: number
  errors: number
  totalRevenue: number
  students: ApiBulkInvoiceStudentResult[]
}

// [2026-11-24] Invoice Entry & Allocation -- the "who to bill" list under the
// student search bar. One row per ACTIVE student, summarising what they owe
// across EVERY term and year (not just the one on screen), so arrears carried
// from earlier terms are not hidden. "Overdue" means an invoice with a balance
// whose due date has passed -- the same definition the receivables aging
// report uses (financeAging.ts) -- not the OVERDUE status flag, which is only
// set once the late-penalty job has run.
export interface ApiStudentBillingStanding {
  studentId: string
  registrationNo: string
  firstName: string
  lastName: string
  className: string | null
  classForm: number | null
  classStream: string | null
  /** Sum of balances on all invoices with money still owing (all terms and years). */
  totalOwed: number
  /** The part of totalOwed on invoices already past their due date. */
  overdueAmount: number
  /** How many invoices still carry a balance. */
  owingInvoices: number
  /** Days past the due date of the OLDEST unpaid overdue invoice; 0 when nothing is overdue. */
  daysOverdue: number
  /** Earliest / latest due date among invoices still owing (ISO), or null when nothing is owed. */
  oldestDueDate: string | null
  latestDueDate: string | null
  /** Whether an invoice already exists for the term the screen is showing. */
  billedThisTerm: boolean
}

export interface ApiStudentBillingStandingResponse {
  asOf: string
  academicYear: string
  term: number
  students: ApiStudentBillingStanding[]
}

export interface ApiInvoiceNote {
  id: string
  invoiceId: string
  body: string
  authorUid: string
  createdAt: string
  /** Joined from StaffProfile by authorUid — R9: replaces the raw authorUid truncation the UI previously showed. */
  author?: { firstName: string; lastName: string }
}

export interface ApiPayment {
  id: string
  invoiceId: string
  amount: number
  method: string
  reference?: string
  receiptKey?: string
  receiptUrl?: string // signed URL from R2 — generated on request
  paidAt: string
  notes?: string | null
  /** Staff-only: who recorded the payment (GET /finances/balance/:id as staff). */
  recordedByName?: string | null
  /** Which fee line(s) this payment was applied to. */
  allocations?: { id: string; amount: number; appliedAmount?: number | null; excessAmount?: number | null; lineItem?: { feeName: string } }[]
  /** [P3-03] Payment v2 fields; absent on payments recorded before. */
  paymentNumber?: string | null
  financialAccountId?: string | null
  creditAmount?: number
  payerName?: string | null
  status?: 'RECORDED' | 'REVERSED'
  verificationStatus?: 'UNVERIFIED' | 'MATCHED' | 'DISPUTED'
  /** [P7-05] Staff only: why the payment is disputed, and when. */
  disputeReason?: string | null
  disputedAt?: string | null
  /** [P3-06] Staff only: a reversal request waiting for approval. */
  pendingReversal?: { id: string; requestedByUid: string; requestedAt: string; reason: string } | null
  reversedAt?: string | null
  reversalReason?: string | null
}

export interface ApiExpense {
  id: string
  category: string
  description: string
  amount: number
  academicYear: string
  term: number
  status: string
  incurredAt: string
  /** R2 object key, set once a receipt has been uploaded — R9. */
  receiptKey?: string | null
  /** [PRODUCTION FIX 2026-07-27] null on an APPROVED expense = an unpaid
   *  vendor/company debt (posted to ledger 2000 Accounts Payable). Set at
   *  approval (paid immediately) or later via PATCH .../mark-paid. */
  paidAt?: string | null
  paidByUid?: string | null
  // [P4-02/03] Budget line, supplier, emergency purchase and payment progress. Money fields may arrive as text.
  budgetId?: string | null
  supplierId?: string | null
  payeeName?: string | null
  emergency?: boolean
  paymentStatus?: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'
  paidTotal?: number | string
  heldTotal?: number | string
}

/** [P4-03] A payment voucher (GET /finances/expense-payments, GET /finances/expenses/:id/payments). */
export interface ApiExpensePayment {
  id: string
  voucherNumber: string
  payeeName: string
  amount: number | string
  method: string
  financialAccountId: string
  reference: string | null
  paidAt: string
  status: 'PENDING_APPROVAL' | 'RECORDED' | 'REJECTED' | 'REVERSED'
  preparedByUid: string
  approvedByUid: string | null
  decisionReason: string | null
  allocations: Array<{ expenseId: string; amount: number | string }>
}

/** GET /finances/debts */
export interface ApiDebtsSummary {
  vendorDebts: ApiExpense[]
  totalVendorDebt: number
  staffLoans: ApiStaffLoan[]
  totalStaffLoanBalance: number
}

/** [P1-07] One financial problem that needs attention (GET /finances/exceptions). */
export interface ApiPostingException {
  id: string
  kind: string
  severity: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL'
  sourceType: string
  sourceId: string
  detail: Record<string, unknown>
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'ACCEPTED'
  /** True while the scheduled job will try to put it right by itself. */
  autoRetry: boolean
  detectedAt: string
  acknowledgedByUid?: string | null
  acknowledgedAt?: string | null
  resolvedByUid?: string | null
  resolvedAt?: string | null
  resolutionNote?: string | null
}

export interface ApiPostingExceptionList {
  items: ApiPostingException[]
  total: number
  /** Everything unresolved, whatever status was asked for. */
  attention: {
    total: number
    byKind: Partial<Record<string, number>>
    bySeverity: Partial<Record<ApiPostingException['severity'], number>>
  }
}

export interface ApiPayrollRun {
  id: string
  month: number
  year: number
  status: string
  totalGross: number
  totalNet: number
  runByUid?: string
  /** R10 — approval workflow audit trail. */
  submittedByUid?: string
  approvedByUid?: string
  approvedAt?: string
  completedAt?: string
  /** [P5-02] Which version of the month this run is (a voided run is followed by a new version). */
  version?: number
  /** [P5-03] An open rollback request, and how the last one ended. */
  rollbackRequestedByUid?: string | null
  rollbackRequestedAt?: string | null
  rollbackRequestReason?: string | null
  rollbackDecision?: 'APPROVED' | 'REJECTED' | null
  rollbackDecidedAt?: string | null
  /** [P5-01] Employer pension, a stored component total (text). */
  totalPensionEmployer?: number | string
  /** [P5-07] Loans repaid through this run (a stored component total, text). */
  totalLoanDeduction?: number | string
  payslips?: ApiPayslip[]
  /** Present on GET /payroll (payrollService.getPayrollHistory), absent on workflow-action responses. */
  _count?: { payslips: number }
  /** Sum of every payslip's paye/pension on this run — computed in
   *  getPayrollHistory()/getPayrollRunDetail(), not stored columns (avoids a
   *  denormalized total that could drift from the real payslip rows). Present
   *  on GET /payroll and GET /payroll/:id; absent on workflow-action responses. */
  totalPaye?: number
  totalPension?: number
  /** Staff display names resolved server-side from the raw *ByUid audit
   *  fields above (StaffProfile has no Prisma relation to these — same
   *  Firebase-UID-as-plain-string pattern as staffName on ApiPayslip).
   *  Present on GET /payroll and GET /payroll/:id only. */
  runByName?: string
  submittedByName?: string
  approvedByName?: string
}

/**
 * GET /payroll/run-window — whether payroll for a given month/year can be
 * triggered right now, and the school's configured run window either side of
 * Settings > Finance > Payroll Processing Day. Backs the "Run Payroll" button
 * enable/disable state and the "opens on/opened on" copy in Payroll Runs &
 * Approvals — the run window is a real, enforced business rule
 * (payrollService.processMonthlyPayroll rejects a run attempted outside it),
 * not just UI decoration.
 */
export interface ApiPayrollRunWindow {
  month: number
  year: number
  /** ISO date-time the window opens for this month/year. */
  opensAt: string
  /** ISO date-time the window closes for this month/year. */
  closesAt: string
  /** Whether `now` falls within [opensAt, closesAt]. */
  isOpen: boolean
  /** Whether a PayrollRun already exists for this month/year (the
   *  @@unique([month,year]) constraint means at most one ever will). */
  alreadyRun: boolean
  existingRun?: { id: string; status: string }
  /** Count of staff with a SalaryStructure row — "N Staff Members Enrolled". */
  enrolledStaffCount: number
  /** The two settings this window is computed from, echoed back for display. */
  windowStartDay: number
  windowLengthDays: number
}

/**
 * GET /analytics/finance/payroll-breakdown — one point per completed-or-later
 * payroll run in the trailing window, with the full gross/paye/pension/net
 * split (not just totalNet like the older single-series payroll-trend point)
 * for Payroll's Financial Insights & Trends tab.
 */
export interface ApiPayrollBreakdownPoint {
  month: number
  year: number
  label: string
  totalGross: number
  totalPaye: number
  totalPension: number
  totalNet: number
  staffCount: number
}

export interface ApiPayslip {
  id: string
  staffUid: string
  staffName: string
  grossSalary: number
  paye: number
  pension: number
  loanDeduction: number
  /** Pay withheld for half-paid or unpaid leave that month. grossSalary is already net of it. */
  leaveDeduction?: number
  /** [P5] Employer pension, fine taken from salary, and the stored PDF key (null until the PDF is made). Decimal columns arrive as text. */
  employerPension?: number | string
  fineDeduction?: number | string
  payslipKey?: string | null
  netSalary: number
  payslipUrl?: string // signed URL from R2
  /** Present on GET /payroll/my-payslips (payrollService.getStaffPayslips's
   *  include); absent on a specific run's embedded payslips array, which is
   *  already scoped to one run. */
  payrollRun?: { month: number; year: number }
}

/**
 * One itemized allowance line as returned by the payroll self-service
 * endpoints (GET /payroll/my-salary) — distinct from useHR.ts's own
 * ApiAllowance (the HR salary-*management* CRUD contract against
 * GET/POST/DELETE /hr/:id/allowances), which independently serializes the
 * same StaffAllowance rows as raw Prisma Decimal strings. This one is
 * server-normalized to plain numbers since it's a fresh, view-only contract.
 */
export interface ApiPayrollAllowance {
  id:        string
  type:      string
  amount:    number
  recurring: boolean
  paidMonth: number | null
  paidYear:  number | null
  notes:     string | null
}

/**
 * GET /payroll/my-salary — self-service current salary structure (the
 * caller's own, or another staff member's when the caller holds
 * hr.viewAnyPayslips — the "Viewing Employee" picker in My Pay).
 * [PRODUCTION FIX] The route this type documents did not exist at all —
 * useMySalaryStructure() called it and 404'd. Rebuilt against the real
 * computation payrollService.processMonthlyPayroll() already performs
 * (base salary + itemized StaffAllowance, not the stale flat
 * SalaryStructure.allowances/loanBalance columns confirmed to have zero
 * readers — see payrollService.ts's own header comment).
 */
export interface ApiSalaryStructure {
  id:                   string
  staffUid:             string
  staffName:            string
  department:           string | null
  jobTitle:             string | null
  baseSalary:           number
  monthlyLoanDeduction: number
  /** baseSalary + every currently-recurring allowance — the real figure
   *  next month's payslip would show, mirroring payrollService's own gross
   *  computation exactly. */
  monthlyGross:         number
  updatedAt:            string
  allowances:           ApiPayrollAllowance[]
}

/** [P6-01] SM-12. */
export type ApiLibraryFineStatus = 'PENDING' | 'PARTIALLY_PAID' | 'PAID' | 'WAIVED' | 'CANCELLED'

export interface ApiLibraryFine {
  id: string
  /** [P6-01] "LFN-2027-0001". Null only on a fine written by an older version of the app. */
  fineNumber: string | null
  /** [P6-01] Sum of the payments that are not reversed. */
  amountPaid: number
  studentId: string | null
  staffId?: string | null
  bookTitle: string
  amount: number
  reason: string
  /** Why it was raised: overdue days, a damaged or lost copy, or a manual fine. */
  kind: 'LATE' | 'DAMAGED' | 'LOST' | 'OTHER'
  status: ApiLibraryFineStatus
  createdAt: string
  paidAt?: string
  waivedAt?: string
  /** Joined from Student by studentId — R10: LibraryFine has no Prisma relation to Student. */
  student?: { firstName: string; lastName: string }
  /** [P6-02] Who owes it: a student or a staff member. */
  payerType?: 'STUDENT' | 'STAFF'
  borrowerName?: string | null
  /** [P6-02] True on a staff fine owed by the signed-in user: they cannot take the payment (SoD-07). */
  isOwnFine?: boolean
}

/** R12 — matches libraryWorkflowService.ts's ResourceRecommendation shape.
 *  R21 — adds requesterName/requesterRole/requesterClass (display-only
 *  fields captured on the redesigned "Recommend a Resource" form). */
export interface ApiResourceRecommendation {
  id: string
  requestedByUid: string
  title: string
  author?: string
  isbn?: string
  type: 'BOOK' | 'EBOOK' | 'JOURNAL' | 'OTHER'
  subject?: string
  reason: string
  requesterName?: string
  requesterRole?: string
  requesterClass?: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  reviewedByUid?: string
  reviewNotes?: string
  reviewedAt?: string
  createdAt: string
}

/** R12 — matches libraryWorkflowService.ts's FineWaiverRequest shape. */
export interface ApiFineWaiverRequest {
  id: string
  fineId: string
  requestedByUid: string
  reason: string
  amount: number
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'
  reviewedByUid?: string
  reviewNotes?: string
  reviewedAt?: string
  createdAt: string
  /** [P6-03] 'CANCEL' asks for a fine raised in error to be cancelled; 'WAIVER' clears what is still owed. */
  requestKind?: 'WAIVER' | 'CANCEL'
  /** [P6-03] What the approval cleared (what was still owed when it was decided). */
  approvedAmount?: number | null
  /** [P6-03] What has been paid on the fine so far and what is still owed now (what an approval would clear). */
  fineAmountPaid?: number
  outstandingNow?: number
  /** Added for reviewers: who owes the fine, for which book, and why it was raised. */
  borrowerName?: string
  bookTitle?: string
  kind?: 'LATE' | 'DAMAGED' | 'LOST' | 'OTHER'
  fineReason?: string
}

/** Why a library fine was raised. */
export type ApiLibraryFineKind = 'LATE' | 'DAMAGED' | 'LOST' | 'OTHER'

/** One of the signed-in person's own loans (GET /library/my/borrowings). */
export interface ApiMyBorrowing {
  id: string
  bookTitle: string
  author: string
  barcode: string | null
  issuedAt: string
  dueDate: string
  returnedAt: string | null
  /** OVERDUE is derived from the due date while the book is still out. */
  status: 'ACTIVE' | 'OVERDUE' | 'RETURNED' | 'LOST'
  /** How it came back: GOOD, DAMAGED or LOST. */
  condition: 'GOOD' | 'DAMAGED' | 'LOST'
  daysOverdue: number
  /** Late fee building up on a book still out (days overdue × daily rate). Not charged until it is returned. */
  accruedLateFee: number
  /** Total of every fine raised on this loan (late, damaged, lost). */
  chargedTotal: number
  /** The part of chargedTotal still unpaid. */
  chargedPending: number
}

export interface ApiMyBorrowings {
  /** MWK charged per full day a book is overdue — the school's setting. */
  finePerDay: number
  loans: ApiMyBorrowing[]
}

/** One of the signed-in person's own library fines (GET /library/my/fines). */
export interface ApiMyFine {
  id: string
  fineNumber: string | null
  amountPaid: number
  bookTitle: string
  kind: ApiLibraryFineKind
  amount: number
  reason: string
  status: ApiLibraryFineStatus
  borrowingId: string | null
  createdAt: string
  /** When it was paid, waived or cancelled; null while money is still owed. */
  settledAt: string | null
  /** The latest waiver request on this fine, if any. */
  waiver: { id: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'; requestKind?: 'WAIVER' | 'CANCEL'; requestedByMe?: boolean; reason: string; reviewNotes: string | null; createdAt: string } | null
}

/** [P6-04] A receipt that paid part or all of one of the person's fines (GET /library/fines/mine). */
export interface ApiMyFinePayment {
  id: string; paymentNumber: string; amount: number; method: string; paidAt: string; accountName: string
  status: 'RECORDED' | 'REVERSED'
}
/** [P6-04] An account Finance has flagged to take fines. Only the masked number is ever sent. */
export interface ApiHowToPayAccount {
  id: string; displayName: string; providerName: string | null; accountNumberMasked: string | null; supportedMethods: string[]
}
/** [P6-04] "My library fines": the fines with their receipts, what is owed, and, while something is owed, how to pay. */
export interface ApiMyFinesOverview {
  finesV2: boolean
  owed: number
  fines: Array<ApiMyFine & { payments: ApiMyFinePayment[] }>
  howToPay: { instructions: string; allowPartial: boolean; accounts: ApiHowToPayAccount[] } | null
}

/** [P6-04] HR's view of what a staff member still owes the library (GET /finances/library-fines/staff-clearance/:staffId). */
export interface ApiStaffFineClearance {
  staffId: string; staffName: string; cleared: boolean; totalOutstanding: number
  openFines: Array<{
    id: string; fineNumber: string | null; bookTitle: string; kind: ApiLibraryFineKind; amount: number; amountPaid: number
    outstanding: number; status: ApiLibraryFineStatus; createdAt: string; requestPending: 'WAIVER' | 'CANCEL' | null
  }>
}

/** [P6-04] The fine reports (GET /finances/library-fines/reports). */
export interface ApiFineReportRow { key: string; label: string; count: number; amount: number }
export interface ApiFineReports {
  asOf: string
  period: { from: string | null; to: string | null }
  ageing: {
    buckets: ApiFineReportRow[]; booked: number; unbooked: number; unbookedCount: number
    ledgerAccountCode: string; ledgerBalance: number | null; difference: number | null
  }
  collected: { total: number; byAccount: ApiFineReportRow[]; byMethod: ApiFineReportRow[]; byPayerType: ApiFineReportRow[] }
  waived: {
    total: number
    rows: Array<{ id: string; fineNumber: string | null; borrowerName: string | null; bookTitle: string; amount: number; reason: string; approvedBy: string | null; approvedAt: string | null; requestedBy: string | null }>
  }
  outstandingByStaff: Array<{ staffId: string; staffName: string; openFines: number; outstanding: number }>
  oversight: Array<{
    id: string; fineNumber: string | null; borrowerName: string | null; bookTitle: string; amount: number; status: string
    createdAt: string; assessedBy: string | null; collectedBy: string[]; approvedBy: string[]
  }>
}

export interface ApiFinanceSummary {
  totalCollected: number
  totalOutstanding: number
  totalExpenses: number
  collectionTarget: number
  /** 0–100, one decimal; null (not 0) when nothing has been billed for the term. */
  collectionPercent: number | null
}

export interface ApiScholarship {
  id: string
  name: string
  studentId: string
  discountType: string
  value: number
  academicYear: string
  isActive: boolean
  sponsorType?: 'GOVERNMENT_BURSARY' | 'NGO' | 'CHURCH' | 'EMPLOYER' | 'FAMILY' | 'SCHOOL' | 'OTHER' | null
  sponsorName?: string | null
  /** Joined from Scholarship.student — R9: replaces the raw studentId truncation the UI previously showed. */
  student?: { firstName: string; lastName: string }
  // [P3-08] Approval and funding. Awards from before are APPROVED and paid for by the school.
  fundingType?: 'SCHOOL' | 'SPONSOR'
  sponsorId?: string | null
  approvalStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED'
  createdByUid?: string | null
  decisionNotes?: string | null
  agreementFileName?: string | null
}
export interface ApiExam {
  id: string
  type: string
  subject: string
  classId: string
  title: string
  date: string
  timeStart: string
  timeEnd: string
  venue: string
  maxMark: number
  weightPercent: number
  academicYear: string
  term: number
  status: string
  createdByUid: string
  /** Which continuous assessment this is (1..N); null for non-CA exams. */
  caSlot?: number | null
  _count?: { marks: number }
  /** Only populated by GET /exams (examService.listExams(), R8) */
  className?:       string
  totalStudents?:   number
  feeBlockedCount?: number
  marksEntered?:    number
}

/** Response shape of GET /exams/:id/marks (R7) — previously-saved marks
 *  for an exam, consumed by MarksEntrySheet.tsx to restore draft progress
 *  instead of resetting to blank on every open. */
export interface ApiExamMark {
  id: string
  examId: string
  studentId: string
  mark: number | null
  absent: boolean
  comment: string | null
  enteredByUid: string
  isDraft: boolean
  finalizedAt: string | null
}

export interface ApiTermResult {
  id: string
  studentId: string
  classId: string
  academicYear: string
  term: number
  totalMark: number
  average: number
  /** JCE track (Forms 1-2) ONLY — the overall letter grade for the term.
   *  Always an empty string on the MSCE track: Forms 3-4 have no overall
   *  grade. Read aggregatePoints instead and label it "Points". */
  grade: string
  /** MSCE track (Forms 3-4) ONLY — sum of the point values of the six best
   *  subjects (6-54, lower is better). Null on the JCE track, and null on
   *  the MSCE track when fewer than six subjects were recorded. */
  aggregatePoints: number | null
  /** The (up to six) subjects whose points make up aggregatePoints. */
  aggregateSubjects: string[] | null
  /** 'JCE' | 'MSCE' — which grading system produced this row. */
  gradingTrack: 'JCE' | 'MSCE' | null
  /** The form (1-4) of the class this result belongs to. */
  classForm: number | null
  position: number | null
  classPosition: number
  classTotal: number
  passStatus: boolean
  /** `average` is the subject's final term mark (2 d.p.). `ca`/`exam` are present
   *  only when continuous assessments were aggregated into it (Settings >
   *  Exam & Grading): `ca.slots` = raw % scored in CA 1..N (null = no such
   *  assessment), `ca.points` out of `ca.weight`, `exam.points` out of
   *  `exam.weight`; ca.points + exam.points === average. */
  subjectResults: Record<string, {
    average: number; grade: string; pass: boolean
    ca?:   { slots: Array<number | null>; points: number; weight: number }
    exam?: { points: number; weight: number }
  }>
  attendanceDays: number
  absentDays: number
  teacherComment: string | null
  headComment: string | null
  reportCardKey: string | null
  releasedAt: string | null
  classAverage: number | null
  /** MSCE track — the class's mean aggregate, the points-to-points
   *  equivalent of classAverage. Null when no sibling has an aggregate. */
  classAveragePoints: number | null
  classSize: number | null
}

export interface ApiRankedStudent {
  studentId:      string
  name:           string
  registrationNo: string
  classId:        string
  className:      string
  value:          number
  /** MSCE-track rows only — the aggregate the ranking used (lower is
   *  better). Null on the JCE track and when no aggregate exists. */
  points:         number | null
  position:       number
}

export interface ApiClassAnalyticsSummary {
  classId:       string
  className:     string
  form:          number
  gradingTrack:  'JCE' | 'MSCE'
  total:         number
  classAverage:  number | null
  averagePoints: number | null
  passRate:      number | null
  atRiskCount:   number
}

/** One subject compared across the streams of a form (Form 1A vs Form 1B). */
export interface ApiSubjectStreamComparison {
  subject: string
  overall: number | null
  byClass: { classId: string; className: string; average: number; passRate: number; count: number }[]
}

export interface ApiExamAnalytics {
  metric:            'overall' | 'subject'
  subject:           string | null
  /** What the rankings cover: one class, every stream of one form combined,
   *  or the whole school (summary only — never ranked). */
  scope:             'school' | 'class' | 'form'
  classId:           string | null
  className:         string | null
  form:              number | null
  gradingTrack:      'JCE' | 'MSCE' | null
  /** True when no class was selected. `perClass` is populated and top/bottom
   *  are empty: ranking a Form 2 JCE result against a Form 4 MSCE aggregate
   *  compares two different grading systems and is not meaningful. */
  schoolWide:        boolean
  /** Populated when the selection returned nothing, explaining which of the
   *  several possible causes applied. */
  emptyReason:       string | null
  total:             number
  classAverage:      number | null
  /** MSCE-track — mean aggregate points across the scope. */
  averagePoints:     number | null
  passRate:          number | null
  atRiskCount:       number
  gradeDistribution: { grade: string; count: number }[]
  top:               ApiRankedStudent[]
  bottom:            ApiRankedStudent[]
  perClass:          ApiClassAnalyticsSummary[]
  /** Form scope only — each subject side by side across the streams. */
  subjectComparison: ApiSubjectStreamComparison[]
}

/** best / worst / mean of one measure inside the student's class. `worst` is a
 *  bare number — it is never accompanied by a name. For MSCE points "best" is
 *  the LOWEST total. */
export interface ApiSpread { best: number; worst: number; average: number; count: number }

export interface ApiSubjectStanding {
  subject:  string
  you:      number
  best:     number
  worst:    number
  average:  number
  position: number
  outOf:    number
}

/** GET /exams/results/:studentId/class-standing */
export interface ApiStudentClassStanding {
  classId:        string
  className:      string
  form:           number
  gradingTrack:   'JCE' | 'MSCE'
  /** True when the class is ranked on MSCE aggregate points (lower is better). */
  rankedByPoints: boolean
  standing: {
    position: number
    outOf:    number
    overall:  { you: number } & ApiSpread
    points:   ({ you: number } & ApiSpread) | null
    subjects: ApiSubjectStanding[]
  }
  /** The class's top ten only — there is deliberately no bottom list. */
  topTen: { position: number; name: string; value: number; points: number | null; isYou: boolean }[]
}

export interface ApiManebRecord {
  id: string
  studentId: string
  examType: 'JCE' | 'MSCE'
  candidateNo: string
  centerNo: string
  centerName: string
  academicYear: string
  subjectGrades: Record<string, string>
  overallGrade: string | null
  aggregatePoints: number | null
  studentName: string | null
  registrationNo: string | null
  status: 'REGISTERED' | 'SITTING' | 'RESULTS_RECEIVED' | 'CERTIFIED'
}
/**
 * Minimal staff option for "pick a staff member" controls (GET /hr/staff-picker).
 * Deliberately NOT ApiStaffProfile: roles that merely need to choose a person
 * (e.g. Finance allocating an asset) get a name, employee number, department
 * and job title — never contract, employment or HR-record fields.
 */
export interface ApiStaffPickerOption {
  id: string
  employeeNo: string
  firstName: string
  lastName: string
  department: string
  jobTitle: string
}

export interface ApiStaffProfile {
  id: string
  uid: string
  employeeNo: string
  firstName: string
  lastName: string
  /** Null until HR records it; drives the dashboard profile picture. */
  sex?: 'MALE' | 'FEMALE' | null
  role: string
  department: string
  jobTitle: string
  status: string
  employmentType: string
  contractExpiry?: string
  photoKey?: string
  dateJoined: string
}

/**
 * The richer single-staff-member shape returned by GET /hr/:id
 * (hrService.getStaffProfile) — includes email/phone (which the lighter
 * directory-list shape above omits) plus this term's leave balances,
 * recent leave requests, active loans, and recent performance notes.
 * Backs the read-only staff profile page and StaffForm's edit mode.
 */
export interface ApiSupportNeed {
  id: string
  type: 'LOW_VISION' | 'BLIND' | 'HARD_OF_HEARING' | 'DEAF' | 'PHYSICAL_IMPAIRMENT' | 'LEARNING_DIFFICULTY' | 'ALBINISM' | 'OTHER'
  accommodation: string | null
  assistiveDevice: string | null
  identifiedAt: string | null
  createdAt: string
}

/** Sensitive child data. Served only by the welfare endpoints (student.viewWelfare). */
export interface ApiStudentWelfare {
  studentId: string
  orphanStatus: 'UNKNOWN' | 'NONE' | 'FATHER_DECEASED' | 'MOTHER_DECEASED' | 'BOTH_DECEASED'
  isVulnerable: boolean
  vulnerabilityNote: string | null
  vulnerabilityReviewedAt: string | null
  medicalAlert: string | null
  /** Free-text note recorded when the student was archived. Sensitive. */
  exitNote: string | null
  supportNeeds: ApiSupportNeed[]
}

/** Counts only, never names (dashboards and the students list header). */
export interface ApiWelfareSummary {
  activeStudents: number
  orphans: { total: number; father: number; mother: number; both: number }
  vulnerable: number
  withSupportNeeds: number
  supportNeedsByType: Array<{ type: ApiSupportNeed['type']; count: number }>
  /** Students whose orphan status has never been recorded. */
  orphanStatusUnrecorded: number
}

export interface ApiStudentGuardian {
  id: string
  studentId: string
  fullName: string
  relation: string
  phone: string
  altPhone: string | null
  email: string | null
  address: string | null
  nrbNumber: string | null
  isPrimary: boolean
  isFeePayer: boolean
  isEmergencyContact: boolean
  livesWithStudent: boolean | null
  createdAt: string
  updatedAt: string
}

export interface ApiStaffDetail extends ApiStaffProfile {
  email: string
  phone?: string
  salaryStructureId?: string
  // Identity + retirement. Returned only to roles holding hr.viewStaffSensitive
  // (admin / hr / high_rank); absent for anyone else.
  dateOfBirth?: string | null
  nationality?: string | null
  homeDistrict?: string | null
  nrbNumber?: string | null
  tpin?: string | null
  nextOfKinName?: string | null
  nextOfKinPhone?: string | null
  nextOfKinRelation?: string | null
  isTeaching?: boolean
  tcmRegistrationNo?: string | null
  tcmLicenceNo?: string | null
  tcmLicenceExpiry?: string | null
  employmentCategory?: 'SCHOOL_EMPLOYED' | 'COMMUNITY_PAID' | 'VOLUNTEER' | 'OTHER' | null
  highestQualification?: 'MSCE' | 'DIPLOMA' | 'DEGREE' | 'POSTGRADUATE' | 'OTHER' | null
  qualificationProgram?: string | null
  trainingRoute?: 'UNIVERSITY_EDUCATION_DEGREE' | 'EDUCATION_DIPLOMA' | 'TEACHER_CERTIFICATE' | 'ODL' | 'UNTRAINED' | 'OTHER' | null
  exitReason?: 'RESIGNED' | 'TRANSFERRED' | 'RETIRED' | 'CONTRACT_ENDED' | 'DISMISSED' | 'DECEASED' | 'OTHER' | null
  exitDate?: string | null
  qualifiedSubjects?: Array<{ subject: string }>
  responsibilities?: Array<{ id: string; title: string; startDate: string; endDate: string | null }>
  /** Computed server-side: date of birth + the school's retirement age. Null with no date of birth. */
  retirement?: {
    retirementAge: number
    retirementDate: string
    monthsRemaining: number
    status: 'RETIRED' | 'DUE_WITHIN_YEAR' | 'OK'
  } | null
  leaveBalances: {
    id: string
    leaveType: string
    totalDays: number
    usedDays: number
    pendingDays: number
    year: number
  }[]
  leaveRequests: ApiLeaveRequest[]
  loans: ApiStaffLoan[]
  performanceNotes: {
    id: string
    academicYear: string
    term: number
    rating: number
    notes: string
    authorUid: string
    authorName?: string | null
    createdAt: string
  }[]
}

export interface ApiLeaveRequest {
  id: string
  staffId: string
  leaveType: string
  startDate: string
  endDate: string
  days: number
  /** How the days are paid, set when the request is approved. Zero until then. */
  fullPayDays?: number
  halfPayDays?: number
  unpaidDays?: number
  reason: string
  status: string
  reviewNotes?: string
  reviewedAt?: string | null
  createdAt?: string
  /** How the days are (or will be) paid, e.g. "Full pay", "Unpaid" or "10 full pay, 5 half pay". */
  payNote?: string
  staff?: { firstName: string; lastName: string; department: string }
}

/**
 * GET /hr/leave/options: what the signed-in staff member can ask for, with
 * the balance left and how it is paid. Drives the Request leave form.
 */
export interface ApiLeaveOption {
  leaveType: string
  label: string
  /** Percent of normal pay (100 full, 50 half, 0 unpaid). For sick leave, the pay on the full-pay days. */
  payPercent: number
  /** One line the form shows under the type, e.g. "Unpaid" or "Full pay, then half pay after 20 days". */
  payNote: string
  /** Largest request allowed: the balance left, or the per-request cap. Null means no cap. */
  maxDays: number | null
  /** Days left this year for balance-tracked types (annual, sick, emergency). Null for the rest. */
  remainingDays: number | null
  totalDays: number | null
}

/** GET /hr/leave/on-leave: one person whose approved leave covers today. */
export interface ApiOnLeaveNow {
  requestId: string
  staffId: string
  firstName: string
  lastName: string
  department: string
  jobTitle: string
  leaveType: string
  startDate: string
  endDate: string
  /** First working day back (the Monday after a Friday end date). */
  returnDate: string
  /** Working days still to go, counting today. */
  daysLeft: number
}

export interface ApiContractAlert {
  id: string
  firstName: string
  lastName: string
  department: string
  contractExpiry: string
}

export interface ApiStaffLoan {
  id: string
  staffId: string
  amount: number
  monthlyDeduction: number
  totalRepaid: number
  balance: number
  reason: string
  status: 'PENDING' | 'APPROVED' | 'DISBURSED' | 'REPAYING' | 'SETTLED' | 'REJECTED'
  approvedByUid?: string
  approvedAt?: string
  disbursedAt?: string
  createdAt: string
  /** Joined from StaffLoan.staff — R11. */
  staff?: { firstName: string; lastName: string; employeeNo: string; department: string }
}
export interface ApiBook {
  id: string
  title: string
  author: string
  isbn?: string
  category: string
  publisher?: string
  publishedYear?: number
  totalCopies: number
  availableCopies: number
  barcode?: string
  /** R21 — physical shelf/location label, e.g. "M-02". */
  shelf?: string
  /** Only present on GET /library/:id — active loans for this title. */
  borrowings?: ApiBorrowing[]
}

export interface ApiBorrowing {
  id: string
  bookId: string
  studentId?: string
  staffId?: string
  borrowerType: string
  issuedAt: string
  dueDate: string
  returnedAt?: string
  status: string
  condition?: string
  notes?: string
  fineAmount?: number
  /** Times this loan has been renewed (0 when never renewed). */
  renewalCount?: number
  lastRenewedAt?: string
  book?: { title: string; author: string; isbn?: string; barcode?: string }
  /** R21 — joined in listBorrowings() so the Borrowings table can show a
   *  real borrower name/registration/class without a second round trip. */
  student?: { firstName: string; lastName: string; registrationNo: string; class?: { name: string } }
  staff?: { firstName: string; lastName: string; employeeNo: string; department: string }
}

export interface ApiAsset {
  id: string
  name: string
  category: string
  description?: string
  serialNumber?: string
  quantity: number
  condition: string
  status: string
  location?: string
  acquisitionDate?: string
  acquisitionCost?: number
  supplier?: string
  warrantyExpiry?: string
  photoKey?: string
  notes?: string
  createdByUid: string
  createdAt: string
  updatedAt: string
  assignments?: ApiAssetAssignment[]
}

export interface ApiAssetAssignment {
  id: string
  assetId: string
  assignedToType: string
  staffId?: string
  departmentOrRoom?: string
  quantity: number
  assignedByUid: string
  assignedAt: string
  returnedAt?: string
  status: string
  conditionOnReturn?: string
  notes?: string
  asset?: ApiAsset
}

export interface ApiAssetRequest {
  id: string
  requestedByUid: string
  title: string
  category: string
  quantity: number
  department?: string
  justification?: string
  status: string
  reviewedByUid?: string
  reviewedAt?: string
  reviewNotes?: string
  fulfilledAssetId?: string
  fulfilledAsset?: ApiAsset
  createdAt: string
  updatedAt: string
}

export interface ApiAssetAdvance {
  id: string
  assetRequestId: string
  supplier: string
  amount: number
  advancedByUid: string
  advancedAt: string
  status: string
  reconciledByUid?: string
  reconciledAt?: string
  notes?: string
  createdAt: string
  updatedAt: string
  assetRequest?: { title: string; department?: string }
  // [P4-08] Advances paid from a payment account (version 2). Money fields may arrive as text.
  financialAccountId?: string | null
  supplierId?: string | null
  expendedTotal?: number | string
  returnedTotal?: number | string
  writtenOffTotal?: number | string
}

export interface ApiDigitalResource {
  id: string
  title: string
  type: string
  subject?: string
  form?: number
  academicYear?: string
  fileSize: number
  mimeType: string
  approved: boolean
  uploadedByUid: string
  approvedAt?: string
  /** Set when the resource was rejected (it is then not approved and stays hidden from students). */
  rejectedAt?: string
  rejectionReason?: string
}

export interface ApiLibraryStats {
  totalBooks: number
  activeBorrowings: number
  overdueBorrowings: number
  pendingFines: number
  /** R21 — MWK total of PENDING library fines (pendingFines above stayed a
   *  count; the redesigned summary tile needs the amount too). */
  pendingFinesAmount: number
  digitalCount: number
}

/** R21 — one row of libraryService.getConditionReport(): a returned copy
 *  recorded as DAMAGED or LOST, for the "no way to see how many/what books
 *  are lost or damaged" gap in the Reports & Fines ledger. */
export interface ApiLibraryConditionEntry {
  id: string
  bookId: string
  bookTitle: string
  condition: 'DAMAGED' | 'LOST'
  notes?: string
  returnedAt?: string
  borrowerName: string
  /** [R21.2] 'RETURN' — set via the return flow, tied to a real loan and
   *  borrower. 'CATALOG' — a shelf copy marked directly from the Catalog
   *  (see BookConditionLog), no borrower involved. */
  source: 'RETURN' | 'CATALOG'
}

// ─── REPORT RESPONSE TYPES ───────────────────────────────
export interface ApiAdminReport {
  totalStudents:  number
  activeStudents: number
  totalStaff:     number
  totalInvoices:  number
  paidInvoices:   number
  totalExams:     number
}

export interface ApiClassStat {
  // [PRODUCTION FIX] id/form were always present in the raw response —
  // getSchoolPerformanceReport's class.findMany() uses `include`, which
  // never restricts scalar fields — just never declared here, so no
  // consumer could reference them type-safely. Additive only; nothing
  // that already read `name`/`_count.students` is affected.
  id:     string
  name:   string
  form:   number
  _count: { students: number }
}

export interface ApiSchoolReport {
  overall?:    { passRate: number; average: number; total: number }
  classStats?: ApiClassStat[]
  // [PRODUCTION FIX] Computed and returned by getSchoolPerformanceReport
  // (server/services/reportService.ts) since it was first written, but
  // never declared here — so useSchoolReport's ApiSchoolReport type made it
  // inaccessible to any caller even though the backend was already sending
  // it on every response. Grouped by classId, active students only (see
  // the groupBy's `where: { status: 'ACTIVE' }`) — despite the backend
  // variable's name, this is not actually grouped by form/grade.
  enrollmentByForm?: { classId: string; _count: number }[]
}

export interface ApiFinanceReport {
  collected?:     number   // NOTE: backend returns 'collected', not 'totalCollected'
  outstanding?:   number
  target?:        number
  /** null = nothing billed for the scope (never 0). */
  collectionPct?: number | null
}

export interface ApiLibraryReport {
  stats?:             { _sum?: { totalCopies?: number; availableCopies?: number } }
  overdueBorrowings?: unknown[]
  pendingApprovals?:  number
}

export interface ApiExamReport {
  pendingMarks?:    number
  approvedResults?: number
  manebRecords?:    Pick<ApiManebRecord, 'id'>[]
}

export interface ApiStudentReport {
  results: Pick<ApiTermResult, 'id' | 'academicYear' | 'term' | 'average' | 'grade' | 'position' | 'passStatus'>[]
  /** Released terms a learner cannot read until the fees are paid. Empty for staff. */
  withheld: { academicYear: string; term: number }[]
}

/** GET /reports/hr — reportService.getHRReport() */
export interface ApiHRReport {
  staffByDept:       { department: string; _count: number }[]
  leaveUsage:        { leaveType: string; _count: number }[]
  activeLoans:       number
  totalLoanBalance:  number
  expiringContracts: number
  /** Admin-configurable lookahead window the expiringContracts count used. */
  lookaheadDays:     number
}

/** GET /reports/academic — reportService.getAcademicReport() */
export interface ApiAcademicClassSummary {
  classId:   string
  className: string
  form:      number
  total:     number
  /** null = the class has no computed results (never 0). */
  passRate:  number | null
  /** null = the class has no computed results (never 0). */
  avg:       number | null
}

export interface ApiAcademicReport {
  summaries:    ApiAcademicClassSummary[]
  teacherUid:   string
  academicYear: string
}

export interface ApiAuditLogEntry {
  id:         string
  action:     string
  entityType: string
  entityId:   string
  actorUid:   string
  actorRole:  string
  createdAt:  string
  /** [NEW] Resolved from actorUid against StaffProfile/Student — null when
   *  the actor is neither (a deleted account, or a system/cron actor). */
  actorName?:           string | null
  actorEmployeeNo?:     string | null
  actorRegistrationNo?: string | null
}

export interface ApiAuditLogResponse {
  logs: ApiAuditLogEntry[]
  /** [R14] reportService.getAuditLogs() has always returned these three
   *  pagination fields alongside `logs`; the declared type omitted them, so
   *  the audit panel had to cast to read `total` at all. */
  total: number
  page:  number
  pages: number
}

// ─── ANALYTICS TYPES ─────────────────────────────────────────────────────────

export interface ApiTimeSeriesPoint       { label: string; value: number }
export interface ApiDualSeriesPoint       { label: string; value: number; value2: number }
export interface ApiCategoryBreakdown     { category: string; value: number; pct: number }

export interface ApiLoginTrendPoint {
  date:        string
  successful:  number
  failed:      number
}

export interface ApiActivityHeatmapCell {
  hour:       number
  dayOfWeek:  number
  count:      number
}

export interface ApiClassPerformanceStat {
  className:    string
  form:         number
  /** Students on the class roster. */
  studentCount: number
  /** Students with a computed term result. */
  assessed:     number
  /** null = no computed results yet (never 0); a real 0 means nobody passed. */
  passRate:     number | null
  /** null = no computed results yet (never 0). */
  average:      number | null
  term:         number
}

export interface ApiSubjectAverageStat {
  subject:      string
  average:      number
  passRate:     number
  studentCount: number
}

export interface ApiTeacherEffectivenessRow {
  teacherUid:     string
  teacherName:    string
  department:     string
  subjectCount:   number
  avgStudentScore: number
  avgPassRate:    number
  classesCount:   number
}

export interface ApiEnrollmentTrendPoint {
  month:    string
  enrolled: number
  departed: number
  net:      number
}

export interface ApiApplicationFunnelStage {
  stage: string
  count: number
  pct:   number
}

export interface ApiLibraryInventoryHealth {
  totalTitles:      number
  totalCopies:      number
  availableCopies:  number
  borrowedCopies:   number
  lostCopies:       number
  overdueCount:     number
  availabilityRate: number
}

export interface ApiTopBorrowedBook {
  bookId:      string
  title:       string
  author:      string
  category:    string
  borrowCount: number
}

export interface ApiStudentPerformancePoint {
  academicYear:  string
  term:          number
  average:       number
  /** JCE track: the overall letter grade. MSCE track: the aggregate
   *  rendered as "34 pts" — Forms 3-4 have no overall grade. */
  grade:         string
  aggregatePoints: number | null
  gradingTrack:  string | null
  position:      number | null
  classTotal:    number
  passStatus:    boolean
  attendancePct: number
}

export interface ApiStudentSubjectScore {
  subject: string
  score:   number
  grade:   string
  maxMark: number
}

export interface ApiStudentFeeStatement {
  invoiceId:    string
  academicYear: string
  term:         number
  totalAmount:  number
  paidAmount:   number
  balance:      number
  status:       string
  dueDate:      string
  payments:     { amount: number; method: string; paidAt: string }[]
}

export interface ApiManebSubjectResult  { subject: string; grade: string }

export interface ApiManebResultSummary {
  candidateNo:   string
  studentId:     string
  examType:      string
  overallGrade:  string | null
  subjectGrades: ApiManebSubjectResult[]
  status:        string
}

export interface ApiManebSchoolStat {
  examType:          string
  total:             number
  passCount:         number
  passRate:          number
  gradeDistribution: ApiCategoryBreakdown[]
  subjectAverages:   { subject: string; passCount: number; total: number; passRate: number }[]
}

export interface ApiCashFlowRow {
  academicYear: string
  term:         number
  revenue:      number
  expenses:     number
  payroll:      number
  net:          number
}

export interface ApiBudgetVsActualRow {
  /** ExpenseCategory enum member — the real Budget-to-Expense join key. */
  category:    string
  allocated:   number
  /** Live APPROVED expenses (never the cached Budget.spent column). */
  spent:       number
  /** spent ÷ allocated (percent); null when nothing is allocated (never 0). */
  utilisation: number | null
  /** True for spend in a category that has no budget in scope. */
  unbudgeted:  boolean
}

/** GET /analytics/finance/outstanding-by-class. Not a plain
 *  ApiCategoryBreakdown — it carries a classId and a student count. */
/** GET /analytics/academic/subject-performance. The service returns each
 *  subject stat tagged with the class it belongs to, since one teacher's
 *  subject can run in several of their classes. */
export interface ApiAcademicSubjectPerformanceRow extends ApiSubjectAverageStat {
  className: string
}

export interface ApiOutstandingByClassRow {
  classId:      string
  className:    string
  outstanding:  number
  studentCount: number
}

export interface ApiScholarshipSummaryRow {
  name:           string
  discountType:   'PERCENTAGE' | 'FIXED_AMOUNT'
  recipientCount: number
  totalDiscount:  number
}

export interface ApiScholarshipSponsorRow {
  /** SponsorType enum member, or 'NOT_SPECIFIED' when no sponsor is recorded. */
  sponsorType:    string
  recipientCount: number
  totalDiscount:  number
}

export interface ApiScholarshipSummary {
  academicYear:        string
  activeScholarships:  number
  recipientCount:      number
  totalDiscountMwk:    number
  byScholarship:       ApiScholarshipSummaryRow[]
  bySponsor:           ApiScholarshipSponsorRow[]
}

export interface ApiAttendanceSummaryRow {
  classId:        string
  className:      string
  form:           number
  studentCount:   number
  daysPresent:    number
  daysAbsent:     number
  daysLate:       number
  attendanceRate: number
}

export interface ApiAttendanceSummary {
  academicYear:   string
  term:           number
  daysPresent:    number
  daysAbsent:     number
  daysLate:       number
  attendanceRate: number
  byClass:        ApiAttendanceSummaryRow[]
}

export interface ApiOwnAttendanceSummary {
  academicYear:   string
  term:           number
  daysPresent:    number
  daysAbsent:     number
  daysLate:       number
  totalDays:      number
  attendanceRate: number
  /** First and last day counted, "YYYY-MM-DD" (HC-1.1). */
  periodStart:    string
  periodEnd:      string
}

export interface ApiLibraryDigitalStats {
  byType:        ApiCategoryBreakdown[]
  bySubject:     ApiCategoryBreakdown[]
  total:         number
  approvedCount: number
}

export interface ApiAssignmentCompletionRow {
  assignmentId:    string
  title:           string
  subject:         string
  dueDate:         string
  submitted:       number
  total:           number
  completionRate:  number
}

export interface ApiMarksDistributionBucket {
  bucket: string
  count:  number
}

export interface ApiSchoolPerformanceTrendPoint {
  academicYear: string
  term:         number
  passRate:     number
  average:      number
  total:        number
}

// ─── ADMIN / SYSTEM TYPES ────────────────────────────────

export interface ApiFirebaseUser {
  uid:                    string
  email:                  string
  displayName?:           string
  phone?:                 string
  role?:                  string
  disabled:               boolean
  requiresPasswordChange: boolean
  lastSignIn?:            string
  /** [PRODUCTION FIX 2026-07-28] Joined from StaffProfile/Student by uid —
   *  null when the account has neither (e.g. admin/hr with no staff
   *  record yet, or the account isn't linked to a student). */
  employeeNo?:     string | null
  registrationNo?: string | null
  /** [MOBILE UI AUDIT FIX] StaffProfile.id / Student.id for the same join
   *  above — lets the UI link a row straight to /hr/:id or /students/:id
   *  without a second lookup. null under the same conditions as
   *  employeeNo/registrationNo above. */
  staffProfileId?: string | null
  studentId?:      string | null
}

export interface ApiUserListResponse {
  users: ApiFirebaseUser[]
}

export interface ApiServiceHealth {
  name:       string
  status:     'ok' | 'degraded' | 'down'
  latencyMs?: number
  details?:   string
}

export interface ApiSystemHealth {
  overall:            string
  checkedAt:          string
  actionsLast24h:     number
  activeUsersLastHr:  number
  services:           ApiServiceHealth[]
}

// ─── SESSIONS (Reports > Admin > Sessions tab) ────────────
// Backs sessionService.ts — userMgmt.viewActiveSessions / .terminateSession.

export type ApiSessionWindow = '10m' | '30m' | '1h' | 'all'

export interface ApiUserSession {
  id:             string
  uid:            string
  role:           string
  displayName:    string | null
  email:          string | null
  employeeNo:     string | null
  registrationNo: string | null
  loginAt:        string
  lastSeenAt:     string
  loggedOutAt:    string | null
  endReason:      string | null
  isActiveNow:    boolean
  /** Milliseconds from loginAt to (loggedOutAt ?? lastSeenAt). */
  durationMs:     number
}

export interface ApiSessionListResponse {
  sessions: ApiUserSession[]
  window:   ApiSessionWindow
  /** Server pagination — total sessions matching `window`, and this page's position. */
  total:    number
  page:     number
  pages:    number
  pageSize: number
}

export interface ApiSessionSummary {
  activeNow: number
  last10m:   number
  last30m:   number
  last1h:    number
}

// /sessions/:id/activity proxies auditService.queryByActor() (same as
// /audit/actor/:uid) — that returns AuditLogRow, which carries `severity`
// on top of every ApiAuditLogEntry field, so this isn't quite that type.
export interface ApiSessionAuditEntry extends ApiAuditLogEntry {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'
  /** Before/after values, field-level changes and request context, when the action recorded any. */
  metadata?: {
    before?:  Record<string, unknown>
    after?:   Record<string, unknown>
    changes?: Array<{ field: string; oldValue: unknown; newValue: unknown }>
    context?: Record<string, unknown>
  } | null
}

export interface ApiSessionActivityResponse {
  session:  ApiUserSession
  entries:  ApiSessionAuditEntry[]
  /** Server pagination — every action in the session's window, newest first. */
  total:    number
  page:     number
  pages:    number
  pageSize: number
}
// ─── PLACEMENTS (R18 — university placement & advisory, redesigned) ──────────
// Matches the "Malawi Higher Education Placement & Advisory" reference
// module's three-status workflow: a placement is either entered directly by
// staff (immediately CONFIRMED) or claimed by a graduated student
// (PENDING_APPROVAL until a staff member approves or rejects it).

export interface ApiUniversityPlacement {
  id:                    string
  studentId:             string
  manebRecordId:         string
  status:                string   // PlacementStatus: PENDING_APPROVAL | CONFIRMED | REJECTED
  entrySource:           string   // PlacementEntrySource: STAFF_OFFICIAL | STUDENT_CLAIM
  admissionYear:         string
  placedUniversityId:    string | null
  placedProgrammeId:     string | null
  placedUniversityName:  string | null
  placedProgrammeName:   string | null
  ncheBatchRef:          string | null
  claimProofNote:        string | null
  rejectionReason:       string | null
  recordedByUid:         string | null
  verifiedByUid:         string | null
  verifiedAt:            string | null
  notes:                 string | null
  createdAt:             string
  updatedAt:             string
  // Denormalized for staff list views (registry / eligible cohort / claims
  // queue) so the UI never needs a second round-trip per row.
  student?: {
    id:              string
    firstName:       string
    lastName:        string
    otherNames:      string | null
    registrationNo:  string
    sex:             string
    /** The candidate's MSCE exam number (ManebRecord.candidateNo), e.g. 'M1042/009'. */
    candidateNo?:    string
    /** ManebRecord.aggregatePoints — the official best-6 aggregate MANEB/exams already computed. */
    aggregatePoints?: number | null
  }
  // Human-readable staff names resolved server-side from recordedByUid /
  // verifiedByUid (StaffProfile lookup) — never make the UI show a raw
  // Firebase UID for a "recorded/verified by" line.
  recordedByName?:       string | null
  verifiedByName?:       string | null
}

// One row of the "mandatory prerequisite audit" table — mirrors the
// reference module's Prerequisite Subject / Required Grade / Your Grade /
// Compliance Status columns. requiredGrade/yourGrade are null for a
// group-choice or total-credit-count check (see `note` instead).
export interface ApiPrerequisiteAuditRow {
  label:          string
  requiredGrade:  number | null
  yourGrade:      number | null
  satisfied:      boolean
  note?:          string
}

export interface ApiPlacementRecommendation {
  universityId:         string
  universityName:       string
  programmeId:          string
  programmeName:        string
  faculty:              string | null
  durationYears:        number | null
  cutOffPoints:          number | null
  /** The published requirement text as transcribed from the source — real
   *  catalogue data, shown in place of invented marketing copy. */
  minimumRequirements:  string[]
  eligible:             boolean
  meetsCutOff:          boolean | null
  missingSubjects:      string[]
  prerequisiteAudit:    ApiPrerequisiteAuditRow[]
  /** The grades-entered candidate's own best-six aggregate (advisory only). */
  aggregate:            number
  score:                number
  // Present only on `top` results from the diversified/preference-aware
  // pipeline (server/services/matching/) — absent (undefined) on `chosen`
  // results, which are a direct lookup of specific programmes the caller
  // already picked and are never diversified or preference-filtered.
  fieldCategory?:            string | null
  careerTags?:               string[]
  matchedPreferredField?:    boolean
  matchedPreferredCareer?:   boolean
}

// The signed-in student's own claim/placement + graduation eligibility.
/** The student's own placement row — staff-internal fields (notes, staff uids, recorder name) are never sent. */
export type ApiOwnPlacementRecord = Omit<ApiUniversityPlacement, 'notes' | 'recordedByUid' | 'verifiedByUid' | 'recordedByName'>

export interface ApiMyPlacementResponse {
  record:            ApiOwnPlacementRecord | null
  // True once Student.status === 'GRADUATED' — the Student Claim Portal tab
  // only ever renders when this is true (below-MSCE / still-enrolled
  // students never see it).
  isGraduated:       boolean
  // True once a certified MSCE ManebRecord exists for this student — a
  // graduate cannot submit a claim before their MSCE record is certified.
  hasCertifiedMsce:  boolean
}

// Self-service qualification checker (advisory calculator, all roles).
export interface ApiAdvisoryChosenResult extends ApiPlacementRecommendation {
  rank: number
}

// Which tier of the preference degrade path actually produced `top` — see
// server/services/matching/index.ts. Only meaningful when a preference was
// sent in the request; 'full' with both flags false whenever no preference
// was set at all (nothing to relax).
export interface ApiAppliedTier {
  tier: 'full' | 'relaxed_no_career' | 'relaxed_no_preferences'
  droppedCareerTag: boolean
  droppedFieldCategory: boolean
}

export interface ApiAdvisoryResponse {
  top:          ApiPlacementRecommendation[]
  chosen?:      ApiAdvisoryChosenResult[]
  subjectsUsed: number
  appliedTier?: ApiAppliedTier
}

// Public NCHE-selection listing (no auth) — name + where + what only.
export interface ApiPublicPlacement {
  studentName:    string
  registrationNo: string
  university:     string
  programme:      string
  status:         string
  academicYear:   string
}

// A Form 4 / certified-MSCE candidate available to be given an official
// placement (GET /placements/eligible) — carries their existing placement
// status, if any, so the Staff Entry picker can show "already placed".
export interface ApiPlacementEligibleStudent {
  studentId:        string
  registrationNo:   string
  firstName:        string
  lastName:         string
  sex:              string
  manebRecordId:    string
  /** MSCE exam number (ManebRecord.candidateNo), e.g. 'M1042/009'. */
  candidateNo:      string
  /** ManebRecord.aggregatePoints — MANEB's own precomputed best-6 aggregate. */
  aggregatePoints:  number | null
  /** Parsed numeric subject grades, for the candidate-list grade pills. */
  subjectGrades:    Record<string, number>
  existingStatus:   string | null   // this candidate's current PlacementStatus, if any
}

export interface ApiPlacementAnalytics {
  academicYear:         string
  cohortSize:            number   // certified-MSCE graduates this year (the whole cohort)
  confirmedCount:        number   // officially placed (staff entry or approved claim)
  pendingApprovalCount:  number   // student claims awaiting verification
  rejectedCount:         number
  genderBreakdown:       { male: number; female: number }   // among CONFIRMED placements
  topUniversities:       Array<{ universityId: string; universityName: string; count: number }>
}

// [P3-08] Sponsors: who pays for some awards, what they owe, what they sent in advance.
export interface ApiSponsor {
  id: string
  name: string
  type: 'GOVERNMENT_BURSARY' | 'NGO' | 'CHURCH' | 'EMPLOYER' | 'FAMILY' | 'SCHOOL' | 'OTHER'
  contactName: string | null
  contactPhone: string | null
  contactEmail: string | null
  notes: string | null
  isActive: boolean
  outstanding: number
  heldInAdvance: number
}
export interface ApiSponsorCharge {
  id: string
  invoiceId: string
  invoiceNumber: string
  academicYear: string
  term: number
  studentName: string
  registrationNo: string
  amount: number
  paidAmount: number
  status: 'OPEN' | 'PARTIAL' | 'PAID' | 'VOID'
  createdAt: string
}
export interface ApiSponsorPayment {
  id: string
  paymentNumber: string
  amount: number
  allocatedAmount: number
  /** [P3-F3] Advance given back to the sponsor. */
  refundedAmount: number
  method: string
  accountName: string
  reference: string | null
  paidAt: string
  notes: string | null
}

// [P3-F3] A sponsor's advance being given back.
export interface ApiSponsorRefund {
  id: string
  refundNumber: string
  sponsorId: string
  sponsorName: string
  sponsorPaymentId: string
  paymentNumber: string
  amount: number
  method: string
  financialAccountId: string
  financialAccountName: string
  reference: string | null
  reason: string
  status: 'REQUESTED' | 'APPROVED' | 'PAID' | 'REJECTED' | 'CANCELLED'
  requestedByUid: string
  requestedAt: string
  approvedByUid: string | null
  approvedAt: string | null
  paidByUid: string | null
  paidAt: string | null
  decisionNotes: string | null
}
export interface ApiSponsorStatement {
  sponsor: Omit<ApiSponsor, 'outstanding' | 'heldInAdvance'>
  outstanding: number
  heldInAdvance: number
  charges: ApiSponsorCharge[]
  payments: ApiSponsorPayment[]
}

// [P3-09] An instalment plan on an invoice and how much of each instalment has been paid.
export interface ApiInstallment {
  id: string
  dueDate: string
  /** Decimals arrive as strings from the API. */
  amount: number | string
  paidAmount: number | string
  paidAt: string | null
  status: 'PENDING' | 'PAID' | 'OVERDUE' | 'PARTIAL'
}
export interface ApiInstallmentPlan {
  id: string
  invoiceId: string
  frequency: 'MONTHLY' | 'TERM_WISE'
  totalAmount: number | string
  installments: ApiInstallment[]
}

// [Student 360 SIS-0.1] Student data integrity report (GET /students/integrity-report).
export type ApiIntegritySeverity = 'high' | 'medium'
export interface ApiIntegritySample {
  /** Which kind of record the id belongs to, so the screen can link to it. 'academicYear' links to its term dates. */
  entity: 'student' | 'application' | 'academicYear'
  id: string
  /** Name to show in the link: registration number and name, or the applicant's name. */
  label?: string
}
export interface ApiIntegrityCheck {
  /** Stable check id from the plan, for example IC-01. */
  code: string
  severity: ApiIntegritySeverity
  description: string
  /** Records that fail the check. */
  count: number
  /** At most 20 of them. */
  samples: ApiIntegritySample[]
  /** The check could not run (an outside service did not answer), so a count of 0 means nothing. */
  unavailable?: boolean
}
export interface ApiIntegrityReport {
  generatedAt: string
  academicYear: string
  checks: ApiIntegrityCheck[]
}

// [Student 360 SIS-7.1] Retention review (GET /students/retention-report).
export type ApiRetentionRuleId = 'academic' | 'welfare' | 'guardians' | 'applications' | 'logins' | 'finance'

export interface ApiRetentionGroup {
  /** due: past its period. held: past its period but kept for a stated reason. decide: a person has to decide. */
  kind: 'due' | 'held' | 'decide'
  label: string
  /** Records of this kind. */
  count: number
  /** At most 20 of the people they belong to. */
  samples: ApiIntegritySample[]
}

export interface ApiRetentionRule {
  id: ApiRetentionRuleId
  title: string
  /** What the retention rule says, in words. */
  policy: string
  /** People with something past its period; null for data that is always kept. */
  due: number | null
  groups: ApiRetentionGroup[]
}

/** A Historical Continuity table that follows one of the rules above. */
export interface ApiRetentionHistoryRow {
  table: string
  label: string
  rule: string
  eligibleCount: number
  totalCount: number
}

export interface ApiRetentionReport {
  generatedAt: string
  rules: ApiRetentionRule[]
  history: ApiRetentionHistoryRow[]
  /** People who have left but carry no leaving date, so no period can be counted for them. Null when there are none. */
  undated: ApiRetentionGroup | null
}

// ─── PROMOTION DRIFT (Student 360 SIS-1.7) ────────────────

export interface ApiPromotionPlacementState {
  status: string
  classId: string | null
  className: string | null
}

/** A student who changed between the preview and the commit. */
export interface ApiPromotionDrift {
  studentId: string
  registrationNo: string
  fullName: string
  expected: ApiPromotionPlacementState
  /** Null when the student record no longer exists. */
  actual: ApiPromotionPlacementState | null
}


// ─── Student 360 sections and story (SIS-6) ─────────────────────────────────

export interface ApiTimelineEvent {
  /** "<source>:<rowId>:<type>" */
  id: string
  /** ISO timestamp. */
  at: string
  chapter: TimelineChapter
  type: string
  title: string
  summary?: string
  actor?: { role: string }
  href?: string
}

export interface ApiTimelineResponse {
  events: ApiTimelineEvent[]
  /** Pass as `before` for the next page; null when there is nothing older. */
  nextCursor: string | null
  /** The chapters this viewer may see, whatever was asked for. */
  chapters: TimelineChapter[]
}

export interface ApiStudentYearOutcomeRow {
  academicYear: string
  form: number
  outcome: 'PROMOTED' | 'REPEATED' | 'GRADUATED' | 'AWAITING_MANEB'
}

export interface ApiStudentTermResultRow {
  academicYear: string
  term: number
  average: number
  grade: string
  aggregatePoints: number | null
  passStatus: boolean
}

export interface ApiStudentTermAttendanceRow {
  academicYear: string
  term: number
  daysPresent: number
  daysAbsent: number
  daysLate: number
  totalDays: number
}

/** A block the viewer may not see is absent, not empty. */
export interface ApiStudent360Academics {
  classJourney: ApiStudentPlacement[]
  outcomes: ApiStudentYearOutcomeRow[]
  /** Published terms only, newest first. */
  results?: ApiStudentTermResultRow[]
  /** Newest first. */
  attendance?: ApiStudentTermAttendanceRow[]
}

/** Money is decimal text, as finance returns it. */
export interface ApiStudent360Accounts {
  fees?: {
    outstanding: string
    unappliedCredit: string
    sponsorBalances: string
    openInvoices: Array<{
      id: string
      invoiceNumber: string
      academicYear: string
      term: number
      totalAmount: string
      balance: string
      /** "YYYY-MM-DD" */
      dueDate: string
    }>
    scholarships: Array<{ id: string; name: string; academicYear: string; sponsorName: string | null }>
  }
  library?: {
    activeLoans: Array<{ bookTitle: string; dueDate: string; overdue: boolean }>
    unpaidFines: number
    unpaidFineAmount: string
  }
}

export interface ApiStudent360Care {
  /** For a viewer holding student.viewWelfare. Counts and flags only: the detail is on the welfare card. */
  welfare?: {
    supportNeeds: SupportNeedTypeValue[]
    isVulnerable: boolean
    hasMedicalAlert: boolean
    reviewedAt: string | null
  }
  /** Of the cases this viewer may see. */
  cases: { open: number; closed: number }
}

// ── STAFF LISTS (GET /finances/payments, /finances/register, /finances/accounts-overview) ──

export interface ApiPaymentRow {
  id: string
  paidAt: string
  /** The receipt number, or the payment number where no receipt was numbered. */
  number: string | null
  studentName: string | null
  registrationNo: string | null
  invoiceNumber: string
  amount: number
  method: string
  accountName: string | null
  reference: string | null
  status: 'RECORDED' | 'REVERSED'
  verificationStatus: 'UNVERIFIED' | 'MATCHED' | 'DISPUTED'
  recordedByName: string | null
}

export interface ApiPaymentList {
  rows: ApiPaymentRow[]
  total: number
  page: number
  pageSize: number
  /** Money received in the whole filtered list, reversed payments left out. */
  received: number
}

export interface ApiRegisterRow {
  id: string
  transactionNumber: string
  occurredAt: string
  type: string
  direction: 'IN' | 'OUT' | 'INTERNAL' | 'NONE'
  amount: number
  status: 'PENDING_POSTING' | 'POSTED' | 'POSTING_FAILED' | 'REVERSED'
  accountName: string | null
  journalReference: string | null
  description: string | null
  actorName: string | null
  reverses: string | null
  reversedBy: string | null
  lastError: string | null
}

export interface ApiRegisterList {
  rows: ApiRegisterRow[]
  total: number
  page: number
  pageSize: number
}

export interface ApiAccountOverview {
  id: string
  accountCode: string
  displayName: string
  category: string
  providerName: string | null
  accountNumberMasked: string | null
  status: string
  requiresReconciliation: boolean
  bookBalance: number
  /** The last day a signed-off statement covers, or null when none is. */
  reconciledThrough: string | null
  /** That statement's closing balance. */
  statementBalance: number | null
  /** How much the books have moved since that sign-off. */
  movedSince: number | null
}
