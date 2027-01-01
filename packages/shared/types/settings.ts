/**
 * [CHANGE TYPE]: TARGETED EDIT
 * [FILE]: packages/shared/types/settings.ts
 * [R-PHASE]: R8 — Academics IV: Report Cards, Transcripts, Promotion & Risk
 *   Assessment
 * [PURPOSE]: Adds SCHOOL_LOGO_URL (PrintableReportCard.tsx's real logo,
 *   replacing the hardcoded "CREST" text placeholder) and six risk
 *   threshold keys (RISK_FEE_DEBT_HIGH/MEDIUM, RISK_ABSENCE_HIGH/MEDIUM,
 *   RISK_SUBJECT_FAILS_HIGH/MEDIUM) — riskService.ts's thresholds were the
 *   one hardcoded-threshold set in the exam/academic domain with no
 *   admin-configuration mechanism at all, unlike grading and promotion.
 *
 *   R14 — Analytics & Reports Domain — adds
 *   HR_CONTRACT_EXPIRY_LOOKAHEAD_DAYS. reportService.getHRReport()'s
 *   contract-expiry window was a hardcoded 60-day literal, independent of
 *   (and free to silently drift from) the 60-day default the contract-alert
 *   pipeline uses. Contract-expiry lookahead is a real school policy value,
 *   so it belongs in SystemSettings alongside every other admin-configurable
 *   HR threshold rather than as a magic number inside one report function.
 * [DEPENDS ON]: none
 */

import { DEFAULT_PAYE_BRACKETS } from '../constants/malawi/finance'
import { EMPLOYEE_NO_FORMAT_DEFAULT, STUDENT_REGISTRATION_NO_FORMAT_DEFAULT } from '../constants/malawi/registration'
import { getAcademicYearForDate, getCurrentTerm, getTermDatesForYear, parseAcademicYear } from '../constants/malawi/academic'

// First-install defaults for the academic period, DERIVED from the calendar
// and the single term-date table (ACADEMIC_TERMS) — not literals. A literal
// here ('2025/2026', '2025-09-01', ...) silently becomes wrong the moment
// the calendar moves on, and it had already drifted from ACADEMIC_TERMS
// (Term 1 end '12-05' here vs '12-15' there). These only apply when no
// value has been stored yet; once seedDefaults() persists them (or an admin
// sets the real ones) the stored SETTING_KEYS value is the sole authority.
const DEFAULT_ACADEMIC_YEAR = getAcademicYearForDate()
const DEFAULT_TERM_DATES    = getTermDatesForYear(DEFAULT_ACADEMIC_YEAR)
const DEFAULT_TERM_NUMBER   = getCurrentTerm(new Date(), DEFAULT_ACADEMIC_YEAR)

// ─────────────────────────────────────────────────────────
//  COMPLEX VALUE INTERFACES
//  Defined before the value map so the map can reference them.
// ─────────────────────────────────────────────────────────

/**
 * A single bracket in Malawi's PAYE (Pay As You Earn) income tax schedule.
 * Brackets are applied to ANNUAL gross salary in MWK.
 * Source: Malawi Revenue Authority — verify before production use.
 */
export interface PayeBracket {
  /** Lower bound of this bracket in annual MWK (inclusive). */
  minAnnualMwk: number
  /** Upper bound of this bracket in annual MWK (inclusive). null = no ceiling. */
  maxAnnualMwk: number | null
  /** Tax rate as a whole-number percentage (0–100). */
  ratePercent: number
  /** Human-readable label for display in payroll UI. */
  label: string
}

/**
 * An installment count option offered when creating an installment plan.
 * e.g. 2 = pay in 2 installments, 3 = pay in 3 installments.
 */
export type InstallmentOption = 2 | 3 | 4

/**
 * [PRODUCTION FIX 2026-07-27] The school's canonical department → job-title
 * taxonomy. Replaces free-text department/jobTitle inputs on staff creation
 * (which let every staff member spell their own department differently,
 * silently breaking any department-scoped rollup such as Finance's
 * per-department budget) with a single admin/hr/high_rank-editable source
 * of truth. Keys are department names; each value is the list of job
 * titles available within that department, in display order.
 */
/**
 * Leave types, in the order they are offered. Mirrors the LeaveType enum in
 * schema.prisma; kept here so the settings registry, the HR schemas and the
 * UI share one list.
 */
