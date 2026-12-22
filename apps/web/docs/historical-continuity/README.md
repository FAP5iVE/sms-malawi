# Historical continuity: data history for SMS Malawi (complement to Student 360)

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026). **Plan documentation only.** No code, schema or migration has been changed or applied.

## What this is

A verified plan for making the ERP remember: what happened to a student, user, staff member or asset, who did it, and what a document looked like **when it was issued**, without losing facts when records are edited, reopened or regenerated.

It started from a pasted audit (H-01..H-18) that was **not taken as true**: each claim was checked in the code, several were downgraded or dropped, and ten problems the audit missed were added (for example, grading-scale edits are unaudited and silently re-grade every old report card).

## Revision history

| Revision | Date | Change |
|---|---|---|
| 1 | 20-21 Dec | First plan (merged) |
| 2 | 21 Dec | Greenfield: the database is demo data being reset to empty, so no backfill, flags or reconstruction |
| **3** | **22 Dec** | **Reconciled with Student 360** (`docs/student-360`, accepted and already being built). This plan is now its **complement** and is designed to be built **in parallel** with it, joined by small integration tasks at the end |

## Read in this order

| Part | File | Answers |
|---|---|---|
| **7** | **`07-parallel-delivery-contract.md`** | **Start here.** Who owns what, how the two lanes avoid each other, the five contracts, the integration tasks, and a paste-ready note for the Student 360 session |
| 1 | `01-verification-and-decisions.md` | What is true in the code, what finance hardening already fixed, which lane closes each finding |
| 2 | `02-architecture-and-data-model.md` | The six small tables, time model, privacy, migration concurrency |
| 3 | `03-service-and-workflow-spec.md` | Exactly where each hook goes in existing services |
| 4 | `04-timeline-ui-and-permissions.md` | Screens, permission mapping (no new keys), UI rules |
| 5 | `05-roadmap-phases-testing.md` | HC-0..HC-4 and INT-1..8, go-live gate, tests, owner checklist |
| 6 | `06-ui-backend-parity.md` | Every UI has its backend and every backend has its UI; joint rows |
| - | `DECISIONS.md` | HD-01..HD-25, settled HQ-01..HQ-12, HV-01..HV-19 re-verify checks, corrections, sources |

## The plan in one screen

- **Idea:** *capture what would otherwise be lost; derive or read what is already kept.*
- **Complement, not a rival:** Student 360 owns the enrollment ledger, lifecycle, derived timeline (Story tab), tabs, cases, Data checks and retention. HC deleted its own versions of all of these and keeps only: **sealed result versions and the document registry** (report cards stay true), **attendance corrections**, **identity revisions**, **grading-policy history**, **term dates**, **support-need end dates**, **staff/user/asset change history**, and the **as-at statement**.
- **Parallel by construction:** disjoint tables (`*_hc_*` vs `*_sis_*`), disjoint files (`services/history/**`), region ownership for the few shared functions, `// HC-SEAM` markers guarded by a test, and **no imports between the lanes** until the integration tasks.
- **Talk at the end:** five narrow contracts (timeline sources, integrity checks IC-15..18, retention rules, a placement port, a support-need filter) wired by eight small integration tasks executed by whichever lane finishes second.
- **Go-live gate:** HC-0..HC-3 plus INT-2, together with Student 360's SIS-0..2, before the first real record.
- **Parity rule:** each task ships API, screen, permission and test together.
- **Ordinary work, not a Hills phase:** no allowlist entries; compare the Hills inventory/ratchet gates before and after, as finance hardening did.
- **Privacy:** staff-only, no new permission keys, no welfare content or pay data in any history, **no automatic deletion anywhere**; retention follows Student 360's owner-approved periods.

## Dropped from the audit and from earlier revisions (reasons in Part 1 §4 and Part 7 §11)

Event outbox, event-link and snapshot tables, the history event table and finance projector, my enrollment table and `amend` operation, follow-ups, the findings table and Settings → Data history, the redaction tool and retention report, extending the finance hash chain, persisted risk history, assignment resubmission revisions, backfill and rollout flags.

## What I need from you

Nothing blocks starting. Two defaults to confirm or reverse (Part 7 §12): identity edits appear under a new Story chapter **"Records"**, and the HC lane starts now with the integration tasks at the end. Before HC starts: reset the database, and paste the handoff note (Part 7 §10) into the Student 360 session. Before go-live (Part 5 §8): enter the academic terms and have counsel review the school's data-protection handling.

## Constraints this plan respects

Only the owner pushes to `main`; merging runs `tools/migrate-deploy.mjs` on production, so no migration is authorised here; nothing destructive without a named target; never commit `.env`, `service-account.json` or Next-generated `AGENTS.md`/`CLAUDE.md`; Prisma and database verification is run by the owner on Windows PowerShell; finance write paths are untouched; the Student 360 documents are never edited by this plan.

## Not legal advice

The Data Protection Act 2024 summary lives in Student 360 D-20. Legal review is a pre-go-live checklist item.
