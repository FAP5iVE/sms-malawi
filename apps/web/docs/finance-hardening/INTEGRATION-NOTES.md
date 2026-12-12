# Integration notes: `finance-hardening-integration`

What this branch is: the chore enum fix, P3, P4, P5 and P6 merged one at a time with `git merge --no-ff`, in that order,
so the owner can test and reconcile them together before anything goes to main. Nothing here was pushed to main.

## Merge order and tips

| # | Branch | Original tip | Merge |
|---|---|---|---|
| 1 | `chore--enum-error-in-db-resolver` | 947c3c1 | cdc39b8 |
| 2 | `finance-hardening/p3-receivables` | 1738328, plus fixes 094db55 and b5da0bd | bd3889e, 37e812d, 7e95846 |
| 3 | `finance-hardening/p4-expenses` | 5919a98, plus fixes 55ccb26, c9e2365 and 725208d | 4a79275, d9b6fc9, 18c355c |
| 4 | `finance-hardening/p5-payroll` | ec807a9 | bef4f93 |
| 5 | `finance-hardening/p6-library-fines` | cf11de3 | 3162b10 |

Vercel (preview builds, with the generated Prisma client and the full type check): `finance-hardening/p3-receivables` at
b5da0bd READY; `finance-hardening-integration` at 18c355c READY. The first integration build (d7b3d43) failed the type check
on `budgetService.test.ts` (an untyped `category` in a test fixture; fixed in 725208d), and P4 had the same failure at
c9e2365. Vercel did not start a build for 725208d on the P4 branch itself, so redeploy it from the dashboard.

## Decisions taken while integrating

| # | Question | Decision | Basis in the plan |
|---|---|---|---|
| 1 | P6 changes who may decide fine waivers (`fineWaiver.list`, `.requestForOthers`, `.decide`). Intended? | Yes. Kept as P6 wrote it: the Library asks, High Rank alone decides, with the flag on or off. P3 to P5 never touched these rows. | D-07 (owner decision), X-06, I-429, spec Doc 4 section 9 and Doc 5 SoD-07. No live code still depends on `library.waiveFine` or `finance.waiveFine`; they remain only as unassigned permission names and in comments. |
| 2 | Two tests failed on P4 alone (`financeClaims`, `financeReconciliation`). Code or tests wrong? | The tests. The code is as specified, so no service code was changed. `financeClaims` approved 50,000 and 60,000 against the default 10,000 budget line, which P4 now refuses (INSUFFICIENT_BUDGET unless High Rank overrides with a reason). `financeReconciliation` used budget lines with no approval status, and since P4-01 only APPROVED lines count as allocated. Fixtures corrected, 59 tests pass. | P4-01 and P4-02, DECISIONS-P4 I-205 and I-206. The refusal itself is still covered by its own test. |
| 3 | `lib/invoiceStatus.ts` (P3 client-bundle fix) treats a non-numeric balance as "no balance" instead of throwing. | Kept, and now covered by `src/lib/__tests__/invoiceStatus.test.ts`. It is a display rule: a corrupt value must not crash the invoice list or mislabel an invoice overdue. For every finite amount, as string, number or Decimal, it agrees with `money.gt`. The balance column is a Decimal in the database, so a non-numeric value cannot normally occur. | X-21, P3-05. |
| 4 | Do P3 and P6 use the same HTTP status for the four shared error codes? | Yes, checked at every throw site (P3 payments, refunds, sponsors, scholarships; P6 fine payments): `ACCOUNT_INACTIVE`, `ACCOUNT_INCOMPATIBLE` and `EVIDENCE_REQUIRED` are 422; `DUPLICATE_REFERENCE` is 409. | |

## Findings that need no code change

- **Chore `20261206230955_enum`** contains no enum change. It drops defaults, recreates foreign keys and renames one FK and one
  index to fix drift. The enum errors seen at deploy are handled where enum values are added: each of the six migrations that
  add enum values (`ALTER TYPE ... ADD VALUE`) is its own file and never uses a new value in the same file. Later migrations
  that rely on those values are numbered after them. Checked across all 32 new migrations; none modified or deleted.
- **Numbering:** all counters share `sequence_counters` with unique keys: RCT, EPV, INV, LFP, LFN, PMT, PD, REM, RFD, SRF,
  SPN. PO uses its own sequence helper. No collisions.
- **Postings:** library fine v1 posts event `PAYMENT`, v2 posts `PAYMENT:<id>`, so they cannot collide. Payroll, loans,
  refunds and expense payments use their own source and event types. The five new `FinancialSourceType` values are distinct
  (CREDIT_APPLICATION, REFUND, SPONSOR_PAYMENT, ASSET_ADVANCE, STAFF_LOAN).
- **P5-08 against P6:** payroll deduction of fines is off (OQ-12); P6 only reserves `PAYROLL_DEDUCTION`. Nothing posts through
  both paths yet.

## For the owner (not changed here, on purpose)

- **Generator script.** `apps/web/scripts/generate-security-docs.mts` is excluded by `.gitignore` (`scripts/`, line 74), so
  CI and other clones cannot run `pnpm --filter web docs:security`. Suggested fix on your machine:
  `git add -f apps/web/scripts/generate-security-docs.mts` and add `!apps/web/scripts/generate-security-docs.mts` to
  `.gitignore`. I did not invent a replacement for a script I do not have. The two generated docs on this branch were
  regenerated from source with a throwaway renderer that reproduced main's files byte for byte, and
  `securityDocs.test.ts` still passes.
- **Line endings.** `core.autocrlf` is unset and there is no `.gitattributes`. 24 files from main are CRLF (23 pure, plus
  `docs/hills/RULEBOOK.md`, which is mixed). They are unchanged here (P3 had converted `finances/page.tsx` to LF; restored in
  37e812d). A `.gitattributes` with `text=auto` would renormalise files, so it belongs in its own reviewed change.
- **Tooling gap.** `prisma validate`, `generate`, `migrate status`, a full `tsc`, the DB integration tests and a real
  `next build` could not run where this branch was assembled. Run them on your machine first.

## Checklist (PowerShell, Neon branch)

1. `pnpm install`, then `pnpm --filter web exec prisma validate` and `prisma generate`.
2. `prisma migrate deploy` on a fresh Neon branch: all 32 new migrations apply in order; then `prisma migrate status`.
3. `pnpm --filter web exec tsc --noEmit`: expect only the 4 errors already on main (`inputSanitise.ts`,
   `academicAdapters.ts`, `studentService.ts`, `tools/finance-baseline/run.mts`).
4. Unit tests, then the `*.itest.ts` suite against the Neon branch.
5. `pnpm build`.
6. Reconcile with the flags off, then on: payments, credits, refunds, sponsors, expenses, payroll, loans, fine payments
   against the ledger.
