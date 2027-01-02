# Phases 2 and 3 implementation plan: announcements and calendar

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:executing-plans, task by task, no sub-agents.

**Goal:** announcements and events that are stored, approved, targeted and shown correctly.

**Spec:** `02-design.md` sections 2 to 7, `03-api-and-screens.md`. **Constraints:** `00-README.md`.

**Needs:** phase 1.

## Phase 2: announcements

### Task 2.1: (moved)

The announcement tables are created in task 1.1.

### Task 2.2: Service and workflow

**Files:** create `src/server/services/comms/announcements.ts`; delete `src/server/services/announcementService.ts` at the end of 2.5; modify `packages/shared/schemas/announcement.ts`, `permissions.ts` (A1), `auditService.ts` (`announcement.created|submitted|published|approved|rejected|updated|withdrawn|deleted|scheduled|confirmed`); test `announcementWorkflow.itest.ts`.

**Consumes:** `enqueue`, `AudienceRulesSchema`, `canSee`, `audienceWhere`.

**Produces:**
- `Actor = { uid: string; role: string; superUser: boolean }`
- `create(input, actor)`, `edit(id, revision, patch, actor)`, `submit(id, revision, actor)`, `publish(id, revision, actor, scheduledFor?)`, `approve`, `reject(…, reason)`, `unschedule`, `withdraw(…, reason)`, `remove(id, actor)`
- `listVisible(viewer, {cursor, postType, q, limit})`, `listManaged(actor, {status, cursor})`, `getFor(viewer, id)`
- `promoteDue(now: Date): Promise<number>`
- errors `ConflictError` (409), `ForbiddenError` (403), `NotFoundError` (404)

- [ ] Tests: one per row of the workflow table, allowed and refused; two concurrent approvals give one success, one 409 and one `announcement.published` event; approving your own post is 403 even for a super user; a future `scheduledFor` survives approval as SCHEDULED; `promoteDue` run twice publishes once; editing a published post writes a revision and clears nothing else; a failed audit write rolls the change back; `listVisible` with 300 newer invisible posts still returns the older visible one; NEWS and ADVERTISEMENT are forced public-only as `resolveCreateFields` does today; EVENT without `eventDate` is refused at submit.
- [ ] Add `promoteDue` as the first step of `runSweep`; delete `src/app/api/cron/scheduled-announcements/route.ts` and the daily-task entry from 0.3.
- [ ] Implement with conditional `updateMany`. Handlers for `announcement.published|updated|submitted|decided` and `newsletter.post` go in `comms/handlers/announcements.ts` with their own test (audience only, plain-text body, `href` to the record).
- [ ] Commit.

### Task 2.3: Routes, approvals, confirmation

**Files:** rewrite `src/server/routes/announcements.ts`; rewrite `src/server/services/approvals/announcementAdapter.ts`; create `comms/confirmations.ts`, `comms/audiencePreview.ts`; modify `approvalHubService.ts` (`notifiesRequester: true`); test `announcementRoutes.itest.ts`, `confirmations.itest.ts`.

**Produces:** the announcement routes in `03`; `confirm(id, revision, viewer)`; `roster(id, filter, cursor)`; `preview(rules, sendEmail): { people, withDevice, emails, emailDays }` with `emailDays = ceil(emails / bulkPerDay)`.

- [ ] Tests: each route refuses the wrong role; a hidden post is 404; confirming twice gives one row; confirming an old revision is 409; a person outside the audience cannot confirm; roster totals equal inbox rows minus confirmations; `emailDays` for 240 at 50 a day is 5; submitting with email when `emailDays` is over 7 is refused.
- [ ] Implement. Commit.

### Task 2.4: Public website reads

**Files:** modify `src/server/routes/public.ts`, `src/lib/publicPostSeo.ts`, `src/app/sitemap.ts`, `src/hooks/usePublic.ts`; public pages only if a field name changes.

- [ ] Tests: drafts, pending, withdrawn and non-public posts are absent from lists, detail (404) and sitemap; events are upcoming first, then past; a database error gives a JSON 500, not a hang.
- [ ] Implement; keep response shapes. Commit.