export const LEAVE_TYPES = ['ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'STUDY', 'UNPAID', 'EMERGENCY'] as const
export type LeaveTypeKey = (typeof LEAVE_TYPES)[number]

export const LEAVE_TYPE_LABELS: Record<LeaveTypeKey, string> = {
  ANNUAL:    'Annual leave',
  SICK:      'Sick leave',
  MATERNITY: 'Maternity leave',
  PATERNITY: 'Paternity leave',
  STUDY:     'Study leave',
  UNPAID:    'Unpaid leave',
  EMERGENCY: 'Emergency leave',
}

/** Leave types that are only offered to one sex (when the profile records it). */
export const LEAVE_TYPE_SEX: Partial<Record<LeaveTypeKey, 'MALE' | 'FEMALE'>> = {
  MATERNITY: 'FEMALE',
  PATERNITY: 'MALE',
}

/**
 * Percent of normal pay a leave type attracts: 100 full pay, 50 half pay,
 * 0 unpaid. For SICK this is the pay on the full-pay days; the days after
 * those (HR_SICK_HALF_PAY_DAYS) are always paid at half.
 */
export type LeavePayPercent = Record<LeaveTypeKey, number>

export interface DepartmentTitles {
  [departmentName: string]: string[]
}

/** One entry in SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM — deliberately minimal,
 *  public-safe fields only. See that key's comment for why this is a
 *  curated list rather than real StaffProfile records. */
export interface LeadershipMember {
  name:     string
  title:    string
  bio?:     string
  photoKey?: string // R2 object key — FILE_PREFIX.LEADERSHIP_PHOTO
  order?:   number
}

/** [NEW] The four fixed Discover-section cards on the public landing page
 *  (page.tsx's hardcoded `href`/description copy for each is unchanged —
 *  this union only identifies *which* card a preview photo belongs to).
 *  A literal union, not a free-text string, so a typo in either the
 *  Settings editor or the landing page's lookup can't silently produce a
 *  card with no matching photo. */
export type DiscoverCardKey = 'leadership' | 'academics' | 'student_life' | 'admissions'

/** One entry in SETTING_KEYS.SCHOOL_DISCOVER_CARDS — the optional preview
 *  photo shown behind each Discover card on the public landing page,
 *  replacing that card's flat gradient tint once set. Same
 *  upload-first/attach-photoKey pattern as LeadershipMember.photoKey. */
export interface DiscoverCardImage {
  cardKey:   DiscoverCardKey
  photoKey?: string // R2 object key — FILE_PREFIX.DISCOVER_PHOTO
}

// ─────────────────────────────────────────────────────────
//  SETTING KEYS
//  Single source of truth for all key string literals.
//  Use SETTING_KEYS.FOO instead of raw string literals to
//  prevent typos and enable IDE autocomplete.
// ─────────────────────────────────────────────────────────

export const SETTING_KEYS = {
  // ── Academic calendar
  CURRENT_ACADEMIC_YEAR:          'current_academic_year',
  CURRENT_TERM:                   'current_term',
  TERM1_START:                    'term1_start',
  TERM1_END:                      'term1_end',
  TERM2_START:                    'term2_start',
  TERM2_END:                      'term2_end',
  TERM3_START:                    'term3_start',
  TERM3_END:                      'term3_end',

  // ── School identity
  SCHOOL_NAME:                    'school_name',
  SCHOOL_SLOGAN:                  'school_slogan',
  SCHOOL_VISION:                  'school_vision',
  SCHOOL_MISSION:                 'school_mission',
  SCHOOL_CORE_VALUES:             'school_core_values',
  SCHOOL_ADDRESS:                 'school_address',
  SCHOOL_PHONE:                   'school_phone',
  SCHOOL_EMAIL:                   'school_email',
  SCHOOL_WEBSITE:                 'school_website',
  // [PRODUCTION FIX 2026-07-28] Public landing-page hero copy — the
  // sub-headline under the school name ("Secondary School Management
  // System") and the tagline beneath it ("Excellence in Education — from
  // Form 1 through MSCE.") were hardcoded strings in page.tsx. Same
  // admin/hr/high_rank-editable pattern as SCHOOL_NAME.
  SCHOOL_SYSTEM_TAGLINE:          'school_system_tagline',
  SCHOOL_HERO_SUBTITLE:           'school_hero_subtitle',
  // Public leadership/management team listing for the Discover ->
  // Leadership page. A deliberately minimal admin-curated list (name,
  // title, bio, optional photo) rather than exposing real StaffProfile
  // records publicly, which would leak internal HR data never meant to be
  // public (employee numbers, department, contact details, etc).
  SCHOOL_LEADERSHIP_TEAM:         'school_leadership_team',
  // [NEW] Optional preview photo for each of the four fixed Discover-section
  // cards (Leadership/Academics/Student Life/Admissions) on the public
  // landing page — replaces that card's flat gradient tint once set. Same
  // admin/hr/high_rank-curated, upload-first pattern as SCHOOL_LEADERSHIP_TEAM.
  SCHOOL_DISCOVER_CARDS:          'school_discover_cards',
  // [PRODUCTION FIX 2026-07-28] Footer social icons previously linked
  // nowhere (decorative buttons, no href) in both the old page and the
  // redesign. Real, admin/hr/high_rank-editable URLs, each optional — an
  // icon with no URL set simply doesn't render as a link.
  SOCIAL_FACEBOOK_URL:            'social_facebook_url',
  SOCIAL_TWITTER_URL:             'social_twitter_url',
  SOCIAL_INSTAGRAM_URL:           'social_instagram_url',
  SOCIAL_YOUTUBE_URL:             'social_youtube_url',
  SOCIAL_LINKEDIN_URL:            'social_linkedin_url',
  SCHOOL_FOUNDED_YEAR:            'school_founded_year',
  SCHOOL_LOGO_URL:                'school_logo_url',

  // ── Exam and grading
  EXAM_PASS_MARK_THRESHOLD:       'exam_pass_mark_threshold',
  EXAM_MANEB_CENTRE_NUMBER:       'exam_maneb_centre_number',
  EXAM_MANEB_CENTRE_NAME:         'exam_maneb_centre_name',
  EXAM_MANEB_REG_DEADLINE:        'exam_maneb_reg_deadline',

  // ── Continuous assessment (CA) aggregation into the end-of-term result
  EXAM_CA_AGGREGATE_ENABLED:      'exam_ca_aggregate_enabled',
  EXAM_CA_COUNT:                  'exam_ca_count',
  EXAM_CA_WEIGHTS:                'exam_ca_weights',

  // ── Student promotion
  PROMOTION_MIN_AVERAGE:          'promotion_min_average',
  PROMOTION_REQUIRED_PASSES:      'promotion_required_passes',

  // ── Student risk thresholds
  RISK_FEE_DEBT_HIGH:             'risk_fee_debt_high',
  RISK_FEE_DEBT_MEDIUM:           'risk_fee_debt_medium',
  RISK_ABSENCE_HIGH:              'risk_absence_high',
  RISK_ABSENCE_MEDIUM:            'risk_absence_medium',
  RISK_SUBJECT_FAILS_HIGH:        'risk_subject_fails_high',
  RISK_SUBJECT_FAILS_MEDIUM:      'risk_subject_fails_medium',
  // Library factor of the unified risk engine (riskService)
  RISK_LIBRARY_OVERDUE_DAYS_HIGH:   'risk_library_overdue_days_high',
  RISK_LIBRARY_OVERDUE_DAYS_MEDIUM: 'risk_library_overdue_days_medium',
  RISK_LIBRARY_FINES_MEDIUM:        'risk_library_fines_medium',

  // ── Finance — fee and penalty
  FINANCE_LATE_PENALTY_PER_DAY:   'finance_late_penalty_per_day',
  FINANCE_LATE_PENALTY_GRACE_DAYS:'finance_late_penalty_grace_days',
  FINANCE_INSTALLMENT_OPTIONS:    'finance_installment_options',

  // ── Finance — payroll
  FINANCE_PAYROLL_RUN_DAY:        'finance_payroll_run_day',
  FINANCE_PENSION_PERCENT:        'finance_pension_percent',
  FINANCE_EMPLOYER_PENSION_PERCENT: 'finance_employer_pension_percent', // [P5-01] OQ-06: the only employer cost modelled
  LIBRARY_FINES_STAFF_PAYROLL_DEDUCTION_ENABLED: 'library_fines_staff_payroll_deduction_enabled', // [P5-08] OFF (OQ-12, D-23)
  LIBRARY_FINES_MAX_DEDUCTION_PERCENT_OF_NET: 'library_fines_max_deduction_percent_of_net',             // [P5-08]
  FINANCE_PAYE_BRACKETS:          'finance_paye_brackets',
  // [PRODUCTION FIX 2026-07-28] No interest rate concept existed anywhere
  // in the loan system at all — staff loans were effectively interest-free
  // by omission, with no setting, no UI, and no calculation using one.
  STAFF_LOAN_INTEREST_RATE:       'staff_loan_interest_rate',
  // [PRODUCTION FIX 2026-07-28] receipt_prefix already existed as a raw
  // string in the generic /settings/finance route whitelist (editable,
  // with a real UI field) — but was never actually used when generating a
  // real receipt, and had no typed SETTING_KEYS entry at all. Same raw
  // key value, so existing saved data keeps working; this just gives it a
  // typed accessor for receiptService.ts to actually read.
  RECEIPT_PREFIX:                 'receipt_prefix',
  // [P2-05] Month (1-12) the fiscal year starts in (D-19, OQ-04). Changed only on the Periods screen, and only
  // while no financial period has been generated.
  FINANCE_FISCAL_YEAR_START_MONTH: 'finance.fiscalYearStartMonth',

  // ── Finance — v2 rollout flags (Finance Hardening Plan, D-28 / P0-03)
  // Every flag defaults to OFF so v1 behaviour is unchanged until a
  // module's go-live gate has passed. The key strings are the plan's own
  // `finance.v2.<module>` names (Part 4 §1.8; `permissions` per Part 5 §1.3 /
  // P1-10). Flags are changed only through the propose/approve workflow in
  // settingsService (Finance proposes, High Rank approves) — never through
  // the generic settings routes.
  FINANCE_V2_LEDGER_ENGINE:       'finance.v2.ledgerEngine',
  FINANCE_V2_ACCOUNTS_REGISTRY:   'finance.v2.accountsRegistry',
  FINANCE_V2_RECEIVABLES:         'finance.v2.receivables',
  FINANCE_V2_EXPENSES:            'finance.v2.expenses',
  FINANCE_V2_PAYROLL:             'finance.v2.payroll',
  FINANCE_V2_LOANS:               'finance.v2.loans',
  FINANCE_V2_FINES:               'finance.v2.fines',
  FINANCE_V2_RECONCILIATION:      'finance.v2.reconciliation',
  FINANCE_V2_REPORTS:             'finance.v2.reports',
  FINANCE_V2_PERMISSIONS:         'finance.v2.permissions',
  // Pending flag-change proposals: { [module]: FinanceV2Proposal }.
  FINANCE_V2_PROPOSALS:           'finance.v2.proposals',
  // [P3] Receivables settings (Part 4 §3.1; D-01b). All three are changed on the Finance settings screen.
  FINANCE_REVENUE_RECOGNITION_MODE: 'finance.revenueRecognitionMode',
  FINANCE_PAYMENT_MAX_BACKDATE_DAYS: 'finance.payment.maxBackdateDays',
  FINANCE_PAYMENT_MAX_AMOUNT:     'finance.payment.maxAmount',

  // ── [P4] Expenses and procurement. New keys are added in this one block.
  // An expense above this amount (MWK) needs its receipt or invoice before it can be approved (A1-F8, EV-A).
  FINANCE_EXPENSE_EVIDENCE_THRESHOLD: 'finance.expense.evidenceThreshold',
  // A payment voucher above this amount (MWK) waits for High Rank. 0 = every payment needs one approver (OQ-05, D-18).
  FINANCE_EXPENSE_PAYMENT_APPROVAL_THRESHOLD: 'finance.expensePayment.approvalThreshold',
  // Three-way match tolerances (percent) for supplier invoices: how far the invoiced quantity and price may differ from what was
  // received and ordered before the invoice is DISPUTED instead of MATCHED.
  PROCUREMENT_MATCH_QTY_TOLERANCE_PERCENT: 'procurement.match.qtyTolerancePercent',
  PROCUREMENT_MATCH_PRICE_TOLERANCE_PERCENT: 'procurement.match.priceTolerancePercent',
  // Advances to a supplier against one purchase order may total at most this percent of the order's value (A1-EV-B).
  ASSETS_ADVANCE_MAX_PERCENT_OF_ORDER: 'assets.advance.maxPercentOfRequest',

  // ── [P7] Cash control. New keys are added in this one block.
  // A transfer between payment accounts above this amount (MWK) waits for High Rank. 0 = every transfer (OQ-05, D-18).
  FINANCE_TRANSFER_APPROVAL_THRESHOLD: 'finance.transfer.approvalThreshold',
  // [P7-02] How many days apart a statement line and a recorded movement may be and still match on amount (Part 4 §11.3).
  RECONCILIATION_MATCH_DATE_WINDOW_DAYS: 'reconciliation.matchDateWindowDays',

  // ── Library
  LIBRARY_LOAN_PERIOD_STUDENT:    'library_loan_period_student',
  LIBRARY_LOAN_PERIOD_STAFF:      'library_loan_period_staff',
  LIBRARY_MAX_BOOKS_STUDENT:      'library_max_books_student',
  LIBRARY_MAX_BOOKS_STAFF:        'library_max_books_staff',
  LIBRARY_FINE_PER_DAY:           'library_fine_per_day',
  LIBRARY_FINE_GRACE_DAYS:        'library_fine_grace_days',
  LIBRARY_REMINDER_DAYS_BEFORE:   'library_reminder_days_before',
  // [P6-02] Finance may take a library fine in parts (SM-12), and what a borrower is told about how to pay.
  LIBRARY_FINES_ALLOW_PARTIAL:    'library.fines.allowPartialPayment',
  LIBRARY_FINES_PAY_INSTRUCTIONS: 'library.fines.payInstructions',

  // ── HR — leave entitlements (days per year)
  HR_MAX_CONCURRENT_LEAVE_PCT:    'hr_max_concurrent_leave_pct',
  HR_ANNUAL_LEAVE_DAYS:           'hr_annual_leave_days',
  HR_SICK_LEAVE_DAYS:             'hr_sick_leave_days',
  HR_MATERNITY_LEAVE_DAYS:        'hr_maternity_leave_days',
  HR_PATERNITY_LEAVE_DAYS:        'hr_paternity_leave_days',
  HR_STUDY_LEAVE_DAYS:            'hr_study_leave_days',
  HR_EMERGENCY_LEAVE_DAYS:        'hr_emergency_leave_days',
  HR_SICK_HALF_PAY_DAYS:          'hr_sick_half_pay_days',
  HR_LEAVE_PAY_PERCENT:           'hr_leave_pay_percent',

  // ── HR — contract management
  HR_CONTRACT_EXPIRY_LOOKAHEAD_DAYS: 'hr_contract_expiry_lookahead_days',
  // Compulsory retirement age in years. Retirement dates are COMPUTED from
  // staff date of birth + this value, never stored per person, so changing the
  // policy value moves every staff member's date at once.
  HR_RETIREMENT_AGE:              'hr_retirement_age',

  // ── ID numbers — how new employee and student registration numbers are laid out
  // (e.g. 'EMP-{YYYY}-000'). The last run of zeros is the running number. See
  // constants/malawi/registration.ts. Only new records follow a changed format.
  HR_EMPLOYEE_NO_FORMAT:          'hr_employee_no_format',
  STUDENT_REGISTRATION_NO_FORMAT: 'student_registration_no_format',

  // ── HR — department & job title taxonomy (production fix, 2026-07-27)
  HR_DEPARTMENT_TITLES:           'hr_department_titles',

  // ── Security — session
  SESSION_TIMEOUT_STUDENT_MINS:   'session_timeout_student_mins',
  SESSION_TIMEOUT_STAFF_MINS:     'session_timeout_staff_mins',
  MAX_LOGIN_ATTEMPTS:             'max_login_attempts',
  LOCKOUT_DURATION_MINS:          'lockout_duration_mins',

  // ── System
  APP_MAINTENANCE_MODE:           'app_maintenance_mode',
  APP_TIMEZONE:                   'app_timezone',
  APP_CURRENCY:                   'app_currency',
  APP_CURRENCY_LOCALE:            'app_currency_locale',
} as const

/** Union type of all setting key strings. */
export type SettingKey = typeof SETTING_KEYS[keyof typeof SETTING_KEYS]

// ─────────────────────────────────────────────────────────
//  FINANCE v2 ROLLOUT FLAGS  (Finance Hardening Plan, D-28)
// ─────────────────────────────────────────────────────────

/** Module → the SETTING_KEYS entry holding its `finance.v2.<module>` flag. */
export const FINANCE_V2_FLAG_KEYS = {
  ledgerEngine:     SETTING_KEYS.FINANCE_V2_LEDGER_ENGINE,
  accountsRegistry: SETTING_KEYS.FINANCE_V2_ACCOUNTS_REGISTRY,
  receivables:      SETTING_KEYS.FINANCE_V2_RECEIVABLES,
  expenses:         SETTING_KEYS.FINANCE_V2_EXPENSES,
  payroll:          SETTING_KEYS.FINANCE_V2_PAYROLL,
  loans:            SETTING_KEYS.FINANCE_V2_LOANS,
  fines:            SETTING_KEYS.FINANCE_V2_FINES,
  reconciliation:   SETTING_KEYS.FINANCE_V2_RECONCILIATION,
  reports:          SETTING_KEYS.FINANCE_V2_REPORTS,
  permissions:      SETTING_KEYS.FINANCE_V2_PERMISSIONS,
} as const

export type FinanceV2Module = keyof typeof FINANCE_V2_FLAG_KEYS

/** Display order for the Feature rollout screen (matches Part 4 §1.8, then permissions). */
export const FINANCE_V2_MODULES = Object.keys(FINANCE_V2_FLAG_KEYS) as FinanceV2Module[]

/** [P3-01, D-01b] When an invoice's fees become revenue: at the term start (deferred until then) or when invoiced. */
export const REVENUE_RECOGNITION_MODES = ['TERM_START', 'ON_INVOICE'] as const
export type RevenueRecognitionMode = (typeof REVENUE_RECOGNITION_MODES)[number]

/** One pending request to switch a module's flag on or off. */
export interface FinanceV2Proposal {
  module: FinanceV2Module
  /** The state being requested. */
  enabled: boolean
  reason: string
  proposedByUid: string
  proposedAt: string // ISO-8601
}

/** At most one pending proposal per module. */
export type FinanceV2Proposals = Partial<Record<FinanceV2Module, FinanceV2Proposal>>

// ─────────────────────────────────────────────────────────
//  SETTING CATEGORIES
//  Matches the category strings stored in system_settings.category.
// ─────────────────────────────────────────────────────────

export const SETTING_CATEGORIES = {
  ACADEMIC:       'academic',
  SCHOOL_IDENTITY:'school_identity',
  EXAM:           'exam',
  FINANCE:        'finance',
  LIBRARY:        'library',
  HR:             'hr',
  SECURITY:       'security',
  SYSTEM:         'system',
} as const

export type SettingCategory = typeof SETTING_CATEGORIES[keyof typeof SETTING_CATEGORIES]

// ─────────────────────────────────────────────────────────
//  SETTING VALUE MAP
//  Maps every SettingKey to its precise TypeScript value type.
//  This enables type-safe get<K>(key: K): Promise<SettingValueMap[K]>
//  in the service and hooks.
// ─────────────────────────────────────────────────────────

export interface SettingValueMap {
  // ── Academic
  readonly [SETTING_KEYS.CURRENT_ACADEMIC_YEAR]: string     // "2025/2026"
  readonly [SETTING_KEYS.CURRENT_TERM]:          1 | 2 | 3
  readonly [SETTING_KEYS.TERM1_START]:           string     // "YYYY-MM-DD"
  readonly [SETTING_KEYS.TERM1_END]:             string
  readonly [SETTING_KEYS.TERM2_START]:           string
  readonly [SETTING_KEYS.TERM2_END]:             string
  readonly [SETTING_KEYS.TERM3_START]:           string
  readonly [SETTING_KEYS.TERM3_END]:             string

  // ── School identity
  readonly [SETTING_KEYS.SCHOOL_NAME]:           string
  readonly [SETTING_KEYS.SCHOOL_SLOGAN]:         string
  readonly [SETTING_KEYS.SCHOOL_SYSTEM_TAGLINE]: string
  readonly [SETTING_KEYS.SCHOOL_HERO_SUBTITLE]:  string
  readonly [SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM]: LeadershipMember[]
  readonly [SETTING_KEYS.SCHOOL_DISCOVER_CARDS]: DiscoverCardImage[]
  readonly [SETTING_KEYS.SOCIAL_FACEBOOK_URL]:  string
  readonly [SETTING_KEYS.SOCIAL_TWITTER_URL]:   string
  readonly [SETTING_KEYS.SOCIAL_INSTAGRAM_URL]: string
  readonly [SETTING_KEYS.SOCIAL_YOUTUBE_URL]:   string
  readonly [SETTING_KEYS.SOCIAL_LINKEDIN_URL]:  string
  readonly [SETTING_KEYS.SCHOOL_VISION]:         string
  readonly [SETTING_KEYS.SCHOOL_MISSION]:        string
  readonly [SETTING_KEYS.SCHOOL_CORE_VALUES]:    string[]   // list of short value statements
  readonly [SETTING_KEYS.SCHOOL_ADDRESS]:        string
  readonly [SETTING_KEYS.SCHOOL_PHONE]:          string
  readonly [SETTING_KEYS.SCHOOL_EMAIL]:          string
  readonly [SETTING_KEYS.SCHOOL_WEBSITE]:        string
  readonly [SETTING_KEYS.SCHOOL_FOUNDED_YEAR]:   number
  readonly [SETTING_KEYS.SCHOOL_LOGO_URL]:       string  // data: URI, /api/files/<id> path or https URL of the logo, '' if none uploaded

  // ── Exam and grading
  readonly [SETTING_KEYS.EXAM_PASS_MARK_THRESHOLD]: number  // whole-number percent, default 35
  readonly [SETTING_KEYS.EXAM_MANEB_CENTRE_NUMBER]: string
  readonly [SETTING_KEYS.EXAM_MANEB_CENTRE_NAME]:   string
  readonly [SETTING_KEYS.EXAM_MANEB_REG_DEADLINE]:  string  // "YYYY-MM-DD"
  // Continuous assessment. When EXAM_CA_AGGREGATE_ENABLED is true, the end-of-term
  // mark of every subject = sum of (CA_i score% x EXAM_CA_WEIGHTS[i]) + (end-of-term
  // exam score% x (100 - sum(EXAM_CA_WEIGHTS))). EXAM_CA_WEIGHTS has exactly
  // EXAM_CA_COUNT whole-number entries (percent of the FINAL term mark).
  readonly [SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED]: boolean
  readonly [SETTING_KEYS.EXAM_CA_COUNT]:             number    // 1-10, default 2
  readonly [SETTING_KEYS.EXAM_CA_WEIGHTS]:           number[]  // length === EXAM_CA_COUNT, default [15, 15]

  // ── Promotion
  readonly [SETTING_KEYS.PROMOTION_MIN_AVERAGE]:      number  // percent, default 35
  readonly [SETTING_KEYS.PROMOTION_REQUIRED_PASSES]:  number  // subject count, default 5

  // ── Student risk thresholds — the boundaries riskService.ts's
  // assessStudentRisk() checks (percentages except subject-fail counts)
  readonly [SETTING_KEYS.RISK_FEE_DEBT_HIGH]:        number  // % balance remaining, default 70
  readonly [SETTING_KEYS.RISK_FEE_DEBT_MEDIUM]:      number  // % balance remaining, default 40
  readonly [SETTING_KEYS.RISK_ABSENCE_HIGH]:         number  // % absent, default 25
  readonly [SETTING_KEYS.RISK_ABSENCE_MEDIUM]:       number  // % absent, default 15
  readonly [SETTING_KEYS.RISK_SUBJECT_FAILS_HIGH]:   number  // subject count, default 4
  readonly [SETTING_KEYS.RISK_SUBJECT_FAILS_MEDIUM]: number  // subject count, default 2
  readonly [SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_HIGH]:   number  // days a book is overdue, default 30
  readonly [SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_MEDIUM]: number  // days a book is overdue, default 14
  readonly [SETTING_KEYS.RISK_LIBRARY_FINES_MEDIUM]:        number  // MWK of unpaid library fines, default 5000

  // ── Finance — fees
  readonly [SETTING_KEYS.FINANCE_LATE_PENALTY_PER_DAY]:    number  // MWK
  readonly [SETTING_KEYS.FINANCE_LATE_PENALTY_GRACE_DAYS]: number  // days
  readonly [SETTING_KEYS.FINANCE_INSTALLMENT_OPTIONS]:     InstallmentOption[]

  // ── Finance — payroll
  readonly [SETTING_KEYS.FINANCE_PAYROLL_RUN_DAY]:   number        // 1–28
  readonly [SETTING_KEYS.FINANCE_PENSION_PERCENT]:   number        // percentage
  readonly [SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT]: number // [P5-01] percentage of gross
  readonly [SETTING_KEYS.LIBRARY_FINES_STAFF_PAYROLL_DEDUCTION_ENABLED]: boolean // [P5-08]
  readonly [SETTING_KEYS.LIBRARY_FINES_MAX_DEDUCTION_PERCENT_OF_NET]: number     // [P5-08] percentage of net pay
  readonly [SETTING_KEYS.FINANCE_PAYE_BRACKETS]:     PayeBracket[]
  readonly [SETTING_KEYS.STAFF_LOAN_INTEREST_RATE]:  number // annual percentage
  readonly [SETTING_KEYS.RECEIPT_PREFIX]:            string
  readonly [SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH]: number // 1–12
  // [P4] Expenses and procurement
  readonly [SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD]: number // MWK; an expense above it needs evidence
  readonly [SETTING_KEYS.FINANCE_EXPENSE_PAYMENT_APPROVAL_THRESHOLD]: number // MWK; a payment above it needs approval
  readonly [SETTING_KEYS.PROCUREMENT_MATCH_QTY_TOLERANCE_PERCENT]: number // %
  readonly [SETTING_KEYS.PROCUREMENT_MATCH_PRICE_TOLERANCE_PERCENT]: number // %
  readonly [SETTING_KEYS.ASSETS_ADVANCE_MAX_PERCENT_OF_ORDER]: number // %
  // [P7] Cash control
  readonly [SETTING_KEYS.FINANCE_TRANSFER_APPROVAL_THRESHOLD]: number // MWK; a transfer above it needs approval
  readonly [SETTING_KEYS.RECONCILIATION_MATCH_DATE_WINDOW_DAYS]: number // days

  // ── Finance — v2 rollout flags
  readonly [SETTING_KEYS.FINANCE_V2_LEDGER_ENGINE]:     boolean
  readonly [SETTING_KEYS.FINANCE_V2_ACCOUNTS_REGISTRY]: boolean
  readonly [SETTING_KEYS.FINANCE_V2_RECEIVABLES]:       boolean
  readonly [SETTING_KEYS.FINANCE_V2_EXPENSES]:          boolean
  readonly [SETTING_KEYS.FINANCE_V2_PAYROLL]:           boolean
  readonly [SETTING_KEYS.FINANCE_V2_LOANS]:             boolean
  readonly [SETTING_KEYS.FINANCE_V2_FINES]:             boolean
  readonly [SETTING_KEYS.FINANCE_V2_RECONCILIATION]:    boolean
  readonly [SETTING_KEYS.FINANCE_V2_REPORTS]:           boolean
  readonly [SETTING_KEYS.FINANCE_V2_PERMISSIONS]:       boolean
  readonly [SETTING_KEYS.FINANCE_V2_PROPOSALS]:         FinanceV2Proposals
  // [P3] Receivables settings
  readonly [SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE]:  RevenueRecognitionMode
  readonly [SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS]: number   // days; a payment older than this needs High Rank
  readonly [SETTING_KEYS.FINANCE_PAYMENT_MAX_AMOUNT]:        number   // MWK; the largest single payment the desk can record

  // ── Library
  readonly [SETTING_KEYS.LIBRARY_LOAN_PERIOD_STUDENT]:  number  // days
  readonly [SETTING_KEYS.LIBRARY_LOAN_PERIOD_STAFF]:    number
  readonly [SETTING_KEYS.LIBRARY_MAX_BOOKS_STUDENT]:    number
  readonly [SETTING_KEYS.LIBRARY_MAX_BOOKS_STAFF]:      number
  readonly [SETTING_KEYS.LIBRARY_FINE_PER_DAY]:         number  // MWK
  readonly [SETTING_KEYS.LIBRARY_FINE_GRACE_DAYS]:      number
  readonly [SETTING_KEYS.LIBRARY_REMINDER_DAYS_BEFORE]: number
  readonly [SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL]:  boolean
  readonly [SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS]: string

  // ── HR
  readonly [SETTING_KEYS.HR_MAX_CONCURRENT_LEAVE_PCT]: number  // percent 0–100
  readonly [SETTING_KEYS.HR_ANNUAL_LEAVE_DAYS]:        number
  readonly [SETTING_KEYS.HR_SICK_LEAVE_DAYS]:          number
  readonly [SETTING_KEYS.HR_MATERNITY_LEAVE_DAYS]:     number
  readonly [SETTING_KEYS.HR_PATERNITY_LEAVE_DAYS]:     number
  readonly [SETTING_KEYS.HR_STUDY_LEAVE_DAYS]:         number
  readonly [SETTING_KEYS.HR_EMERGENCY_LEAVE_DAYS]:     number
  readonly [SETTING_KEYS.HR_SICK_HALF_PAY_DAYS]:       number
  readonly [SETTING_KEYS.HR_LEAVE_PAY_PERCENT]:        LeavePayPercent
  readonly [SETTING_KEYS.HR_CONTRACT_EXPIRY_LOOKAHEAD_DAYS]: number  // days
  readonly [SETTING_KEYS.HR_RETIREMENT_AGE]: number                   // years
  readonly [SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT]: string
  readonly [SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT]: string
  readonly [SETTING_KEYS.HR_DEPARTMENT_TITLES]: DepartmentTitles

  // ── Security
  readonly [SETTING_KEYS.SESSION_TIMEOUT_STUDENT_MINS]: number
  readonly [SETTING_KEYS.SESSION_TIMEOUT_STAFF_MINS]:   number
  readonly [SETTING_KEYS.MAX_LOGIN_ATTEMPTS]:           number
  readonly [SETTING_KEYS.LOCKOUT_DURATION_MINS]:        number

  // ── System
  readonly [SETTING_KEYS.APP_MAINTENANCE_MODE]:  boolean
  readonly [SETTING_KEYS.APP_TIMEZONE]:          string   // "Africa/Blantyre"
  readonly [SETTING_KEYS.APP_CURRENCY]:          string   // "MWK"
  readonly [SETTING_KEYS.APP_CURRENCY_LOCALE]:   string   // "en-MW"
}

// ─────────────────────────────────────────────────────────
//  SETTING METADATA
//  Describes each setting: category, public visibility,
//  description, and default value.
//  Used by: settingsService (seeding, cache TTL), settings UI
// ─────────────────────────────────────────────────────────

export interface SettingMeta<K extends SettingKey = SettingKey> {
  key: K
  category: SettingCategory
  /** Readable by any authenticated user without special permission. */
  isPublic: boolean
  description: string
  defaultValue: SettingValueMap[K]
}

export const SETTING_META: { readonly [K in SettingKey]: SettingMeta<K> } = {
  // ── Academic
  [SETTING_KEYS.CURRENT_ACADEMIC_YEAR]: {
    key: SETTING_KEYS.CURRENT_ACADEMIC_YEAR,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'The currently active academic year in "YYYY/YYYY" format.',
    defaultValue: DEFAULT_ACADEMIC_YEAR,
  },
  [SETTING_KEYS.CURRENT_TERM]: {
    key: SETTING_KEYS.CURRENT_TERM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'The currently active term (1, 2, or 3).',
    defaultValue: DEFAULT_TERM_NUMBER,
  },
  [SETTING_KEYS.TERM1_START]: {
    key: SETTING_KEYS.TERM1_START,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 1 start date (ISO date YYYY-MM-DD). Malawi: typically September.',
    defaultValue: DEFAULT_TERM_DATES[0]!.start,
  },
  [SETTING_KEYS.TERM1_END]: {
    key: SETTING_KEYS.TERM1_END,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 1 end date (ISO date YYYY-MM-DD). Malawi: typically early December.',
    defaultValue: DEFAULT_TERM_DATES[0]!.end,
  },
  [SETTING_KEYS.TERM2_START]: {
    key: SETTING_KEYS.TERM2_START,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 2 start date. Malawi: typically January.',
    defaultValue: DEFAULT_TERM_DATES[1]!.start,
  },
  [SETTING_KEYS.TERM2_END]: {
    key: SETTING_KEYS.TERM2_END,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 2 end date. Malawi: typically April.',
    defaultValue: DEFAULT_TERM_DATES[1]!.end,
  },
  [SETTING_KEYS.TERM3_START]: {
    key: SETTING_KEYS.TERM3_START,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 3 start date. Malawi: typically May.',
    defaultValue: DEFAULT_TERM_DATES[2]!.start,
  },
  [SETTING_KEYS.TERM3_END]: {
    key: SETTING_KEYS.TERM3_END,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: true,
    description: 'Term 3 end date. Malawi: typically late July.',
    defaultValue: DEFAULT_TERM_DATES[2]!.end,
  },

  // ── School identity
  [SETTING_KEYS.SCHOOL_NAME]: {
    key: SETTING_KEYS.SCHOOL_NAME,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Full official name of the school.',
    defaultValue: 'Secondary School Management System',
  },
  [SETTING_KEYS.SCHOOL_SLOGAN]: {
    key: SETTING_KEYS.SCHOOL_SLOGAN,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'School motto or slogan displayed on the landing page.',
    defaultValue: 'Excellence in Education',
  },
  [SETTING_KEYS.SCHOOL_SYSTEM_TAGLINE]: {
    key: SETTING_KEYS.SCHOOL_SYSTEM_TAGLINE,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Sub-headline shown under the school name in the site header and hero (e.g. "Secondary School Management System").',
    defaultValue: 'Secondary School Management System',
  },
  [SETTING_KEYS.SCHOOL_HERO_SUBTITLE]: {
    key: SETTING_KEYS.SCHOOL_HERO_SUBTITLE,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'The tagline shown beneath the hero headline on the landing page (e.g. "Excellence in Education — from Form 1 through MSCE.").',
    defaultValue: 'Excellence in Education — from Form 1 through MSCE.',
  },
  [SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM]: {
    key: SETTING_KEYS.SCHOOL_LEADERSHIP_TEAM,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Public leadership/management team listing shown on the Discover -> Leadership page.',
    defaultValue: [],
  },
  [SETTING_KEYS.SCHOOL_DISCOVER_CARDS]: {
    key: SETTING_KEYS.SCHOOL_DISCOVER_CARDS,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Preview photos for the four Discover-section cards (Leadership/Academics/Student Life/Admissions) on the public landing page.',
    defaultValue: [],
  },
  [SETTING_KEYS.SOCIAL_FACEBOOK_URL]: {
    key: SETTING_KEYS.SOCIAL_FACEBOOK_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Facebook page URL for the footer social icon. Leave blank to hide the icon.',
    defaultValue: '',
  },
  [SETTING_KEYS.SOCIAL_TWITTER_URL]: {
    key: SETTING_KEYS.SOCIAL_TWITTER_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Twitter/X profile URL for the footer social icon. Leave blank to hide the icon.',
    defaultValue: '',
  },
  [SETTING_KEYS.SOCIAL_INSTAGRAM_URL]: {
    key: SETTING_KEYS.SOCIAL_INSTAGRAM_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Instagram profile URL for the footer social icon. Leave blank to hide the icon.',
    defaultValue: '',
  },
  [SETTING_KEYS.SOCIAL_YOUTUBE_URL]: {
    key: SETTING_KEYS.SOCIAL_YOUTUBE_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'YouTube channel URL for the footer social icon. Leave blank to hide the icon.',
    defaultValue: '',
  },
  [SETTING_KEYS.SOCIAL_LINKEDIN_URL]: {
    key: SETTING_KEYS.SOCIAL_LINKEDIN_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'LinkedIn page URL for the footer social icon. Leave blank to hide the icon.',
    defaultValue: '',
  },
  [SETTING_KEYS.SCHOOL_VISION]: {
    key: SETTING_KEYS.SCHOOL_VISION,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'School vision statement.',
    defaultValue: 'To be a centre of excellence that nurtures well-rounded individuals.',
  },
  [SETTING_KEYS.SCHOOL_MISSION]: {
    key: SETTING_KEYS.SCHOOL_MISSION,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'School mission statement.',
    defaultValue: 'To provide quality education through innovative teaching and a supportive environment.',
  },
  [SETTING_KEYS.SCHOOL_CORE_VALUES]: {
    key: SETTING_KEYS.SCHOOL_CORE_VALUES,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'List of core values displayed on the explore page.',
    defaultValue: ['Integrity', 'Excellence', 'Respect', 'Responsibility', 'Innovation'],
  },
  [SETTING_KEYS.SCHOOL_ADDRESS]: {
    key: SETTING_KEYS.SCHOOL_ADDRESS,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Physical address of the school.',
    defaultValue: 'P.O. Box 1, Blantyre, Malawi',
  },
  [SETTING_KEYS.SCHOOL_PHONE]: {
    key: SETTING_KEYS.SCHOOL_PHONE,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Main contact phone number (with country code).',
    defaultValue: '+265 1 000 000',
  },
  [SETTING_KEYS.SCHOOL_EMAIL]: {
    key: SETTING_KEYS.SCHOOL_EMAIL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Main contact email address.',
    defaultValue: 'info@school.mw',
  },
  [SETTING_KEYS.SCHOOL_WEBSITE]: {
    key: SETTING_KEYS.SCHOOL_WEBSITE,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'School website URL.',
    defaultValue: 'https://school.mw',
  },
  [SETTING_KEYS.SCHOOL_FOUNDED_YEAR]: {
    key: SETTING_KEYS.SCHOOL_FOUNDED_YEAR,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Year the school was established.',
    defaultValue: 1990,
  },
  [SETTING_KEYS.SCHOOL_LOGO_URL]: {
    key: SETTING_KEYS.SCHOOL_LOGO_URL,
    category: SETTING_CATEGORIES.SCHOOL_IDENTITY,
    isPublic: true,
    description: 'Logo for the school crest, shown on report cards and transcripts: a data: URI, an /api/files/<id> path or an https URL. Empty until one is set.',
    defaultValue: '',
  },

  // ── Exam and grading
  [SETTING_KEYS.EXAM_PASS_MARK_THRESHOLD]: {
    key: SETTING_KEYS.EXAM_PASS_MARK_THRESHOLD,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Minimum percentage required to pass any internal exam. MANEB standard is 35%.',
    defaultValue: 35,
  },
  [SETTING_KEYS.EXAM_MANEB_CENTRE_NUMBER]: {
    key: SETTING_KEYS.EXAM_MANEB_CENTRE_NUMBER,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Official MANEB examination centre number assigned to the school.',
    defaultValue: '',
  },
  [SETTING_KEYS.EXAM_MANEB_CENTRE_NAME]: {
    key: SETTING_KEYS.EXAM_MANEB_CENTRE_NAME,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Official MANEB examination centre name as registered with MANEB.',
    defaultValue: '',
  },
  [SETTING_KEYS.EXAM_MANEB_REG_DEADLINE]: {
    key: SETTING_KEYS.EXAM_MANEB_REG_DEADLINE,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'MANEB candidate registration deadline for the current academic year (ISO date).',
    defaultValue: `${parseAcademicYear(DEFAULT_ACADEMIC_YEAR).endYear}-03-31`,
  },

  [SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED]: {
    key: SETTING_KEYS.EXAM_CA_AGGREGATE_ENABLED,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Whether continuous assessments are aggregated into the end-of-term result. When off, the term result is the end-of-term exam alone.',
    defaultValue: false,
  },
  [SETTING_KEYS.EXAM_CA_COUNT]: {
    key: SETTING_KEYS.EXAM_CA_COUNT,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Number of continuous assessments per subject per term (used only when CA aggregation is on).',
    defaultValue: 2,
  },
  [SETTING_KEYS.EXAM_CA_WEIGHTS]: {
    key: SETTING_KEYS.EXAM_CA_WEIGHTS,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Whole-number percent of the final term mark contributed by each continuous assessment, in order (CA 1, CA 2, ...). The end-of-term exam carries the remainder to 100.',
    defaultValue: [15, 15],
  },

  // ── Promotion
  [SETTING_KEYS.PROMOTION_MIN_AVERAGE]: {
    key: SETTING_KEYS.PROMOTION_MIN_AVERAGE,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Minimum annual average percentage a student must achieve to be promoted.',
    defaultValue: 35,
  },
  [SETTING_KEYS.PROMOTION_REQUIRED_PASSES]: {
    key: SETTING_KEYS.PROMOTION_REQUIRED_PASSES,
    category: SETTING_CATEGORIES.EXAM,
    isPublic: false,
    description: 'Minimum number of subjects a student must pass to be promoted to the next form.',
    defaultValue: 5,
  },

  // ── Student risk thresholds
  [SETTING_KEYS.RISK_FEE_DEBT_HIGH]: {
    key: SETTING_KEYS.RISK_FEE_DEBT_HIGH,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Fee balance remaining (% of total) above which a student is flagged HIGH risk.',
    defaultValue: 70,
  },
  [SETTING_KEYS.RISK_FEE_DEBT_MEDIUM]: {
    key: SETTING_KEYS.RISK_FEE_DEBT_MEDIUM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Fee balance remaining (% of total) above which a student is flagged MEDIUM risk.',
    defaultValue: 40,
  },
  [SETTING_KEYS.RISK_ABSENCE_HIGH]: {
    key: SETTING_KEYS.RISK_ABSENCE_HIGH,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Absence rate (%) above which a student is flagged HIGH risk.',
    defaultValue: 25,
  },
  [SETTING_KEYS.RISK_ABSENCE_MEDIUM]: {
    key: SETTING_KEYS.RISK_ABSENCE_MEDIUM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Absence rate (%) above which a student is flagged MEDIUM risk.',
    defaultValue: 15,
  },
  [SETTING_KEYS.RISK_SUBJECT_FAILS_HIGH]: {
    key: SETTING_KEYS.RISK_SUBJECT_FAILS_HIGH,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Number of failed subjects above which a student is flagged HIGH risk.',
    defaultValue: 4,
  },
  [SETTING_KEYS.RISK_SUBJECT_FAILS_MEDIUM]: {
    key: SETTING_KEYS.RISK_SUBJECT_FAILS_MEDIUM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Number of failed subjects at or above which a student is flagged MEDIUM risk.',
    defaultValue: 2,
  },
  [SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_HIGH]: {
    key: SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_HIGH,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Days a library book may be overdue (or any lost book) before the library factor of a student\'s risk is HIGH severity.',
    defaultValue: 30,
  },
  [SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_MEDIUM]: {
    key: SETTING_KEYS.RISK_LIBRARY_OVERDUE_DAYS_MEDIUM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Days a library book may be overdue before the library factor of a student\'s risk is MEDIUM severity.',
    defaultValue: 14,
  },
  [SETTING_KEYS.RISK_LIBRARY_FINES_MEDIUM]: {
    key: SETTING_KEYS.RISK_LIBRARY_FINES_MEDIUM,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Unpaid library fines (MWK) at or above which the library factor of a student\'s risk is MEDIUM severity.',
    defaultValue: 5000,
  },

  // ── Finance — fees and penalties
  [SETTING_KEYS.FINANCE_LATE_PENALTY_PER_DAY]: {
    key: SETTING_KEYS.FINANCE_LATE_PENALTY_PER_DAY,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Late fee penalty applied per day after the grace period expires (MWK).',
    defaultValue: 500,
  },
  [SETTING_KEYS.FINANCE_LATE_PENALTY_GRACE_DAYS]: {
    key: SETTING_KEYS.FINANCE_LATE_PENALTY_GRACE_DAYS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Number of days after fee due date before daily penalty starts accruing.',
    defaultValue: 7,
  },
  [SETTING_KEYS.FINANCE_INSTALLMENT_OPTIONS]: {
    key: SETTING_KEYS.FINANCE_INSTALLMENT_OPTIONS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Available installment count options when creating a payment plan for a student.',
    defaultValue: [2, 3, 4],
  },

  // ── Finance — payroll
  [SETTING_KEYS.FINANCE_PAYROLL_RUN_DAY]: {
    key: SETTING_KEYS.FINANCE_PAYROLL_RUN_DAY,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Day of the month (1–28) on which monthly payroll is processed.',
    defaultValue: 25,
  },
  [SETTING_KEYS.FINANCE_PENSION_PERCENT]: {
    key: SETTING_KEYS.FINANCE_PENSION_PERCENT,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Employee pension contribution as a percentage of gross salary.',
    defaultValue: 5,
  },
  // [P5-01] The employer's pension contribution, as a percentage of each staff member's gross pay. It is booked as an
  // employer cost and owed to the pension body. Default 0: nothing is booked until Finance sets the rate (OQ-06).
  [SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT]: {
    key: SETTING_KEYS.FINANCE_EMPLOYER_PENSION_PERCENT,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Employer pension contribution as a percentage of gross salary. The Pensions Act 2023 minimum is 10. 0 = none booked.',
    defaultValue: 10, // [I-313] Pensions Act No. 6 of 2023: employer 10%, employee 5%
  },
  // [P5-08] Salary deduction for library fines (D-23). The owner decided it stays OFF (OQ-12); nothing reads it while off.
  [SETTING_KEYS.LIBRARY_FINES_STAFF_PAYROLL_DEDUCTION_ENABLED]: {
    key: SETTING_KEYS.LIBRARY_FINES_STAFF_PAYROLL_DEDUCTION_ENABLED,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Allow a staff member\'s library fine to be taken from their salary, with their recorded consent and HR approval. Off.',
    defaultValue: false,
  },
  [SETTING_KEYS.LIBRARY_FINES_MAX_DEDUCTION_PERCENT_OF_NET]: {
    key: SETTING_KEYS.LIBRARY_FINES_MAX_DEDUCTION_PERCENT_OF_NET,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'The most that library fines may take from one month\'s net pay, as a percentage of it.',
    defaultValue: 10,
  },
  [SETTING_KEYS.FINANCE_PAYE_BRACKETS]: {
    key: SETTING_KEYS.FINANCE_PAYE_BRACKETS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'PAYE income tax brackets. Each bracket defines an annual income range and tax rate — payroll annualizes the monthly gross, applies these bracket-by-bracket, then divides by 12 (see payrollService.ts\'s calculateMonthlyPAYE()). Verify with MRA annually.',
    defaultValue: DEFAULT_PAYE_BRACKETS.brackets,
  },
  [SETTING_KEYS.STAFF_LOAN_INTEREST_RATE]: {
    key: SETTING_KEYS.STAFF_LOAN_INTEREST_RATE,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Annual interest rate (%) applied to new staff loans. 0 = interest-free.',
    defaultValue: 0,
  },
  [SETTING_KEYS.RECEIPT_PREFIX]: {
    key: SETTING_KEYS.RECEIPT_PREFIX,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Prefix prepended to every generated payment receipt number.',
    defaultValue: 'RCP',
  },

  [SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH]: {
    key: SETTING_KEYS.FINANCE_FISCAL_YEAR_START_MONTH,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Month (1-12) the fiscal year starts in. Fixed once the first financial periods are generated.',
    defaultValue: 1,
  },

  // [P4] Expenses and procurement
  [SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD]: {
    key: SETTING_KEYS.FINANCE_EXPENSE_EVIDENCE_THRESHOLD,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'An expense above this amount (MWK) needs a receipt or supplier invoice attached before it can be approved. Applies while finance.v2.expenses is ON. Proposed default 50,000 (not yet confirmed by the owner).',
    defaultValue: 50000,
  },
  [SETTING_KEYS.FINANCE_EXPENSE_PAYMENT_APPROVAL_THRESHOLD]: {
    key: SETTING_KEYS.FINANCE_EXPENSE_PAYMENT_APPROVAL_THRESHOLD,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'A payment voucher above this amount (MWK) waits for High Rank to approve it before money is booked as paid; the person who prepared it cannot approve it. 0 means every payment needs one approver (the owner\'s answer to OQ-05); a higher number lets small payments through and is how a second-approval limit can be added later (D-18). Applies while finance.v2.expenses is ON.',
    defaultValue: 0,
  },
  // [P7] Cash control
  [SETTING_KEYS.FINANCE_TRANSFER_APPROVAL_THRESHOLD]: {
    key: SETTING_KEYS.FINANCE_TRANSFER_APPROVAL_THRESHOLD,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'A transfer between two payment accounts above this amount (MWK) waits for High Rank to approve it before money is moved; the person who started it cannot approve it. 0 means every transfer needs one approver (the owner\'s answer to OQ-05). Applies while finance.v2.reconciliation is ON.',
    defaultValue: 0,
  },
  [SETTING_KEYS.RECONCILIATION_MATCH_DATE_WINDOW_DAYS]: {
    key: SETTING_KEYS.RECONCILIATION_MATCH_DATE_WINDOW_DAYS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'When a statement line has no matching reference, it is matched on amount only to a movement dated within this many days of it. Applies while finance.v2.reconciliation is ON.',
    defaultValue: 3,
  },
  [SETTING_KEYS.PROCUREMENT_MATCH_QTY_TOLERANCE_PERCENT]: {
    key: SETTING_KEYS.PROCUREMENT_MATCH_QTY_TOLERANCE_PERCENT,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'How many percent the quantity on a supplier invoice may exceed what was received and accepted (and not yet invoiced) before the invoice is DISPUTED. Proposed default 0 (strict); the owner has not given a figure.',
    defaultValue: 0,
  },
  [SETTING_KEYS.PROCUREMENT_MATCH_PRICE_TOLERANCE_PERCENT]: {
    key: SETTING_KEYS.PROCUREMENT_MATCH_PRICE_TOLERANCE_PERCENT,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'How many percent the unit price on a supplier invoice may differ from the price on the purchase order before the invoice is DISPUTED. Proposed default 0 (strict); the owner has not given a figure.',
    defaultValue: 0,
  },

  [SETTING_KEYS.ASSETS_ADVANCE_MAX_PERCENT_OF_ORDER]: {
    key: SETTING_KEYS.ASSETS_ADVANCE_MAX_PERCENT_OF_ORDER,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Advances paid to a supplier against one purchase order may add up to at most this percent of the order\'s value. Proposed default 100 (the whole order); the owner has not given a figure. Advances not tied to an order have no cap.',
    defaultValue: 100,
  },

  [SETTING_KEYS.FINANCE_V2_LEDGER_ENGINE]: {
    key: SETTING_KEYS.FINANCE_V2_LEDGER_ENGINE,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.ledgerEngine): when ON, the ledger engine (transactional posting, register, immutability) run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_ACCOUNTS_REGISTRY]: {
    key: SETTING_KEYS.FINANCE_V2_ACCOUNTS_REGISTRY,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.accountsRegistry): when ON, the Payment Accounts registry, chart v2, posting map and periods run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_RECEIVABLES]: {
    key: SETTING_KEYS.FINANCE_V2_RECEIVABLES,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.receivables): when ON, accrual receivables, payments v2, credits, refunds and sponsors run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_EXPENSES]: {
    key: SETTING_KEYS.FINANCE_V2_EXPENSES,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.expenses): when ON, expenses, budgets, procurement, supplier invoices and advances v2 run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_PAYROLL]: {
    key: SETTING_KEYS.FINANCE_V2_PAYROLL,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.payroll): when ON, payroll calculation, posting, disbursement and statutory remittances v2 run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_LOANS]: {
    key: SETTING_KEYS.FINANCE_V2_LOANS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.loans): when ON, the staff-loan model v2 run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_FINES]: {
    key: SETTING_KEYS.FINANCE_V2_FINES,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.fines): when ON, library fines v2 (students and staff) run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_RECONCILIATION]: {
    key: SETTING_KEYS.FINANCE_V2_RECONCILIATION,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.reconciliation): when ON, cash control: transfers, statement reconciliation and cashbook run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_REPORTS]: {
    key: SETTING_KEYS.FINANCE_V2_REPORTS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.reports): when ON, ledger-based reporting, period close and the control centre run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_PERMISSIONS]: {
    key: SETTING_KEYS.FINANCE_V2_PERMISSIONS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Finance v2 rollout flag (finance.v2.permissions): when ON, the financial permission matrix (Admin has no unrestricted finance write) run their v2 code paths. Default OFF; changed only by Finance proposal + High Rank approval.',
    defaultValue: false,
  },
  [SETTING_KEYS.FINANCE_V2_PROPOSALS]: {
    key: SETTING_KEYS.FINANCE_V2_PROPOSALS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'Pending Finance v2 flag-change proposals awaiting High Rank approval. Managed by the rollout workflow only.',
    defaultValue: {},
  },

  // [P3] Receivables settings
  [SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE]: {
    key: SETTING_KEYS.FINANCE_REVENUE_RECOGNITION_MODE,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'When invoiced fees become revenue: TERM_START (deferred income until the term starts, default) or ON_INVOICE.',
    defaultValue: 'TERM_START',
  },
  [SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS]: {
    key: SETTING_KEYS.FINANCE_PAYMENT_MAX_BACKDATE_DAYS,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'How many days back a payment date may be set. A payment older than this needs a High Rank decision.',
    defaultValue: 30,
  },
  [SETTING_KEYS.FINANCE_PAYMENT_MAX_AMOUNT]: {
    key: SETTING_KEYS.FINANCE_PAYMENT_MAX_AMOUNT,
    category: SETTING_CATEGORIES.FINANCE,
    isPublic: false,
    description: 'The largest single payment (MWK) the fees desk can record. Guards against a mistyped amount.',
    defaultValue: 100000000,
  },

  // ── Library
  [SETTING_KEYS.LIBRARY_LOAN_PERIOD_STUDENT]: {
    key: SETTING_KEYS.LIBRARY_LOAN_PERIOD_STUDENT,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Default loan period for students in days.',
    defaultValue: 14,
  },
  [SETTING_KEYS.LIBRARY_LOAN_PERIOD_STAFF]: {
    key: SETTING_KEYS.LIBRARY_LOAN_PERIOD_STAFF,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Default loan period for staff in days.',
    defaultValue: 21,
  },
  [SETTING_KEYS.LIBRARY_MAX_BOOKS_STUDENT]: {
    key: SETTING_KEYS.LIBRARY_MAX_BOOKS_STUDENT,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Maximum number of books a student may borrow simultaneously.',
    defaultValue: 3,
  },
  [SETTING_KEYS.LIBRARY_MAX_BOOKS_STAFF]: {
    key: SETTING_KEYS.LIBRARY_MAX_BOOKS_STAFF,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Maximum number of books a staff member may borrow simultaneously.',
    defaultValue: 5,
  },
  [SETTING_KEYS.LIBRARY_FINE_PER_DAY]: {
    key: SETTING_KEYS.LIBRARY_FINE_PER_DAY,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Daily overdue fine per book (MWK).',
    defaultValue: 50,
  },
  [SETTING_KEYS.LIBRARY_FINE_GRACE_DAYS]: {
    key: SETTING_KEYS.LIBRARY_FINE_GRACE_DAYS,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Days past due date before fine starts accruing.',
    defaultValue: 1,
  },
  [SETTING_KEYS.LIBRARY_REMINDER_DAYS_BEFORE]: {
    key: SETTING_KEYS.LIBRARY_REMINDER_DAYS_BEFORE,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Days before due date to send the borrower a return reminder notification.',
    defaultValue: 2,
  },
  [SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL]: {
    key: SETTING_KEYS.LIBRARY_FINES_ALLOW_PARTIAL,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Let Finance take a library fine in more than one payment. Off: a fine is paid in full, once.',
    defaultValue: false,
  },
  [SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS]: {
    key: SETTING_KEYS.LIBRARY_FINES_PAY_INSTRUCTIONS,
    category: SETTING_CATEGORIES.LIBRARY,
    isPublic: false,
    description: 'Shown to a borrower with a library fine: where and when to pay at the Finance office.',
    defaultValue: '',
  },

  // ── HR
  [SETTING_KEYS.HR_MAX_CONCURRENT_LEAVE_PCT]: {
    key: SETTING_KEYS.HR_MAX_CONCURRENT_LEAVE_PCT,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Maximum percentage of staff in one department that may be on leave simultaneously.',
    defaultValue: 30,
  },
  [SETTING_KEYS.HR_ANNUAL_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_ANNUAL_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Annual leave entitlement in working days per calendar year. The Employment Act minimum for a five-day week is 15. Unused days do not carry over to the next year.',
    defaultValue: 15,
  },
  [SETTING_KEYS.HR_SICK_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_SICK_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Sick leave on full pay, in working days per calendar year. The Employment Act minimum is four weeks (20 days on a five-day week).',
    defaultValue: 20,
  },
  [SETTING_KEYS.HR_SICK_HALF_PAY_DAYS]: {
    key: SETTING_KEYS.HR_SICK_HALF_PAY_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Sick leave on half pay, in working days per calendar year, used after the full-pay days. The Employment Act minimum is eight weeks (40 days on a five-day week).',
    defaultValue: 40,
  },
  [SETTING_KEYS.HR_LEAVE_PAY_PERCENT]: {
    key: SETTING_KEYS.HR_LEAVE_PAY_PERCENT,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Percent of normal pay each leave type attracts: 100 full pay, 50 half pay, 0 unpaid. Payroll applies it to the pay for the month the leave falls in.',
    defaultValue: {
      ANNUAL:    100,
      SICK:      100,
      MATERNITY: 100,
      PATERNITY: 100,
      STUDY:     0,
      UNPAID:    0,
      EMERGENCY: 100,
    },
  },
  [SETTING_KEYS.HR_MATERNITY_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_MATERNITY_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Maternity leave allowed per request, in working days. The Employment Act minimum is eight weeks (40 days on a five-day week), on full pay.',
    defaultValue: 40,
  },
  [SETTING_KEYS.HR_PATERNITY_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_PATERNITY_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Paternity leave allowed per request, in working days. The Employment Act minimum is two weeks (10 days on a five-day week).',
    defaultValue: 10,
  },
  [SETTING_KEYS.HR_STUDY_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_STUDY_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Study leave allowed per request, in working days.',
    defaultValue: 10,
  },
  [SETTING_KEYS.HR_EMERGENCY_LEAVE_DAYS]: {
    key: SETTING_KEYS.HR_EMERGENCY_LEAVE_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Emergency leave in working days per calendar year.',
    defaultValue: 3,
  },
  [SETTING_KEYS.HR_CONTRACT_EXPIRY_LOOKAHEAD_DAYS]: {
    key: SETTING_KEYS.HR_CONTRACT_EXPIRY_LOOKAHEAD_DAYS,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'How many days ahead of a contract end date a staff contract counts as "expiring soon" in HR reports and alerts.',
    defaultValue: 60,
  },
  [SETTING_KEYS.HR_RETIREMENT_AGE]: {
    key: SETTING_KEYS.HR_RETIREMENT_AGE,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Retirement age in years. Each staff member\'s retirement date is their date of birth plus this value.',
    defaultValue: 60,
  },
  [SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT]: {
    key: SETTING_KEYS.HR_EMPLOYEE_NO_FORMAT,
    category: SETTING_CATEGORIES.HR,
    isPublic: false,
    description: 'Layout of new employee numbers, e.g. EMP-{YYYY}-000. The last run of zeros is the running number. Set under Settings → ID numbers.',
    defaultValue: EMPLOYEE_NO_FORMAT_DEFAULT,
  },
  [SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT]: {
    key: SETTING_KEYS.STUDENT_REGISTRATION_NO_FORMAT,
    category: SETTING_CATEGORIES.ACADEMIC,
    isPublic: false,
    description: 'Layout of new student registration numbers, e.g. SMS-{YYYY}-0000. The last run of zeros is the running number. Set under Settings → ID numbers.',
    defaultValue: STUDENT_REGISTRATION_NO_FORMAT_DEFAULT,
  },

  [SETTING_KEYS.HR_DEPARTMENT_TITLES]: {
    key: SETTING_KEYS.HR_DEPARTMENT_TITLES,
    category: SETTING_CATEGORIES.HR,
    isPublic: true, // every staff-creation form (HR and admin) needs to read this
    description: 'Department → job-title taxonomy used by the staff creation form and staff directory filters. Edit under Settings → Departments & Titles.',
    defaultValue: {
      'Sciences':        ['Biology Teacher', 'Chemistry Teacher', 'Physics Teacher', 'Laboratory Technician'],
      'Mathematics':      ['Mathematics Teacher'],
      'Languages':        ['English Teacher', 'Chichewa Teacher', 'French Teacher'],
      'Humanities':       ['History Teacher', 'Geography Teacher', 'Religious Education Teacher'],
      'Physical Education': ['Physical Education Teacher', 'Sports Coordinator'],
      'Administration':  ['Head Teacher', 'Deputy Head Teacher', 'Registrar', 'Bursar', 'Clerk', 'Secretary'],
      'Library':          ['Librarian', 'Library Assistant'],
      'Support Staff':   ['Groundskeeper', 'Security Guard', 'Cleaner', 'Driver'],
    },
  },

  // ── Security
  [SETTING_KEYS.SESSION_TIMEOUT_STUDENT_MINS]: {
    key: SETTING_KEYS.SESSION_TIMEOUT_STUDENT_MINS,
    category: SETTING_CATEGORIES.SECURITY,
    isPublic: false,
    description: 'Inactivity timeout for student accounts in minutes.',
    defaultValue: 60,
  },
  [SETTING_KEYS.SESSION_TIMEOUT_STAFF_MINS]: {
    key: SETTING_KEYS.SESSION_TIMEOUT_STAFF_MINS,
    category: SETTING_CATEGORIES.SECURITY,
    isPublic: false,
    description: 'Inactivity timeout for all staff accounts in minutes.',
    defaultValue: 300,
  },
  [SETTING_KEYS.MAX_LOGIN_ATTEMPTS]: {
    key: SETTING_KEYS.MAX_LOGIN_ATTEMPTS,
    category: SETTING_CATEGORIES.SECURITY,
    isPublic: false,
    description: 'Maximum consecutive failed login attempts before account lockout.',
    defaultValue: 5,
  },
  [SETTING_KEYS.LOCKOUT_DURATION_MINS]: {
    key: SETTING_KEYS.LOCKOUT_DURATION_MINS,
    category: SETTING_CATEGORIES.SECURITY,
    isPublic: false,
    description: 'Duration of account lockout after max failed attempts in minutes.',
    defaultValue: 30,
  },

  // ── System
  [SETTING_KEYS.APP_MAINTENANCE_MODE]: {
    key: SETTING_KEYS.APP_MAINTENANCE_MODE,
    category: SETTING_CATEGORIES.SYSTEM,
    isPublic: false,
    description: 'When true, the app shows a maintenance page to all non-admin users.',
    defaultValue: false,
  },
  [SETTING_KEYS.APP_TIMEZONE]: {
    key: SETTING_KEYS.APP_TIMEZONE,
    category: SETTING_CATEGORIES.SYSTEM,
    isPublic: true,
    description: 'IANA timezone name for the school location. Used for date display and cron scheduling.',
    defaultValue: 'Africa/Blantyre',
  },
  [SETTING_KEYS.APP_CURRENCY]: {
    key: SETTING_KEYS.APP_CURRENCY,
    category: SETTING_CATEGORIES.SYSTEM,
    isPublic: true,
    description: 'ISO 4217 currency code for financial display.',
    defaultValue: 'MWK',
  },
  [SETTING_KEYS.APP_CURRENCY_LOCALE]: {
    key: SETTING_KEYS.APP_CURRENCY_LOCALE,
    category: SETTING_CATEGORIES.SYSTEM,
    isPublic: true,
    description: 'BCP 47 locale string for Intl.NumberFormat currency formatting.',
    defaultValue: 'en-MW',
  },
} as const

