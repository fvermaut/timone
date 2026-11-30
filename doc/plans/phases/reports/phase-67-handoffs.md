# Phase 67 — Sub-agent handoffs

> One section per sub-phase, appended in execution order, each committed with its own sub-phase's commit. Format per `process.md` stage 6.

## 67a — `listSteps` reads the initiative's children from the initiative

**Built.** `listSteps` now makes one `gh api graphql` call that reads the initiative's sub-issues, with each child's state, labels, assignees and `blockedBy`, and passes `{ repository: slug }` to the runner. The repository's size no longer matters, so `pageLimit` no longer applies to it. The read is refused, with a message, when the number is not an issue, when GitHub returned fewer children than the initiative has, and when any child's labels or assignees came back short (the message names that child). Otherwise the children are mapped with `toStep` and sorted by number ascending. What `toStep` returns is unchanged.

**Files touched.**

- `src/adapters/github-tickets.ts` — added `STEPS_QUERY` after `TREE_QUERY`; replaced `ghStepSchema` with `ghConnectionSchema` (a small builder for a `{ totalCount, nodes }` connection), `ghStepNodeSchema` and `ghStepsSchema` (`issue` nullable); removed `STEP_FIELDS` and moved its "`closed` is not asked for" reason onto `STEPS_QUERY`; narrowed `toStep`'s parameter to a `StepFields` type derived from the node schema, with `labels` and `assignees` as plain arrays; rewrote `listSteps` and its doc comment, with the `✏ 2026-11-30 (timone#267)` note.
- `src/adapters/github-tickets.test.ts` — replaced `ghStep` with `ghStepNode` and added `ghSubIssues(nodes, totalCount = nodes.length)` just above `describe("listSteps")`; replaced the old "asks gh for both states" case with case 1; added cases 2, 4, 5 (labels and assignees as two tests) and 6; rewrote the nine kept 29b cases to the new shape with their assertions unchanged. Nothing outside that block and those helpers was edited.

**Decisions taken inside the slice.**

- `ghConnectionSchema` builds the four `{ totalCount, nodes }` shapes (children, labels, assignees, dependencies) instead of writing the same object four times.
- `StepFields` is derived from `ghStepNodeSchema` with `Pick` and indexed types, not written by hand, as `standards/typescript.md` asks.
- The order case dropped the old `#60, parent: null` child: the new answer has no `parent` field, and every node of `subIssues` is a child. Its comment now says the tracker's order can be changed by hand, instead of "gh answers newest first".
- Case 1 uses the existing `fakeRunnerWithOptions` helper, not `fakeRunner`, because it must see the third argument of the call.
- In the first port I kept the old page-limit check, applied to the number of children, so that case 2 could drive its removal (see the evidence). It is gone in the final code.

**Validation evidence.**

Red-green, one case at a time, `npx vitest run src/adapters/github-tickets.test.ts -t listSteps`:

- Case 1 (one call, to the initiative), written first against the old code: `× reads the children from the initiative in one GraphQL call → listing the steps of fvermaut/scratch-app#50: gh returned an unexpected shape (<root>: Invalid input: expected array, received object)`. The old code called `gh issue list` and expected an array.
- Kept 29b cases rewritten to the new shape, against the old code: all nine `×` with the same "expected array, received object" message (10 failed, 78 skipped).
- Port to GraphQL (with the old page-limit check carried over): all 88 tests of the file green, `tsc` exit 0.
- Case 2 (`pageLimit: 2`, three children): `× returns every child even when there are more than the page limit → fvermaut/scratch-app: 3 issues hit the page limit of 2 — refusing to choose a step from a truncated list`. Removed the check: green.
- Case 3 (order #53, #51, #52 → #51, #52, #53): the rewritten kept case, green after the port. Proved not vacuous by a temporary mutation that removed the `.sort(...)`: `AssertionError: expected [ 53, 51, 52 ] to deeply equal [ 51, 52, 53 ]`. Reverted, file compared equal to the backup.
- Case 4 (two nodes, `totalCount: 3`): `× refuses an answer that holds fewer children than the initiative has → promise resolved "[ { number: 51, …(6) }, …(1) ]" instead of rejecting`. Then green.
- Case 5, labels (child #52, `totalCount: 2`, one node): `× … promise resolved … instead of rejecting`. Then green with a labels-only check.
- Case 5, assignees (child #53): `× … promise resolved … instead of rejecting` against the labels-only check. Then green.
- Case 6 (`issue: null`): `× expected [Function] to throw error including '#50 is not an issue' but got 'listing the steps of fvermaut/scratch…'` (the schema did not yet allow `null`). Then green.
- Extra check: the final test file run against the adapter of `c5f0fc8` (copied in, then restored): all 15 `listSteps` cases `×` (15 failed, 78 skipped).

Validation commands, run from `projects/timone`:

- `npx vitest run src/adapters/github-tickets.test.ts` → `Test Files 1 passed (1)`, `Tests 93 passed (93)`.
- `npx tsc --noEmit; echo "exit: $?"` → `exit: 0`.
- `npm test 2>&1 | tail -5` → `Test Files 78 passed (78)`, `Tests 2834 passed (2834)`, `Duration 20.20s`. 2834 = 2829 before − 1 replaced case + 6 new cases.
- awk probe → `0`, then `exit: 1`. The same awk range reads 67 code lines; on `c5f0fc8` it counts `1`.
- Hard gate (`npm run build`, then the `node -e` read of `fvermaut/scratch-app` #45) → `[[46,"open",[]],[47,"open",[46]],[48,"open",[47]]]`, exactly the expected line.

Checkboxes:

- [x] Cases 1, 2, 4, 5 and 6 were seen red before the change — shown above.
- [x] Every case in `describe("listSteps")` passes (15 cases); no test outside that block was edited (the diff's hunks sit between the end of `describe("applyLabel")` and the end of `describe("listSteps")`).
- [x] `tsc --noEmit` exits 0, and the whole suite passes (2834 of 2834).
- [x] Hard gate: the line printed matches the expected line exactly. The state of #46–#48 had not changed.
- [x] `STEP_FIELDS` and `ghStepSchema` are gone (`grep` finds nothing); `this.pageLimit` is still read by `listIssues`, `findPullRequest` and `findOpenPullRequestOfTicket`.

**What delivery must know.**

- On the real `gh`, a number that is not an issue makes `gh api graphql` exit 1 with `Could not resolve to an Issue with the number of …` (checked by hand on scratch-app #99999). The runner throws on that exit, so the "is not an issue" message is reached only when GitHub answers `issue: null` with a success exit. The read still fails loudly in both cases.
- An initiative with more than 100 children is refused, not paged. The query asks for `first: 100`; the count check turns a longer list into the "truncated" error.
- Refactoring note, not done: the GraphQL call pattern (`slug.split("/")`, `api graphql -f query -F owner -F name`, `{ repository: slug }`) now appears in `readBranches`, `readObject` and `listSteps`. A shared private helper could hold it.
