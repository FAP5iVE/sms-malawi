# Part 8: Public pages become editable (task P0-2)

Decision: school claims are **editable and hidden until entered**.

## What moves out of code

| Page | Today in code | New setting | Shape |
|---|---|---|---|
| Student life | Clubs, support, sport, boarding (four blocks) | `public_student_life` | `{title, body}[]` |
| Academics | "What We Offer" cards | `public_academics_offer` | `{title, body}[]` |
| Academics | Laboratories, library, computers, classrooms | `public_academics_facilities` | `{title, body}[]` |
| Academics | Junior and senior subject lists, including "depending on staffing and demand" | `public_subjects_junior`, `public_subjects_senior` | `string[]` |
| Academics | "school's own grading and promotion records follow these same national scales" | delete | |
| Admissions | Four application steps | `public_admission_steps` | `{title, body}[]` |
| Admissions | Entry requirements and the "can vary" note | `public_admission_requirements`, `public_admission_note` | `string[]`, `string` |
| Admissions | Scholarships and fee reductions | `public_scholarships_note` | `string` |
| Home | Text on the four Discover cards | extend `school_discover_cards` with `body` | existing array |

**Stays in code:** headings, the four-year structure, MANEB examining JCE after Form 2 and MSCE after Form 4. The grading scales (A to F, 1 to 9) stay only if the school confirms them. The fee notice is already driven by data.

## Rules

- Every new default is `''` or `[]`. Do not seed today's wording.
- An empty value hides its block. A page with nothing entered shows its heading, the national facts and contacts if set. Hide a Discover card and its menu link if its page would be empty.
- Plain text only. Never render it as HTML.
- Limits: title 80 characters, body 600, 12 items per list, 25 subjects.

## Build

| Layer | Work |
|---|---|
| `shared/types/settings.ts` | Keys, category `SCHOOL_IDENTITY`, `isPublic: true`, empty defaults |
| `shared/schemas/settings.ts` | A zod schema per key with the limits |
| `routes/settings.ts` | Accept the keys; same permission as other identity fields; audit as they do. Do not add them to `actions/settings.actions.ts` (being deleted) |
| `routes/public.ts`, `hooks/usePublic.ts` | Return them; clear the public cache on save |
| `components/settings/` | New `PublicPagesSettings.tsx`, reusing the leadership-team editing pattern: add, edit, reorder by buttons, remove with confirmation, labelled fields, preview link. Do not grow `SchoolIdentitySettings.tsx`. Settings hardening ACC-2.5 mounts this component at `/settings/school/website` |
| Public pages | Read the settings; loading and error states; no fallback text |
| Also | "Start your application online it only takes a few minutes" becomes "Apply online." Contacts show only when set |

## Tests

Empty settings render no claim on any public page; one entry appears; over-limit input is refused with the field named; `<script>` shows as text; a role without permission cannot save.

## Handover

Give the school the current wording as a worksheet to correct and type in. Until then these sections are blank, which is intended. Release when the school is ready.
