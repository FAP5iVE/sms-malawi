# Part 1: GPT audit verification and independent findings

Checked against `FAP5iVE/sms-malawi` `main` @ `54d48b0` (25 Dec 2026), on 28 Dec 2026. Nothing in the repo was changed.

## 1. Verdict in short

The GPT report quotes the code accurately: every string it cited exists. Its direction (extend Hills, do not build a second system) is right. It is **not safe to implement as written**, because:

1. It missed the worst defects: the public website publishes invented school facts, and the contact form sends visitors' messages to a made-up email address.
2. Its fix for "Teacher effectiveness" is still wrong. The number is not about what the teacher teaches.
3. It reports the stored limit (56) as the state of the code. The measured count is 43, and `pnpm hills:ratchets` **fails** on `main` and on the unmerged branches checked.
4. It saw no error boundaries, silent failure states, unlabeled fields, mixed money formats or raw enum messages.
5. It did not know that large unmerged branches are changing over 200 files.

## 2. What was and was not done

| Done | Not done |
|---|---|
| Clone, dependency install, `hills:ratchets`, `hills:contrast` (538 pairs pass), `hills:test` (last suite 13/13 shown passing), unit tests (see N22) | No running app, database or Firebase, so no rendered-screen checks |
| AST scans over UI, routes, services, shared package | No `tsc` or Prisma generate (engine host is not reachable from here) |
| Hills docs and the Student 360, historical continuity and finance plan indexes and contracts | Not every line of every plan or page was read |
| Unmerged branches: file lists, trial merges, ratchets | Seed scripts and `.github/` are git-ignored, so unseen |
| Web checks on teacher metrics, empty states, error messages, JCE status | GPT's "150 criteria" sources (Supercharge, Paralect, Strict) were not checked, and nothing here depends on them |

## 3. GPT claims, checked

| GPT claim | Result | Notes |
|---|---|---|
| "Reference (optional for now)" | Confirmed | `TransfersTab.tsx:144` |
| "Secondary School Management System" on the public site | Confirmed, **wider** | `(public)/page.tsx:385` and `:615`, `routes/public.ts:85`, `shared/types/settings.ts:636,650`, `lib/email.ts:52` |
| Technical text in admin reports | Confirmed | `AdminPanels.tsx:345-417` |
| Vague headings ("What stands out", "Who is acting" and others) | Confirmed | Also `DashboardSections.tsx:337`, `LibraryDashboard.tsx:142,178`, `SupplierInvoicesTab.tsx:140` |
| "Teacher effectiveness" title is misleading | Confirmed, **fix is wrong** | See N2. Also the export name at `reports/page.tsx:1132` |
| Admin analytics jargon | Confirmed | `reports/page.tsx:528-624` |
| "Click Stay Logged In" | Confirmed | `InactivityWarningDialog.tsx:256`. The repo's own `click` rule misses it: the JSX text is the single word "Click", which the scanner treats as code |
| Placeholder contacts; JSON-LD filters them | Partly right | The homepage API **serves** those placeholders. See N1 |
| Public empty-state wording | Confirmed | `(public)/page.tsx:660,701,1094` |
| Baseline 235 then 56, "76.2% lower" | Arithmetic right, meaning wrong | 56 is the ceiling in `baseline.json`. Measured: 43 (internal words 23, em dashes 11, abbreviations 9) plus 1 pill. Gate fails |
| Scanner drops single words, skips server code | Confirmed | It also skips `src/lib` and `packages/shared`, where emails and documents live |
| Backdrop blur and accent stripes need judgement | Agreed | The "My class" start edge is an approved Hills decision (ROADMAP 13b); keep it |
| Fingerprinted findings, role-based rendered audit, terminology list | Accepted | Built into tasks F-1, F-2, V-1 |
| Proposed dashboard with a facts line under the greeting | Rejected | Owner already decided against it (RULEBOOK 12.14) |
| Proposed empty/loading wording | Accepted with a change | Route them through one `QueryState` component |

## 4. Independent findings

Severity: **P0** wrong or invented information reaches people; **P1** breaks trust or use; **P2** quality and giveaways.

### P0

**N1. The public site invents facts about the school.** `routes/public.ts:82-90` falls back to `P.O. Box 123, Blantyre`, `+265 999 123 456`, `info@school.edu.mw`, founded `1979` and a made-up slogan. `shared/types/settings.ts` has a second set of defaults (`P.O. Box 1`, `+265 1 000 000`, `info@school.mw`, founded `1990`, vision, mission, core values), and `getMany` returns defaults for unsaved keys, so the second set is what normally appears. The homepage then computes "Years since founding" (`page.tsx:236,992`). `SchoolJsonLd` filters only the first set, so the defaults also reach search engines.

