# Phase 0 (hotfix) and phase 1 (foundation) implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans, task by task, in one session. The owner does not want sub-agents used on this work.

**Goal:** close the live holes, then put the database and sending engine in place.

**Architecture:** transactional outbox in PostgreSQL, drained after requests and by schedule; one audience resolver; one email gateway with a daily allowance.

**Tech stack:** Next.js 16, Express routers, Prisma 6 on Neon, zod, Vitest, Firebase Admin, Resend.

**Spec:** `02-design.md`, `03-api-and-screens.md`. **Global constraints and review focus:** `00-README.md`.

All paths are under `apps/web/` unless they start with `packages/` or are `vercel.json` (repository root).

## Phase 0: hotfix (ships alone)

### Task 0.1: Close the approval bypass

**Files:** modify `src/server/routes/announcements.ts`, `src/server/services/announcementService.ts`, `packages/shared/schemas/announcement.ts`, `packages/shared/types/permissions.ts`, `src/app/(auth)/announcements/page.tsx` (no write controls for students); test `src/server/services/__tests__/announcementEditRules.test.ts`.

**Produces:** `AnnouncementEditSchema = AnnouncementObjectSchema.pick({title,body,eventDate,imageKey,authorName}).partial().strict()`.

- [ ] Write failing tests: `AnnouncementEditSchema.safeParse({status:'PUBLISHED'}).success` is false; same for `publicWebsite`, `targetAll`, `targetRoles`, `postType`; `{title:'New title'}` parses to exactly `{title:'New title'}`; editing a PUBLISHED or SCHEDULED post without publishDirect throws 409; `publishAnnouncement` on DRAFT, REJECTED or PUBLISHED throws 409; approving your own post throws 403; `ROLE_PERMISSIONS.student` has no `announcement.createWithApproval`, `editOwn` or `deleteOwn`.
- [ ] Run `pnpm --filter web test:unit announcementEditRules`; expect failures.
- [ ] Use the new schema in PATCH `/:id`; add the status checks; run the body through `sanitizeRichText` on edit; remove the three student grants.
- [ ] Run the test, then `typecheck`. Regenerate `docs:security`.
- [ ] Commit `fix(announcements): stop edits from publishing or retargeting posts`.

### Task 0.2: Let the push worker load

**Files:** modify `vercel.json`; test `src/__tests__/csp.test.ts`.

- [ ] Failing test: parse `../../vercel.json`; the `script-src` directive contains `https://www.gstatic.com`.
- [ ] Add it. Run the test.
- [ ] Commit `fix(push): allow the Firebase scripts the service worker imports`.
- [ ] After release, the owner checks in the browser (Application → Service workers) that the worker is active. Record the result.

### Task 0.3: Make scheduled posts publish (until 2.2)

**Files:** modify `src/app/api/cron/daily-tasks/route.ts`; test beside the existing job tests.

- [ ] Failing test: the daily task list includes `scheduled-announcements` and calls `promoteDueScheduled`.
- [ ] Add it in the same per-task error isolation as the others. Commit.

### Task 0.4: Stop title leaks and HTML injection

**Files:** modify `src/server/routes/calendar.ts`, `src/server/templates/emails/announcement.ts`, `src/server/routes/public.ts`, `src/server/services/notificationService.ts`; test `src/server/__tests__/commsInjection.test.ts`.

**Uses:** the existing `escapeHtml` in `@/lib/escapeHtml` (do not add another).

- [ ] Failing tests: a calendar request by a role outside a post's `targetRoles` returns no item for it; a title `<a href=x>y</a>` appears escaped in the announcement email; the same for contact-form name, subject and message, and the pending-action description.
- [ ] Failing test: with no saved `school_email` row, `POST /public/contact` returns a plain 503 and sends nothing (never fall back to the built-in default address). This and the escaping are production hardening's N21, done here.
- [ ] Filter calendar source 8 with the same rule as `listForViewer`; escape the values.
- [ ] Run tests. Commit.

### Task 0.5: Signed unsubscribe links

**Files:** create `src/server/lib/unsubscribeToken.ts`; modify `src/server/routes/public.ts`, `announcementService.ts`; test `unsubscribeToken.test.ts`.

**Produces:** `makeUnsubscribeToken(email: string): string` (HMAC-SHA256 of `newsletter-unsubscribe:` plus the lower-cased email, keyed with `CRON_SECRET`, hex), `checkUnsubscribeToken(email, token): boolean` (constant time).

