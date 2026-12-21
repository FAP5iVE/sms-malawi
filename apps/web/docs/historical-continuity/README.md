# Historical continuity: data history and storyline for SMS Malawi

[CHANGE TYPE]: NEW FILE. **Plan documentation only.** No code, schema or migration has been changed or applied. Based on `main @ 973ae20` (20 Dec 2026, finance hardening P1-P8 merged).

## What this is

A verified plan for making the ERP remember: for every student (and later staff, users and assets) it should be possible to see what happened, when, who did it, and what a document looked like **when it was issued**, without losing facts when records are edited, promoted, reopened or regenerated.

It started from a pasted audit (H-01..H-18). The audit was **not** taken as true: each claim was checked in the code, several were downgraded or dropped, and nine problems the audit missed were added (for example, grading-scale edits are unaudited and silently re-grade every old report card).

## Read in this order

| Part | File | Answers |
|---|---|---|
| 1 | `01-verification-and-decisions.md` | What is true in the code, what finance hardening already fixed, what we drop and why |
| 2 | `02-architecture-and-data-model.md` | Principles, time model, the nine small tables, constraints, privacy and retention, migration order |
| 3 | `03-service-and-workflow-spec.md` | Exactly where each hook goes in existing services, the finance projector, integrity rules, backfill |
| 4 | `04-timeline-ui-and-permissions.md` | The Journey tab, permission mapping, Hills rulebook checklist |
| 5 | `05-roadmap-phases-testing.md` | Phases C1-C6, task ids, acceptance, rollout/rollback, tests, owner checklist |
| 6 | `06-ui-backend-parity.md` | **Every UI has its backend and every backend has its UI**: matrix, ops surface, reverse check |
| - | `DECISIONS.md` | D-xx decisions (options, choice, what would change my mind), OQ-xx owner questions **with defaults**, V-xx re-verify checks, C-xx corrections, sources |

## The plan in one screen

- **Idea:** *capture what would otherwise be lost; project what is already kept.* Finance, asset custody and staff promotions already keep durable history, so they are read, not rebuilt. Finance write paths are not touched.
- **Seal at publication:** report cards and transcripts are built from a frozen result set taken at release, so they cannot change when a class, teacher or grading scale changes later.
- **Enrollment episodes:** one service owns class and status changes; each class stay is a row with dates and exit details.
- **One small event spine** (`history_events`) written in the same transaction as the change, shown as the student's **Journey** (chapters = class stays).
- **Phases:** C1 stop the loss (with a first Journey) → C2 results and documents that stay true → C3 enrollment and lifecycle → C4 Journey complete → C5 follow-ups and as-at → C6 adapters, integrity, retention.
- **Parity rule:** nothing ships half-built. Each task delivers the API, the screen, the permission check and a test together; background jobs are visible on **Settings → Data history**.
- **Privacy:** history rows are redactable; retention is a setting with a dry-run report only; no welfare content in events or audit; staff-only in v1.

## Dropped from the audit (with reasons in Part 1 §4)

Event outbox, event-link table, lifecycle and period-snapshot tables, extending the finance hash chain to student data, persisted risk-score history, assignment resubmission revisions (deferred).

## What I need from you (all have safe defaults; reply "approve defaults" or answer individually)

OQ-01 is production data real or still demo? · OQ-02 first-release scope · OQ-03 retention stance · OQ-05 legal confirmation before redaction ships · OQ-06 reopening results after release · OQ-09 whether C1/C2 land inside or after the active Hills phase · OQ-12 where the Data history page lives. Full list with defaults in `DECISIONS.md` §2.

## Constraints this plan respects

Only the owner pushes to `main`; merging runs `tools/migrate-deploy.mjs` on production, so no migration is authorised here; nothing destructive without a named target; never commit `.env`, `service-account.json` or Next-generated `AGENTS.md`/`CLAUDE.md`; Prisma and database verification is run by the owner on Windows PowerShell with copy-ready commands (Part 5 §5); Hills rulebook and logic-diff gate apply to every UI and server change.

## Not legal advice

Part 2 §13 summarises the Malawi Data Protection Act, 2024 as read for this plan. It is not legal advice; OQ-05 asks for confirmation before redaction is built.
