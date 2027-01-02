/**
 * packages/shared/types/clearance.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-4.1 (docs/student-360, Part 4 §4, decision D-08).
 * [PURPOSE]: What a student still has open when they leave. It informs and is recorded; it never blocks.
 *   Money is decimal text, as finance returns it.
 */

export interface ClearanceLoan {
  bookTitle: string
  /** YYYY-MM-DD */
  dueDate: string
  overdue: boolean
}

export interface ClearanceFees {
  outstanding: string
  openInvoices: number
  unappliedCredit: string
}

export interface ClearanceScholarships {
  activeScholarships: number
  /** What sponsors still owe for this student. Shown for information; it is not the student's debt. */
  sponsorBalances: string
}

export interface ClearanceLibrary {
  activeLoans: ClearanceLoan[]
  unpaidFines: number
  unpaidFineAmount: string
}

export interface ClearanceSnapshot {
  /** ISO timestamp. */
  asOf: string
  academicYear: string
  term: number
  fees: ClearanceFees
  schol: ClearanceScholarships
  library: ClearanceLibrary
  /** The open items in words; empty when nothing is outstanding. */
  holds: string[]
  clear: boolean
}

/**
 * The stored snapshot as one viewer may see it: the fee and scholarship parts need
 * `student.viewFeeStatus`, the library part `student.viewLibraryStatus`.
 */
export interface ClearanceRecord {
  asOf: string
  fees?: ClearanceFees
  schol?: ClearanceScholarships
  library?: ClearanceLibrary
}

/** `exitRecord` on an archived student's detail. */
export interface ApiExitRecord {
  reason: string | null
  /** ISO date. */
  date: string | null
  /** Present only for a viewer holding student.viewWelfare, as before. */
  note?: string | null
  /** null when the exit was recorded before clearance snapshots, or nothing may be shown to this viewer. */
  clearance: ClearanceRecord | null
}

