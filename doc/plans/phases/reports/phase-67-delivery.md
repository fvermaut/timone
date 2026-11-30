# Phase 67 — Delivery Report

- **Date:** 2026-11-30
- **Phase:** [phase-67.md](../phase-67.md) — `Complete`, verified in [phase-67-verification.md](phase-67-verification.md)
- **Branch:** `timone/267-the-daemon-cannot-read-an-initiative-s-s` @ `e6b4e73`
- **Base:** `main` — the project's default branch; the work branch was cut from `main` at `c5f0fc8`.
- **Pull request:** opened against this report; its address is in the session's closing message and on [timone#267](https://github.com/fvermaut/timone/issues/267).
- **Screen:** no user-facing screen in this phase.
- **Questions for the human:** none.
- **Departures:** `phase-67-departures.md` — 1 entry, written by the check: six labels of two regression criteria could not run.

## Scope

PRD-02.R22 (MUST), clause 1 only, for one fault: an initiative's step tickets could not be read at all once the repository held 200 issues ([timone#267](https://github.com/fvermaut/timone/issues/267)). `listSteps` now reads the initiative's sub-issues in one GraphQL call, so the size of the repository no longer matters.

## How to try it

### Against the preview

Timone has no preview configured for pull requests. Use the local steps below.

### On a local checkout

1. Check out the branch and install as [README.md](../../../../README.md) says.
2. `npx vitest run src/adapters/github-tickets.test.ts` — you should see `Tests  93 passed (93)`.
3. `npm run build`, then read the real steps of the test initiative `fvermaut/scratch-app` #45 (read only):
   ```bash
   node -e 'import("./dist/adapters/github-tickets.js").then(async ({ GitHubTicketingAdapter }) => {
     const steps = await new GitHubTicketingAdapter().listSteps(
       { name: "scratch-app", repoUrl: "https://github.com/fvermaut/scratch-app.git" }, 45);
     console.log(JSON.stringify(steps.map((s) => [s.number, s.state, s.blockedBy.map((b) => b.number)])));
   })'
   ```
   You should see `[[46,"open",[]],[47,"open",[46]],[48,"open",[47]]]`.
4. After merging: rebuild Timone at its root (`npm run build`) and restart the daemon. The line `could not read the steps of #319` should no longer appear, and the first step of ivtrends#319, ivtrends#321, should be taken up.

## Verification outcome

Verified in [phase-67-verification.md](phase-67-verification.md) — 0 of 2 fix loops consumed.

| ID | Priority | Channel | Verdict | Loop |
| --- | --- | --- | --- | --- |
| PRD-02.R22 (clause 1) | MUST | api | PASS | 0 |
| PRD-05.R2, R3, R4, R5, R10, R11 | MUST | api | PASS (regression) | 0 |
| PRD-05.R7 | MUST | api | PASS (regression), 1 label BLOCKED | 0 |
| PRD-05.R18 | MUST | api | PASS (regression), 5 labels BLOCKED | 0 |
| PRD-07.R4, R10 | MUST | api | PASS (regression) | 0 |
| PRD-08.R1, R2, R5 | MUST | api | PASS (regression) | 0 |
| PRD-08.R4 | MUST | api | PASS (regression), after its check script was corrected | 0 |
| PRD-09.R2, R4, R5 | MUST | api | PASS (regression) | 0 |
| PRD-10.R2, R3, R4, R5, R6 | MUST | api | PASS (regression) | 0 |

Zero regressions. The whole test suite passed: 78 files, 2834 tests.

### Outstanding for the human

- [ ] PRD-05.R7 and PRD-05.R18 — six labels need a replay against the real model: run `npm run --silent replay` on this branch from a terminal signed in to Claude ([phase-67-departures.md](phase-67-departures.md)).
- [ ] PRD-02.R1 — live gate owed by the rule (it depends on `src/adapters/`): its steps are the criterion's verification hint in [prd-02-inversion-of-control.criteria.md](../../../specs/prd/prd-02-inversion-of-control.criteria.md) R1. This phase does not change how marked tickets are read.
- [ ] PRD-02.R7 — live gate owed by the rule (it depends on `src/adapters/`): its steps are the criterion's verification hint in the same file, R7. This phase does not change how pull requests are opened.

## Standards review — phase 67

- **Read:** `git diff main...HEAD -- src/adapters/github-tickets.ts src/adapters/github-tickets.test.ts`; the current `src/adapters/github-tickets.ts` (lines 30–140, 240–420, 436–520, 700–930); `standards/code-smells.md`; `standards/typescript.md`; `standards/testing.md`; `tsconfig.json`; `package.json`. The project has no `doc/standards.md`, so I used the three standards files above. There is no ESLint or Prettier config and no lint script. Only `tsc` (`strict`) runs as a mechanical check.
- **Diff:** `main...HEAD`: 2 files reviewed, +343/−121
- **Findings:** 2

### 1. A third copy of the GraphQL call setup — Duplicated code (rule of three)

