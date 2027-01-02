# Part 3: Implementation plan

Initiative: **Production hardening (PH)**. Ordinary engineering work, not a Hills looks-only phase (it changes logic), so no logic-diff allowlist is used. File-by-file coverage is in Part 4; findings `N1` to `N22` in Part 1; rules `S1` to `S10` in Part 2.

## Task tree

Start after step zero. Work only on files [OWNERSHIP](../parallel-delivery/OWNERSHIP.md) gives this plan; each other owner applies the Part 2 standard to its own screens.

```
PH
├─ Stage A  truth first
│  ├─ G-1  Turn the Hills gate and unit tests green
│  ├─ G-2  CI workflow                         (needs Q5)
│  ├─ P0-1 No invented school facts
│  ├─ P0-2 Public claims editable, hidden until entered   (decided, Part 8)
│  ├─ P0-3 Failures never look like data       (screens outside reports and dashboards)
│  ├─ P0-4 moved to analytics hardening AH-2.3  (Part 6 is its specification)
│  ├─ P0-5 Remove the AI placement explanation
│  └─ P0-6 Privacy notice additions
├─ Stage B  foundations
│  ├─ F-1  Copy and structure detector
│  ├─ F-2  Formatter and label map
│  ├─ F-3  Query states
│  ├─ F-4  Form field and dialogs
│  ├─ F-5  Error and loading boundaries
│  └─ F-6  Server message standard
├─ Stage C  modules (each depends on F-1 to F-6)
│  └─ M0 → M1 → M2 → M3 → M4 → M5 → M6
├─ Stage D  proof
│  ├─ V-1  Rendered and accessibility audit
│  └─ V-2  Human read-through
└─ Stage E  C-1 source hygiene (no other branch open)
```

P0-3 uses the existing `QueryState`, so it does not wait for F-3. F-1 and F-5 may start during Stage A.

**Other lanes wait on F-2, F-3 and F-4** (formatter and `schoolTime.ts`, query states, form and dialog parts). Do them in the first round, right after P0-1.

## Stage A

### G-1 Turn the gate green
- `finances/BudgetTab.tsx:309`: pill becomes `StatusText`.
- Abbreviations (9, limit 1): `(public)/apply`, `(public)/complete-registration`, `settings/finance/PaymentAccountsForm`, `shared/RichTextEditor`, `students/StudentFormSections`. Write "For example, …" or move to a hint.
- Em dashes (11, limit 10): fix all 11, not one. Run `pnpm hills:ratchets --print` for lines.
- **Done when:** `pnpm hills:ratchets` is clean, then `--write` locks the lower numbers.
- Unit tests (N22): step zero records the baseline. Run `prisma generate`, then fix or explain every remaining failure. Data import IMP-0.0 is the same job: whoever does it first records it in both logs.
- The quality gate is made green in step zero. Keep it green.

### G-2 CI
- New `.github/workflows/quality.yml`; remove `.github/` and `ci.yml` from `.gitignore`.
- Jobs: frozen install, `prisma generate`, `tsc --noEmit`, `lint`, `test`, `hills:test`, `hills:contrast`, `hills:ratchets`. F-1 adds `hills:copy`.
- No secrets and no database. Integration tests stay manual.
- If `tsc` or tests fail on `main`, record the baseline and fix it in this task; do not switch a job off.

### P0-1 No invented school facts (N1, N14; S1)

