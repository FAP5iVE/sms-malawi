# Routes and screens

All routes are Express routers mounted in `lib/api-app.ts`, under `/api`. Every handler validates with zod (`.strict()` on writes), wraps errors, and checks ownership in the service.

## 1. Routes

### Announcements

| Method and path | Permission | Body or query | Note |
|---|---|---|---|
| GET `/announcements` | `announcement.view` | `cursor, postType, q` | Published and visible to the caller |
| GET `/announcements/manage` | create or createWithApproval | `status, cursor` | Own; publishers see all |
| GET `/announcements/:id` | view | | Visible, own, or publisher; else 404 |
| POST `/announcements` | create or createWithApproval | content, audiences | Makes a DRAFT |
| PATCH `/announcements/:id` | editOwn (A2 for published) | `revision`, content, audiences, `notifyOnUpdate` | Never status |
| POST `/:id/submit` | createWithApproval | `revision` | |
| POST `/:id/publish` | publishDirect | `revision, scheduledFor?` | |
| POST `/:id/approve` | approvePublish | `revision` | 403 on own post |
| POST `/:id/reject` | reject | `revision, reason` | |
| POST `/:id/unschedule` | publishDirect | `revision` | |
| POST `/:id/withdraw` | publishDirect or deleteAny | `revision, reason` | |
| DELETE `/:id` | deleteOwn or deleteAny | | DRAFT and REJECTED only |
| POST `/:id/confirm` | view | `revision` | Idempotent |
| GET `/:id/confirmations` | author or publisher | `filter=waiting\|done, cursor` | Name, group, time |
| POST `/audience/preview` | create or createWithApproval | audiences, `sendEmail` | `{ people, withDevice, emails, emailDays }` |
| POST `/image/upload-ticket` | unchanged | | |

Removed: `/pending`, `/drafts`, `/draft`, `/draft/:id*`.

### Notifications

| Method and path | Who | Note |
|---|---|---|
| GET `/notifications/feed` | any signed-in, guardians included | `cursor, unreadOnly, category` → `{ items, nextCursor, unreadCount }`; count is a database count |
| PATCH `/notifications/:id/read` | owner | 404 if not theirs |
| PATCH `/notifications/read-all` | owner | all rows |
| POST `/notifications/register-token` | any | moves the token to the caller |
| POST `/notifications/unregister-token` | any | only own |
| GET `/notifications/token-status` | any | |
| GET, PUT `/notifications/preferences` | any | categories relevant to the role |
| GET `/notifications/deliveries` | `notification.viewDeliveries` (new: admin, head) | `status, channel, cursor` |
| POST `/notifications/deliveries/:id/retry` | same | FAILED or EXPIRED only |
| GET `/notifications/usage` | same | today, month, waiting, guardians without an account |

Removed: `/settings/notifications` (GET, PUT) and `/users/me/notification-prefs`.

### Calendar

| Method and path | Permission | Note |
|---|---|---|
| GET `/calendar/events` | `calendar.view` | `from, to, categories`; audience filtered |
| POST `/calendar/events` | `calendar.createEvent` | `notify` flag |
| PATCH `/calendar/events/:id` | `calendar.editEvent`; own unless admin or head | `revision`, `notify` |
| POST `/calendar/events/:id/cancel` | `calendar.deleteEvent`, or own | `reason`, `notify` (default on) |

Removed: DELETE `/calendar/events/:id`.

### Guardian, public, cron

| Method and path | Note |
|---|---|
| GET `/parent/notices`, `/parent/notices/:id`; POST `/parent/notices/:id/confirm` | role `parent`; add to `PARENT_FENCE_ALLOWLIST` with the `/notifications/*` routes above |
| GET `/public/announcements`, `/news`, `/events`, `/academic-advertisements` (+ `/:id`) | same response shape, read from PostgreSQL; only PUBLISHED and `publicWebsite`; events: upcoming first |
| GET `/public/newsletter/confirm`, `/unsubscribe` | token required; `/unsubscribe` confirms with a POST from a page |
| GET and POST `/api/cron/comms-sweep` | `guardCron()` |

Removed: `/api/cron/scheduled-announcements`.

## 2. Screens

Every list has loading, empty, error (with "Try again") and more-results states. Every write button disables while sending and reports the result.

| # | Screen | What it must do |
|---|--------|-----------------|
| U1 | Bell panel (`PageHeader`) | 15 newest; true unread count; click marks that one read and opens its record; "Mark all read" is a button, opening the panel marks nothing; "See all notifications" → `/notifications` |
| U2 | `/notifications` (new) | All items, filter chips "All", "Unread", categories; "Show more" |
| U3 | `/announcements` | Tabs News, Adverts, Announcements, Events. Staff who write also get "Published", "Waiting for approval", "Scheduled", "Drafts", "Rejected". Search runs on the server. Students see the reading list only |
| U4 | `/announcements/[id]` (new) | Full post, audience in words, "I have read this" when required, then "You confirmed on <date>". Author and publishers: "Read by 34 of 120", waiting list, edit, withdraw with reason, history |
| U5 | Post form | Kind; title; body; audience picker (Everyone, Staff, Students, Guardians, Staff role, Class students, Class guardians; several allowed); event date for events; "Ask people to confirm they have read it"; "Also send by email" with "120 emails, about 3 days" (not allowed above 7 days); live count "Will reach 240 people, 180 with notifications on"; publish now or later; "Save draft", "Send for approval" or "Publish"; unsaved-change warning; reject reason shown when editing a rejected post |
| U6 | `/calendar` desktop and mobile | Server-filtered items; multi-day items on every day; cancelled items struck through with "Cancelled"; edit controls only where allowed |
| U7 | Event dialog | All-day switch; start and end; place; audience picker; "Tell the people concerned"; "Cancel event" with reason replaces delete |
| U8 | Settings → Notifications | Table of categories with Push and Email switches, each with an accessible name; "Turn on notifications on this device" button (the only place, with U9, that asks the browser); state shown: on, off, blocked, not supported; iPhone note: add to Home Screen first; load errors shown |
| U9 | Prompt banner | Once, dismissible, on the dashboard and parent home; never an automatic browser prompt at sign-in |
| U10 | Settings → Sent messages (new, admin and head) | Today "62 of 100 emails", month total, waiting, failed with reason and "Try again", guardians without an account |
| U11 | Approvals | Announcement items from PostgreSQL; own posts show no approve button; audience in words |
| U12 | Dashboards (admin, head, academic, teacher, student) | Latest 5 visible posts from GET `/announcements`; link to the record; posts awaiting confirmation marked "Please confirm" |
| U13 | Guardian notices (new) `/parent/notices`, `/parent/notices/[id]` | List and detail with confirm; which child it concerns; in `parentNav` |
| U14 | Guardian bell and settings | Same feed and switches inside the parent shell |
| U15 | Public news, notices, events, adverts, home | Same design; data from PostgreSQL; rich text rendered through the sanitiser; past events listed after upcoming |
| U16 | Newsletter confirm and unsubscribe pages (new) | A real page, not raw JSON |
| U17 | Navigation | Unread badge shows the real count and hides at zero or on error |

## 3. Words

Status: "Draft", "Waiting for approval", "Scheduled for 3 Feb, 08:00", "Published", "Rejected", "Withdrawn", "Cancelled".
Withdraw confirmation: "Withdraw this post? People will no longer see it. Messages already sent cannot be recalled."
Email estimate: "This sends 240 emails. The school can send 50 announcement emails a day, so the last arrives in about 5 days."
