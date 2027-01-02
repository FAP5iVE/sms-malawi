# Phases 4 to 7 implementation plan: inbox, producers, guardians, clean-up

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans, task by task, no sub-agents.

**Goal:** one inbox, working settings, every module sending through the outbox, guardians informed, old paths removed.

**Spec:** `02-design.md`, `03-api-and-screens.md`. **Constraints:** `00-README.md`. **Needs:** phases 1 to 3.

## Phase 4: inbox, settings, producers

### Task 4.1: Feed and bell (U1, U2, U17)

**Files:** rewrite `src/server/routes/notifications.ts`; `hooks/useNotificationFeed.ts`, `hooks/useNavigation.ts`, `components/shared/PageHeader.tsx`, `config/navigation.ts`, `lib/hills/attention.ts`; create `app/(auth)/notifications/page.tsx`; `pageAccess.ts`, `proxy.ts`; tests.

- [ ] Tests: 620 unread rows give `unreadCount: 620`; cursor pages never repeat; reading another person's row is 404; an over-long id is 404, not 500; opening the panel marks nothing; the badge is absent at zero and on error.
- [ ] Implement. Refetch every 60 seconds while the tab is visible. Commit.

### Task 4.2: Move every producer to the outbox

**Files:** `services/{hrService,placementService,libraryService,assignmentService,pendingActionService,approvalHubService,applicationService,studentService,examService,userManagementService,passwordResetService}.ts`, `jobs/{feeReminderJob,overdueLibraryJob,contractExpiryJob,reconciliationOverdueJob}.ts`, `routes/{guardians,public}.ts`, `server/lib/guardian/invitationEmail.ts`; create `comms/handlers/{finance,academic,staff,tasks}.ts`; keep every template in `templates/emails/`; delete `services/notificationService.ts` and `notificationFeedService.ts` last; test `producers.itest.ts`.

- [ ] First run `grep -rn "notificationService\|notificationFeedService\|sendEmail\|pushToFeed\|pushToManyFeeds\|sendToUser\|sendToTopic" src/server src/app/api` and tick off every hit in this task.
- The other lanes change these files too. Re-read them after the Student 360 merge, keep `HC-SEAM` lines and HC's audit transaction in `pendingActionService`, and send nothing when a write runs with effects switched off (data import IMP-2.5).
- Results notice: put the enqueue where results are released. That is `releaseTermEndResults` today; exam EX-23 replaces it with `publish` and keeps the call.
- The fee job reads `fee_reminder_days_before`; settings hardening does not edit the job.
- [ ] Tests, one per row of the event table in `02` section 6: right recipients, right category, right `href`, one message per event key. Releasing term results twice notifies once. Running the fee job on three consecutive days sends one reminder per stage (`fee:{invoiceId}:before|due|week{n}`). The library job keys `lib:{loanId}:week{n}`. A contract alert also reaches the staff member. A job that is killed half way and re-run sends nothing twice.
- [ ] Producers call `enqueue(tx, …)` inside the transaction that makes the change; where there is none, wrap one. Money code: add only the enqueue, change no posting logic.
- [ ] Last, add a lint rule (`no-restricted-imports`) so only `comms/` and the sign-in paths import `lib/email`.
- [ ] Commit per module.

### Task 4.3: Settings and devices (U8, U9)

**Files:** `components/settings/NotificationSettings.tsx`, `app/(auth)/settings/page.tsx`, `lib/firebase.ts`, `lib/push.ts`, `lib/pushTopics.ts` (delete, with `lib/push.ts`), `components/providers/AuthProvider.tsx`, `public/firebase-messaging-sw.js`, `app/manifest.ts`; `routes/settings.ts`, `routes/users.ts`, `userManagementService.ts`, `hooks/useAdmin.ts`; `migrations/20270404000000_comms_drop_old_prefs` (drop `UserNotificationPref`; delete `SystemSettings` rows whose key contains `:notif_`); tests `preferences.itest.ts`, `NotificationSettings.test.tsx`, `pushClient.test.ts`.

- **Takes over settings hardening Phase 4:** staff and students use one preferences screen, mounted at `/settings/notifications` if ACC-2 has moved settings to routes; parents get the same component inside the parent app (with the parent allowlist entry). `/users/me/notification-prefs` and the duplicate preference route go here. Export `removeAllDevices(uid)` for settings ACC-7 "sign out everywhere".
- [ ] Tests: saving "push off" for a category stops the next push (end to end through `drain`); ACCOUNT cannot be turned off; no permission request happens at sign-in; blocked permission shows how to unblock; sign-out removes the device; disabling a user removes all their devices; a load error is shown, not defaulted.
- [ ] Also: add the foreground `onMessage` handler (refresh the feed, show a toast); bring the worker's Firebase version to the app's major version and pass its config as query parameters on registration so it survives a restart; data-only messages so one notification appears, not two; use the school icon.
- [ ] Commit.

## Phase 5: guardians