**N21. Public enquiries go to an address nobody at the school set.** `POST /contact` (`routes/public.ts`, near line 440) sends to the `school_email` setting. Until someone saves it, that is the default `info@school.mw`, so a visitor's name, email and message leave for a domain the school may not control. The visitor is then promised a reply "within two working days", which no setting or process backs. The same handler puts name, subject and message into the email's HTML **without escaping**, so an anonymous visitor can inject links or markup into mail the school trusts. The repo already has `lib/escapeHtml`. Email bodies in `userManagementService`, `hrService`, `studentService`, `announcementService` and `notificationService` also build HTML from values; check each one (announcement text may be intended rich text).

**N2. The teacher metric measures the wrong thing.** `analyticsService.getTeacherEffectivenessMatrix` groups by `Class.teacherId` (the **form teacher**) and averages each student's whole term average across **all subjects**. A maths teacher who is nobody's form teacher does not appear. A form teacher is credited or blamed for other people's subjects. The screen then names a "Lowest avg score" teacher with a warning (`reports/page.tsx:1143-1170`). Renaming the chart does not fix this. The right source is `ClassSubjectAssignment` (guide in Part 6). Even a correct subject average is weak evidence about a teacher: the [American Statistical Association statement](https://amstat.org/asa/files/pdfs/POL-ASAVAM-Statement.pdf) urges caution even for models that adjust for prior attainment, which this does not.

