# 05. Services, API and permissions

## Settings core

`SETTING_META[key]` gains `section`, `editPermission`, `consumer`. `settingsService.commit(patch, { actorUid, reason, versions })` is the only writer:

1. Reject unknown keys. Check `editPermission` for every key.
2. Validate every value with its schema, then cross-field rules (term start before end, terms not overlapping, grade bands cover 0 to 100 with no gap or overlap).
3. One `$transaction`: update where `key` and `version` match (else 409), write `SettingRevision` rows, write one audit event.
4. After commit, delete each key and all derived caches (`__public_settings__`, `__identity_settings__`, `__term_dates__`), listed in one constant.

Nothing else may call `prisma.systemSettings.upsert`. Add a test that scans the source for it. Delete `readSettings`, `writeSettings`,
`settingUpserts`, `actions/settings.actions.ts` and its test.

## Endpoints

| Endpoint | Purpose | Notes |
|---|---|---|
| `GET /settings/sections` | Sections the caller may open | drives navigation |
| `GET /settings/sections/:section` | `{ values, versions, canEdit, lastChanged }` | replaces `/:key` and `/:category` reads |
| `PATCH /settings/sections/:section` | `{ changes, versions, reason? }` | 400 field errors, 403, 409 stale |
| `GET /settings/history?section=&cursor=` | Revisions | same permission as edit |
| `GET /settings/session` | Idle minutes for the caller's role | replaces the missing `session-timeout` |
| `PUT /settings/grading-scales` | Whole scale in one transaction | replaces per-row PATCH from the UI |
| `GET /settings/public`, finance rollout, upload tickets | Unchanged | |
| `GET/PATCH /me/profile` | Own record by role; strict allow-list schema | unknown field → 400 |
| `GET/POST /me/profile-requests`, `POST /me/profile-requests/:id/cancel` | Corrections | |
| `GET /me/sessions`, `POST /me/sessions/sign-out-everywhere` | Account security | `revokeRefreshTokens`; signs out this device too |

After the screens move, remove: the category PATCH routes and `/hr/me/details` (the notification preference routes are communications
hardening's to replace). `PUT /settings/grading-scales` is built by exam hardening EX-20. Every new route gets rate limiting and Zod `.strict()` bodies, matching existing routers.

## Permissions

Enforce with `requirePermission`, not role arrays. Per section:

| Section | View / edit permission |
|---|---|
| My account (all pages) | `settings.viewPersonal`; preferences `settings.updateNotifPrefs` |
| Security and sessions policy | `settings.manageSecurityConfig` |
| Academic calendar, attendance | `settings.manageAcademicPolicy` |
| Report cards | `settings.manageReportCardConfig` |
| Grading, assessment, MANEB | `settings.manageGradingConfig`, `manageExamConfig`, `manageManebConfig` (D15) |
| Finance / payroll | `settings.manageFinanceConfig`, `managePayrollConfig` |
| Library | `settings.manageLibraryConfig` |
| HR | `settings.manageHRConfig` |
| School identity, public website, numbering | new `settings.manageSchoolIdentity` (admin, High Rank). Today HR may edit the public website too; that ends (decided 30 December). |

Check each grant in `permissions.ts` before switching a route, and add a route-by-role matrix test so access does not change by accident.
Super-user behaviour stays as it is today, except it never skips finance propose/decide separation.

## Profile rules

Registry `PROFILE_FIELDS` in `packages/shared`: `{ field, subject, level: 'self' | 'request' | 'institution', schema, label }`.

| Subject | Self (immediate) | Request (reviewed) | Institution only |
|---|---|---|---|
| Student | phone, postal address, physical address, home language, religion (optional) | names, date of birth, sex, nationality, district, village, traditional authority, guardian details, previous school, photo | registration number, class, stream, status, admission data, login email, results, attendance, money, vulnerability and medical notes |
| Staff (edited in **My HR**, HR-1) | phone, postal and residential address, next of kin | names, date of birth, home district, national ID, TPIN, qualifications, teaching licence and registration, photo | department, title, category, type, dates, employee number, pay, role, status |

Confirm column names against `schema.prisma` when writing the registry. National ID and licence values are masked in lists and never logged.

* Registration lock: `updateMany where { id, registrationCompletedAt: null }`; zero rows → 409.
* Student writes go through one helper in `studentService` so Historical Continuity can place `HC-SEAM:identity` (`captureInTx`) there once.
* Approval: inside one transaction compare each `from` with the current value (changed → 409), apply, mark approved, audit, notify.
* One open request per subject and field. Staff requests go to HR; student requests to admin and High Rank. Nobody approves their own.
* Approvals Hub: add `profile_change` to `APPROVAL_SOURCES` and `APPROVAL_SOURCE_META`, write `approvals/profileChangeAdapter.ts`, register it.
* Daily job flags requests past `dueAt`.
* Evidence and photo uploads reuse signed upload tickets with type and size limits; only the requester and reviewers can read them.
* Lifecycle fields (`status`, `classId`) belong to Student 360 and are never in this registry.

## Notifications

Owned by communications hardening (tasks 1.1, 1.3 to 1.6, 4.3). What this plan asked for is carried there: per-category preferences with
security always on, one policy check used by every sender, parents on the same screen, SMS removed. This plan sends its profile
decisions by `enqueue('profile.decided', …)` and never calls email or push directly. "Payslip ready" stays unbuilt (Q7).

## Sessions

`verifyAuth` and `lib/serverAuth` reject tokens whose `auth_time` is older than `session_max_age_hours` with 401 `SESSION_EXPIRED`; the client
signs out and explains. `useInactivityTimer` reads `GET /settings/session`, uses no silent hardcoded fallback when the call fails (keep the last
value, report the error), and shares activity across tabs.
