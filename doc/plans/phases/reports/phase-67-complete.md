# Phase 67 — Completion Report

- **Date:** 2026-11-30
- **Plan:** [phase-67.md](../phase-67.md) — a bug fix on one ticket, [timone#267](https://github.com/fvermaut/timone/issues/267); there is no list of pieces to approve. fvermaut chose on 2026-11-29 to have it built in a session run by hand.
- **Requirements:** PRD-02.R22 (MUST), clause 1 — `draft` in the register, untouched by this build.
- **Branch:** `timone/267-the-daemon-cannot-read-an-initiative-s-s`
- **Departures:** none — the phase executed as planned.

## Summary

`GitHubTicketingAdapter.listSteps` no longer lists every issue in the repository. It makes one `gh api graphql` call for the initiative's sub-issues, with each child's state, labels, assignees and `blocked by` list. So the size of the repository no longer matters, and ivtrends (201 issues) can be read again. The `TicketingAdapter` port did not change, so no caller changed.

A short answer is still refused, as phase 20 decided: fewer children than the initiative has, or a child whose labels or assignees came back short. A lost `timone:held` label would read a held step as free, which is why the labels are checked too. A number that is not an issue fails with its own message. Order (number ascending), the `Blocked by:` body line, cross-repository dependency state and `dependenciesIncomplete` behave as before.

## Sub-phase outcomes

| Sub-phase | Outcome | Commit |
| --- | --- | --- |
| 67a — `listSteps` reads the initiative's children from the initiative | Built in one attempt; 15 `listSteps` cases, 6 new; live read of `scratch-app` #45 matched | `74c85c9` |

## Tests run

No suite was timed before the slice: phase 64's close timed the whole suite at 13 s, so it takes under a minute and runs whole. Before the slice, on `c5f0fc8` after `npm run build`: 78 files, 2829 tests, all passed, 20.5 s.

- **67a:** `src/adapters/github-tickets.test.ts` 93 of 93; `tsc --noEmit` exit 0; the whole suite once, 78 files, 2834 of 2834 (2829, minus 1 replaced case, plus 6 new), 20.2 s.
- **Close:** the whole suite once, after commit `74c85c9`: 78 files, 2834 of 2834, 20.5 s. Then 67a's validation steps once (none changes anything outside the repository): the test file 93 of 93; `tsc` exit 0; the awk probe `0`, then `exit: 1`; `npm run build`, then the read of `fvermaut/scratch-app` #45 through the built adapter printed `[[46,"open",[]],[47,"open",[46]],[48,"open",[47]]]`, the expected line.

## Screen comparison

None — the phase changes no screen.

## Deviations from the plan

None — the phase executed as planned. Three small choices inside the slice are in its handoff section: case 1 uses the existing `fakeRunnerWithOptions` helper to see the call's third argument; the old order case's `parent: null` child was dropped because the new answer has no `parent` field; a small `ghConnectionSchema` builder holds the `{ totalCount, nodes }` shape.

## Context for the next agent

- Run from `projects/timone`: `npx vitest run src/adapters/github-tickets.test.ts`, `npx tsc --noEmit`, `npm test`.
- Every unit test runs on a fake runner. The only check that talks to GitHub is the read of `scratch-app` #45 through the built adapter (`npm run build` first). It is read only.
- On the real `gh`, a number that is not an issue makes `gh api graphql` exit 1, so the runner throws before the adapter's own "is not an issue" message. Both fail loudly.
- An initiative with more than 100 children is refused as truncated, not read in pages. GitHub allows at most 100 sub-issues under one issue.
- The fix reaches the daemon only after the pull request is merged, the daemon is rebuilt, and it is restarted.
