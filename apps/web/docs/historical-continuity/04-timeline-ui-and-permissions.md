# Part 4: Journey tab, permissions and UI rules

[CHANGE TYPE]: NEW FILE. Specification only. **Screen inventory and the API behind each control are in `06-ui-backend-parity.md` (authoritative, added at the owner's request); the Journey ships in two steps: v0 in C1 (flat list, load older, domain chips) and the full version in C4.** UI must follow `docs/hills/RULEBOOK.md` (R-numbers below). The student page lives under `src/app/(auth)/students`.

---

## 1. What the person sees: the "Journey" tab

A new tab on the student record, next to the existing tabs. It tells the student's story in **chapters**, one per enrollment episode, newest first.

```
 Journey
 ┌────────────────────────────────────────────────────────────────────────────┐
 │ Now: Form 2B · 2026 · Active          [ As at: today ▾ ]   [ Filters ▾ ]   │
 │                                                                            │
 │ ▸ Chapter 3: Form 2B, 2026                         (open)                  │
 │     12 Dec   Results released, Term 1     v1   Report card issued          │
 │     03 Nov   Attendance corrected (Absent → Present), 14 Oct, by Mrs Banda │
 │     05 Sep   Payment received  MWK ...   REF-..                            │
 │ ▸ Chapter 2: Form 1A, 2025                          Promoted  Jan 2026     │
 │ ▸ Chapter 1: Admitted  Jan 2025 → Form 1A                                  │
 └────────────────────────────────────────────────────────────────────────────┘
```

Behaviour:

- **Chapters = enrollment episodes** (Part 2 §10). A chapter header shows class, year, how it started and how it ended (promoted, repeated, transferred out...). Only the open chapter is expanded by default.
- **Items** are `StudentEvent` rows rendered through one formatter map keyed by `summaryKey` (one file; no text stored in the database beyond keys and small params). Each item has a domain icon, a one-line sentence, the date, the actor's name and role, and a link to its source (the results page, the invoice, the document).
- **Restated vs original ("then and now").** For `results.revised` and `document.superseded`, the item has a "What changed" disclosure showing the sealed revision versus the current one (subject marks, class, scale used). This is the visible payoff of seal-at-release.
- **As at** control (C5): pick a date; the header shows the class, status and fee position **as at that date** using the enrollment episode and the as-at statement. It does not rewrite the list; it answers "where was this student on 3 March?"
- **Filters**: domain chips (Lifecycle, Academic, Attendance, Finance, Welfare, Guardian, Documents) and a date range. Chips follow R7.5 (removable, count shown, "Clear all") and R2.7 (a selectable chip keeps a border, button radius).
- **Paging**: server keyset paging (R7.4 allows server-paged lists to stay server-paged). Desktop shows 25 per page with a "Load older" button; phones show 20 then "Show 20 more" (R7.1, R7.2). No infinite scroll.
- **Documents sub-section** (same tab, collapsed): the registry for this student, current and superseded, with issue date and who issued it.
- **Follow-ups sub-section**: open follow-ups for this student with owner and due date; "Add follow-up" opens a small dialog (R8.2 small, R8.3 primary on the right).

Out of scope for v1: guardian-facing and student-facing timelines, editing history, free-text "notes" on the timeline, export to PDF.

## 2. Permission mapping

No new permission keys in v1 (smaller blast radius, existing role matrices stay valid). The timeline API filters by domain using keys that already exist in `packages/shared/types/permissions.ts`:

| Domain | Visible to a user who holds | Notes |
|---|---|---|
| LIFECYCLE | `student.view` (or the existing basic student read key; V-05 confirms the exact key) | Includes `exitNote`? **No.** The note is shown only with `student.viewWelfare`. |
| ACADEMIC | same as results visibility for that role (class teacher: own class only, as today) | Row-level class scoping stays in the service, not the UI. |
| ATTENDANCE | `student.viewAttendance` | |
| FINANCE | `student.viewFeeStatus` | Amounts resolved at read time. |
| WELFARE | `student.viewWelfare` | `RESTRICTED`. Each read is view-audited. |
| GUARDIAN | `student.view` | Only that a link was made or changed; no contact details. |
| DOCUMENT | `student.printProfile` or results visibility | |
| (`viewLibraryStatus`) | reserved for the C6 library projection | |

Rules: **default deny.** A role with none of these sees an empty Journey, not an error that reveals what exists. The `student.viewRiskStatus` key is **not** used by the timeline (risk is never persisted, D-15); it still gates the existing risk display and the "create follow-up" button.

Redaction and retention actions (`historyRedactionService`) are admin/owner only and are not in the Journey UI; they run from an admin tool (C6).

## 3. Hills rulebook compliance checklist (for the PR that builds the tab)

| Rule | Application |
|---|---|
| R1.1/R1.2 | One surface; chapters are tint tiles, no inner borders. |
| R1.3 | Tab label sits on the sky with `.app-sky-idle` when idle. |
| R2.1-R2.5 | Status words ("Open", "Promoted", "Superseded", "Stale", "Overdue") use the existing `StatusText` component; no pills; at most 25 characters. "Stale" and "Overdue" carry the word plus an icon (R2.4). |
| R3.x | Use text-use tones only; new colour pairs go into `check-contrast.mts`. |
| R4 (words) | Plain sentences, e.g. "Results released for Term 1", not "results.released". Wording reviewed against the rulebook's words section before merge. |
| R7.1-R7.5 | Paging and filter-chip behaviour as above. |
| R8.2-R8.6 | The follow-up and redaction dialogs use the standard sizes, primary on the right, close button, focus return. |
| §11 | **Documents:** the report card/transcript *templates are frozen server code*; this feature changes **what data feeds** them, not their layout. If a template field is added (for example "issued on"), that is a declared logic change. |

**Logic-diff guard.** `src/server/**`, `src/lib/**`, `src/app/api/**` and `prisma/**` are *frozen* paths in `tools/hills/logic-allowlist.json` while Hills phases run. Every phase of this plan that touches them either (a) lands **outside** an active Hills phase, or (b) adds `newFiles`/declared logic entries with a reason so `pnpm hills:logic-diff` exits 0. This is a checklist line in each phase (Part 5), because forgetting it fails the phase gate, not the feature.

## 4. Empty, loading and error states

- **Brand-new student:** one chapter ("Admitted ...") and nothing else; never a blank page.
- **Pre-feature students:** older chapters carry a quiet marker "Reconstructed from records" (confidence DERIVED/ESTIMATED) with the evidence in a tooltip; EXACT rows have no marker. This is how the UI stays honest about backfilled history.
- **Redacted rows:** show "Details removed on request" with the date and keep the type and time.
- **Projection lag / finance:** if the per-student catch-up fails, the Finance items are omitted and a one-line notice says "Finance items could not be refreshed"; the rest of the page still renders.
- **Loading:** the existing skeleton pattern, motion per R9.

## 5. Accessibility and performance

- Chapters are a disclosure list with keyboard support; each item is a list row, not a card with nested interactive elements.
- A page of 25 events costs: one events query (index-backed), one batched ledger lookup, one actors lookup. Target < 300 ms p95 for a typical student (a few hundred events over six years). This is a **measured acceptance criterion in C4**, not an assumption (Part 5).
