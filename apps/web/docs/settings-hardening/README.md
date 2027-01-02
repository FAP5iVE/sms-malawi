# Settings, account and profile hardening (ACC)

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Plan pack for `apps/web/docs/settings-hardening/`. Base commit `54d48b0`, written 26 December 2026; **revised 30 December** to stay in step with the other plans (`main` is now `8727a5d`). Nothing in the application was changed.

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

**Goal.** Every setting does what its label says, every save is whole and recorded, people manage their own details without touching official
records, and the screens hold up in failure states.

| File | Contents |
|---|---|
| 01 | GPT audit checked claim by claim |
| 02 | Independent findings A-01 to A-21, strengths, coverage matrix |
| 03 | Decisions with the options weighed, and sources |
| 04 | Migrations, models and every setting key's fate |
| 05 | Services, endpoints, permissions, profile, notifications, sessions |
| 06 | Screens, states and writing rules |
| 07 | Phases, tasks, tests, coordination with other plans |
| proofs/ | Tests that reproduce the defects |

## Moved to or from other plans (30 Dec)

| Item | Now |
|---|---|
| Phase 4 notifications | Communications hardening (tasks 1.1, 1.5, 4.3); this plan only mounts its screen |
| ACC-1.6 grading-scale save | Exam hardening EX-20 |
| ACC-3.2 attendance threshold wiring | Analytics AH-4.4 (the key `attendance_min_pct` stays here) |
| ACC-3.3 refusing publish without a comment | Exam hardening EX-23 (the key and screen stay here) |
| Deleting `exam_pass_mark_threshold` | Exam hardening EX-05 |
| Term date keys | Removed by analytics AH-1.1, which moves readers to HC's `AcademicTerm` |
| Public website claims screen | Production hardening P0-2 builds the component; ACC-2.5 mounts it |

## Proofs
They pass while the defects exist. To run them on `54d48b0`: copy `proofs/settings.proof.test.ts` to `apps/web/src/__proofs__/` and
`proofs/vitest.proof.config.mts` to `apps/web/`, then `pnpm exec vitest run -c vitest.proof.config.mts`. Eleven cases; P10 is a permission
check rather than a defect. As each fix lands, turn its case into a regression test with the assertion reversed.

## Decided on 30 December 2026

| # | Question | Decision |
|---|---|---|
| Q1 | HC merge before Phase 1? | Answered: start after step zero |
| Q2 | Delete the classroom preferences screen? | Yes |
| Q3 | Who edits grading? | Exam officer and High Rank, with a reason |
| Q4 | Should HR keep editing school identity and the public website? | No: admin and High Rank |
| Q5 | Firebase Identity Platform for two-step verification? | Not now. The data protection impact assessment records it as a risk to revisit before real staff accounts hold more data |
| Q6 | Idle timeout: students 30 minutes, staff 60? | Yes |
| Q7 | "Payslip ready" notification? | Drop the toggle |
| Q8 | A real maintenance mode? | No |

## Limits of this audit
Source reading and in-memory execution only: no live database, browser session, visual review or deployed environment. Guardian Portal
and Student 360 were read where they overlap, not in full. No zip of further plans was received; only plans committed to the repository
and its branches were considered.
