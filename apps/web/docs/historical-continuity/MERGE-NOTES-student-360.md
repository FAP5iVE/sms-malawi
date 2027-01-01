# Merging Historical Continuity phase 2 and later into `feat/student-360`

Both branches are built on `feat/student-360` at `29d3b3e`.

| Branch | Holds |
|---|---|
| `hc/2.1-sealed-results` | HC-2.1 |
| `hc/2.4-documents-from-revisions` | HC-2.1 and HC-2.4 |
| `hc/2.3-document-registry` | HC-2.1, HC-2.4 and HC-2.3 |
| `hc/2.2-version-history` | All of phase 2. Merge this one. |

## Merge (PowerShell, from the repository root)

```powershell
git fetch origin
git switch feat/student-360
git pull --ff-only
git merge --no-ff origin/hc/2.2-version-history
pnpm install --frozen-lockfile
pnpm --filter web exec prisma generate
pnpm --filter web typecheck
pnpm --filter web exec vitest run --project unit
```

If `feat/student-360` has not moved past `29d3b3e`, the merge has no conflicts.

## Before this reaches production

1. **Migration `20270120000000_hc_result_revisions`.** It only adds a table and a column. Merging to `main` applies it to the production database. A Vercel preview does not migrate, so results pages on a preview fail unless its database already has it.
2. **Migration `20270121000000_hc_student_documents`.** It only adds the `student_documents` table and two types. Same conditions as above.
3. **Press Release End-of-Term once for every class and term already released.** Until then, their report cards and transcripts answer "Results are being finalised".

## Where the two lanes touch

- `isTermPublished` (SIS) now also decides when results are sealed. A change to it changes sealing.
- `server/__integration__/studentPublication.itest.ts` (SIS test) now seals the terms it releases.
- Seams added: `comment-seal`, `reportcard`, `transcript`, `doc-serve`, `ui-versions`. Keep those marked lines; `history/seams.test.ts` checks them.
- `examService.ts` has LF line endings on `feat/student-360` and CRLF on `main`. Expect that file to look fully changed when the two are compared.

## Against `main` and finance

`main` at `8727a5d` and `finance-hardening/p9-repair-apply` at `c213858` conflict with this branch only in the generated `docs/security/endpoint-inventory.md`. `feat/student-360` has the same conflict without HC. Do not hand-merge it: take either side, then regenerate it. `pnpm --filter web docs:security` needs `apps/web/scripts/generate-security-docs.mts`, which git ignores (`scripts/`). Without that file, use:

```powershell
pnpm --filter web exec tsx -e "import { writeFileSync } from 'node:fs'; import { renderEndpointInventory } from './test/security/docGen'; writeFileSync('docs/security/endpoint-inventory.md', renderEndpointInventory(process.cwd()))"
```

A trial merge of this branch with `main` `8727a5d` (inventory regenerated) typechecks. One unit test fails there that passes on this branch: `riskService.test.ts`, "getHighRiskStudents withholds the factor text", a Student 360 test. It expects "MK"; `main` now writes "MWK". Change its `toContain('MK')` to `toContain('MWK')` when `main` and Student 360 are merged. HC does not touch it.

## HC-3 (31 December 2026)

`hc/3-change-history` is already merged into `feat/student-360`. There is nothing to merge by hand for it, and it has no migration.

Merging `feat/student-360` into `main` `f508f01` now conflicts in two files. Both conflicts are there without HC-3.

1. `apps/web/prisma/schema.prisma`: each side added a block at the end of the file. Keep both. After `SUPERSEDED` add a closing `}` for `enum DocumentStatus`, then keep `model GoLiveSignoff` from `main`.
2. `apps/web/docs/security/endpoint-inventory.md`: take either side, then regenerate it with the command above.

A trial merge done this way passes `prisma validate` and `typecheck`, and fails only the 21 unit tests that already fail on `feat/student-360`.

## HC-4 (1 January 2027)

`hc/4-as-at-statement` is already merged into `feat/student-360`. It has no migration.

It edits two finance files that `main` also owns: `server/routes/finances.ts` (the statement route reads `?asAt=`) and `server/services/studentStatementService.ts` (two optional fields and the as-at wording). A trial merge with `main` `5e4cc22` merged both without conflict. The two conflicts listed above for HC-3 remain.
