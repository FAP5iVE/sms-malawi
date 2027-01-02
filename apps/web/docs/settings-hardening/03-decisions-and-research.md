# 03. Decisions and research

Each decision lists the options weighed. **Ask** marked defaults the owner could overturn; all of them were decided on 30 December (see the README) and the defaults below stand except where that table says otherwise.

**D1. One write path.** Options: patch each route; or one `settingsService.commit()` used by every route.
Chosen: `commit()`. Patching leaves six places to keep in step, which is how A-04 and A-10 happened.

**D2. Registry is the source of truth.** Extend `SETTING_META` (section, edit permission, consumer). A test fails if a registered key has no reader outside settings code.
This stops new decorative settings.

**D3. Keys that nothing enforces are wired or deleted**, never hidden. No data needs keeping.

**D4. Cache.** Options: keep the per-process map; version stamps; Redis only with invalidation on write.
Chosen: Redis only, 5 minute TTL, delete key plus all derived keys after commit. Without Redis, do not cache: one serverless instance cannot clear another's memory, and these are primary-key reads.

**D5. History.** Options: read `AuditLog`; new append-only `SettingRevision`.
Chosen: `SettingRevision` for "who changed what, from what, why", plus one audit event per change set. Restoring writes a new revision.

**D6. Approval for settings changes.** Chosen: none beyond finance rollout. One school, small management team; dual approval on every setting stalls work. History plus a required reason on policy sections gives accountability.
**Ask:** should grading changes need High Rank approval?

**D7. Effective dating.** Chosen: not generic. Past results are protected by Historical Continuity snapshots. Payroll and fee records must store the rate they used (check in ACC-3.5) instead of looking up a dated setting later.

**D8. Correction requests.** Options: reuse `PendingAction`; new `ProfileChangeRequest` with an approvals adapter.
Chosen: new table. `PendingAction` reviewers are fixed to admin and High Rank, and it has no from-value, evidence or due date. HR must review staff requests.

**D9. Field policy location.** Code registry, not a table. Type safe, tested, no admin screen to build.

**D10. Notification storage.** Options: more boolean columns; JSON; one row per user, category, channel.
Chosen: rows, storing only overrides. New categories need no migration.

**D11. Session control.** Idle timeout stays a browser control for shared devices; background refetches make a server idle clock unreliable and a client-reported idle time is not trustworthy.
The server enforces a maximum session age from the token's `auth_time`. Login attempt and lockout settings are removed (A-19).
Defaults: student idle 30 min, staff idle 60 min, maximum 24 h. 30 minutes is confirmed for computer-lab use (today 1 h and 5 h).

**D12. MFA.** Firebase TOTP needs the Identity Platform upgrade, a billing and console change. **Ask.** Default: design the screen slot, do not build.

**D13. Profile photo and login email.** Photo goes through approval. Login email stays institution-managed, because changing it desynchronises Firebase, the school record and invitations.

**D14. Information architecture.** Real routes, two groups: **My account** and **School setup**. The Hills rulebook bans "hub" in UI text. No pills, one surface per page, list navigation instead of a horizontal tab strip.

**D15. Exam officer and grading.** Follow the permission registry (exam officer and High Rank edit; reason required). The routes currently contradict it. **Ask.**

## Research

| Source | What it settles |
|---|---|
| Malawi Data Protection Act 2024, ss.14 and 21 ([text](https://www.mca.ac.mw/mca-siteup/uploads/Data%20Protection%20Act%202024.pdf)) | Errors must be corrected within 14 days of the request. Where consent is the legal basis for a child (under 18), a parent or guardian gives it. So every correction request gets `dueAt = submitted + 14 days`. Have a local adviser confirm how this applies to the school. |
| [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/aal) | For AAL2: overall timeout should be at most 24 h, inactivity at most 1 h. Used as a benchmark for D11, not a compliance claim. |
| [Firebase TOTP MFA](https://firebase.google.com/docs/auth/web/totp-mfa) | Requires Identity Platform and a verified email (D12). |

The field-level editing model also matches the GPT report's Frappe HR and Moodle references; those pages were not re-checked here.