| Layer | Change |
|---|---|
| `shared/types/settings.ts` | Identity defaults become `''`, `[]`, or `null`: slogan, tagline, hero subtitle, vision, mission, core values, address, phone, email, website, founded year (`number \| null`) |
| `shared/schemas/settings.ts` | Allow clearing: email `.or(z.literal(''))`, core values `min 0`, founded year `.nullable()` |
| `routes/public.ts` | Remove every literal fallback (lines 82-90 and near 440) |
| Contact form (N21) | On the site only: hide the form when no `school_email` is saved, and replace the "two working days" promise with "Thank you. Your message has been sent." The API (503 when nothing is saved, escaping) is communications hardening task 0.4, which ships first |
| `services/settingsService.ts` | `getIdentitySettings` returns the empty values unchanged |
| `actions/settings.actions.ts`, `routes/settings.ts` | Accept empty values |
| `components/settings/SchoolIdentitySettings.tsx` | Clearable fields, "Missing school details" list (S1.3) |
| Public UI | `(public)/page.tsx`, `(public)/admissions/page.tsx`, `hooks/usePublic.ts`, `shared/SchoolJsonLd.tsx`: hide blocks and the "Years since founding" figure; delete the three placeholder constants; omit empty JSON-LD keys |
| Documents and email | `pdfBranding`, `reportCardService`, `transcriptService`, `receiptService`, `receiptV2Service`, `feeService`, `templates/emails/base.ts`, `fee-reminder.ts`, `shared/PrintLetterhead`, `shared/PrintableReportCard`, `reports/ui/ReportExport`: omit empty lines and separators. Keep any `HC-SEAM` line. `notificationService` is deleted by communications hardening; leave it |
| School name | `routes/guardians.ts:310` reads the setting, not `NEXT_PUBLIC_SCHOOL_NAME` |

Tests: the contact form is hidden with no school email; public route returns empty values for an empty table; JSON-LD omits them; each document renderer with empty identity has no dangling label or comma; a saved value can be cleared.
After deploy, the settings cache may serve old values until its TTL ends.

### P0-2 Public page claims (N4)
Full specification in **Part 8**. Settings only, empty by default, hidden until entered.
- Build `PublicPagesSettings.tsx` as a self-contained component. Settings hardening ACC-2.5 mounts it at `/settings/school/website`; do not build a second screen. Add nothing to `actions/settings.actions.ts` (settings hardening deletes it).
- Each new key is registered with its reader named, so settings hardening's "every key has a reader" test passes.

### P0-3 Failures never look like data (N3; S5)
- **Not** `reports/page.tsx`, report panels or dashboards: analytics hardening AH-1.7 does those, including the zero coercion in `mwk()`.
- Every other file marked "check" under "No error state" in Part 4: confirm, then fix, unless Part 7 gives the screen to another lane.
- Replace `data = []` and `?? 0` where they reach the screen.
- Test per screen: mock a 500 and assert there is an error and no `0`, `MWK 0` or "No data".

### P0-4 Teacher view (N2; D-4): moved
Analytics hardening AH-2.3 builds it from **Part 6**. Two plans were replacing the same function.

### P0-5 Remove the AI placement explanation (decided 30 Dec)
Google's Gemini API terms (effective 23 March 2026) do not allow it in an application likely to be used by people under 18, and pupils use this one. Remove it; the standard explanation stays.
- Files: `PlacementRecommendationCard.tsx`, `hooks/usePlacements.ts`, the `/advisory/explain` route in `routes/placements.ts`, `server/services/placementAdvisoryAIService.ts`, `server/services/geminiService.ts`, the `ai-explain` rate-limit policy and its tests, the explain schema in `shared/schemas/placement.ts`, the Gemini environment variable.
- Done when: nothing imports `geminiService`, no request leaves the server for an AI provider, and the recommendation card still explains itself. Regenerate the endpoint inventory. The owner removes the key from Vercel.

### P0-6 Privacy notice additions (decided 30 Dec)
The Data Protection Act 2024 applies in full, and the plans add processing the notice does not describe. Student 360 built the retention section; apply `docs/student-360/05-permissions-and-ui-spec.md` **Appendix B** to `app/(public)/privacy/page.tsx`.
- Keep the existing periods; update the test that checks them; change the "Last updated" date.
- The page still says "[School's full legal name]": show the saved school name (as P0-1 does).
- Done when: every Appendix B item is on the page. **Before any real data is entered, and before HR-9.**

## Stage B

