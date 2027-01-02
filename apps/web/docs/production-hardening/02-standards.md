# Part 2: Production standards

These add to the Hills RULEBOOK. They do not replace it. RULEBOOK R4.1 to R4.10 already cover most wording rules; what is missing is enforcement and the rules below. Where a template from any skill or generator disagrees with the repo, **the repo wins**.

## S1. School facts

- S1.1 Never invent a fact about the school: contacts, founding year, motto, vision, mission, values, facilities, clubs, scholarships, pass rates.
- S1.2 A fact nobody has entered is empty. Public sections that need it are hidden. Printed documents leave the whole line out (no "Tel:" with nothing after it).
- S1.3 Settings shows a list of missing facts to people who can edit them.
- S1.4 The school name comes from the `school_name` setting. `NEXT_PUBLIC_SITE_NAME` is the fallback before settings load; "SMS Malawi" is only the last email-sender fallback (ROADMAP 13a-4).

## S2. What text stays

| Text | Action |
|---|---|
| Repeats a heading, label or button | Delete |
| Developer or build note ("for now", "synced runtime logs") | Delete, or move to docs |
| Definition of a figure, reporting period, population | Keep, short |
| Data limitation ("views not tracked before March") | Keep |
| Consequence of a financial, exam or delete action | Keep |
| Privacy and consent text | Keep |
| Health of servers and jobs | Keep, only on technical administrator screens |

- S2.1 No "(s)". Use a `plural(n, 'book')` helper.
- S2.2 No claim of cause or prediction the data cannot support. State what was counted.
- S2.3 A ranking of people needs an agreed, fair measure. Otherwise list alphabetically.

## S3. Words

| Use | For | Not |
|---|---|---|
| Form | year group | grade, class level |
| Class | a stream such as Form 2A | |
| Term | school period | semester |
| Marks | the number scored | score |
| Grade | the letter or point awarded | |
| Guardian | the responsible adult in records | parent, except "parent portal" if that is its approved name |
| Registration number | the student identifier (`registrationNo`) | student ID |
| Fee payment | money paid for fees | transaction |
| Archive | hide but keep | soft delete |
| Not recorded | unknown value | null, N/A, a dash alone in a sentence |

Guardian, fee payer and emergency contact are different roles. Never merge their labels.

## S4. Messages (server and screen)

- S4.1 One sentence on what happened, one on what to do.
- S4.2 No ids, enum values, table or column names, status codes or library text.
- S4.3 Validation names the field by its on-screen label.
- S4.4 Unexpected failures: "The system could not complete this. Try again. If it happens again, report reference {id}." The id is the request id from `x-vercel-id` or `x-request-id`, already read in `activityLog.ts`. Log the technical cause with it.
- S4.5 Every enum shown to a person goes through the label map.

## S5. States

Every data view handles, in this order: loading, error (with retry), forbidden, filtered empty, first-use empty, data.

- S5.1 Never show an empty state or a zero while loading or after a failure.
- S5.2 A missing number is "Not available", never `0`.
- S5.3 First-use empty offers the next action if the viewer may perform it. Public pages hide the section instead.

## S6. Formats

- S6.1 Money: `MWK 18,450,000`. Ledgers, statements, receipts, invoices, payslips and exports always show 2 decimals. Summaries drop decimals only when they are zero. Exports keep numbers numeric.
- S6.2 Dates: `5 January 2027`; tables `5 Jan 2027`; with time `5 Jan 2027, 14:05`. Time zone `Africa/Blantyre`, set explicitly on server and browser.
- S6.3 No direct `toLocale*String` or hand-written currency prefix outside the formatter.

## S7. Forms and dialogs

- S7.1 Every control has a label tied to it (`htmlFor` and `useId`), and errors and hints tied with `aria-describedby`.
- S7.2 No `window.prompt`, `confirm` or `alert`. A closing-tab warning (`beforeunload`) is allowed.
- S7.3 Confirm buttons are verb plus object. `confirmLabel` is required.

## S8. AI output

- No AI feature is offered to users today (P0-5). If one is added later, its provider's terms must allow use by under-18s, and it is marked as AI, never replaces the rule-based explanation, carries "AI can make mistakes. Check the official requirements before deciding.", sends no names or identifiers.

## S9. Source hygiene

- A file header says what the file is for in one or two lines, if it says anything. No change types, phase codes, dates or "fix" stories; git holds history.
- Keep comments that explain a rule or a trap, and keep every `// HC-SEAM` marker.

## S10. Exceptions

An exception is an entry in `tools/hills/copy/exceptions.json` with fingerprint, reason and approver. Comments, tests, stories, logs and developer docs are not user text.
