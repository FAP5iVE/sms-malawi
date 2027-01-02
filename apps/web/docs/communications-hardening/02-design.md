# Design

## 1. Shape

```
change (publish, mark absent, release results)
  └─ one transaction: business row + NotificationOutbox row
       └─ drain (right after the response, every 5 min by QStash, daily by Vercel cron)
            └─ handler for the event type
                 ├─ Notification rows (the in-app inbox)
                 └─ NotificationDelivery rows (push, email)
                       └─ deliver: FCM multicast; Resend within the daily allowance
```

PostgreSQL holds all records. Firebase keeps sign-in and push transport. Firestore is no longer used for announcements, events, inbox items or device tokens. All new code lives in `apps/web/src/server/services/comms/`.

## 2. Data model

Replaces the unused `Announcement` model, the current `CalendarEvent` model and `UserNotificationPref`.

```prisma
enum AnnouncementStatus { DRAFT PENDING_APPROVAL SCHEDULED PUBLISHED REJECTED WITHDRAWN }
enum PostType           { ANNOUNCEMENT NEWS EVENT ADVERTISEMENT }
enum AudienceKind       { EVERYONE STAFF STUDENTS GUARDIANS ROLE CLASS_STUDENTS CLASS_GUARDIANS }
enum NotificationCategory { ANNOUNCEMENT CALENDAR RESULTS FEES ATTENDANCE LEAVE LIBRARY PLACEMENT TASK RESOURCES STAFF ACCOUNT }
enum OutboxStatus       { PENDING PROCESSING DONE FAILED }
enum DeliveryChannel    { PUSH EMAIL }
enum DeliveryStatus     { QUEUED SENDING SENT FAILED SKIPPED EXPIRED }
enum EmailClass         { SECURITY PERSONAL PUBLIC BULK }

model Announcement {
  id                   String             @id @default(cuid())
  postType             PostType           @default(ANNOUNCEMENT)
  title                String
  body                 String
  status               AnnouncementStatus @default(DRAFT)
  publicWebsite        Boolean            @default(false)
  imageKey             String?
  authorName           String?
  eventDate            DateTime?          @db.Date
  requiresConfirmation Boolean            @default(false)
  sendEmail            Boolean            @default(false)
  scheduledFor         DateTime?
  publishedAt          DateTime?
  createdByUid         String
  createdByRole        String
  approvedByUid        String?
  approvedAt           DateTime?
  rejectedByUid        String?
  rejectedAt           DateTime?
  rejectionReason      String?
  withdrawnByUid       String?
  withdrawnAt          DateTime?
  withdrawReason       String?
  revision             Int                @default(1)
  createdAt            DateTime           @default(now())
  updatedAt            DateTime           @updatedAt
  audiences            AnnouncementAudience[]
  revisions            AnnouncementRevision[]
  confirmations        AnnouncementConfirmation[]
  @@index([status, publishedAt])
  @@index([status, scheduledFor])
  @@index([createdByUid, status])
  @@index([publicWebsite, postType, status, publishedAt])
  @@map("announcements")
}

model AnnouncementAudience {
  id             String       @id @default(cuid())
  announcementId String
  announcement   Announcement @relation(fields: [announcementId], references: [id], onDelete: Cascade)
  kind           AudienceKind
  role           String?      // only for ROLE
  classId        String?      // only for CLASS_*
  class          Class?       @relation(fields: [classId], references: [id], onDelete: Cascade)
  @@index([announcementId])
  @@index([kind, classId])
  @@map("announcement_audiences")
}

model AnnouncementRevision {   // written on every change after first submission
  id             String       @id @default(cuid())
  announcementId String
  announcement   Announcement @relation(fields: [announcementId], references: [id], onDelete: Cascade)
  revision       Int
  title          String
  body           String
  publicWebsite  Boolean
  audience       Json
  changedByUid   String
  createdAt      DateTime     @default(now())
  @@unique([announcementId, revision])
  @@map("announcement_revisions")
}

model AnnouncementConfirmation {
  id             String       @id @default(cuid())
  announcementId String
  announcement   Announcement @relation(fields: [announcementId], references: [id], onDelete: Cascade)
  revision       Int
  uid            String
  confirmedAt    DateTime     @default(now())
  @@unique([announcementId, revision, uid])
  @@map("announcement_confirmations")
}

model CalendarEvent {
  id             String    @id @default(cuid())
  title          String
  description    String?
  location       String?
  category       String    // existing CalendarEventCategory values
  allDay         Boolean   @default(false)
  isNonSchoolDay Boolean   @default(false)   // used by reporting to count school days
  startsAt       DateTime
  endsAt         DateTime
  createdByUid   String
  updatedByUid   String?
  cancelledAt    DateTime?
  cancelledByUid String?
  cancelReason   String?
  revision       Int       @default(1)
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt
  audiences      CalendarEventAudience[]
  @@index([startsAt, endsAt])
  @@index([createdByUid])
  @@map("calendar_events")
}

model CalendarEventAudience {
  id      String        @id @default(cuid())
  eventId String
  event   CalendarEvent @relation(fields: [eventId], references: [id], onDelete: Cascade)
  kind    AudienceKind
  role    String?
  classId String?
  class   Class?        @relation(fields: [classId], references: [id], onDelete: Cascade)
  @@index([eventId])
  @@map("calendar_event_audiences")
}

model NotificationOutbox {
  id          String       @id @default(cuid())
  eventKey    String       @unique
  type        String
  payload     Json
  status      OutboxStatus @default(PENDING)
  attempts    Int          @default(0)
  availableAt DateTime     @default(now())
  lockedAt    DateTime?
  lastError   String?
  createdAt   DateTime     @default(now())
  processedAt DateTime?
  purgeAt     DateTime?    // set when the row reaches DONE or FAILED; see section 5, Retention
  @@index([status, availableAt])
  @@index([purgeAt])
  @@map("notification_outbox")
}

model Notification {
  id         String               @id @default(cuid())
  uid        String
  category   NotificationCategory
  title      String
  body       String               // plain text only
  href       String?              // internal path
  entityType String?
  entityId   String?
  studentId  String?              // which child, for guardians
  dedupeKey  String
  readAt     DateTime?
  createdAt  DateTime             @default(now())
  purgeAt    DateTime             @default(dbgenerated("(now() + '180 days'::interval)"))
  @@index([purgeAt])
  @@unique([uid, dedupeKey])
  @@index([uid, readAt, createdAt])
  @@index([uid, createdAt])
  @@index([entityType, entityId])
  @@map("notifications")
}

model NotificationDelivery {
  id             String          @id @default(cuid())
  notificationId String?
  channel        DeliveryChannel
  uid            String?
  email          String?
  emailClass     EmailClass?
  template       String
  data           Json            // never passwords or reset links
  status         DeliveryStatus  @default(QUEUED)
  reason         String?
  attempts       Int             @default(0)
  availableAt    DateTime        @default(now())
  expiresAt      DateTime?
  lockedAt       DateTime?
  providerId     String?
  sentAt         DateTime?
  dedupeKey      String          @unique
  createdAt      DateTime        @default(now())
  purgeAt        DateTime        @default(dbgenerated("(now() + '90 days'::interval)")) // not expiresAt, which is the send deadline
  @@index([purgeAt])
  @@index([channel, status, availableAt])
  @@index([status, createdAt])
  @@index([uid])
  @@map("notification_deliveries")
}

model EmailUsageDay {
  day        DateTime @id @db.Date   // UTC day
  total      Int      @default(0)
  publicSent Int      @default(0)
  @@map("email_usage_days")
}

model DeviceToken {
  id         String   @id @default(cuid())
  uid        String
  token      String   @unique
  userAgent  String?
  createdAt  DateTime @default(now())
  lastSeenAt DateTime @default(now())
  @@index([uid])
  @@map("device_tokens")
}

model NotificationPreference {
  uid      String
  category NotificationCategory
  push     Boolean
  email    Boolean
  @@id([uid, category])
  @@map("notification_preferences")
}
```

