# Assets and inventory hardening (lane AIH)

> **Read [00-PARALLEL.md](00-PARALLEL.md) first.** It overrides anything below about start order, other plans and shared files.

Baseline: `main` at `54d48b0` (25 Dec 2026). Written 26 Dec 2026; **revised 30 Dec** to stay in step with the other plans (`main` is now `8727a5d`).

**Read `docs/parallel-delivery/README.md` first:** who owns which file, migration date blocks, and what must land before what.

Goal: the school can answer, for any item, what it is, where it is, who holds it, what happened to it and who approved that, and the numbers agree with the physical count and with Finance.

## Read in this order

| File | What it holds |
|---|---|
| `01-verification-and-audit.md` | The earlier GPT audit checked claim by claim, plus defects it missed, with reproduction results |
| `02-decisions.md` | Design decisions, the alternatives rejected and why |
| `03-data-model-and-migrations.md` | Prisma models, constraints, migration files |
| `04-services-and-api.md` | Services, invariants, every route with permission and errors, jobs |
| `05-screens.md` | Every screen and state, and what happens to every existing screen |
| `06-tasks.md` | Task directions in build order, each with files and acceptance checks |
| `07-coordination.md` | Contract with Finance, Historical continuity, Student 360, Hills, Security |
| `08-testing-and-acceptance.md` | Test layers and the release gate |
| `evidence/` | The reproduction tests used in the audit |

## Rules for every task

1. One task per branch `assets-hardening/aih-<n>-<slug>`, from current `main`. Only the owner merges to `main`.
2. No existing data is kept. There are no backfills, no dual writes, no compatibility columns and no legacy fallbacks. Delete the old path in the same task that adds the new one.
3. A quantity, a location, a holder or a status changes only through the service that owns it (`04`). Routes never write these tables.
4. Every state change is one database transaction: lock, re-check, write, record the `ResourceEvent`, post the finance effect. If any step fails, nothing is saved.
5. Every P0 invariant has an integration test against real Postgres that fails before the fix and passes after. Mocked Prisma does not count.
6. UI follows `docs/hills/RULEBOOK.md`. In visible text there is no database id, no raw enum value, no em dash and none of the words the rulebook bans. Note that "hub", "module" and "workspace" are banned.
7. A screen is not done until it has loading, empty, error, permission-denied and success states, works at 360 px, and works by keyboard.
8. A button that loses stock, money or custody needs a confirm step that states the effect in numbers, and a reason.
9. No new npm dependency. QR and barcode use `@zxing/*`, PDF uses `jspdf`, spreadsheets use `exceljs`, files use `lib/storage.ts`.
10. Append to `IMPLEMENTATION-LOG.md` in this folder: task id, what changed, tests run with their real output, anything left open.
11. If the code disagrees with this plan, stop that task, write the difference in the log and ask. Do not improvise a second design.

## Order

```
AIH-0 foundation
  -> AIH-1 stock engine and catalogue
       -> AIH-2 asset register and custody   (parallel with AIH-4)
       -> AIH-4 procurement and receiving    (parallel with AIH-2)
            -> AIH-3 store requisitions and issue vouchers   (needs 1, 2)
            -> AIH-5 stocktake and verification              (needs 1, 2)
                 -> AIH-6 maintenance
                 -> AIH-7 disposal
                      -> AIH-8 reports, alerts, registers
                           -> AIH-9 HR, Student 360 and student issue
                                -> AIH-10 release gate
```

Nothing from AIH-2 onward starts until the AIH-1 integration tests pass. Screen work never ships ahead of its service rules.

## Owner decisions (26 Dec 2026)

| # | Decision |
|---|---|
| Q1 | The product serves private schools only. The PPDA Act 2025 is not a requirement: no boards of survey, statutory reports or PPDA setting |
| Q2 | The finance office keeps the store. No new role and no stores duty. Approvals sit with `high_rank`, and segregation is checked per transaction |
| Q3 | Desks, chairs, beds and utensils are counted per room as durable stock |

## Decided on 30 December 2026

| # | Question | Decision |
|---|---|---|
| Q4 | Issue items to students? Textbooks stay in Library | Yes, in AIH-9 |
| Q5 | Move procurement to `/procurement`? | Yes |
| Q6 | May this lane edit the named finance seams? | Yes, only those in `07`; finance P1 to P9-05 are merged |
| Q7 | Is one approver enough for write-offs? | Yes, one who did not count or request the item |
| Q8 | Offline counting? | No: mobile web keeps unsent counts on the device |
