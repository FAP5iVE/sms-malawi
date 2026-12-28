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