`Class` gains the two back-relations.

## 3. Audience: one resolver

`services/comms/audience.ts` answers both "who receives this" and "may this person see this".

| Kind | Members |
|------|---------|
| EVERYONE | STAFF + STUDENTS + GUARDIANS |
| STAFF | active staff profiles |
| STUDENTS | active students with a login |
| GUARDIANS | claimed, active guardian profiles with an active link carrying `notices` |
| ROLE | active staff with that role (students are never a ROLE) |
| CLASS_STUDENTS | active students in the class, plus its class teacher |
| CLASS_GUARDIANS | guardians (as above) of those students, plus the class teacher |

A guardian link counts only when it is active, not waiting for re-verification, has the capability, and the profile is active. Reuse the predicate that `parentPortalService` / `authorizeChild` already applies; do not write a second one.

Invariant, tested: for every recipient the resolver returns, `canSee` is true; for every user it does not return, `canSee` is false (authors and publishers excepted in the manage view).

## 4. Announcement workflow

| From | Action | To | Who |
|------|--------|----|-----|
| DRAFT, REJECTED | submit | PENDING_APPROVAL | owner |
| DRAFT, REJECTED | publish now / later | PUBLISHED / SCHEDULED | publishDirect |
| PENDING_APPROVAL | approve | PUBLISHED, or SCHEDULED if a future time was asked | approver, not the author |
| PENDING_APPROVAL | reject (reason required) | REJECTED | approver |
| PENDING_APPROVAL | take back | DRAFT | owner |
| SCHEDULED | unschedule | DRAFT | publishDirect |
| SCHEDULED | time reached | PUBLISHED | sweeper |
| PUBLISHED | edit (new revision) | PUBLISHED | publishDirect |
| PUBLISHED | withdraw (reason required) | WITHDRAWN | publishDirect, deleteAny |
| DRAFT, REJECTED | delete | removed | owner, deleteAny |

