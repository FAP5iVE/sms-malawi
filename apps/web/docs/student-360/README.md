# SMS Malawi — Student 360 and SIS Hardening Plan (index)

**Status:** PLAN ONLY — no application code, schema or migration has been changed.
**Verified against:** `FAP5iVE/sms-malawi` @ `973ae20`, 21 Dec 2026 (after finance hardening).
**Rule:** nothing from this plan is pushed or deployed without the owner's explicit authorisation.

## The idea in one paragraph
A student should have **one continuous story** in the system: applied → admitted → placed in classes → results and attendance → fees and library → care → left or graduated → outcome. Today the pieces exist in separate modules, the "current state" columns can be changed without the checks that protect them, and the history is lost when a student leaves and returns. This plan (1) closes the verified holes, (2) adds a slim placement ledger and a lifecycle state machine so history is never overwritten, (3) makes leaving school a visible, snapshotted event, and (4) turns the student profile into a role-aware Student 360 whose story is **derived from the existing records**, so nothing can drift.

## Reading order
1. `01-verification-and-decisions.md` — what the code really does, corrections to the audit (C-xx), findings the audit missed (X-xx), debates and decisions (D-xx), open questions (OQ-xx), re-verification checklist (V-xx).
2. `02-audit-coverage-matrix.md` — every audit point → verified? → included / modified / deferred / dropped, with the task.
3. `03-data-model-and-lifecycle-spec.md` — new tables, constraints, the status matrix, reconcile (no backfill), invariants.
4. `04-workflow-and-service-spec.md` — services, transactions, conversion, promotion, publication, timeline, 360 sections, API catalogue.
5. `05-permissions-and-ui-spec.md` — masking, role visibility, screens and dialogs, parity matrix.
6. `06-roadmap-migration-and-testing.md` — phases SIS-0…SIS-7, migrations, integrity checks, tests, risks, definition of done.

## Headline results of the verification
- **Confirmed real:** status route bypasses approval; fee/library data leaks past permissions; conversion can run twice; class year unchecked on admission; no transition rules; promotion applies a stale preview; attendance ignores class membership; analytics use the current class for old years; student and parent see different results rules.
- **Missed by the audit, found in code:** a returnee becomes a duplicate person (and loses the NRB); exit history is erased on reactivation; a class can be archived with students in it; single-invoice path ignores status; attendance totals double count; promotion cannot be undone.
- **Audit points downgraded or dropped:** registration-number counter (polish), first-login atomicity (current order is the safe one), seven-service split, maturity scores, boarding/transport/discipline/extracurricular/alumni modules.

## Owner decisions (21 Dec 2026) and what they changed
- **No legacy data** → results publication is unified now, and no history backfill is built (strict ledger from day one).
- **Dismissed/transferred/dropped students lose login** → archived accounts are disabled; graduates keep access.
- **Case management is core, not optional** → built as SIS-5, before the 360 tabs, inside hard limits (Part 1 D-12).
- **Every backend has a screen and every screen has a backend** → a two-way manifest (Part 5 §6) is part of each task's definition of done.
- **Under 10,000 data subjects; retention not stated in the privacy notice** → periods decided in Part 1 D-22 (permanent academic record; 2 years after exit for welfare/cases/guardian cards/accounts; 12 months for unadmitted applications); a Retention review page and updated notice wording are SIS-7. The owner approved the periods and the notice text (OQ-13); the final wording is Part 5 Appendix A.
- Still on their stated defaults: OQ-02 (warn on returnee debt), OQ-04, OQ-10, OQ-11, OQ-12.

## Working rules for the implementer
One task at a time · no package installs · additive migrations only · append every task's outcome to `IMPLEMENTATION-LOG.md` (created in SIS-0.5) · re-run the V-checks before each phase.

## Sources used for the research decisions
- Malawi Data Protection Act 2024 (text): https://cdh-malawi.com/wp-content/uploads/2025/09/Data-Protection-Act-2024.pdf — child definition and guardian consent (s.2, s.14, s.17), storage limitation (s.12), sensitive data (s.2, s.16), 72-hour breach notice (s.36), registration of significant controllers (s.2, s.41). Not legal advice.
- Prisma 6, customising a migration for features the schema cannot express (partial unique indexes): https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/unsupported-database-features
- Ed-Fi Data Standard 4, `StudentSchoolAssociation` carries an entry type and an exit/withdraw type per enrollment, the same shape as the ledger's start and end reasons: https://docs.ed-fi.org/reference/data-exchange/data-standard/4/model-reference/enrollment-domain/entities-references-and-descriptors