- [ ] Failing tests: valid token passes; other email, altered token and empty token fail; unsubscribe without a valid token returns 400 and changes nothing.
- [ ] Implement; put the token in every newsletter link. Commit.

**Release gate 0:** owner releases. Check: a teacher account cannot publish by editing; the push worker registers.

## Phase 1: foundation

### Task 1.1: Schema and migration

**Files:** modify `prisma/schema.prisma`; create `prisma/migrations/20270401000000_comms_foundation/migration.sql`.

- [ ] Add every model and enum in `02-design.md` section 2 **except** `CalendarEvent` and `CalendarEventAudience` (task 3.1). Drop the old `announcements` table and model; nothing queries it. Keep `UserNotificationPref` until 4.3. The `purgeAt` columns and their database defaults (`02` section 5, Retention) are part of this migration.
- [ ] `pnpm exec prisma validate`, `pnpm exec prisma migrate dev --name comms_foundation` against a throwaway branch, `typecheck`.
- [ ] Commit.

### Task 1.2: School time

**Uses:** `packages/shared/utils/schoolTime.ts` and `format.ts` from production hardening F-2 (`SCHOOL_TIME_ZONE`, `schoolDayOf`, `startOfSchoolDay`, `endOfSchoolDay`, `formatDate`, `formatDateTime`). Do not create a second set; the helpers already exist in `utils/assignment.ts`.

- [ ] If F-2 has not merged, do its `schoolTime.ts` step exactly as that plan writes it (move, re-export, add `startOfSchoolDay`), and tell its owner.
- [ ] Tests: `schoolDayOf(new Date('2027-01-01T22:30:00Z')) === '2027-01-02'`; `startOfSchoolDay('2027-01-02').toISOString() === '2027-01-01T22:00:00.000Z'`.

### Task 1.3: Outbox

**Files:** create `src/server/services/comms/outbox.ts`, `events.ts` (zod payload per event type in `02-design.md` section 6); test `src/server/__integration__/commsOutbox.itest.ts`.

**Produces:**
- `type CommsEvent = { type: EventType; key: string; payload: EventPayload; availableAt?: Date }`
- `enqueue(tx: Prisma.TransactionClient, e: CommsEvent): Promise<void>`
- `claimBatch(n: number): Promise<OutboxRow[]>`, `complete(id)`, `fail(id, error)`

- [ ] Integration tests: same key enqueued twice gives one row; a rolled-back transaction leaves none; two parallel `claimBatch(10)` calls over 10 rows share none; a row locked 6 minutes ago is claimed again; the fifth `fail` sets FAILED; a future `availableAt` is not claimed.
- [ ] Implement with `createMany({skipDuplicates:true})` and a raw `FOR UPDATE SKIP LOCKED` claim. Commit.

### Task 1.4: Audience resolver

**Files:** create `src/server/services/comms/audience.ts`, `packages/shared/schemas/audience.ts`; test `commsAudience.itest.ts`.

**Produces:**
- `AudienceRule = { kind: AudienceKind; role?: string; classId?: string }`; `AudienceRulesSchema` (1 to 20 rules, `role` only with ROLE and a real staff role, `classId` only with CLASS_*)
- `resolveRecipients(rules): Promise<Recipient[]>` where `Recipient = { uid: string; group: 'staff'|'student'|'guardian'; email: string|null; studentIds: string[] }`, one row per uid
- `viewerContext(uid: string, role: string): Promise<ViewerContext>`
- `canSee(rules, ctx): boolean`; `audienceWhere(ctx)`: the same rule as a Prisma filter
- `describeAudience(rules): string` ("Staff; Form 2 East guardians")

- [ ] Fixture: two classes; students, one teacher each; guardians with an active link, a pending link, a link without `notices`, a re-verify flag; a disabled staff member; a student without login.
- [ ] Tests: each kind returns exactly the fixture members; excluded guardians never appear; a guardian of two children appears once with both ids; for every (rule set, user) pair `canSee` equals membership and `audienceWhere` selects the same posts.
- [ ] Implement. Commit.

### Task 1.5: Dispatcher, inbox and push

