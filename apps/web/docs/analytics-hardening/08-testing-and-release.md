# Testing and release

The repository uses Vitest (`pnpm test`, projects `unit` and `integration`) from `apps/web`. The planning environment had no dependencies installed, so nothing here has been run.

## Fixture every phase builds on

One school, two years, built by the integration helpers:

- Form 1A and 1B in year one; promotion to Form 2 in year two.
- One student who changes class mid-term, one who leaves and returns, one who joins late.
- A class teacher who teaches no subject in the class; a subject teacher who teaches in another class.
- One voided invoice, one reversed payment, one part-paid library fine from year one.
- A term with half the registers missing and one public holiday.
- A student whose only problem is fee debt.

## Required tests

| Area | Proves |
|---|---|
| Term calendar | entered 2026/27 dates; a year with no entry falls back and is labelled; finance recognition unchanged for the same dates |
| History | After promotion, every year-one figure is byte-for-byte what it was before |
| Money | Reporting totals equal the finance services for the same period, flag off and on |
| Scope | For every `/reporting` route and every role: allowed rows only (table-driven, negative cases included) |
| Contract | Every KPI has a registry key, basis, quality; unknown is null |
| Partial failure | Each source throwing appears in `unavailable` |
| Parity | Dashboard figure equals report figure equals export figure |
| Registry | Every report entry's permission equals its route gate |
| Release | Nothing unreleased or fee-held reaches a student or parent through any route |
| Small groups | Suppression on public routes, including by subtraction from totals |
| Screens | Loading, value, no records, incomplete, could not load, not permitted |

## Release gate

1. `typecheck`, `lint`, `test`, `docs:security`, the `hills:*` checks all pass.
2. `seed:demo:reset`, `seed:demo`, `seed:demo:validate` pass.
3. Migrations deploy on an empty database.
4. One person per role walks their Reports sections and dashboard on a phone and a desktop.
5. Accountant checks collection rate, outstanding and ageing for one term against the ledger.
6. Timing table from AH-6.3 is recorded.
7. **Owner action:** legal advice on the Data Protection Act impact assessment for the risk score (and submission to the authority if required), and on registration with the regulator. Recommended: keep the weekly risk job off in production until this is answered (owner decides).
8. Owner merges and deploys.
