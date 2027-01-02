# SMS Malawi settings and profiles: audit and research

Base commit `54d48b0` on `main`. Written 26 December 2026. No application code was changed.

## Bottom line

The GPT audit is mostly right about what it looked at, but it missed the most damaging defects. The foundation (typed settings registry, finance audit and dual control, revocation-checked sign-in, approvals adapters) is worth keeping. The work is to make the settings that exist actually act, before adding any new ones.

## What was reproduced by running the code

The real settings router and service were run with an in-memory database and cache.

| What a user does | What happens |
| --- | --- |
| Changes the current term to 3 | The system stays on term 1 |
| Renames the school | Report cards, transcripts and PDFs can keep the old name for up to 24 hours |
| Sets a session timeout | The endpoint was deleted by a later commit, so the value is ignored |
| Turns off a notification | It is saved somewhere no sender reads |
| Sets the payroll run window | Reports saved, stores nothing |
| Gets an error saving library or HR rules | Part of the change is saved anyway |
| Enters a `javascript:` link, a bad email, 150% attendance or `banana` as a date | Accepted |

## Found by reading the source

- Library loan period and book limit are not enforced. The browser supplies the due date.
- A student can resubmit first-time registration and reset its completion date.
- After a failed load, several screens still offer Save over built-in default values.
- 18 `settings.*` permissions are declared and the server checks none of them.
- Parents have no profile or notification screen. Students cannot update contact details after registration.

## Where the GPT audit was wrong or incomplete

- Server actions are not a third live write path. Nothing imports them.
- Library rules are not merely duplicated; neither copy is enforced.
- Notification toggles are not at risk of being ignored; they are always ignored.
- Its maturity scores have no stated method, so the plan uses pass or fail exit tests instead.
- Its `SettingRevision` proposal would have collided with Historical Continuity unless scoped to change history only.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| How are settings written? | One `commit()` for every route | Six separate paths caused the cache and partial-save defects |
| Settings nothing enforces? | Wire them or delete them | No data needs preserving |
| Caching | Redis only, cleared on every write | One serverless instance cannot clear another’s memory |
| Approval for settings changes | Not added; keep finance’s | Dual approval everywhere would stall a small team |
| Profile corrections | New request table inside the existing Approvals screen | The current pending-action model cannot hold old values, evidence or a due date |
| Idle timeout | Browser control, plus a server maximum session age | A server cannot trust a browser’s report of idleness |
| Login lockout settings | Remove | Sign-in happens in Firebase, not on this server |
| Profile photo | Needs approval | It prints on school documents |

## External research

- The [Malawi Data Protection Act 2024](https://www.mca.ac.mw/mca-siteup/uploads/Data%20Protection%20Act%202024.pdf) requires errors to be corrected within fourteen days of a request, so each correction request carries a due date. A local adviser should confirm how it applies to the school.
- [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/aal) advises at most 24 hours overall and 1 hour idle at its middle assurance level. Used as a benchmark only.
- [Firebase two-step verification](https://firebase.google.com/docs/auth/web/totp-mfa) needs the Identity Platform upgrade, so it is your call.

## Order of work

1. Urgent fixes: term, academic form, session timeout, cache, registration lock, payroll window.
2. One write path with history and permissions.
3. New navigation and shared form behaviour for existing screens.
4. Make library and finance settings take effect. (30 December: notifications moved to the communications plan, the attendance floor to analytics, grading save and report-card checks to the exam plan.)
5. Self-service profiles, then correction requests.
6. Account security and a release check across all roles.

Full task directions, data models, endpoints and screen rules are in the plan files delivered with this audit.

## Limits

No live database, browser session or deployment was tested. The other plan packs were reconciled with this one on 30 December (`docs/parallel-delivery/README.md`).
