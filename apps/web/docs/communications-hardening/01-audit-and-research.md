# Communication features: audit and research record

Repository `FAP5iVE/sms-malawi`, branch `main` at `54d48b0`. Written 28 December 2026.
Covers notifications, announcements, the calendar and every message the system sends.

This page describes live security weaknesses. Keep it private until items S1 to S4 are fixed.

## How this was checked

- Read the code. Nothing in the repository was changed, built or deployed, and the live system was not called.
- Two points were reproduced in isolation: the edit-validation rules (with the project's zod version) and the content security policy blocking the push worker (in a local browser).
- "Confirmed" means read in code. "Likely" means the code points that way but it needs one check on the live system.
- Not covered: load testing, real email or push delivery, the live Vercel, Firebase and Resend settings.

## Verdict

The GPT report is mostly right about structure and too kind about behaviour. Several things it rates as partly working do not work at all: scheduled posts never publish, the notification settings screen changes nothing, result release notifies nobody, and push is probably blocked in production. It also missed an approval bypass that lets a student publish to the public website.

## Fix first (security)

| ID | Problem | Effect | Evidence |
|----|---------|--------|----------|
| S1 | `PATCH /announcements/:id` accepts any field of the schema, including `status`, `publicWebsite` and `targetAll` | Any author, students included, can publish their own unapproved post to the whole school and the public website | `server/routes/announcements.ts` PATCH `/:id`; student permissions include `createWithApproval` and `editOwn`; zod test returned `status: PUBLISHED` |
| S2 | The same route lets an author rewrite an already approved post | Approval means nothing after the first click; no record of the change | same |
| S3 | Newsletter unsubscribe takes only an email address | Anyone can unsubscribe anyone | `server/routes/public.ts` |
| S4 | Titles, contact-form fields and some email values are placed into HTML unescaped | Crafted text can inject links into school emails | `templates/emails/announcement.ts` (title, author), contact route, `sendPendingActionCreated`, newsletter sender |
| S5 | Device push tokens are not removed from the previous user when someone else signs in on the same browser without logging out | A shared computer can show one person's notices to the next | `lib/push.ts` registration |

## Broken today (the feature does not work)

| ID | What is broken | Why |
|----|----------------|-----|
| B1 | Scheduled announcements never publish | `vercel.json` schedules only `/api/cron/daily-tasks`, which does not call the scheduled-announcements job, and there is no GitHub workflow |
| B2 | Push notifications (likely) cannot register in production | `vercel.json` `script-src` omits `www.gstatic.com`; the service worker loads Firebase from there. Reproduced: the policy blocks that exact script |
| B3 | Notification settings do nothing | The screen saves `notif_*` rows through `/settings/notifications`; delivery reads `UserNotificationPref`, which no screen writes |
| B4 | Releasing exam results notifies nobody | `sendResultRelease` has no caller |
| B5 | Class announcements reach nobody by push, and class students cannot see them in the list | No device is ever subscribed to a class topic; `listForViewer` ignores `targetClassId`. The form has no class picker either |
| B6 | SMS is not sent | `attemptSms` is a stub; the results path passes an email address as the phone number |
| B7 | Guardians receive no school or class notices | The portal capability `notices` is labelled "not available yet" |
| B8 | Large sends cannot finish | Email is sent one at a time with 600 ms gaps inside a 60 second function, from unsaved background work |

## GPT report claims, checked

| Claim | Result | Note |
|-------|--------|------|
| Feed reads 50 items, panel shows 15, unread count comes from the 50 | Confirmed | Mark all read stops at 500 |
| Failures are swallowed | Confirmed | Feed writes, token registration, background sends |
| Polling, not real time | Confirmed | 4 minute refetch; no foreground push handler either |
| Links are generic | Partly | Announcements are; assignments and library link properly |
| Bulk announcement email ignores preferences; topic push bypasses them | Confirmed | Moot while B3 stands |
| Placement push uses the exam result preference | Confirmed | |
| Calendar exposes titles of announcements not meant for the viewer | Confirmed | No audience filter on that source |
| No guardian targeting | Confirmed | |
| Publish has no status check and is not atomic | Confirmed | Draft, rejected or published posts can be (re)published and re-notified |
| Scheduled promotion does not claim rows | Confirmed | And it never runs, see B1 |
| Approval loses the scheduled time | Confirmed | |
| Hard delete | Confirmed | Also leaves the search index entry and writes no audit record |
| Limit of 200 applied before filtering | Confirmed | |
| Calendar range filters on start date only; hard delete; thin audit | Confirmed | |
| All-day is guessed; recurring holidays not projected | Confirmed | |
| Timetable expansion ignores term dates, capped at 200 | Confirmed | It also mixes all three terms' slots |
| Calendar edit permission is broad | Confirmed | Seven roles can edit or delete anyone's event |
| Prisma `Announcement` model unused; tokens in Firestore, five per user | Confirmed | |
| Role and class targeting exists | Overstated | Roles work; class is unreachable (B5) |
| Preferences need reconciliation | Understated | Fully disconnected (B3) |
| Scheduled publishing is not durable | Understated | Not scheduled at all (B1) |

## Found in this audit, not in the GPT report

Besides S1 to S4 and B1 to B5:

- A public post with restricted internal audience notifies everyone, and the targeted group twice.
- Announcement rich text (HTML) is pushed as it is into the bell, the push preview and the newsletter preview, which can cut a tag in half.
- No audit record for announcement create, approve, reject, publish or delete.
- Self-approval is not blocked on approve. Rejection does not notify the author when done outside the approvals screen.
- Scheduled posts are listed nowhere, so they cannot be seen or cancelled. Rejected posts have no view. Published posts have no edit screen.
- Fee reminders repeat every day for every invoice due within three days; overdue library notices repeat every day. Neither remembers what it sent.
- Students see the whole school timetable in the calendar.
- Multi-day calendar events vanish once their start date is before the visible range.
- Calendar create and delete routes have no error handling.
- Server-side date formatting runs in UTC while the school is UTC+2.
- The browser permission prompt fires on login without a user action, which browsers penalise.
- The navigation unread badge is declared and never filled.
- No notification page; "View all announcements" is the only way out of the bell.
- No tests for announcements, calendar, the feed or delivery (only `pushTopics`, `parentFence` and one job).

## Strengths to keep

- Firestore rules deny all client access to these collections.
- `pushToManyFeedsOnce` (deterministic ids) is a correct idempotency pattern, used by assignments and reconciliation.
- `safeActionUrl` allows internal links only; rich text is sanitised on the main write paths.
- `guardCron` compares secrets in constant time.
- Newsletter sign-up is double opt-in and rate limited.
- Tokens are cleared when a user is disabled or logs out.
- Calendar visibility rules live in one file; approvals already plug into the approvals screen.
- Email templates and school branding are in good shape.

## Outside facts that shape the design

| Fact | Consequence |
|------|-------------|
| Vercel Hobby runs each cron once a day, at any time within the hour ([docs](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)) | Minute-level scheduling and retries need another trigger |
| QStash free: 1,000 messages a day, 10 schedules, 7 day maximum delay ([pricing](https://upstash.com/pricing/qstash.md)) | A sweep every 5 minutes is 288 a day and fits. Upstash is already a supplier here |
| Resend free: 100 emails a day, 3,000 a month, 10 requests a second, 100 per batch call; bounces under 4% ([docs](https://resend.com/docs/knowledge-base/account-quotas-and-limits)) | One whole-school email can exceed a day's quota. A paid plan or a strict daily budget is required |
| Malawi Data Protection Act 2024: security duties, limits on transfer abroad, and breach notice within 72 hours according to one commentary ([CIPIT](https://cipit.strathmore.edu/review-of-the-malawi-data-protection-act-2024/), [Act](https://cdh-malawi.com/wp-content/uploads/2025/09/Data-Protection-Act-2024.pdf)) | Keep message content minimal, log access, set retention. Children's data rules and transfer conditions need a legal reading; this audit did not do one |
| Vercel Hobby is meant for non-commercial use (from general knowledge, not rechecked) | Confirm the plan suits a school before going live |
| FCM: store a timestamp with each token, treat a token unused for about a month as stale, delete on `UNREGISTERED`, delete on `INVALID_ARGUMENT` only if the message itself was valid. On the web a token refreshes only when the app is opened ([guidance](https://firebase.google.com/docs/cloud-messaging/manage-tokens)) | Tokens need a last-seen column and a clean-up job. Today `lib/push.ts` can delete a good token over a bad message |

## Design decisions

**D1. PostgreSQL holds announcements, events, notifications and device tokens. Firebase keeps sign-in and push transport.**
Keeping Firestore means less work today. It cannot commit a business change and its notification together, cannot join audiences to classes and guardians, and clients are already denied access, so nothing real time is lost. There is no data to migrate.

**D2. An outbox table, drained right after the request and swept on a schedule.**
Sending inline is the current design and loses work. A hosted queue as the source of truth can disagree with the database. The outbox row is written in the same transaction as the change; `after()` tries it at once; a QStash schedule sweeps every 5 minutes; the daily cron is the backstop.

**D3. One audience resolver for visibility, delivery and the calendar.**
Today three pieces of code answer "who sees this" differently. That is the cause of B5 and the calendar leak.

**D4. Push goes to each user's own tokens, not to topics.**
Topics cannot respect preferences or privacy and need subscription upkeep that the code does not do.

**D5. A published post can be edited only by someone who may publish directly. Published posts are withdrawn, never hard deleted.** Sending a live post back for approval would make it vanish while waiting.

**D6. No separate "Communications Hub" product area.**
Keep Announcements and Calendar, add a Notifications page and a delivery log for administrators. The report's template editor and analytics screens are not needed to reach production quality. "Hub" also breaks the interface wording rules (`docs/hills/RULEBOOK.md`, R4.7).

**D7. Polling stays; a foreground push refreshes it.** No websockets.

## Fit with other plans in the repository

- Finance hardening sends notices after commit; those calls move onto the outbox without changing money transactions.
- Student 360 and historical continuity: communication history must be read from delivery records, not copied into student tables. Exam term release (`releaseTermEndResults`) is where the results notice attaches.
- Guardian portal: notices use the existing `notices` capability and `parentFence` allowlist.
- HR hardening: not present in the repository. Staff notices for leave cover, appraisals and discipline must use this same outbox. Please attach that plan so names and tables do not collide.
- Hills interface rules bind every screen in this work.

## Owner decisions (28 December 2026)

- No paid email or scheduling plan. A guard keeps email within 100 a day.
- No SMS in this work. B6 is dealt with by removing the stub and the SMS settings.
- Only staff post announcements.
- Include absence alerts to guardians and "I have read this" on important notices.

The design and tasks that follow from these are in the plan files delivered with this record.