// ─────────────────────────────────────────────────────────
//  UTILITY TYPES
// ─────────────────────────────────────────────────────────

/** Keys that belong to a specific category. */
export type KeysInCategory<C extends SettingCategory> = {
  [K in SettingKey]: typeof SETTING_META[K]['category'] extends C ? K : never
}[SettingKey]

/** Keys that are public (readable by any authenticated user). */
export type PublicSettingKey = {
  [K in SettingKey]: typeof SETTING_META[K]['isPublic'] extends true ? K : never
}[SettingKey]

/** Partial map of setting values, used for batch responses. */
export type SettingValuePartial = Partial<SettingValueMap>

/** Full setting row as stored/returned by the service. */
export interface SettingRow<K extends SettingKey = SettingKey> {
  key: K
  value: SettingValueMap[K]
  category: SettingCategory
  isPublic: boolean
  description: string | null
  updatedByUid: string | null
  updatedAt: Date
}

/** Shape returned by getAll() for the admin settings UI. */
export type CategoryGroupedSettings = {
  [C in SettingCategory]?: Array<SettingRow<KeysInCategory<C>>>
}

/** School identity subset — safe to expose to the public landing page. */
export interface SchoolIdentitySettings {
  schoolName: string
  schoolSlogan: string
  schoolVision: string
  schoolMission: string
  schoolCoreValues: string[]
  schoolAddress: string
  schoolPhone: string
  schoolEmail: string
  schoolWebsite: string
  schoolFoundedYear: number
  schoolLogoUrl: string
  currentAcademicYear: string
  timezone: string
  currency: string
  currencyLocale: string
}