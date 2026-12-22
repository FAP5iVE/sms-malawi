# Historical Continuity: implementation log

[CHANGE TYPE]: NEW (HC-0.3). Newest entries go at the bottom. Record every HV check run, question answered and ruling made (see `DECISIONS.md`).

---

## 2026-12-22: HV checks before HC-0

| Check | Result |
|---|---|
| HV-01 | `main` at `9e9bc56`. No Student 360 implementation branch, no SIS or HC code on `main`, no `HC-SEAM` marker yet. HC-0 changes no function named in Part 7 §5.2. |
| HV-15 | HC-0 has no migration. Latest on `main`: `20270111000000_period_close_guards`. The unmerged `finance-hardening/p9-historical-repair` (`59e5abc`) adds `20270112000000_repair_scan_reports`, so **every `*_hc_*` (and `*_sis_*`) migration must be dated after `20270112000000`**. |
| HV-17 | `typecheck`, `lint`, `test:unit`, `test:integration`, `hills:test` and `hills:contrast` exist in `apps/web/package.json`. Part 5 §6 matches. |

Not run yet (each is due before its own task): HV-02 to HV-14, HV-16, HV-18 to HV-20.

## 2026-12-22: HC-0 scaffolding

**Added:** `server/services/history/` (`contracts.ts`, `ports.ts`, and the empty `timelineSources.ts`, `integrityChecks.ts`, `retention.ts`); `server/__tests__/history/` (four test files and `laneRules.ts`); the HC block marker at the end of `schema.prisma`. No route, screen, permission or migration, so behaviour does not change (the plan's declared exception to the parity rule).

**Using the guard tests**

- A new `// HC-SEAM:<id>` line needs an entry in `PLACED_SEAMS` in the same change.
- HC-1.5 filters the five existing support-need reads in `studentService.ts` and empties `PENDING_READERS`.

**Rulings**

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | The support-need reader test keeps a baseline of the 5 reads that exist today | Part 5 wants it green now, but those reads exist and `endedAt` does not until HC-1.5 | A sixth unfiltered read in the same file still fails; removing one and adding one would pass |
| R2 | The detector also catches reads through the student (`supportNeeds: true`, `some: {}`) | C5 names only `studentSupportNeed.*`, which misses the welfare include and the summary count | An `Application` select of its `supportNeeds` JSON field would be a false alarm |
| R3 | As C5 says, a query that mentions `endedAt` passes | Matches the spec | A query that only selects `endedAt` without filtering on it passes |
| R4 | "Student 360 files" for the import rule are its service names, its student page and the shared files of Part 7 §5.2 | Student 360 has no files yet to list | A new SIS file with another name is not guarded until it is added to `laneRules.ts` |
| R5 | The timeline viewer is `{ uid, role }` | Student 360 has not shipped its type | INT-1 adapts it (HV-19) |
| R6 | A recorded class whose row no longer exists gives `null`, not the current class | Today's class on an old document would be wrong | A caller shows no class where it could show a guess |

**For HC-2.4:** the contract's last fallback (current class when the year is the current one) can return last year's class between the year changing and promotion running.

**Verification**

- The four history test files pass (45 tests). Each of the three guard tests failed when a real violation was planted in the source tree, and passed after it was removed.
- `typecheck`, ESLint on the new folders and `prisma validate`: clean.
- `hills:test` and `hills:contrast` pass. `hills:inventory:check` and `hills:ratchets` exit 1 both before and after, with the same output.
- The port was tested against the in-memory Prisma fake, **not against a database**. The integration suite was not run.
- Review: self-review by the author; no second reviewer.

## 2026-12-22: unit test setup dependency (owner request, not an HC task)

`test/setup.ts` imports `@testing-library/jest-dom`, which `apps/web/package.json` did not declare, so every unit test file failed to load on a fresh install. Declared it at `^6.9.1` (the version already in `pnpm-lock.yaml`) and added the three matching importer lines to the lockfile. No other package changed; `pnpm install --frozen-lockfile` accepts it.

With the suite running again: 3,816 tests pass and **23 fail in 10 files**. The same 23 fail with HC's schema change removed. They are not fixed here:

`settings.actions` 7, `guardianSchemaMigration` 4, `FlatSurface` 3, `AdmitStudentDialog` 2, `routeContract` 2, `dashboardStructure` 1, `financeClaimRoutes` 1, `assignmentService` 1, `passwordResetService` 1, `riskService` 1.

`financeClaimRoutes` ("a replayed request answers 200 and says it is a replay") fails under the project's `vitest.config` and passes under a minimal config; the cause was not investigated.
