# Part 4: Screens, permissions and UI rules

[CHANGE TYPE]: MODIFY (Revision 3, 22 Dec 2026: the Journey tab, enrollment chapters and Settings → Data history of Revision 2 are removed because Student 360 owns the Story tab, the tabs and the Data checks page). **Specification only.** The authoritative list of every control and the endpoint behind it is `06-ui-backend-parity.md`.

---

## 1. Principle: every HC feature has a home before integration, and a second home after

Each capture ships with a screen **in the same task** (parity rule). The screens live inside components that already exist or in new HC components, so HC never edits Student 360's page structure. Once Student 360's tabs exist, the same components are mounted there (integration task INT-4) and the same events appear in the Story tab (INT-1).

| HC feature | Home while building in parallel | Second home after integration |
|---|---|---|
| Attendance corrections | Attendance page: "Edited" marker on a corrected day, per-day history popover, one-tap reason dialog | Story tab, Attendance chapter (INT-1) |
| Term dates | Settings → Academic policy → "Terms" table | n/a (configuration) |
| Grading-policy history | `ExamGradingSettings`: reason field, "Policy history" drawer | n/a (configuration) |
| Identity edit history | `StudentIdentity`: "Edit history" disclosure (needs `student.edit`) | Overview tab (INT-4); Story tab, Records chapter (INT-1) |
| Support need end / past needs | `WelfareCard`: "End this need", "Past needs" | Care tab hosts `WelfareCard` as is (INT-4/7); Story, Care chapter (INT-1) |
| Sealed result versions | `ResultsReleaseWorkflow`: "Sealed as version N", Reopen dialog with reason; `StudentResultsView`: "Version history" + compare | Academics tab (INT-4); Story tab, Academics chapter (INT-1) |
| Issued documents | `ReportCardGenerator` and the transcript action: shows the issued copy, "Re-issue" only when outdated; `StudentDocumentsList` | Academics tab (INT-4); Story tab (INT-1) |
| Staff, user, asset history | "History" tab on `hr/[id]`, `user-management`, asset detail | n/a (own pages) |
| As-at statement | Date picker in the student fee/statement view | Accounts tab statement block (INT-4) |

## 2. Permissions (no new keys)

Keys below are the existing ones; names marked † are checked in HV-12 before the task starts.

| Endpoint / control | Permission |
|---|---|
| `GET/PUT /settings/academic-terms` | Settings → Academic policy roles (admin, high_rank) |
| `markAttendance` reason + `GET …/corrections` | `class.markAttendance` (+ class ownership, unchanged) to write; `student.viewAttendance` to read a student's corrections |
| Policy revisions list, reason on save | the roles that can open Exam & grading settings today |
| `GET /students/:id/identity-revisions` | `student.edit` |
| End support need / list past needs | `student.editWelfare`† to end; `student.viewWelfare` to read |
| Result revisions list/compare | the "view any student performance" key† used by the results views (exam_officer, academic, admin, high_rank) |
| Release (sealing) | `exam.authorizeRelease`, unchanged |
| Reopen with reason | `exam.unlockMarks` (exam_officer / high_rank), unchanged |
| Documents list; Re-issue | `exam.generateReportCard`† to issue/re-issue (`student.printProfile` is for the profile print only); students and parents keep the "mine" routes, now serving the stored copy after Student 360's publication guard |
| `GET /users/:uid/history` | admin |
| `GET /staff/:id/history` | the HR module's existing read permission† (non-pay projection only) |
| `GET /assets/:id/history` | the asset module's existing read permission† |
| Statement `asAt` | `student.viewFeeStatus` |
| Timeline sources (after INT-1) | the permission of the chapter they join (Part 7 §6 C1); **no HC chapter is visible without it** |

`welfare` content never appears in any HC response; the Care chapter item says only that a need ended and its type label.

## 3. Screen sketches (text)

**Attendance reason dialog** (opens on a 422 `REASON_REQUIRED`; one tap, applies to every change in this save):

```
 You are changing 2 marks for Tue 14 Oct (Form 2B)
   Chikondi Banda   Absent → Present
   Mphatso Phiri    Present → Absent
 Reason   (•) Marked in error  ( ) Arrived late  ( ) Absence explained  ( ) Other [________]
                                                   [ Cancel ]  [ Save changes ]
```

**Corrected day** shows a small "Edited" marker; tapping it opens a popover: *Marked Absent by Mr Mwale (08:05) → changed to Present by Mrs Banda, Fri 17 Oct, "Arrived late"*.

**Results versions** (per term, in `StudentResultsView`):

```
 Term 1, 2026   Average 68.4 · Position 3 of 41        Version 2 ▾
   Version 2  released 12 Dec by E. Phiri  · reason: "English paper 2 re-marked"   [ Compare with v1 ]
   Version 1  released 05 Dec by E. Phiri
```

Compare shows only what differs (subject marks/grades, positions, comments, scale used). Staff only.

**Documents** (list in `ReportCardGenerator` / Academics tab): kind, term, issued date and by whom, status badge **Current**, **Superseded** or **Outdated** (newer results exist) with a "Re-issue" button on Outdated; every superseded file stays downloadable.

**History tab** (staff, users, assets): a flat newest-first list with the actor's name and role, the date, a one-line sentence ("Role changed: teacher → head teacher"), before/after chips for whitelisted fields, and "Load older". Empty state: "Nothing recorded yet."

## 4. UI rules (inherited from the repo)

1. **Ordinary feature work, not a Hills phase** (HD-18). No `logic-allowlist.json` entries. `hills:logic-diff` reporting "needs review" for server/schema files is expected. Record `hills:inventory:check` and `hills:ratchets` before and after each task (they already fail on other files; the new work must not worsen them). `hills:test` and `hills:contrast` must pass.
2. New UI follows `docs/hills/RULEBOOK.md` looks rules and reuses existing primitives; no new colours or one-off components where an existing one fits.
3. Every screen has loading, empty, error and permission-denied states; every destructive-looking action (End this need, Reopen) states what is kept ("Past needs stay on record").
4. Phone width: dialogs and the History list work at 360 px.
5. Copy: plain language; no internal words ("revision" appears to users as "version"; "seal" as "finalised").
6. HC never edits `students/[id]/page.tsx`, the Data checks page, the lifecycle dialogs or the cases UI (Student 360 files).
