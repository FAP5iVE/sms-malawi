# Reproduction tests

`repro.spec.ts` calls the real services and prints what happened. `results.txt` is the output of the run on 26 Dec 2026 at `54d48b0`, on an empty Postgres 16 with all 90 migrations applied.

These are evidence, not the test suite. AIH-0.1 rewrites them as asserting integration tests on the repo harness.

To re-run them as they are, from `apps/web`, on a throwaway database only (they write rows and do not clean up):

1. Copy both files to `apps/web/audit/`.
2. Apply the migrations to the database.
3. The connection string in `repro.spec.ts` points at `127.0.0.1:5433/audit`; change it to yours.
4. Native Prisma engines were unavailable where this ran, so the client was generated with `engineType = "client"`, `previewFeatures = ["driverAdapters"]` and `@prisma/adapter-pg`, in a scratch copy only. Do not commit that change.
5. `npx vitest run -c audit/vitest.audit.config.ts`

The repo's finance suite `fixedAssetsAndStock.itest.ts` was also run with the harness patched to use the same adapter. It failed, partly on assertions for error codes the code does not throw. Confirm on a Neon branch.