### F-1 Copy and structure detector (N5, N12; D-2)
- New `tools/hills/copy.mts`, `lib/copy.mts`, `lib/copy.test.mts`, `copy/findings.json`, `copy/exceptions.json`; script `hills:copy`. `ratchets.mts` stays as it is.
- Scope: `app`, `components`, `hooks`, `lib`, `server`, `actions`, `packages/shared`.
- Extracts: JSX text **including single words**, visible attributes, message properties, `Error` arguments, toast calls.
- Text rules: build notes, R4.7 vocabulary, em dash, abbreviation, exclamation, "click", "(s)", raw enum shape, hand-written currency, invented-fact patterns.
- Structure rules: control without label, icon button without a name, `window.prompt|confirm|alert`, direct `toLocale*String`, data hook without error handling (report only, it is a heuristic).
- `check` fails on a new fingerprint; `write` only removes entries. No bulk exceptions.
- Tests must include the lone word "Click" from the sign-out dialog, which the current scanner misses.

### F-2 Formatter and labels (N8, N9, N11; S6, S4.5)
- `packages/shared/utils/schoolTime.ts`: **move** `todayInMalawi` (from `utils/leave.ts`) and `SCHOOL_TIME_ZONE`, `isValidYmd`, `schoolDayOf`, `todayInSchool`, `daysBetween`, `endOfSchoolDay`, `noonOfSchoolDay` out of `utils/assignment.ts` (which re-exports them, so no caller changes) and add `startOfSchoolDay` and `schoolHour`. Communications task 1.2 and analytics AH-4.5 use this file; neither writes its own.
- `packages/shared/utils/format.ts`: `formatMoney(value, 'ledger' | 'summary')`, `formatDate`, `formatDateTime`, `plural`. Uses `Intl` and `SCHOOL_TIME_ZONE`, and wraps `formatMWK` in `constants/malawi/currency.ts`. Accepts decimal strings without converting through float; confirm the TypeScript lib types allow it. `null` gives "Not available".
- `packages/shared/utils/labels.ts`: a label for every enum value. A test parses `schema.prisma` and fails on a missing label.
- First make `formatMWK`, `formatMwk` (both) and the approvals helper call the new function, so call sites change later, module by module.
- Tests: `MWK 18,450,000`, ledger decimals, negative, very large, 23:30 UTC shows the next Malawi day.

### F-3 States (S5)
- Move `QueryState` to `components/shared/`, keep a re-export. Add forbidden and filtered-empty. Give `DataTable` `isError` and `onRetry`. Add `EmptyState`. `ChartCard`'s `isError` is AH-1.7's.

### F-4 Forms and dialogs (N7, N10, N20; S7)
- `FormField` with `useId`, label, hint, error.
- `ReasonDialog`: finance built `components/shared/ReasonDialog.tsx` (P9-06). Use it; extend it only if a caller needs more.
- `ConfirmDialog`: `confirmLabel` required; fix every caller the compiler finds.

### F-5 Boundaries (N6)
- `error.tsx` in `(auth)`, `(parent)`, `(public)`; `loading.tsx` in `(auth)`, `(parent)`.
- Next 16.3 passes `retry`, not `reset`. Read `node_modules/next/dist/docs/.../error.md` first.
- Plain message, "Try again", reference from `error.digest`, send to Sentry. Never print `error.message`.

### F-6 Server messages (N11, N12; S4)
- `middleware/inputSanitise.ts`: reword Prisma cases; add the reference id to the response and the log.
- Keep HTTP codes and response keys. Only text changes, plus the extra `reference` key.
- Before editing any message, search tests and client code for a match on its text.

## Stage C: modules

Each module task covers **every file and route module tagged with it in Part 4 that no other lane owns** (Part 7), applies S1 to S10, clears its detector findings, adds missing states and labels, and switches to the shared formatter and labels. A lane that rebuilds a screen applies these standards itself. Run M0 to M6 **after** the lanes that rebuild screens in the same module have merged. Extra items:

