# Part 5: Task directions

For whoever does the work, person or coding assistant. One task at a time, in the order of the Part 3 tree.

## Standing rules

1. **No sub-agents.** Read, edit and verify yourself.
2. Read Part 2, the task in Part 3, and every file you will change, in full.
3. Trust the code over documents, skills and this plan. If they disagree, say so and follow the code.
4. Line numbers are from `main` @ `54d48b0`. Find the text, not the number.
5. No new paid service. The only new package planned is `axe-core` (V-1).
6. Never change grading, money posting, approval or permission logic as part of a wording change. If a fix needs it, stop and report.
7. Never update the findings ledger, a baseline or a test just to get a pass.
8. Only the owner merges. Start after step zero. Before touching a file, check Part 7 and `docs/parallel-delivery/README.md` for its owning lane.
9. Deliver changed files as they are in the repo, with a short note of what was and was not verified.

## The loop for every task

```bash
git switch main && git pull
git switch -c ph/<task-id>-<short-name>
pnpm install --frozen-lockfile
cd apps/web
pnpm hills:ratchets --print > /tmp/before.txt
pnpm test > /tmp/test-before.txt     # record what already fails
# ... work ...
pnpm exec prisma generate && pnpm exec tsc --noEmit
pnpm lint && pnpm test
pnpm hills:test && pnpm hills:contrast && pnpm hills:ratchets
pnpm hills:copy check                # after F-1
```

`prisma generate` needs to download its engine. It could not be checked where this plan was written.

**Done means:** acceptance points met; new tests fail without the change and pass with it; no new detector fingerprint; states and labels handled on every screen touched; endpoint inventory updated if a route changed; the note lists anything unverified.

## Task cards

### G-1 Gate green
1. Print the ratchet hits. 2. Fix the pill, all 9 abbreviations and all 11 em dashes by rewriting the sentence, not by swapping in a hyphen. 3. Keep the screen-reader meaning in the `PageHeader` labels. 4. `pnpm hills:ratchets --write`.
**Done:** clean result.

5. Bring `fdde10a` to `main` so unit tests run, then clear the remaining failures.

### G-2 CI
1. Run each command on `main` and record failures. 2. Fix them. 3. Edit `.gitignore`, add the workflow. 4. Open a throwaway PR that adds an em dash and confirm it fails.

### P0-1 School facts
1. Search for every literal: `P.O. Box`, `+265`, `school.mw`, `school.edu.mw`, `1979`, `1990`, `Where Minds`, `Excellence in`. 2. Change types and schemas first and let `tsc` list the consumers. 3. Fix public route and contact form. 4. Fix each public block, then each document and email. 5. Render every document with empty identity.
**Stop and ask** if any document legally needs an address to be issued.

### P0-2 Public claims
Follow Part 8 top to bottom: keys and schemas, editor, public route, pages, tests, school worksheet.

### P0-3 Failed screens
Not the reports page or dashboards (analytics AH-1.7). 1. List the hooks on the screens left to this task. 2. For each, note which components read its data. 3. Wrap in `QueryState`, pass `onRetry`. 4. Remove zero coercion and follow the type errors. 5. One failing-request test per screen.

### F-1 Detector
1. Write tests from real strings in Part 1, including the lone word "Click". 2. AST extraction, not regex over lines. 3. Run, then read a sample of 50 hits and tune false positives. 4. Seed the ledger once. 5. Add to CI.

### F-2 to F-6
Build the shared piece with tests, move **one** real caller, check it, then leave the other callers to the module tasks. F-3 and F-4 get a story in `src/stories/`. F-5: throw on purpose in one screen of each route group to see the boundary.

### M0 to M6
1. List the files: every Part 4 row with the task code, plus its "no scanner signal" list.
2. Read each file. The scan finds candidates only; also look for repeated headings, unclear labels, claims the data cannot support and dead controls.
3. For each screen, fill this in the PR note:

| Screen | Loading | Empty | Filtered | Error | Forbidden | Labels | Formats | Phone width |
|---|---|---|---|---|---|---|---|---|

4. Clear the module's detector findings; add an exception only with a reason and approver.
5. Run that module's integration tests if you have the isolated database.

**M3:** report panels are no longer this task's.

### V-1 Rendered audit
1. Rebuild the mock harness and commit it. 2. One fixture set per role: empty, filled, failing. 3. Screens × roles × states × two widths × light and dark. 4. File results as findings against the module task, fix, rerun.

### C-1 Headers
1. Confirm no other branch is open. 2. One folder per commit, comments only. 3. `pnpm hills:logic-diff` shows clean. 4. Tests pass.

## Ready-made instruction for a coding assistant

> Do task `<ID>` from `apps/web/docs/production-hardening/`. Read 02-standards.md and the task in 03 and 05 first, then every file you will change. Do the work yourself; do not start other agents. Stay inside the task. Verify with the commands in 05 and report what passed, what failed and what you could not run. Stop and ask at any "Stop and ask" point. If a skill or template suggests a different stack or visual style from the repo, follow the repo.
