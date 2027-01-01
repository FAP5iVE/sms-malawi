/**
 * packages/shared/constants/studentCases.ts
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-5 (docs/student-360, Part 3 §5, Part 5 §4.8).
 * [PURPOSE]: The values and words of a student case, shared by the server, the API schema and the screens.
 */
export const CASE_DOMAINS = ['ACADEMIC', 'ATTENDANCE', 'FEES', 'LIBRARY', 'WELFARE', 'OTHER'] as const
export type CaseDomain = (typeof CASE_DOMAINS)[number]

export const CASE_STATUSES = ['OPEN', 'IN_PROGRESS', 'CLOSED'] as const
export type CaseStatus = (typeof CASE_STATUSES)[number]

export type CaseSource = 'RISK_ALERT' | 'MANUAL'

/** How a closed case ended. Kept after retention clears the written details (D-22). */
export const CASE_OUTCOME_TYPES = ['RESOLVED', 'IMPROVED', 'NO_CHANGE', 'REFERRED', 'STUDENT_LEFT'] as const
export type CaseOutcomeType = (typeof CASE_OUTCOME_TYPES)[number]

export const CASE_OUTCOME_TYPE_LABELS: Record<CaseOutcomeType, string> = {
  RESOLVED:     'Resolved',
  IMPROVED:     'Improved',
  NO_CHANGE:    'No change',
  REFERRED:     'Referred for further help',
  STUDENT_LEFT: 'Student left the school',
}

export const CASE_DOMAIN_LABELS: Record<CaseDomain, string> = {
  ACADEMIC:   'Academic',
  ATTENDANCE: 'Attendance',
  FEES:       'Fees',
  LIBRARY:    'Library',
  WELFARE:    'Welfare',
  OTHER:      'Other',
}

export const CASE_STATUS_LABELS: Record<CaseStatus, string> = {
  OPEN:        'Open',
  IN_PROGRESS: 'In progress',
  CLOSED:      'Closed',
}

export const CASE_TITLE_MAX = 150
export const CASE_NOTE_MAX = 2000
export const CASE_OUTCOME_MAX = 1000