| Task | Specific work | Must not change |
|---|---|---|
| M0 Shared shell and leftovers | Sign-out dialog ("You will be signed out in {n} seconds.", "Stay signed in"); sidebar, header, mobile nav, shared components, auth provider messages, middleware and libraries tagged M0 in Part 4 | Navigation permissions, session handling |
| M1 Finance, approvals | `TransfersTab:144`; `SupplierInvoicesTab:140`; `StockValueTab` wording; raw run status in payroll messages; money style on ledgers and receipts | Posting, rounding, approval rules; finance integration tests stay as they are |
| M2 Students, academics | Risk text (N15), after analytics AH-2.5; attendance, student and report-card wording; transcript identity lines. Exam screens belong to exam hardening, the tabbed student profile to Student 360 SIS-6 | Grading, ranking, promotion, SIS record rules. Keep publish and release warnings |
| M3 Monitoring | Reports and dashboards moved to analytics hardening AH-5 (which now carries the old-to-new figure list, the enrolment duplicates and the "What stands out" wording). Here: monitoring wording only; keep technical terms | No figure disappears |
| M4 Library | The barcode `window.prompt` left in `library/page.tsx` (finance replaced the others); "Library attention queue" becomes "Needs attention". HR screens belong to the HR plan, which applies these standards; assets, inventory and procurement to the assets plan; book-copy screens to data import IMP-5.1, which keeps these fixes | Loan, fine and leave logic |
| M5 Admissions, guardians, admin | Role names in user management. Announcements, calendar, notifications, email escaping (N21) and fee reminders belong to communications hardening, which also removes SMS (so N9's SMS half disappears) | Session timing, permissions |
| M6 Public, documents, email | "No current announcements." and hide empty public sections; "About the school"; sentence case; page titles; every PDF and email rendered with empty and full data | SEO routes and JSON-LD structure |

## Stage D: proof

### V-1 Rendered audit
- Playwright specs under `e2e/hardening/`, API mocked with `page.route`, and a test sign-in. The Hills handoff describes a mock harness that is not in the repo: rebuild it under `tools/hills/capture/` and commit it.
- Add `axe-core@4.13.0` as a dev dependency and inject it. No new download, no paid service.
- Matrix: each of the 50 screens, for each role allowed, in loading, empty, error, forbidden and filled states, at 390 and 1280 px, light and dark.
- Fail on serious or critical axe results, on console errors, and on text matching the detector rules.

### V-2 Human read-through
The owner or a teacher reads each role's screens aloud once (R4.10), plus one printed report card, receipt, statement and transcript.

## Stage E: C-1 source hygiene (N17, N18; S9)
- Last task of the whole programme: only when no other branch is open. Comment-only commits, one folder at a time.
- `pnpm hills:logic-diff` must report **clean**, which proves no code changed.
- Keep `HC-SEAM` markers and comments that explain rules. Check tests that read source files as text before and after.
- Fix RULEBOOK section 4 to name `ratchets.mts` and `copy.mts`.

## API layer: every contract change

The other endpoints in Part 4 section 5 keep their paths and shapes and change message text only.

| Endpoint | Change | Task |
|---|---|---|
| Public school info (`routes/public.ts`) | Identity fields may be empty or `null`; adds three content lists | P0-1, P0-2 |
| All error responses | Plain `error` text; adds `reference` on unexpected errors | F-6 |

## Database

**No migration from this work** (student-360 carries 9 of its own). New school content lives in `SystemSettings` (key and JSON value); the new metric reads existing tables; labels and formats are code. An empty database is assumed, so no data conversion either.

- Seed scripts are git-ignored. Update your local seed so it does not write invented identity values, then reseed.
- A migration would be needed only if you want drafts or edit history for public page text. Not recommended now.
- Note that the production build runs `prisma migrate deploy`; this plan gives it nothing to run.

## Release and rollback

One task, one branch, one pull request. Rollback is a revert, since no schema changes. Release P0-1 together with filled school settings, or the public footer will be empty (correct, but surprising).