**Files:** create `comms/dispatcher.ts`, `comms/inbox.ts`, `comms/pushSender.ts`, `comms/deviceTokens.ts`, `comms/preferences.ts`; tests `commsDispatcher.itest.ts`, `pushSender.test.ts`.

**Consumes:** 1.3, 1.4.

**Produces:**
- `type Handler<T> = (payload: T) => Promise<{ inbox: InboxDraft[]; deliveries: DeliveryDraft[] }>`; `registerHandler(type, handler)`
- `drain(opts: { budgetMs: number }): Promise<{ events: number; pushes: number; emails: number }>`
- `plainText(html: string, max: number): string`
- `registerDevice(uid, token, userAgent)`, `removeDevice(uid, token)`, `pruneDevices(olderThanDays = 60)`
- `allows(uid, category, channel): Promise<boolean>`

- [ ] Tests: processing one event twice gives one inbox row and one delivery per person; a handler that throws leaves no rows and schedules a retry; a turned-off push preference gives no push delivery but keeps the inbox row; `plainText('<p>Hello <b>all</b></p>', 100) === 'Hello all'`; registering a token held by another uid moves it; a "not registered" reply deletes the token; an invalid-argument for every token in a batch deletes none; 1,201 tokens make three calls; every push is sent with the 7 day TTL.
- [ ] Implement. Commit.

### Task 1.6: Email gateway and allowance

**Files:** create `comms/emailGateway.ts`, `comms/emailAllowance.ts`; modify `src/lib/email.ts`; test `emailAllowance.itest.ts`, `emailGateway.test.ts`.

**Produces:**
- `reserve(cls: EmailClass, now: Date): Promise<boolean>`; `markExhausted(now)`; `usage(now): { today, limit, month, waiting }`
- `sendWithAllowance(msg: { cls: EmailClass; to: string; subject: string; html: string; idempotencyKey: string }): Promise<'sent'|'no_allowance'|'failed'>`
- `deliverQueuedEmails(budgetMs)`: SECURITY never queued; order PERSONAL, PUBLIC, BULK, oldest first

- [ ] Tests (limit 100): BULK refused at total 50 while PERSONAL and SECURITY pass; PERSONAL refused at 75; SECURITY refused only at 100; the 11th PUBLIC in a day refused; 200 parallel reservations end with total exactly 100; month total 2,900 refuses all but SECURITY; a new UTC day starts at zero; a queued message past `expiresAt` becomes EXPIRED; a quota error from Resend calls `markExhausted`.
- [ ] Implement the reservation as one `UPDATE … WHERE total < $ceiling` after an upsert of the day row. Check in Resend's docs how to send an idempotency key and use `delivery.id`.
- [ ] Make the existing `sendEmail` in `src/lib/email.ts` go through the gateway with class PERSONAL by default, so every current caller is guarded from this task on. Point password reset, account creation and guardian invitation at `sendWithAllowance({cls:'SECURITY'})`, and contact and newsletter confirmation at PUBLIC. Data import's invitations (IMP-2.7) send through the same call as SECURITY and keep their own lower daily cap.
- [ ] Commit.

### Task 1.7: Triggers

**Files:** create `src/app/api/cron/comms-sweep/route.ts`, `comms/trigger.ts`; modify `src/app/api/[[...slug]]/route.ts`, `daily-tasks/route.ts`, `.env.example`; test `commsSweep.test.ts`.

**Produces:** `runSweep(): Promise<SweepReport>` = `drain` → `deliverQueuedEmails` → `pruneDevices` → retention clean-up (`02` section 5, `services/comms/retention.ts`). Task 2.2 adds scheduled posts as the first step. `markQueued()` / `wasQueued()` on the request context that `enqueue` sets.

- [ ] Tests: the route answers 401 without the bearer secret; GET and POST both run the sweep; one failing step does not stop the others.
- [ ] Clean-up tests: a notification 181 days old is gone from the feed and the unread count before the sweep runs, and deleted by it, read or unread; one 179 days old stays; a delivery goes after 90 days; a DONE or FAILED outbox row 30 days after finishing; PENDING and PROCESSING rows are never deleted; 2,500 expired rows are cleared in batches; announcements and confirmations are untouched.
- [ ] In the API route handler call `after(() => drain({budgetMs: 20_000}))` when `wasQueued()`. Confirm it runs on a preview deployment; if `after` is not available from inside the Express bridge, call it in the outer route function after the response promise resolves.
- [ ] Commit.