### Task 5.1: Guardian notices (U13, U14)

**Files:** `routes/parent.ts`, `services/guardian/parentPortalService.ts`, `lib/parentFence.ts`, `hooks/useParentPortal.ts`, `components/parent/{ParentShell,ParentPanels}.tsx`, `lib/hills/parentNav.ts`, `app/(parent)/parent/page.tsx`; create `app/(parent)/parent/notices/{page.tsx,[id]/page.tsx}`; tests extend `parentFence` tests and add `parentNotices.itest.ts`.

- [ ] Tests: a guardian sees posts for Guardians, Everyone and their children's classes only; a suspended or unverified link shows nothing; another class's post is 404; confirm works once; every new route is in the allowlist and every other new route in this plan is refused for `parent`.
- [ ] Implement; turn the `notices` capability from "not available yet" into the live section. Commit.

### Task 5.2: Absence alerts

**Files:** `services/attendanceService.ts`; `comms/handlers/attendance.ts`; `components/classes/AttendanceSheet.tsx` (one line: "Guardians of absent students are told after 30 minutes"); test `absenceAlerts.itest.ts`.

**Produces:** `ABSENCE_ALERT_DELAY_MINUTES = 30`; event key `absent:{studentId}:{date}`, correction key `absent-fix:{studentId}:{date}`.

- [ ] Tests: marking ABSENT today enqueues with `availableAt` 30 minutes ahead; changed to PRESENT before then sends nothing; changed after sending sends one correction; marking the same register twice alerts once; yesterday's register enqueues nothing; a guardian without `attendance` capability or with a pending link gets nothing; email is used only when the guardian has no device.
- [ ] Enqueue inside the existing `$transaction` (turn it into an interactive one). The handler re-reads the record before sending. Commit.

## Phase 6: administration and clean-up

### Task 6.1: Delivery screen (U10)

**Files:** routes in `notifications.ts`; `permissions.ts` (`notification.viewDeliveries`); `components/settings/SentMessagesPanel.tsx`; tests.

- [ ] Tests: other roles get 403; no message body or address of a SECURITY email is stored or shown; retry only from FAILED or EXPIRED; the "without an account" count matches a fixture.
- [ ] Implement. Commit.

### Task 6.2: Public and newsletter pages (U15, U16)

**Files:** create `app/(public)/newsletter/{confirm,unsubscribe}/page.tsx`; modify `vercel.json` rewrites, `proxy.ts` public paths; newsletter confirm token gets a 7-day expiry (column on `NewsletterSubscriber`, migration `20270405000000_comms_newsletter_token_expiry`).

- [ ] Tests: opening the unsubscribe link changes nothing until the button is pressed; an expired confirm link offers to subscribe again.
- [ ] Implement. Commit.

### Task 6.3: Remove the old system

**Files:** `firestore.rules`, `firestore.indexes.json`, `packages/shared/constants/storage.ts`, `components/settings/AlgoliaSeedPanel.tsx`, `server/routes/algoliaAdmin.ts`, `server/services/algoliaService.ts` (announcement indexing), `docs/security/*`.

- [ ] `grep -rn "COLLECTIONS.ANNOUNCEMENTS\|CALENDAR_EVENTS\|COLLECTIONS.NOTIFICATIONS\|user_fcm_tokens\|sendToTopic\|attemptSms\|sms[A-Z]" apps/web/src packages/shared` returns nothing.
- [ ] Remove the announcements search index (nothing searches it). Regenerate `docs:security`. Commit.
- [ ] Old notifications also live in Firestore (`notifications/{uid}/items`) and old push tokens in `user_fcm_tokens`. Nothing reads them after this task, so no TTL would ever apply to them. Write `apps/web/tools/purge-legacy-notifications.mjs`, which deletes those two collections only, prints the counts first and needs `--confirm`. The owner runs it once after release. Note it in the runbook.

## Phase 7: proof before release

### Task 7.1: End-to-end run

- [ ] On a preview deployment with a throwaway database, walk through and record: draft → approve → push on a real Android phone and desktop → confirm; scheduled post publishes within 5 minutes of its time; absence alert to a guardian; term release; turn a category off; fill the day's email allowance in a test and request a password reset.
- [ ] Query plans (`EXPLAIN ANALYZE`) for feed, visible list and sweep with 100,000 notifications: each under 100 ms.
- [ ] `typecheck`, `lint`, `test:unit`, `test:integration`, `hills:test`, `build` all pass.

### Task 7.2: Release notes and runbook

- [ ] Write `docs/communications-hardening/runbook.md`: how long notifications are kept (`02` section 5), the one-off Firestore clean-up, the QStash schedule, what to do when email is waiting, when a message is FAILED, when push stops; how to roll back (redeploy the previous build; new tables stay, old tables are gone, so roll forward for data).
- [ ] Owner releases.

## Later, not now

SMS; event reminders and replies; Chichewa; emailing a set-password link in place of a temporary password; payment receipt notices.
