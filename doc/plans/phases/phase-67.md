# Phase 67: An initiative's steps are read from the initiative — the daemon asks GitHub for the one issue's children, not for every issue in the repository

> **Status:** Complete — see [reports/phase-67-complete.md](reports/phase-67-complete.md).

> **Companion phases:** [phase 29](phase-29.md) built `listSteps` (slice 29b) as one `gh issue list --state all` call filtered by `parent`, and predicted "no GraphQL"; this phase replaces that call and keeps everything 29b decided about what a step is. [Phase 20](phase-20.md) made a page-limited listing an error rather than a truncation; that rule stays, and now applies to the children of one issue instead of to the whole repository. Governing decisions: [ADR-0040](../../adr/0040-one-step-is-one-ticket-and-doneness-is-a-fact-about-a-ticket.md), because a step's state is read from its ticket and nothing else, so a step list the daemon cannot read stops the initiative; [ADR-0044](../../adr/0044-a-run-belongs-to-a-step-ticket-and-the-assignee-is-what-holds-it.md) D3 and D6, because the hold label, a person's assignment and GitHub's native `blocked by` are the fields that decide eligibility, so the new read must return each of them complete.

> **Screens changed:** none — the change is in how the daemon reads GitHub; no slice changes anything a person sees on a screen Timone draws.

## Requirements

> **PRD:** [prd-02-inversion-of-control.md](../../specs/prd/prd-02-inversion-of-control.md) — criteria in [prd-02-inversion-of-control.criteria.md](../../specs/prd/prd-02-inversion-of-control.criteria.md)

| ID | Priority | Requirement (one line) |
| -- | -------- | ---------------------- |
| PRD-02.R22 | MUST | Clause 1: when the daemon polls, the step it takes up is an open, unblocked, unheld, unclaimed step ticket of the initiative, decided from the tickets themselves (as changed by PRD-07.R4). |

This phase claims clause 1 for one fault only: the step tickets could not be read at all once the repository held 200 issues. R22 stays `draft`; this phase does not supply the evidence its notes ask for.

## Goal Description