Every transition is a conditional update on `(id, status, revision)`. Zero rows changed means HTTP 409 and "Someone else changed this. Reload and try again." The audit entry (`auditService.log(entry, tx)`) and the outbox row are written in the same transaction. Editing an important notice after publication asks for confirmation again (confirmations are per revision).

## 5. Sending

**Outbox.** `enqueue(tx, event)` inserts with `ON CONFLICT DO NOTHING` on `eventKey`.
**Claim.** `FOR UPDATE SKIP LOCKED`; rows stuck in PROCESSING for 5 minutes are reclaimed.
**Retry.** After 1, 5, 30 and 120 minutes; the fifth failure marks FAILED and shows on the delivery screen.
**Triggers.** `after()` in the API route handler when the request queued something; `/api/cron/comms-sweep` (QStash, every 5 minutes: 288 of the free 1,000 a day); the daily cron as backstop. One run has a 45 second budget and stops cleanly.

**Push.** To the user's `DeviceToken` rows with FCM multicast, 500 at a time, every message with a 7 day TTL (web push `TTL` header; `android.ttl` if a native app is added). Delete a token on `registration-token-not-registered`; delete on invalid-argument only if another token in the same batch accepted the same message. Prune tokens unseen for 60 days. No topics.

**Email allowance.** One gateway, `sendWithAllowance`, is the only code that calls Resend. It reserves a slot with a single conditional update before sending.

| Class | Used by | Sends only while today's total is below |
|-------|---------|------------------------------------------|
| SECURITY | password reset, new account, guardian invitation | 100 |
| PERSONAL | results, fees, leave, absence, contracts, applications from staff actions | 75 |
| PUBLIC | contact form, newsletter confirmation, public application receipt (also at most 20 a day between them) | 75 |
| BULK | announcement and newsletter email | 50 |

Also stop all classes except SECURITY at 2,900 in a calendar month. `EMAIL_DAILY_LIMIT` (default 100) scales the four figures in proportion, so a paid plan is a settings change. A queued email that finds no room waits for the next UTC day (02:00 school time) and expires at `expiresAt` (bulk, results, leave and applications 7 days; reminders and absence 1 day). Within a class, the soonest to expire goes first. If Resend answers that the quota is used up, set today's total to the limit.

Viability: this works only while the app and push carry the news. A list of 600 takes 12 days at the bulk rate, so the form shows the number of days and refuses email when it is more than 7. Results, fee and library messages use email only for people with no registered device.

**Retention.** Owner decision, 30 December 2026: old notifications are deleted automatically, after a fixed time held in the database and applied everywhere.

