# Part 6: Guide for the owner of the teacher view

**Owned by analytics hardening AH-2.3 since 30 Dec.** Where this guide and AH-2.3 differ (route paths), AH-2.3 wins. It stands alone: the problem, the right data, the calculation, the screen, the tests and the choices left to you. Line numbers are from `main` @ `54d48b0`.

## 1. In short

"Teacher effectiveness" does not measure teaching. Replace it with **average marks by subject and teacher**, with no ranking.

## 2. Where it lives

| Piece | Location |
|---|---|
| Calculation | `server/services/analyticsService.ts`, `getTeacherEffectivenessMatrix`, about lines 604-665; row type near 112 |
| Route | `server/routes/analytics.ts:186`, `GET /analytics/school/teacher-effectiveness` |
| Permission | `report.viewTeacherEffectiveness`: `high_rank`, `exam_officer` |
| Hook and cache key | `hooks/useAnalytics.ts:175`, `lib/api-client.ts:632` |
| Shared type | `packages/shared/types/api.ts:1816`, `ApiTeacherEffectivenessRow` |
| Screen and export | `app/(auth)/reports/page.tsx`, `HighRankTeachersPanel` from line 1128, rendered near 3021 |

I found no test that covers it.

## 3. What is wrong

1. It groups by `Class.teacherId`, the **form teacher**.
2. It averages `TermResult.average`, which covers **every subject**.
3. A subject teacher who is not a form teacher never appears.
4. It sorts by that average, names best and lowest, and warns below 50.
5. The "Subjects" column comes from the timetable, so one row mixes two different things.
6. A missing staff profile shows the raw user id; a missing department shows a dash.

**Example (invented).** Teacher A is form teacher of 2A and teaches it Chichewa (class average 70). Teacher B teaches it Mathematics (average 38). With just those two subjects, today's screen gives Teacher A a score of 54 and does not list Teacher B at all.

## 4. The right data

- **Who teaches what:** `ClassSubjectAssignment` (`classId`, `subject`, `teacherUid`, `academicYear`), unique per class, subject and year. It is the canonical record, so the service comment naming the timetable as the only source is out of date.
- **Marks:** `TermResult.subjectResults`, keyed by subject name, each with `average`, `grade`, `pass`, for one `classId`, year and term.

No migration is needed.

## 5. Calculation

Keep it a pure function so it can be tested without a database.

```ts
type Assignment = { teacherUid: string; classId: string; subject: string }
type Result = { classId: string; subjectResults: unknown }
type Cell = { average?: unknown; pass?: unknown }

const round1 = (n: number) => Math.round(n * 10) / 10

export function marksBySubjectTeacher(assignments: Assignment[], results: Result[]) {
  const totals = new Map<string, { sum: number; students: number; passed: number }>()
  for (const r of results) {
    for (const [subject, cell] of Object.entries((r.subjectResults ?? {}) as Record<string, Cell>)) {
      if (typeof cell?.average !== 'number') continue
      const key = JSON.stringify([r.classId, subject])
      const t = totals.get(key) ?? { sum: 0, students: 0, passed: 0 }
      t.sum += cell.average
      t.students += 1
      if (cell.pass === true) t.passed += 1
      totals.set(key, t)
    }
  }
  return assignments.map((a) => {
    const t = totals.get(JSON.stringify([a.classId, a.subject]))
    return {
      ...a,
      students: t?.students ?? 0,
      average: t ? round1(t.sum / t.students) : null,
      passRate: t ? round1((t.passed / t.students) * 100) : null,
    }
  })
}
```

Load assignments for the year, then all term results for those classes in **one** query (today's code queries once per teacher).

Before relying on it, check in `examService` how a subject with no marks is stored. If it is saved as `0`, it must be excluded, not averaged.

## 6. Edge cases

| Case | Behaviour |
|---|---|
| Assignment with no results | Row shows "Not recorded", never 0 |
| Results for a subject with nobody assigned | List under "No teacher assigned" so the gap is visible |
| Teacher changed mid-year | Assignments are per **year**, so an earlier term shows the current teacher. State this on screen, or take history from the audit log or a future dated assignment record |
| Subject spelled differently in exams and assignments | Report it; do not drop it silently. Forms use a fixed list, but the server accepts any text |
| Unreleased results | Today's code includes them. Keep that only if leaders should see them before release, and say so on screen |
| No staff profile | "Name not recorded", never the user id |

## 7. Screen

- Title: **Average marks by subject and teacher**
- Note: "Marks also depend on earlier learning, attendance and class mix. Do not judge a teacher on this alone."
- Columns: Teacher, Subject, Class, Students, Average mark, Pass rate.
- Sort by teacher name, then class, then subject. Users may re-sort.
- No best or lowest tiles, no warning colour, no department column unless you need it.
- Export name: `Marks by subject and teacher {year} Term {term}`.
- Loading, error with retry, and empty states through `QueryState`.

## 8. API

`GET /analytics/school/marks-by-teacher?academicYear=&term=`, same permission.

```ts
{ teacherUid: string; teacherName: string; classId: string; className: string;
  subject: string; students: number; average: number | null; passRate: number | null }
```

Rename the type, hook and cache key to match and update `docs/security/endpoint-inventory.md`.

## 9. Branches

Built by analytics as AH-2.3. Line numbers above may have moved; find the text.

## 10. Tests

1. Teacher B appears with 38; Teacher A shows 70 for Chichewa only.
2. A form teacher with no assignment is absent.
3. No results gives `null`, not `0`.
4. Two classes of one subject stay as two rows.
5. Another year or term is excluded.
6. A role without the permission gets 403.

## 11. What this still cannot say

It cannot rank teachers or show who added the most learning. The [American Statistical Association](https://amstat.org/asa/files/pdfs/POL-ASAVAM-Statement.pdf) urges caution even with models that adjust for prior scores. Do not use this view for pay, discipline or promotion.

## 12. Decided on 30 December 2026

| Decision | Chosen |
|---|---|
| Include unreleased results? | Yes, labelled |
| Show pass rate? | Yes |
| Hide averages for very small groups? | No: the view is limited to staff who may see the marks; the student count is shown |
| Keep teacher history by term? | No; note the limit |