**What is wrong.** [timone#267](https://github.com/fvermaut/timone/issues/267): on 2026-11-29 the daemon printed `error  ivtrends: could not read the steps of #319 — fvermaut/ivtrends: 200 issues hit the page limit of 200 — refusing to choose a step from a truncated list`. `GitHubTicketingAdapter.listSteps` in `src/adapters/github-tickets.ts` runs `gh issue list --state all --limit 200` and keeps the issues whose `parent` is the initiative. `fvermaut/ivtrends` now has 201 issues in all, open and closed, so the list is cut, the adapter refuses it (as phase 20 decided it must), and no step of ivtrends#319 starts. Every initiative and every map on ivtrends is stopped the same way; `poll.ts` (map children) and `chunk-zero.ts` (existing steps before opening new ones) call the same method. `fvermaut/timone` has 187 issues and will reach the limit soon.

**What this phase builds.** `listSteps` asks GitHub for the children of the one initiative: one `gh api graphql` call on `repository.issue(number).subIssues`, with every field a step needs. The size of the repository no longer matters. GitHub allows at most 100 sub-issues under one issue, so one page of 100 holds them all; the adapter still compares `totalCount` with what it received and refuses a short list, as phase 20 requires. The same check covers the labels and the assignees of each child: a hold label lost to a short page would read a held step as free. Ordering (number ascending), the `Blocked by:` body line, the cross-repository dependency state and `dependenciesIncomplete` are kept exactly as 29b built them. The `TicketingAdapter` port does not change, so no caller changes.

**Checked at planning time, 2026-11-30.** The query below, run against `fvermaut/ivtrends` #319, returned `totalCount: 4` and the children #321–#324 with their labels, assignees, `blockedBy` lists (#322 blocked by #321; #323 by #322 and #321; #324 by #323 and #322) and `parent.number: 319`. Against `fvermaut/scratch-app` #45 it returned #46, #47, #48, each blocked by the one before. A missing issue answers `"issue": null` with a `NOT_FOUND` error and a non-zero exit from `gh`. `gh issue view --json subIssues` was also tried; it returns only `number`, `state`, `title` and `url` for each child, so it would need one more call per child, every poll.

**Decisions taken here that did not reach an ADR.** (1) **GraphQL rather than `gh issue view --json subIssues` plus one call per child.** One call per poll per initiative instead of N+1, and the adapter already reads branches and files through `gh api graphql` for the same reason given in `readBranches` (fewer calls, fewer chances to hit [timone#49](https://github.com/fvermaut/timone/issues/49)). (2) **No parent filter after the query.** `subIssues` returns only the initiative's children, so `parent` is not asked for. (3) **Keep the refusal on a short page** rather than paging: at GitHub's limit of 100 children it cannot fire on a real initiative, and if it ever does, failing loudly is phase 20's rule. Each is one method, undone by an edit; none passes the "hard to reverse" part of the test.

**Regression set and what no criterion watches.** The diff touches `src/adapters/github-tickets.ts` and `src/adapters/github-tickets.test.ts`. Derived from the registers at planning time (MUST, `api`, `verified`, narrowed by `Depends-on`; a criterion with no `Depends-on` is always in): PRD-05.R2, R3, R4, R5, R7, R10, R11, R18; PRD-07.R4, R10; PRD-08.R1, R2, R4, R5; PRD-09.R2, R4, R5; PRD-10.R2, R3, R4, R5, R6. Verification derives it again from the registers as they stand then. The one `live`, `verified` criterion whose `Depends-on` names `src/adapters/` is PRD-02.R1 (ticket pickup). It reads marked tickets through `listMarkedTickets`, which this phase does not change, so no live gate is owed. **What no criterion watches:** that the GraphQL query is one GitHub accepts and that its answer has the shape the adapter parses. Every test here runs on a fake runner. So the read of `fvermaut/scratch-app` #45 through the built adapter, in 67a's validation steps, is a hard gate: it is the only check that talks to GitHub. It is read only, and it reads the test repository, not ivtrends.

**No triage record file.** The ticket was classified as a bug on the ticket itself (comment of 2026-11-29); no file under `doc/triage/` was committed for it. fvermaut chose on 2026-11-29 to have it built in this session rather than by the daemon.

## Context & Prerequisites

- **`src/adapters/github-tickets.ts`** — `ghStepSchema` (line ~106) and `STEP_FIELDS` (line ~127), used only by `listSteps`; `toStep` (line ~287), which reads `number`, `title`, `body`, `state`, `labels[].name`, `assignees[].login` and `blockedBy.{nodes,totalCount}`, and runs `BODY_DEPENDENCY_LINE` over the body; `readBranches` (line ~416) and `readObject` (line ~696), the pattern for a GraphQL call: `run("gh", ["api", "graphql", "-f", "query=…", "-F", "owner=…", "-F", "name=…", …], { repository: slug })`, then `parseGhJson(schema, raw, "<what was being read>")`; `listSteps` (line ~746), the method this phase rewrites. `pageLimit` stays for `listIssues` and the pull request listings.
- **`src/adapters/github-tickets.test.ts`** — `fakeRunner`, `alpha` (`fvermaut/scratch-app`), `MARK_LABEL`; the helpers `ghStep` and `ghDependency` (line ~518) and `INITIATIVE = 50`; `describe("listSteps")` (line ~556) with eleven cases in `gh issue list` shape. They are rewritten to the GraphQL shape; what each case asserts about a `Step` does not change.
- **`src/adapters/ticketing.ts`** — the port's `listSteps(project, initiative): Promise<Step[]>` and the `Step` type. Read only.
- **Known state** — `main` at `c5f0fc8`. `fvermaut/ivtrends` has 201 issues; `fvermaut/scratch-app` #45 has three children, #46–#48.

## Sub-phases

### Sub-phase 67a: `listSteps` reads the initiative's children from the initiative

**[MODIFY]** `src/adapters/github-tickets.ts`:
- Add `STEPS_QUERY`, next to the other queries, with this content:
  ```graphql
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        subIssues(first: 100) {
          totalCount
          nodes {
            number title body url state
            labels(first: 100) { totalCount nodes { name } }
            assignees(first: 100) { totalCount nodes { login } }
            blockedBy(first: 100) { totalCount nodes { number state url } }
          }
        }
      }
    }
  }
  ```
- Replace `ghStepSchema` with a schema for this answer (loose objects, as the others): `data.repository.issue` is an object or `null`; each node carries the fields above, `state` as `OPEN | CLOSED`, `blockedBy.nodes` with `ghDependencySchema`. Remove `STEP_FIELDS`.
- Narrow `toStep`'s parameter to the fields it reads, with `labels` and `assignees` as plain arrays, and map each GraphQL node into that shape (`labels.nodes`, `assignees.nodes`) before calling it. What `toStep` returns does not change.
- Rewrite `listSteps`: one `run("gh", ["api", "graphql", "-f", `query=${STEPS_QUERY}`, "-F", `owner=…`, "-F", `name=…`, "-F", `number=${initiative}`], { repository: slug })`; parse with the new schema, context `listing the steps of ${slug}#${initiative}`. Then:
  - `issue` is `null` → throw ``${slug}: #${initiative} is not an issue — no steps to read``.
  - `subIssues.nodes.length < subIssues.totalCount` → throw ``${slug}#${initiative}: GitHub returned ${n} of its ${total} steps — refusing to choose a step from a truncated list``.
  - any child whose `labels` or `assignees` returned fewer nodes than its `totalCount` → throw, naming the child: ``${slug}#${child}: its labels or assignees were cut short — refusing to read it as free``.
  - otherwise map with `toStep` and sort by number ascending.
- Rewrite the doc comment of `listSteps`: the children are read from the initiative itself (sub-issues), so the repository's size does not matter; ascending number is still the breakdown's order (keep that reasoning); add `✏ 2026-11-30 (timone#267)` saying the old read listed every issue in the repository and stopped at 200, which stopped ivtrends#319.

**[MODIFY]** `src/adapters/github-tickets.test.ts` — inside `describe("listSteps")` only. Replace `ghStep` with a helper that builds one node in the GraphQL shape (labels and assignees as `{ totalCount, nodes }`), and add `ghSubIssues(nodes, totalCount = nodes.length)` that wraps nodes as `{ data: { repository: { issue: { subIssues: { totalCount, nodes } } } } }`. `ghDependency` stays as it is. Rewrite the existing cases to the new shape, each still asserting what it asserts today about the returned `Step`. Nothing outside this `describe` block is edited.

**Seams under test (TDD):** `GitHubTicketingAdapter.listSteps` with a fake `run` is the seam: it is the port's method, every caller reaches GitHub through it, and the fake runner sees the exact `gh` argument vector. Red-green:
1. **One call, to the initiative.** Exactly one call; args start `["api", "graphql"]`; they contain `number=50` after a `-F`, `owner=fvermaut` and `name=scratch-app`; the query names `subIssues`, `state`, `labels`, `assignees` and `blockedBy`; the third argument is `{ repository: "fvermaut/scratch-app" }`. No call has `"issue", "list"`. (Red on `main`: it calls `gh issue list`.)
2. **The repository's size is no obstacle (timone#267).** With `pageLimit: 2` and three children in the answer, all three are returned. (Red on `main`.)
3. **Order.** Children answered as #53, #51, #52 come back as #51, #52, #53.
4. **A short page of children is refused.** Two nodes with `totalCount: 3` → rejects with a message containing `#50` and `truncated`.
5. **A short page of labels is refused.** One child whose `labels` is `{ totalCount: 2, nodes: [one label] }` → rejects, naming that child's number. The same for `assignees`.
6. **A missing initiative.** `issue: null` → rejects with a message containing `#50 is not an issue`.
7. The cases kept from 29b, in the new shape, with today's assertions: no dependencies reads as free (`blockedBy: []`, `dependenciesIncomplete: false`, no body line); an incomplete dependency list sets `dependenciesIncomplete`; a `Blocked by:` body line is reported and not acted on; the hold label is read; a person's assignment is read; a closed child is carried with `state: "closed"`; a dependency's own state is kept, including one in another repository; every call is to `gh`.

> No dependency on other sub-phases.

#### Agent Validation Steps

```bash
cd projects/timone   # from the timone root
npx vitest run src/adapters/github-tickets.test.ts
npx tsc --noEmit; echo "exit: $?"        # expected: exit: 0
npm test 2>&1 | tail -5                   # the whole suite
# no gh issue list left in listSteps (code lines only, comments excluded)
awk '/async listSteps\(/,/^  }$/' src/adapters/github-tickets.ts | grep -v '^\s*//\|^\s*\*' | grep -c '"list"'; echo "exit: $?"   # expected: 0, then exit: 1
# hard gate: the built adapter reads real steps from the test repository (read only)
npm run build >/dev/null && node -e '
import("./dist/adapters/github-tickets.js").then(async ({ GitHubTicketingAdapter }) => {
  const steps = await new GitHubTicketingAdapter().listSteps(
    { name: "scratch-app", repoUrl: "https://github.com/fvermaut/scratch-app.git" }, 45);
  console.log(JSON.stringify(steps.map((s) => [s.number, s.state, s.blockedBy.map((b) => b.number)])));
})'
# expected: [[46,"open",[]],[47,"open",[46]],[48,"open",[47]]]
```

- [ ] Cases 1, 2, 4, 5 and 6 were seen red before the change, and the handoff shows it.
- [ ] Every case in `describe("listSteps")` passes; no test outside that block was edited.
- [ ] `tsc --noEmit` exits 0, and the whole suite passes, or any failure is shown to fail the same way on `main` (`c5f0fc8`) and named in the handoff.
- [ ] **Hard gate:** the read of `fvermaut/scratch-app` #45 through the built adapter prints exactly the expected line. If GitHub's state of #46–#48 has changed since planning, the handoff shows `gh issue view` for each and the line must match that state instead.
- [ ] `STEP_FIELDS` and the old `ghStepSchema` are gone; `pageLimit` is still used by `listIssues`.

---

## Dependency graph

```
67a → (none)        listSteps reads the initiative's sub-issues, with its tests and one live read of scratch-app#45
```