**N3. Failed reports look like empty or zero data.** `reports/page.tsx` has 37 data hooks and not one `isError` or `.error`. `mwk()` (line 209) turns any missing value into `MWK 0`. An outage can read as "nothing collected". [NN/g](https://nngroup.com/articles/empty-state-interface-design) flags misleading "no items" states as a serious failure.

**N4. Hard-coded claims on public pages.** Student life, academics and admissions state clubs, sports, laboratories, a stocked library, computer facilities, boarding care and yearly scholarships. They are written in code, so the school cannot correct them and may not offer them. I cannot tell whether they are true.

**N5. The quality gate is red and nothing enforces it.** 1 pill (`BudgetTab.tsx:309`), abbreviations 9 (limit 1), em dashes 11 (limit 10). `.github/` is git-ignored, so there is no CI in the repo.

**N22. The unit tests do not run on `main`.** All 218 files fail because `@testing-library/jest-dom` is not declared. The one-line fix (`fdde10a`) sits only on unmerged branches. Applied to a scratch copy of `main`: 3,866 tests pass and 22 fail (15 files). At least one file fails only because the Prisma client could not be generated here; the other failures were not diagnosed.

### P1

| ID | Finding | Evidence |
|---|---|---|
| N6 | No `error.tsx` or `loading.tsx` anywhere. A render error in one screen takes out the whole app shell | only `global-error.tsx`, `not-found.tsx` |
| N7 | About 206 inputs have no programmatic label: a visible `<label>` with no `htmlFor` and no wrapping | e.g. `hr/page.tsx:993-1013` |
| N8 | Three money formatters and many local ones. Literal prefixes: `MWK` 136, `MK` 8. R4.8 now requires `MWK` (changed 28 Dec), so the `MK` 8 are the ones to fix | `reportFormat.ts`, `parentPortalFormat.ts`, `approvalDisplay.tsx`, `constants/malawi/currency.ts` |
| N9 | Fee reminder SMS and notice print the date with the server's default locale (month/day/year on a default server), no thousands separators. 10 of 18 server date calls set no time zone, so timestamps between 00:00 and 02:00 Malawi time can show the previous day | `notificationService.ts:224,232` |
| N10 | Browser `prompt`/`confirm` used for rejection reasons, barcode entry, link URL, discarding edits | `library/page.tsx:1940,2119,2457`, `RichTextEditor.tsx:448`, `AssignmentForm.tsx:182` |
| N11 | Server messages expose raw states and ids | "expected ${expected}", `payrollApprovalService.ts:108`; "APPROVED ANNUAL leave" pattern, `leaveConflictService.ts:106` |
| N12 | Server text is never scanned: about 2,600 candidate strings, 121 with em dashes, plus "A required database column was not found" | `inputSanitise.ts:97-102` |
| N13 | Reports are half migrated: old and new panel systems on one page, with their own cards and empty state. Head-teacher enrolment renders overlapping old and new panels | `reports/page.tsx` enrolment branch |
| N14 | School name comes from four places: settings, `NEXT_PUBLIC_SITE_NAME`, `NEXT_PUBLIC_SCHOOL_NAME` (falls back to "Your school"), and "SMS Malawi" | `lib/site.ts:26`, `routes/guardians.ts:310`, `lib/email.ts` |
| N15 | Risk text asserts a cause ("a common early sign of dropout") and prints "day(s)", "book(s)" | `riskService.ts:215,297,355` |
| N16 | The AI placement explanation has no "AI can be wrong, check the official requirements" line | `PlacementRecommendationCard.tsx:196-215` |

### P2

| ID | Finding |
|---|---|
| N17 | 687 of 1,135 source files carry `[CHANGE TYPE]` / `[R-PHASE]` session-log headers. This is the loudest sign of AI authorship to anyone who opens the public repo |
| N18 | RULEBOOK section 4 points to `tells.json` and `scan_tells.py`, which do not exist |
| N19 | The installed `school-erp-*` skill templates describe another stack (Next 14, Prisma 5, next-auth) and icon-tile KPI cards. An agent that follows them will reintroduce the problem |
| N20 | `ConfirmDialog` defaults its button to "Confirm", against RULEBOOK R4.2 |

## 5. Strengths to keep

- A real design system with contrast checks across four skies (all pass), dead-CSS and pill ratchets, and a logic-diff gate that proves a change is looks only.
- One API error handler that hides Prisma internals, and a client that turns validation and network failures into sentences.
- Finance work already done to a high standard: decimal money, atomic posting, approvals, ledger statements.
- The newer report panels define each figure and state data limits honestly (`LibraryPanels.tsx:234-239`). Use them as the model.
- No `console.log` in client code, no images without `alt`, a written hover and motion standard.
- The AI feature recomputes eligibility on the server, sends grades without names, and degrades cleanly.
- Plans that verify claims before acting. This plan follows the same method.

## 6. Decisions, with the alternatives weighed

| # | Decision | Alternatives rejected and why |
|---|---|---|
| D-1 | Extend Hills. New detector sits beside `ratchets.mts` | New lint plugin (new dependency, two sources of truth). Rewriting ratchets (breaks its tests and history) |
| D-2 | Fingerprint each finding (file, rule, normalised text), no line numbers | Counts only (fix ten, add ten, still passes). Line-based ids (every edit churns them) |
| D-3 | Unset school facts are **empty** and their sections hide. Settings shows what is missing | Better placeholders (still invented). Blocking the site until configured (takes down a live site) |
| D-4 | Teacher view: average by **assigned subject and class** (`ClassSubjectAssignment`), alphabetical, with student count, no best/worst tile, no red | Timetable slots (my first draft; wrong, not the canonical record). Rename only (still wrong data). Delete the view (leaders do need marks by class). Value-added model (no reliable prior-attainment data) |
| D-5 | Money is `MWK` (changed 30 Dec to the owner's rule of 28 Dec, `docs/currency.md`). Ledgers, statements, receipts and payslips always show 2 decimals; summaries show whole kwacha unless cents exist | `MK` (the older rulebook wording). Rounding cents in summaries (silently changes amounts) |
| D-6 | One formatter and one label map in `packages/shared`, so server and browser agree | Per-module helpers (the current problem) |
| D-7 | `axe-core` 4.13.0 as a dev dependency (already in the lockfile through Storybook, so no new download) with existing Playwright | `@axe-core/playwright`, paid visual-testing services |
| D-8 | CI in GitHub Actions (free for public repos) | Gates inside the Vercel build (a copy nit would block a production fix) |
| D-9 | No database migration | Schema for editable page text is unnecessary: `SystemSettings` is key/value JSON |
| D-10 | Changed 30 Dec: the owner merges `feat/student-360` first (gate G0), so work starts from one `main` | Stepping around branch lines on a `main` that has since moved |
| D-11 | Comment headers removed last, in one comment-only change proven by `hills:logic-diff` | Removing while editing (noisy diffs, conflicts with open branches) |

## 7. Unmerged work

See Part 7. `feat/student-360` holds the student and history branches. The import plan (`docs/data-import/`) is reconciled with this one since 30 Dec.
