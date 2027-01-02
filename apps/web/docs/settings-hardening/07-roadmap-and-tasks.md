# 07. Roadmap and task directions

## Working rules for whoever implements this
1. Read README, then the spec sections a task names. Re-open the source before editing: line numbers drift.
2. One phase, one branch (`acc/phase-N-name`), one PR. Do not merge without review.
3. Write the failing test first. Each finding fixed keeps a regression test.
4. Gate for every PR: `tsc --noEmit` clean, no new test failures against the baseline in 02, `lint`, `prisma migrate diff` shows no drift, screenshots for UI.
5. No `any`, no swallowed errors, no TODO left behind, no key without a reader, no UI control without an effect.
6. If code contradicts this plan, stop and record it in the PR. Do not improvise a second design.

## Coordination with other plans

The full map is in `docs/parallel-delivery/README.md`. What touches this plan:

| Plan | Rule |
|---|---|
| Historical Continuity and Student 360 | On `main`. HC already places `HC-SEAM:identity` in `studentService.update` and `AcademicTerm` is built. Keep every `HC-SEAM` line. |
| Communications | Owns notifications and preferences. Mount its screens; call `enqueue`. |
| Exam hardening | Owns grading-scale save (EX-20), pass-mark removal and promotion rules (EX-05), publish checks (EX-23). ACC-2.4 builds the screens on top. |
| Analytics | Owns `getTermWindow` and report thresholds. This plan deletes the term date keys (00-PARALLEL). |
| Production hardening | Builds `PublicPagesSettings.tsx` (P0-2); mount it, do not rebuild it. Its wording standards apply to every screen here. |
| Data import | IMP-5.1 rebuilds library issue and return by copy after ACC-3.1; it must keep the rules ACC-3.1 adds. |
| Finance | Merged. Keep its posting rules and permissions. |
| HR | Owns staff records and staff self-service (**My HR**). Address columns are added by HR-1. Its panels (departments, leave policies, holidays, attendance) live inside this plan's settings shell. |
| Guardian Portal | Parent profile and preferences use its identity and consent models. |

## Phase 0: urgent fixes (small PR, do first)
| Task | Do | Done when |
|---|---|---|
| ACC-0.1 | Save and read `current_term` as a number in the academic route and form (A-01) | saving 3 makes `getCurrentPeriod().term === 3` |
| ACC-0.2 | Academic form: block Save when load fails; send only changed fields (A-02) | failed load cannot write; other keys untouched |
| ACC-0.3 | Add `GET /settings/session` returning role minutes; point the hook at it; make System config edit the two typed minute keys (A-03) | configured value drives the warning |
| ACC-0.4 | Invalidate key and derived caches from every write path (A-04) | proofs P3 and P4 flip |
| ACC-0.5 | Registration lock (A-07) | second submit → 409, timestamp unchanged |
| ACC-0.6 | Accept `payroll_run_window_days` (A-08) | proof P11 flips |

## Phase 1: settings core
| Task | Files | Done when |
|---|---|---|
| ACC-1.1 Registry metadata and "every key has a reader" test | `shared/types/settings.ts`, `shared/schemas/settings.ts` | test lists exactly the keys 04 says to wire, then none |
| ACC-1.2 Migration, `commit()`, revisions | schema, `settingsService.ts` | atomicity, 409, audit, cache tests |
| ACC-1.3 Section endpoints and permissions | `routes/settings.ts` (split per section), `permissions.ts` | route-by-role matrix test |
| ACC-1.4 Canonical keys, retire legacy, reseed | routes, services, `prisma/seed` | catalogue in 04 true; no raw upsert outside the service |
| ACC-1.5 Validation and cross-field rules | schemas | P5, P6, P7, P9 flip |
| ACC-1.6 | moved to exam hardening EX-20 | |
| ACC-1.7 Delete dead server actions | `actions/settings.actions*` | build and tests clean |

