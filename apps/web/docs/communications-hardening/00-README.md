# Communications hardening: start here

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Scope: notifications, announcements, calendar, email, push, guardian notices and the public posts.
Audited at `main` `54d48b0`; **revised 30 December 2026** to stay in step with the other plans (`main` is now `8727a5d`). Intended location in the repository: `apps/web/docs/communications-hardening/`.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

**This plan is the only sender.** It owns notifications, preferences, device tokens, email and the calendar model for every other plan.

## Files

| File | What it is |
|------|------------|
| `01-audit-and-research.md` | What is wrong today, with evidence |
| `02-design.md` | The design: data model, audience, workflow, sending, limits |
| `03-api-and-screens.md` | Every route and every screen |
| `04-tasks-hotfix-and-foundation.md` | Phase 0 (security fixes) and phase 1 (database and sending) |
| `05-tasks-announcements-and-calendar.md` | Phases 2 and 3 |
| `06-tasks-notifications-guardians-release.md` | Phases 4 to 7 |
| `07-coverage-matrix.md` | Every existing and new file, and the task that owns it |

## Owner decisions

| Question | Decision |
|----------|----------|
| Money | No paid email or scheduling plan. A guard keeps email within 100 a day |
| SMS | **Not in this work.** The stub and the SMS settings are removed. No provider is integrated |
| Who posts | Staff only. Students read |
| Extras | Absence alerts to guardians, and "I have read this" on important notices |
| Left out | Event reminders and replies, Chichewa versions, chat or two-way messaging |
| Data | Existing data is disposable |

## Decisions made for you (reverse any before the task named)

| # | Decision | Why | Task |
|---|----------|-----|------|
| A1 | Teachers (`lower_rank`) can no longer approve announcements. Admin, head (`high_rank`) and academic can | They were moderating student posts, which no longer exist | 2.2 |
| A2 | A published post is edited only by someone who can publish directly. Others withdraw it or copy it to a new draft | Sending a live post back to "pending" would make it vanish while waiting | 2.2 |
| A3 | Email is off by default on an announcement. The author ticks it and sees how many days it will take | 100 a day | 2.3 |
| A4 | Absence alerts wait 30 minutes so a marking mistake can be corrected first, and only fire for today's register | Avoids false alarms and alerts for back-filled days | 5.2 |
| A5 | Alerts go only to guardians with an active, verified portal link and the matching capability | Same rule that already controls portal access | 5.1 |
| A6 | Guardians without a portal account get nothing. The delivery screen counts them | Without SMS there is no safe way to reach them | 5.2 |
| A7 | Fee reminders: `fee_reminder_days_before` days before (the existing setting, default 3), on the due day, then weekly while overdue. Library: once, then weekly | Today they repeat daily | 4.2 |
| A8 | Calendar events are cancelled, not deleted. Own events only, except admin and head | History and accountability | 3.1 |

## Things only the owner can do

1. **Now:** release phase 0. It closes a live hole.
2. In Upstash, open QStash and create one schedule: `*/5 * * * *` to `https://<your-domain>/api/cron/comms-sweep`, with the forwarded header `Authorization: Bearer <CRON_SECRET>`. Without it, scheduled posts, retries and absence alerts wait for the 04:00 UTC daily run.
3. In Resend, verify the school's domain and set the sender address to it. The fallback test sender cannot be used for real recipients (from general knowledge, confirm in Resend).
4. **Decided 30 Dec:** move the project to Vercel Pro before real use. Vercel's terms limit the free Hobby plan to non-commercial personal use.
5. **Decided 30 Dec:** the notice wording for messages, retention and hosting outside Malawi is in Student 360 Part 5 Appendix B (applied by production hardening P0-6). A legal adviser should still read it before go-live.

## Rules for whoever implements this

- Do not push, merge or deploy without the owner's explicit say. Merging to `main` runs database migrations on production.
- No new paid service and no new npm package. No SMS code.
- One task, one commit, on a branch named `comms/phase-N`.
- Interface work follows `docs/hills/RULEBOOK.md`: plain words, sentence case, no raw enum values, status as coloured text with a dot (`StatusText`), 44px targets, unsaved-change warning in dialogs, "Show more" paging (25 desktop, 20 mobile).
- School time is `Africa/Blantyre` (UTC+2). Never format a date on the server without it.
- A change and the messages it causes are written in one database transaction.
- Run before each commit: `pnpm --filter web typecheck`, `pnpm --filter web test:unit`, `pnpm --filter web lint`. Database tests: `pnpm --filter web test:integration` with `TEST_DATABASE_URL` pointing to a throwaway Neon branch.
- Migrations use this plan's block, `202704…` with `_comms_`. Before merging, check `prisma migrate status` is clean.
- Phase 0 touches no file `feat/student-360` changes, so it can ship before or after it is merged. Phase 1 onwards starts after the merge.
- The HR plan (`docs/hr-staff-360`) sends its notices through `enqueue()` from task 1.3. Do not build a second sender.

## Order

Phase 0 ships alone and first. Then phases 1 → 2 → 3 → 4 → 5 → 6 → 7 in order. Release phases 1 to 6 together: part way through, some screens still read the old storage.

## Taken over from, or given to, other plans (30 Dec)

| What | Change |
|---|---|
| Settings hardening Phase 4 (notification table, policy, preferences API and screens) | Moved here (tasks 1.1, 1.5, 4.3). It had designed a second `notification_preferences` table |
| Production hardening's contact-form and email escaping, fee-reminder SMS wording, announcement and calendar wording | Here (0.4, 4.x, 2.5, 3.3), to its standards |
| Analytics AH-3.3 `isNonSchoolDay` calendar field | Here (3.1, 3.3) |
| School-time helpers | Production hardening F-2 owns `schoolTime.ts` |
| HR plan notices and leave emails | HR calls `enqueue`; staff audiences use HR's `REACHABLE_STATUSES` (HR-0) |
| Events from other plans | Profile decisions (settings), stock and asset alerts (assets), imports awaiting approval (data import): their plans call `enqueue`; do not let them send directly |

## Review focus

Failures most likely to reach a real person. Each has a test in the named task.

1. A crafted request changes a post's status or audience (0.1, 2.2).
2. A guardian sees or is alerted about a child they are not actively linked to (1.4, 5.1, 5.2).
3. The same message arrives twice after a retry, a double click or an overlapping sweep (1.3, 1.5).
4. Email stops for password resets because bulk mail used the day's allowance (1.6).
5. A post or event for one class shows its title to another class (1.4, 3.2).