### Task 2.5: Screens U3, U4, U5, U11, U12

**Files:** `src/hooks/useAnnouncements.ts`; `src/app/(auth)/announcements/page.tsx` (split into `components/announcements/AnnouncementList.tsx`, `ManageTabs.tsx`); create `app/(auth)/announcements/[id]/page.tsx`, `components/announcements/AnnouncementDetail.tsx`, `ConfirmationRoster.tsx`, `AudiencePicker.tsx`; rewrite `AnnouncementForm.tsx`; `components/approvals/approvalDisplay.tsx`; the five dashboards; `packages/shared/constants/pageAccess.ts`; component tests.

**Produces:** `AudiencePicker({ value: AudienceRule[], onChange, classes })`, reused by the event dialog.

- [ ] Component tests: the form cannot be sent with no audience for a non-public kind; the email line reads as in `03` section 3; students see no write controls; confirm button becomes the confirmed line; a 409 shows the reload message and keeps what was typed.
- [ ] Build to `03` section 2. Delete `announcementService.ts`, and with it the announcement search seeding in `algoliaAdmin.ts`, `algoliaService.ts` and `AlgoliaSeedPanel.tsx`, which imports it.
- [ ] Run `hills:test`, typecheck, lint; check each screen at 390px and 1280px, light and dark, with keyboard only; save screenshots for the owner. Commit.

## Phase 3: calendar

### Task 3.1: Model, migration, service

**Files:** `schema.prisma`; `migrations/20270403000000_comms_calendar_v2`; rewrite `src/server/services/calendarEventService.ts`; `packages/shared/schemas/calendarEvent.ts`; test `calendarEvents.itest.ts`.

- `CalendarEvent` has `isNonSchoolDay Boolean @default(false)` (moved here from analytics AH-3.3, which reads it to count school days); only roles that may publish can set it.

**Produces:** `createEvent(input, actor, notify)`, `updateEvent(id, revision, patch, actor, notify)`, `cancelEvent(id, reason, actor, notify)`, `listEvents(from, to, viewer)`.

- [ ] Tests: an event starting before `from` and ending inside is returned; `endsAt < startsAt` refused on create and on a one-sided update; all-day event stored as school-day bounds; a teacher cannot edit another's event (403), the head can; cancel keeps the row; `notify` enqueues `calendar.changed|cancelled` once with key `cal:{id}:{revision}`; audit holds before and after values in the same transaction.
- [ ] Implement, with the two handlers. Commit.

### Task 3.2: Aggregation

**Files:** split `src/server/routes/calendar.ts` into the router and `src/server/services/calendar/sources/*.ts` (one per source), `aggregate.ts`; keep `lib/calendarVisibility.ts`; test `calendarSources.itest.ts`.

**Produces:** `type CalendarSource = (range: {from: Date; to: Date}, viewer: ViewerContext) => Promise<CalendarItem[]>`; `aggregate(range, viewer, categories)`.

- Term dates come from `termCalendarService` (analytics AH-1.1); public holidays, including substitute days, from HR's working calendar (HR-0 T10). The exam source also serves exam hardening EX-52's timetable view.
- [ ] Tests: a recurring holiday stored in 2026 appears in 2027; no lessons on a holiday or outside term; only the current term's slots; a student gets only their class's lessons; a teacher only their own; an announcement for another class gives no title; a 63-day range is 400; a lesson on Monday stays on Monday when the server is in UTC; one failing source returns the others plus `partial: true`.
- [ ] Move each source, then fix it. Commit.

### Task 3.3: Screens U6, U7

**Files:** `hooks/useCalendarEvents.ts`, `app/(auth)/calendar/page.tsx`, everything in `components/calendar/`; component tests.

- The event dialog has a "No school this day" checkbox for `isNonSchoolDay`.
- [ ] Tests: a three-day event shows on three days; cancelled style and label; no edit control on another person's event for a teacher; all-day switch hides the times; delete is gone and cancel asks for a reason; `partial` shows "Some items could not be loaded".
- [ ] Build; same visual checks as 2.5. Commit.
