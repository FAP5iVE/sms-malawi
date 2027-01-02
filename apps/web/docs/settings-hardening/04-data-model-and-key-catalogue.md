# 04. Data model and key catalogue

Data is disposable (owner's instruction), so there are no backfills: drop, recreate, reseed. This plan's migration block is `202703…`
with the `_acc_` infix (`docs/parallel-delivery/README.md`); it sorts after `main` (`20270114010000`) and `feat/student-360` (`20270119000000`).

## Schema changes

```prisma
// 20270301000000_acc_settings_core
model SystemSettings {   // add one column, keep the rest
  version Int @default(1)
}

model SettingRevision {
  id          String   @id @default(cuid())
  changeSetId String
  key         String
  before      Json?
  after       Json
  reason      String?
  actorUid    String
  createdAt   DateTime @default(now())
  @@index([key, createdAt])
  @@index([changeSetId])
  @@map("setting_revisions")
}
```
The same migration deletes every `system_settings` row whose key is retired below. The `%:notif_%` rows are deleted by communications
hardening's migration, which also creates `notification_preferences` and drops `UserNotificationPref`. This plan creates neither.

```prisma
// 20270303000000_acc_profile_requests
// StaffProfile address columns are added by HR-1, not here.
enum ProfileSubject { STUDENT STAFF }
enum ProfileRequestStatus { SUBMITTED APPROVED REJECTED RETURNED CANCELLED }

model ProfileChangeRequest {
  id            String               @id @default(cuid())
  subjectType   ProfileSubject
  subjectId     String
  requesterUid  String
  changes       Json                 // [{ field, from, to }]
  reason        String
  evidenceKeys  String[]
  status        ProfileRequestStatus @default(SUBMITTED)
  dueAt         DateTime             // createdAt + 14 days
  reviewedByUid String?
  reviewedAt    DateTime?
  reviewNote    String?
  createdAt     DateTime             @default(now())
  updatedAt     DateTime             @updatedAt
  @@index([subjectType, subjectId, status])
  @@index([status, dueAt])
  @@map("profile_change_requests")
}
```
Students already have `phone`, `address`, `physicalAddress`, `homeLanguage`, `religion`, `village`, `traditionalAuthority`, guardian fields,
`photoKey` and `registrationCompletedAt`. No student columns are needed. A guardian self-edit screen must use the existing Guardian Portal models;
read `guardianIdentityService` before ACC-5.7.

## Key catalogue

"Keep" means a reader exists today. "Wire" means this work adds the reader in the same task that keeps the key. Anything else is deleted
from `SETTING_KEYS`, `SETTING_META`, schemas, routes, UI and seed.

### Academic
| Key today | Fate |
|---|---|
| `current_academic_year`, `current_term` | Keep. Term is a number end to end. |
| `term1_start` … `term3_end` | Removed by analytics AH-1.1: HC's `AcademicTerm` is built and already validates dates and order. Do not rebuild their inputs. |
| `min_attendance_pct` (raw) | Rename to typed `attendance_min_pct`, default 85 (today's hardcoded behaviour; the unused raw default was 80). Analytics AH-4.4 reads it. |
| `report_card_comment_required` (raw) | Keep, typed, with its screen. Exam hardening EX-23 enforces it at publish. |
| `next_term_date` (raw) | Delete; derive from term dates. |

### Exam and grading
| Key today | Fate |
|---|---|
| `exam_maneb_*`, `exam_ca_*`, `promotion_*`, `risk_*` | Keep. |
| `exam_pass_mark_threshold` | Deleted by exam hardening EX-05. |

### Finance (P1 to P9-04 are merged; keep finance's posting rules and permissions)
| Key today | Fate |
|---|---|
| `finance_paye_brackets`, pension keys, `staff_loan_interest_rate`, `receipt_prefix`, expense evidence threshold | Keep. |
| `late_payment_penalty_pct` (raw, read by `feeService`) | Keep as typed `finance_late_penalty_pct`. Delete `finance_late_penalty_per_day`. |
| `late_payment_grace_days`, `finance_late_penalty_grace_days` | One typed `finance_late_penalty_grace_days`; wire into `feeService`. |
| `payroll_day_of_month` (raw), `finance_payroll_run_day` | One typed `finance_payroll_window_start_day`. Delete the other. |
| `payroll_run_window_days` | Typed `finance_payroll_window_days` (fixes A-08). |
| `invoice_due_days`, `fee_reminder_days_before` | Wire `invoice_due_days` into invoice creation. `fee_reminder_days_before` is read by communications 4.2, which rebuilds the fee job: do not edit the job here. |
| `enable_usd_display`, `finance_installment_options` | Delete. |

### Library
| Key today | Fate |
|---|---|
| `library_fine_per_day`, `library_reminder_days_before`, staff payroll deduction keys | Keep. |
| `library_loan_period_student/staff`, `library_max_books_student/staff`, `library_fine_grace_days` | Wire into issue, renew and fine calculation. |
| `max_borrow_days_*`, `max_books_*`, `fine_grace_days` (raw) | Delete (duplicates of the row above). |
| `max_fine_per_book_mwk` (raw) | Wire as typed `library_max_fine_per_book`. |
| `allow_student_upload`, `require_approval` (raw) | Delete. |

### HR, school identity, numbering
All `school_*`, `social_*`, `*_no_format` keys stay. `hr_*` keys stay except the seven leave-day and leave-pay keys, which HR-3 replaces with leave policies. `school_website` must appear on the public site and letterheads or be removed.
Add URL (`https` only), email and phone validation.

### System
| Key today | Fate |
|---|---|
| `session_timeout_hr` (raw) | Delete. |
| `session_timeout_student_mins`, `session_timeout_staff_mins` | Wire (D11). Range 5 to 300. |
| new `session_max_age_hours` | Server enforced. Range 1 to 720, default 24. |
| `max_login_attempts`, `lockout_duration_mins` | Delete (A-19). |
| `app_maintenance_mode` | Delete. No real maintenance mode (decided). |
| `app_timezone`, `app_currency`, `app_currency_locale` | Become code constants (`Africa/Blantyre`, `MWK`). |

### Classroom and notifications
The five classroom keys (`default_assignment_days`, `marks_entry_reminder_hrs`, `show_class_averages`, `lab_booking_advance_days`,
`default_exam_duration_min`) have no reader: delete them and the screen (decided). All sixteen `notif_*` keys go with communications
hardening's preference screen.

### Keys other plans add
Register them the same way, with a named reader, so the "every key has a reader" test stays true: the `public_*` claim keys (production
hardening P0-2), `report_thresholds` (analytics AH-4.4), and any invitation cap data import adds.
