# Testing and acceptance

## Layers

| Layer | Where | Covers |
|---|---|---|
| Pure unit | `src/**/*.test.ts` | transition table, scope resolver, reorder maths, labels |
| Integration, real Postgres | `server/__integration__/resources*.itest.ts` | I-01 to I-12, concurrency, constraints, triggers |
| Route contract | `routeContract.test.ts`, `accessPolicy.ts` | every route, every role |
| Component | beside components | line editor, count screen retry, confirm dialogs |
| Browser | manual script with screenshots in the log | each role's daily tasks at 360 px and desktop |

Concurrency tests start both operations with `Promise.allSettled` and assert the database, not only the responses. Run each 20 times.

Every test asserts a value that would differ if the rule were broken. A test that only checks "resolves" or "was called" does not count.

## Release scenarios

1. Two storekeepers issue the last stock at once: one succeeds, the other is told what is left.
2. Double-tap on every save button and a replayed request: one effect.
3. A receipt with repeated lines, and two receipts at once, cannot exceed the order.
4. 40 chairs across three rooms: transfer, count, lose 6, approve; rooms, total, ledger and value agree.
5. A department count shows only that department's places.
6. An uncounted line is never a shortage.
7. A surplus and an unlisted item end as recorded stock or assets.
8. A laptop: received, tagged, labelled, assigned, acknowledged, damaged, repaired, returned, put on a disposal case, disposed; its record shows each step with names and dates, and Finance agrees.
9. A leaver with items held cannot be silently closed.
10. No person can complete both ends of a controlled transaction.
11. A delivery received by the person who ordered it stays unconfirmed until someone else confirms it.
12. Termly and annual stock-taking reports export and match the screen.
13. No database id or raw enum appears on any screen or printout.
14. A forced failure after the ledger insert leaves no movement, event or journal.

## Gate

Release only when: all integration suites pass on a Neon branch; typecheck and lint clean; no P0 or P1 item open in the log; the storekeeper, head and bursar walkthrough is signed off; the accountant has confirmed the policy questions in `07`.