| What | Deleted after | How |
|------|---------------|-----|
| `notifications`, read or unread | 180 days from creation | `purgeAt`, set by a database default |
| `notification_deliveries` | 90 days from creation | `purgeAt`, set by a database default |
| `notification_outbox` rows that are DONE or FAILED | 30 days from finishing | `purgeAt`, set with the final status |
| A push message FCM is still holding for a device that is off | 7 days | TTL set on every send |

- The four periods are constants in `services/comms/retention.ts`, matching the column defaults. There is no setting to change or switch off.
- Every read of `notifications` (feed, unread count, mark read) filters `purgeAt > now()`, so a row disappears on time even if the clean-up is late.
- The sweep deletes expired rows in batches of 1,000 within its time budget and carries on next run.
- A producer never relies on an old row to stop a repeat. Its event key names the stage or period it is for, and a job raises it only inside that window or records that it has sent it in its own table.
- Not notifications, so never deleted by this: announcements and their revisions, confirmations, calendar events, preferences, email usage counts, audit entries and every school record.
- An email already sent, or a message already shown on a phone, cannot be taken back.

This is the only automatic deletion the owner has allowed. Confirm the periods with the legal advice in `00-README.md`.

SECURITY email is sent immediately and never stored in the queue, because it carries passwords or reset links. If it cannot be sent, the caller is told.

**Preferences.** In-app is always on. Push and email can be turned off per category. ACCOUNT cannot be turned off.

## 6. Events and recipients

| Event type | Raised by | Recipients | Push | Email |
|------------|-----------|------------|------|-------|
| `announcement.published` | publish, approve, sweeper | audience | yes | only if ticked (BULK) |
| `announcement.updated` | publisher edit with "tell people" | audience | yes | no |
| `announcement.submitted` | submit | approvers | yes | no |
| `announcement.decided` | approve, reject | author | yes | no |
| `newsletter.post` | publish of public NEWS with email ticked | confirmed subscribers | no | BULK |
| `results.released` | `releaseTermEndResults` | students; guardians with `results` | yes | PERSONAL, only if no device |
| `attendance.absent`, `attendance.corrected` | `markAttendance` | guardians with `attendance` | yes | PERSONAL, only if no device |
| `fees.reminder` | fee job | student; guardians with `fees` | yes | PERSONAL, only if no device |
| `library.overdue`, `library.notice` | library job and service | borrower | yes | PERSONAL (overdue), only if no device |
| `contract.expiring` | contract job | HR and the staff member | yes | PERSONAL |
| `leave.decided` | `hrService` | applicant | yes | PERSONAL |
| `placement.updated` | `placementService` | students concerned | yes | PERSONAL |
| `assignment.published` | `assignmentService` | students | yes | no |
| `approval.decided` | approvals hub | requester | yes | no |
| `task.waiting` | `pendingActionService` | admin, head | yes | no |
| `reconciliation.overdue` | reconciliation job | finance | yes | no |
| `calendar.changed`, `calendar.cancelled` | event service with "tell people" | event audience | yes | no |
| `profile.decided` | profile requests (settings hardening ACC-6) | requester | yes | no |
| `resources.alert` | assets jobs (assets plan AIH-8) | storekeeper, department head or holder | yes | no |
| `import.waiting` | data import approval request | approvers | yes | no |
| `staff.alert` | HR contract and licence alerts (HR-10) | hr and high_rank | yes | yes |
| `staff.cover` | lesson cover (HR-6) | covering teacher | yes | no |
| `staff.update` | appraisal or case update (HR-7, HR-8); text never names the matter | the person | yes | no |

`href` points at the record: `/announcements/<id>`, `/parent/notices/<id>`, `/calendar?date=YYYY-MM-DD`, and so on.

## 7. Calendar rules

- Sources keep their owners (exams, labs, leave, timetable, assignments, holidays, term dates). Announcements and manual events are filtered with the audience resolver.
- Range queries use overlap: `startsAt <= to AND endsAt >= from`. Ranges over 62 days are refused.
- Recurring holidays are projected onto every year in the range.
- Timetable: current term only, inside term dates, not on holidays. A student sees their class; a teacher sees their own periods.
- Dates are built and compared in school time.

## 8. Not built, on purpose

SMS, event reminders and replies, Chichewa versions, chat, a template editor, analytics dashboards, websockets, recurrence for manual events, FCM topics.
