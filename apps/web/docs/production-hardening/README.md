# Production hardening

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Removes invented information, silent failures, unfinished behaviour and AI-authorship giveaways from SMS Malawi. Prepared 28 Dec 2026 against `main` @ `54d48b0`; **revised 30 Dec 2026** to stay in step with the other plans (`main` is now `8727a5d`). Intended home: `apps/web/docs/production-hardening/`.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, and what must land before what.

| Part | File | Use |
|---|---|---|
| 1 | `01-verification-and-findings.md` | GPT audit checked, new findings, strengths, decisions |
| 2 | `02-standards.md` | Rules the work is judged by |
| 3 | `03-implementation-plan.md` | Task tree, changes by layer, API and database |
| 4 | `04-surface-matrix.md` | Every screen, UI file, endpoint and service, with scan signals |
| 5 | `05-task-directions.md` | How to carry out and verify each task |
| 6 | `06-teacher-view-guide.md` | Input specification for analytics hardening AH-2.3 |
| 7 | `07-unmerged-branches.md` | The one unmerged branch and the files other lanes own |
| 8 | `08-public-pages-spec.md` | Editable public pages |

## Fix these first
1. Public site shows invented contacts, founding year and mission (N1).
2. Contact form sends to an address nobody set, without escaping (N21).
3. Quality gate fails and unit tests do not run on `main` (N5, N22). The test fix arrives when `feat/student-360` is merged.

Failed reports showing zero (N3, report screens) and the "Teacher effectiveness" view (N2) are fixed by analytics hardening (AH-1.7, AH-2.3).

## How this was worked (no agents)

```
Done   1 Clone, install, read Hills docs, skills and other plan indexes
Done   2 Check GPT claims in code; run ratchets, contrast, Hills and unit tests
Done   3 Own audit: AST scans, error paths, metrics, formats, public content
Done   4 Compare unmerged branches; trial merges; scan their new files
Done   5 Targeted web research
Done   6 Standards, plan, coverage matrix, task directions
Done   7 Your three answers: branch guide, teacher guide, public pages spec
Next   8 Stage A
Open   9 Rendered-screen audit (needs a running app: task V-1)
```

## Decided

- `feat/student-360` and finance's repair work are on `main`.
- Money is written **MWK** (the owner changed the rule on 28 Dec; `docs/currency.md`).
- Public claims are editable and hidden until entered.
- The teacher view belongs to analytics hardening AH-2.3; Part 6 is its specification.

## Decided on 30 December 2026

| # | Question | Decision |
|---|---|---|
| Q5 | Add CI (un-ignore `.github/`)? | Yes |
| Q6 | Keep the AI placement explanation? | No: remove it (P0-5). The Gemini API terms forbid it where under-18s are likely users |
| Q7 | Import plan | Answered: `docs/data-import/` |
| Q8 | Remove the session-log comment headers? | Yes, last |
