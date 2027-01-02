# Screens and UI

Use the existing `components/ui` and `components/shared` (`DataTable`, `ConfirmDialog`, `AuditLogViewer`, sign-off style from finance), `apiFetch`, TanStack Query. Follow `docs/hills/RULEBOOK.md`: one surface, status as coloured text (no pills), dialogs full screen on phones, 25 rows on desktop and "Show 20 more" on phones, plain words. Never show "batch adapter", "payload" or enum values to the user.

## New pages
### `/imports` "Imports"
Tabs: **My imports**, **Waiting for approval** (approvers, with count badge), **All imports** (viewAll).
Columns: number, what, file, rows, status, who, date. Filters: what, status.
Primary button: **Start import**.
Empty, first use: "No imports yet. Start with your class list." Filtered: "No imports match these filters." Button: "Clear all".
Loading: skeleton rows. Error: message and "Try again".

### `/imports/new?type=&classId=&examId=`
A page, not a dialog. Steps shown as text "Step 2 of 5".
1. **Choose what to import.** Cards grouped People, Classes and marks, Money, Library and stores, Old records. Only what the user may do. A card whose prerequisite is missing says so: "Add classes before students."
2. **Get the template.** Context pickers, then **Download template**. Short list of required columns.
3. **Add your file.** Drag or choose. Progress bar. "XLSX or CSV, up to 4 MB and 5,000 rows." Rejections say why and what to do. Same file seen before: "This file was imported on 3 March as IMP-2027-0012. Import again?"
4. **Match columns.** Sheet picker when there is more than one. One row per field: field, file heading (select), first three values. Required fields first. Date order choice with a live example. **Save this matching**.
The URL becomes `/imports/[id]` after upload so a refresh or another device resumes.

### `/imports/[id]`
Header: number, type, status, file name, **Download original**.
- **Checking:** progress "1,200 of 3,400 rows checked". Continues on reopen.
- **Review:** counts for Ready, Warnings, Errors, Left out; money adapters add control totals ("Total owed: MWK 12,450,000 across 318 students") and a box to type the expected total; commit stays off until they agree.
  Row table with status filter. Each row shows the planned action in words ("Add", "Update 2 fields: Village, Phone", "Skip: already exists") and messages under the column concerned. Row actions: **Edit**, **Choose match** (side by side: file row and each candidate, or "This is a new person"), **Leave out**.
  Footer: **Download error file**, **Discard import**, and **Import 312 rows** or **Send for approval**.
- **Waiting for approval:** read only for the creator. Approver: totals, sample rows, warnings, **Approve import** / **Send back** (reason required). Creator sees "Another person must approve this."
- **Importing:** progress; "Keep this page open. If it closes, open this import again to continue." **Pause**.
- **Done:** added, updated, skipped, failed; **Download result file**; a link to where the records now are; next step ("Now add guardians").
- **Reverse:** **Check what can be undone** then a table of can and cannot with reasons; confirm headline "Remove 40 students added by this import?", buttons "Remove records" / "Keep records".

## Components (`components/imports/`)
`ImportList`, `TypePicker`, `TemplateStep`, `UploadStep`, `ColumnMatcher`, `CheckProgress`, `ReviewSummary`, `RowTable`, `RowEditDialog`, `MatchDialog`, `ControlTotals`, `ApprovalPanel`, `CommitProgress`, `ResultSummary`, `ReverseDialog`, `ImportButton` (deep link with type and context).
Hooks `hooks/useImports.ts`: `useImportAdapters`, `useImports`, `useImport`, `useImportRows`, `useCreateImport`, `useSaveMapping`, `useRunCheck` and `useRunCommit` (loop until done; stop on unmount; retry with the same key), `useUpdateRow`, `useApprove`, `useReverse`.
Accessibility: progress uses `role="progressbar"` and an `aria-live` summary; row errors are linked to cells; all steps work by keyboard.

## Every existing page
| Page | Change |
|---|---|
| students | **Import** menu: Students, Guardians. "Not recorded" for empty fields; "Brought forward" filterable |
| students/[id] | "Not recorded"; source line "Added by import IMP-… on …" (staff only); old numbers; brought-forward balance labelled; imported results marked "From old records" |
| guardians | **Import** |
| classes | **Import**: Classes, Subject teachers |
| classes/[id] | **Import**: Marks, Attendance (scoped to the class) |
| exams | On the marks sheet: **Download marks sheet** / **Upload marks**. MANEB panels: **Import**, and the 200-row fix |
| attendance | **Upload register** for the chosen class |
| timetable | **Import** |
| hr | **Import**: Staff. Login column: "No login yet". **Send invitations** |
| hr/[id] | **Create login** when pending; old numbers |
| user-management | "No login yet" rows; invitation queue with "84 waiting, up to 60 sent a day" |
| finances | Fee structures, Balances brought forward, Supplier bills, Staff loan balances: **Import** on each tab; "Brought forward" label on invoices and statements. Bank statement import unchanged, with clearer rejection messages |
| library | Catalogue: **Import** books, copies, current loans. Copy list per book; issue and return by accession number |
| assets | **Import** assets; inventory tab: items, opening stock, suppliers |
| reports | Term 0 shown as "Brought forward"; imported results labelled |
| dashboard | Approver card: "2 imports waiting" |
| approvals | Imports listed with a link to `/imports/[id]` (approval happens there) |
| placements | None until IMP-6.4 |
| applications, applications/[id], announcements, calendar, gallery-admin, monitoring, settings | None |

Sidebar and phone drawer: **Imports** for `import.run` roles, not in the phone bottom bar. Parent and student portals: no import screens; imported results and balances appear through existing views and must read correctly there.