## Phase 2: shell and existing screens
| Task | Do |
|---|---|
| ACC-2.1 | `useSettingsSection`, `SettingsForm`, History drawer, tests for every state in 06 |
| ACC-2.2 | Route tree and two-group navigation |
| ACC-2.3 | Redirect `?section=`; update header and dashboard links |
| ACC-2.4 | Move Academic, Assessment, Library, HR screens onto the shared form (one commit each). Assessment saves through EX-20's route; the Academic page keeps HC's Terms table and has an "Attendance and reports" part where AH-4.4 adds threshold rows |
| ACC-2.5 | Move School identity (split identity and website, mounting production hardening's `PublicPagesSettings`), Numbering, Finance sub-tabs |
| ACC-2.6 | Move Holidays under Calendar and Search index under System; give communications' "Sent messages" a place under Settings |
| ACC-2.7 | Remove old category routes and `components/settings` files no longer imported |

## Phase 3: make settings act
| Task | Done when (integration test changes the setting and sees behaviour change) |
|---|---|
| ACC-3.1 Library: server computes due date; enforce book limit, renewal, grace, fine cap; update issue dialog | client `dueDate` ignored |
| ACC-3.2 | moved to analytics AH-4.4 |
| ACC-3.3 | moved to the exam plan |
| ACC-3.4 Late penalty and grace, invoice due days, payroll window | keeps finance's rules; reminder lead time is communications' |
| ACC-3.5 Penalties store the rate applied (payslips moved to HR-4) | old record unchanged after a rate change |
| ACC-3.6 Delete classroom screen and keys, and other deleted keys | "every key has a reader" is green |

## Phase 4: notifications (moved)
Built by communications hardening (1.1, 1.3 to 1.6, 4.3). Nothing to do here except mounting its screens (ACC-2.2, ACC-2.4).

## Phase 5: self-service profiles
| Task | Do |
|---|---|
| ACC-5.1 | `PROFILE_FIELDS` registry and tests: every Student and StaffProfile column is classified |
| ACC-5.2 | Student write helper; `GET/PATCH /me/profile` for students. The helper is this plan's own service file and calls HC's identity capture; register its `HC-SEAM:identity` line in your fragment of the seam test |
| ACC-5.3 | Moved: address columns are added by HR-1 and edited in My HR (HR screens) |
| ACC-5.4 | Student profile screen |
| ACC-5.5 | Staff: `/settings/profile` keeps account matters and the signature and links to My HR for staff details (HR screens). No second staff form |
| ACC-5.6 | List every place rendering Firebase `displayName`; use the school record; remove free edit |
| ACC-5.7 | Parent contact details through Guardian Portal services |

Tests: protected field → 400; another person's record is unreachable (no ID in the path); unlinked account handled.

## Phase 6: correction requests
ACC-6.1 migration and service. Approved staff corrections are applied through HR's `identityService`, never by a direct write. Requests and their evidence are deleted 2 years after the decision (privacy notice). ACC-6.2 endpoints and uploads. ACC-6.3 approvals adapter. ACC-6.4 request and reviewer UI.
ACC-6.5 notifications (`enqueue`, communications) and overdue job. Tests: stale `from` → 409; self-approval refused; HR cannot review students unless granted;
evidence not readable by others; due date is 14 days.

## Phase 7: account security
ACC-7.1 maximum session age in `verifyAuth` and `serverAuth`. ACC-7.2 idle hook across tabs. ACC-7.3 change password with reauthentication,
session list, sign out everywhere (also call communications' `removeAllDevices`). ACC-7.4 two-step verification only if approved (D12).

## Phase 8: release check
End-to-end run per role (admin, high_rank, lower_rank, hr, finance, library, exam_officer, academic, student, parent) on a fresh migrated and
seeded database; accessibility pass; concurrent-edit test; review of every route for a missing permission; delete leftover code;
update `docs/security` endpoint inventory and role matrix.

**Order:** 0 → 1 → 2 → 3, then 5 → 6, then 7 → 8. Phase 4 moved. ACC-6 needs communications phase 1.