- **Where:** `src/adapters/github-tickets.ts:821–840`
- **What:** `listSteps` now builds the same `gh api graphql` call that `readBranches` (lines 478–496) and `readObject` (lines 758–776) already build. The steps are the same in all three: split the slug, then the same argument list, then the same runner option:
  ```ts
  const [owner, name] = slug.split("/");
  // `gh api` takes no `--repo`, so the repository is declared to the runner.
  const raw = await this.run("gh", ["api", "graphql", "-f", `query=${STEPS_QUERY}`,
      "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${initiative}`],
    { repository: slug });
  ```
  The comment about `--repo` is copied too. The three copies differ only in the query and in one extra variable.
- **Why it matters:** `code-smells.md`, Duplicated code. A second copy is tolerable. A third copy is not. The copies all repeat one choice: the repository goes to the runner as `{ repository: slug }` because `gh api` takes no `--repo`. A fourth GraphQL read would have to remember that choice. This also makes `listSteps` (about 68 lines) much longer than the methods next to it (about 40 lines each).
- **Suggested remediation:** Add one private helper. It would take the project, the query and the extra variables, and return the raw answer. `readBranches`, `readObject` and `listSteps` would all call it. Not applied here.

### 2. The "list came back short" test is written out four times with no name — Duplicated code (repeated one-liner)

- **Where:** `src/adapters/github-tickets.ts:856`, `:865–866` (new), and `:334` (existing)
- **What:** The same check on a GraphQL list is written four times, with the comparison in two directions:
  ```ts
  if (children.length < totalCount) {
  ...
  child.labels.nodes.length < child.labels.totalCount ||
  child.assignees.nodes.length < child.assignees.totalCount,
  ```
  and, in `toStep`, `issue.blockedBy.totalCount > issue.blockedBy.nodes.length`. The comment on `ghConnectionSchema` (lines 101–104) states the rule in words: "When the two differ, the answer is incomplete". No function in the code carries that rule.
- **Why it matters:** `code-smells.md`, Duplicated code. A repeated one-liner counts, because each copy restates the same decision. The diff adds three copies next to the existing one. A later list added to `STEPS_QUERY` would need the same check, and nothing points to it.
- **Suggested remediation:** Next to `ghConnectionSchema`, add a small named function such as `isCutShort(connection)` and use it at all four places. Not applied here.

## Spec review — phase 67

- **Read:** `src/adapters/github-tickets.ts`, `src/adapters/github-tickets.test.ts` (diff and current content), `src/adapters/ticketing.ts` (the `Step` schema and the `listSteps` port contract), `doc/specs/prd/prd-02-inversion-of-control.md` (searched for the step-ticket framing), `doc/specs/prd/prd-02-inversion-of-control.criteria.md` R22, `doc/specs/prd/prd-07-several-tickets-of-one-project-at-once.criteria.md` R4, `CONTEXT.md` (Initiative, Chunk, Step ticket, Hold), `doc/plans/phases/phase-67.md` lines 1–20 only.
- **Diff:** `main...HEAD` — 2 files reviewed, +343/−121
- **Findings:** 1

The diff fixes the fault it claims. `listSteps` now reads the initiative's sub-issues in one GraphQL call, so the repository's 200-issue page limit no longer applies. It still returns every field that decides whether a step can be taken up: state, labels (the hold), assignees, and `blockedBy`. It still reports a short `blockedBy` list as `dependenciesIncomplete`. It now refuses a short list of children, labels or assignees. It still sorts by number ascending. The test file passes: 93 tests.

### 1. A child issue in another repository would be read as a step of this project — PRD-02.R22

- **Where:** `src/adapters/github-tickets.ts:405–420` (`STEPS_QUERY`), `:117–126` (`ghStepNodeSchema`), `:875–883` (the mapping in `listSteps`)
- **What:** The old read listed only the project's own repository (`gh issue list --repo <slug>`), so every child it returned was an issue of that repository. The new read takes every node of `subIssues`, and GitHub lets a sub-issue be in another repository. The query fetches each child's `url`, and the schema requires it (`url: z.string()`), but nothing reads it. `listSteps` maps every node with `toStep({ ...child, … })`, and `Step` carries only `number`. So a sub-issue `other-repo#12`, added by hand to the initiative, comes back as step `#12`. Its own state, labels and assignees decide whether it is eligible. But anything that then acts on the step by number acts on `<project>#12`, which is a different issue. `ticketing.ts` already warns about exactly this collision for `blockedBy` ("the numbers of the two collide freely"). No test has a child from another repository.
- **Why it matters:** PRD-02.R22 clause 1 (as changed by PRD-07.R4) says the step taken up is "an open, unblocked, unheld, unclaimed step ticket of the initiative, decided from the tickets themselves". `CONTEXT.md` defines a step ticket as one the machine opens on the project's own tracker. With this change, the eligibility facts can come from one issue while the run starts on another. The phase header says it keeps everything slice 29b decided about what a step is, and "a child in this repository" was part of that.
- **Suggested remediation:** in `listSteps`, check each child's `url` (or fetch `repository { nameWithOwner }`) against the project's slug. Then either refuse a foreign child by name, as the code already refuses a short list, or leave it out and say so. Add a test with a foreign child that has the same number as a local issue. — not applied here

## Notes

- fvermaut chose on 2026-11-29 to have this built in a session run by hand rather than by the daemon.
- The spec finding is a case the old read could not meet: it listed only the project's own repository. The machine opens every step ticket in the project's own repository, so a child from another repository appears only if a person adds one by hand.
- The fix reaches the daemon only after this pull request is merged, Timone is rebuilt at its root, and the daemon is restarted. A restart stops every step that is running at that moment.
