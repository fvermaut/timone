# Phase 67 — Verification Report

- **Date:** 2026-11-30
- **Phase:** [phase-67.md](../phase-67.md) — stamped `Complete — see reports/phase-67-complete.md`, completion report [phase-67-complete.md](phase-67-complete.md)
- **Scope:** PRD-02.R22 (MUST, `api`), clause 1 only, as changed by PRD-07.R4, for the one fault the phase names: the step tickets could not be read once the repository held 200 issues. The completion report's requirements line says the same.
- **Live gate owed:** yes, by the rule, for two criteria outside the claimed scope: PRD-02.R1 and PRD-02.R7 both declare `src/adapters/`, and this diff changes `src/adapters/github-tickets.ts`. No criterion in the claimed scope is on the `live` channel. See *Live gates*.
- **Regression set (derived):** 32 criteria are MUST + `api` + `verified` at this HEAD. Narrowed by `Depends-on` against this phase's changed files, 22 remain: PRD-05.R2, R3, R4, R5, R7, R10, R11, R18; PRD-07.R4, R10; PRD-08.R1, R2, R4, R5; PRD-09.R2, R4, R5; PRD-10.R2, R3, R4, R5, R6.
- **Branch:** `timone/267-the-daemon-cannot-read-an-initiative-s-s` @ `24374b8`. Its base is `c5f0fc8`, the tip of `main` when this pass started, so nothing had to be merged in.

## Environment

- Timone is a command-line tool and a daemon, not a web app. Production form is `npm run build` at `24374b8` (exit 0). No server runs on its own: each check script starts the built daemon itself (`dist/cli.js daemon --runtime in-process`) in a throwaway folder, against a fake GitHub (`probes/_fake-gh.cjs`) and a fake model, and stops it.
- The changed files, from `git diff --name-only main...HEAD`: `src/adapters/github-tickets.ts`, `src/adapters/github-tickets.test.ts`, the phase file, and its completion and handoff reports.
- The break legs of PRD-02.R22 clause 1a ran the build of `c5f0fc8` (this branch's base), compiled outside the tree by `_old-build.mjs` into the system's temporary folder, as phase 64's pass did with its own base. That build was used only as a break leg, never to compare test results.
- **GitHub, read only.** The pass sent the query the built daemon sends to read an initiative's steps to GitHub for `fvermaut/scratch-app` #45 (and, while modelling the fake, for #46 and for a number that is not an issue). Nothing was written to GitHub. Label 1f does the #45 read again every time it runs.
- **Instrument changes, committed with this report:**
  - `_fake-gh.cjs` answers the step query (`repository.issue(number).subIssues`) in the shape GitHub gave for scratch-app #45, and `gh issue list --limit N` now returns at most N issues, as the real command does. Before this, the fake did not know the query, and every check script that reads steps would have failed for that reason alone.
  - `prd-02.r22.mjs` gained clause 1's labels (1a to 1f) and a `--clauses=` option.
  - `prd-08.r4.mjs`: its assignee check now counts only calls that write. See *Evidence*, PRD-08.R4.
- **Build-health smoke**, run once, not as evidence: `npm test` at `24374b8`: 78 test files, 2834 tests, **all passed**, 20.5 s.
- **Smoke failures:** none. Compared with `doc/plans/phases/reports/phase-64-verification.md` on `main` (`c5f0fc8`), lines 11–24: its smoke had 70 failures in 4 files (`src/commands/guardrails.test.ts` 45, `src/numbers.test.ts` 16, `src/workspace.test.ts` 6, `src/commands/number.test.ts` 3), all from its container refusing pushes to `main`. All 70 pass here. Nothing is new.
- **Smoke against check scripts:** one alarm, resolved. The smoke passed whole, while the first real run of PRD-08.R4 clause 1 failed. The break step showed the check script was wrong, not the build. See *Evidence*, PRD-08.R4.

## Independence declaration

Read: the criteria registers (PRD-02's header and R22 block, PRD-07.R4's block, PRD-08.R4's block, PRD-09.R5's clause lines, the R1 and R7 fields of PRD-02, and the `Priority`, `Status`, `Verify-via`, `Depends-on` and `Last live gate` fields of every register, read by script); PRD-02's narrative (its headings and the two scope paragraphs on chunks and the breakdown); the completion report, whole; `README.md`; `CONTEXT.md` (the Initiative, Step ticket, Map ticket and Hold entries, and its first lines); `STATUS.md` (its head and its newest entries on `main`); `package.json`'s scripts; the probe directory (`_lib.mjs`, `_rig.mjs`, `_fake-gh.cjs`, `_old-build.mjs`, `_steps.mjs` in part, `run.mjs`, `prd-02.r22.mjs`, `prd-07.r4.mjs`, `prd-08.r4.mjs` lines 1–70); `phase-64-verification.md` on `main`, lines 11–24 (its smoke list). There is no `doc/standards.md` in this repository.

**Two reads outside the allowed list, declared here.**
1. **The phase file, lines 19–38.** Only its Status line, header blocks and Requirements section (lines 1–17) may be read. A `head -40` printed lines 19–38 as well: the Goal Description and the Context section. They name the method that was rewritten, the kind of GitHub query it now sends, that a short answer is refused, and the regression set the planner derived. None of it is used as expected behaviour: every expectation below comes from the register. The query the fake GitHub answers was taken from the built daemon's own calls (the fake's log) and from GitHub's answer to that exact query, not from the phase text. The regression set was derived again from the registers by script; it matches the planner's.
2. **`phase-64-verification.md` on `main`, lines 1–10** (that report's header), opened to check the format of this one. Not used as evidence.

Not read: the handoffs, diffs, source, the committed test suite, ADRs. All criterion evidence below comes from verifier-written check scripts run from `doc/plans/phases/probes/`, or written this pass.

## Verdict summary

| ID | Priority | Channel | Verdict | Loop |
| --- | --- | --- | --- | --- |
| PRD-02.R22 (clause 1) | MUST | api | PASS | 0 |
| PRD-05.R2 | MUST | api | PASS (regression) | 0 |
| PRD-05.R3 | MUST | api | PASS (regression) | 0 |
| PRD-05.R4 | MUST | api | PASS (regression) | 0 |
| PRD-05.R5 | MUST | api | PASS (regression) | 0 |
| PRD-05.R7 | MUST | api | PASS (regression), 1 label BLOCKED | 0 |
| PRD-05.R10 | MUST | api | PASS (regression) | 0 |
| PRD-05.R11 | MUST | api | PASS (regression) | 0 |
| PRD-05.R18 | MUST | api | PASS (regression), 5 labels BLOCKED | 0 |
| PRD-07.R4 | MUST | api | PASS (regression) | 0 |
| PRD-07.R10 | MUST | api | PASS (regression) | 0 |
| PRD-08.R1 | MUST | api | PASS (regression) | 0 |
| PRD-08.R2 | MUST | api | PASS (regression) | 0 |
| PRD-08.R4 | MUST | api | PASS (regression), after its check script was corrected | 0 |
| PRD-08.R5 | MUST | api | PASS (regression) | 0 |
| PRD-09.R2 | MUST | api | PASS (regression) | 0 |
| PRD-09.R4 | MUST | api | PASS (regression) | 0 |
| PRD-09.R5 | MUST | api | PASS (regression) | 0 |
| PRD-10.R2 | MUST | api | PASS (regression) | 0 |
| PRD-10.R3 | MUST | api | PASS (regression) | 0 |
| PRD-10.R4 | MUST | api | PASS (regression) | 0 |
| PRD-10.R5 | MUST | api | PASS (regression) | 0 |
| PRD-10.R6 | MUST | api | PASS (regression) | 0 |

Zero regressions. The closing gate is met for what can run here; the six BLOCKED labels need a replay against the real model (see *Carried forward*).

## Evidence

### PRD-02.R22 — PASS (clause 1, the claimed clause)

The clause, as the register words it: *GIVEN an initiative whose step tickets are partly closed, and whose current run has ended / WHEN the daemon next polls the project / THEN the step it takes up is the first step ticket that is open, unblocked and unassigned, decided from the tickets themselves and never from a count of runs — and a step whose ticket declares a dependency on an open step is not eligible*, changed by PRD-07.R4 to *every step ticket that is open, unblocked, unheld and unclaimed may be picked up*. "Unheld" and "unclaimed" are read as the register's note of 2026-08-21 defines them: not carrying `timone:held`, not assigned to a person. A step ticket carries the `timone` mark (CONTEXT.md, "Step ticket").

The world: map ticket #250 in a repository of **247 issues**, open and closed (more than one page of 200). Its children: #251 closed, its run settled `done` in the ledger; #252 closed by hand, with no run; #253 open, blocked by #251 and #252, both closed (the one eligible step); #254 open, blocked by #253, still open; #255 open, with `timone:held`; #256 open, assigned to a person.

Run as `node doc/plans/phases/probes/prd-02.r22.mjs --clauses=1` (break legs, then real runs):

```
(clause 1 world: 247 issues in the repository; gh issue list calls: open:listed 5; step reads answered: graphql subIssues #250 -> 6 children ×8)
(this build: #251 not taken up; #252 not taken up; #253 taken up, building; #254 not taken up; #255 not taken up; #256 not taken up)
(the flipped world: #251 not taken up; #252 taken up, building; #253 not taken up; #254 taken up, building; #255 taken up, building; #256 taken up, building)
(the build before phase 67, 247 issues: … all not taken up; its errors: 12, first: error  fixture: could not read the steps of #250 — probe-owner/fixture: 200 issues hit the page limit of 200 — refusing to choose a step from a truncated list)
(control, the build before phase 67, 47 issues: #253 taken up, building; the others not taken up; its errors: 0)
(GitHub's answer for fvermaut/scratch-app #45, read now: totalCount 3; #46 OPEN [timone:held]; #47 OPEN blocked by #46 OPEN; #48 OPEN blocked by #47 OPEN; eligible by the clause: none)
(the daemon on that answer: #46, #47, #48 not taken up; read errors: 0; step reads: graphql subIssues #45 canned ×12)
(the daemon on that answer with #46 freed: #46 taken up, building; #47 not taken up; #48 not taken up)
=== PRD-02.R22 clause 1a — … in a repository of more than 200 issues: when the daemon next polls the project, the step it takes up is an open, unblocked, unheld, unclaimed step ticket of the initiative
    break leg: RED (as required) — the daemon could not read the steps (the build before phase 67, 247 issues): … 200 issues hit the page limit of 200 …
    green leg: PASS
=== PRD-02.R22 clause 1b — and a step whose ticket declares a dependency on an open step is not eligible
    break leg: RED (as required) — step #254 (blocked only by #251, closed) was taken up
    green leg: PASS
=== PRD-02.R22 clause 1c — unheld: a step ticket carrying the hold label `timone:held` is not taken up
    break leg: RED (as required) — step #255 (no hold label) was taken up
    green leg: PASS
=== PRD-02.R22 clause 1d — unclaimed: a step ticket assigned to a person is not taken up
    break leg: RED (as required) — step #256 (assigned to nobody) was taken up
    green leg: PASS
=== PRD-02.R22 clause 1e — decided from the tickets themselves and never from a count of runs: with one run settled, step 2, closed with no run of its own, is not taken up, and neither is step 1
    break leg: RED (as required) — step #252 (open, blocked only by closed #251) was taken up
    green leg: PASS
=== PRD-02.R22 clause 1f — decided from the tickets themselves, as GitHub answers for them: the daemon reads GitHub's own answer for fvermaut/scratch-app #45 and takes up exactly the step tickets that answer makes open, unblocked, unheld and unclaimed
    break leg: RED (as required) — GitHub's answer makes no step eligible; the daemon took up #46 (the same answer with #46 freed)
    green leg: PASS
--- PRD-02.R22 (clauses 1): PASS (6 clause labels, 6 passing)
```

What this shows. On this build, in a repository of 247 issues, the daemon reads the initiative's steps and takes up the one eligible step and no other. The build before this phase cannot read them at that size, and can at 47 issues, so its red comes from the repository's size. Label 1f replays GitHub's real answer for scratch-app #45, unchanged: the daemon reads it without error, and takes up what it allows (today, nothing: #46 is held, #47 and #48 wait on open steps).

**One instrument correction, made before this result.** The first run of 1f's break leg stayed green: it freed #46 by removing its hold and closing its blockers, and the daemon still left it. Run again by hand, the same freed child was taken up once it carried the `timone` mark. GitHub's real #46 to #48 carry no `timone` mark. By CONTEXT.md a step ticket carries the mark, so the check was wrong to count a child without it. The check now counts the mark, and its break leg gives the freed child the mark. Both legs then ran as above.

**Clauses not checked in this pass.** Clauses 3 to 6 are still printed as not driven. Clauses 2, 7 and 8 were not run, because the phase claims clause 1 only. Two of their labels name `timone retry` and the `failed` state, which the register's notes of 2026-09-30 say were removed, so they need rewriting before a pass that checks those clauses.

### Standing regression set

Run as `node doc/plans/phases/probes/run.mjs --regression --jobs=6 --only=<the 22 IDs>`, real runs only:

```
| PRD-05.R2  | PASS      | R2 — The runner acts only through the actions code gives it
| PRD-05.R3  | PASS      | R3 — Nothing reaches a default branch without a yes from a named person
| PRD-05.R4  | PASS      | R4 — A run that changed the project's files ends at a pull request
| PRD-05.R5  | PASS      | R5 — Code lists every departure on the pull request, and a skipped check comes first
| PRD-05.R7  | PASS      | R7 — The runner never records an approval nobody gave
| PRD-05.R10 | PASS      | R10 — Only named people can instruct the runner
| PRD-05.R11 | PASS      | R11 — `takeover` and `cancel` stay, and `retry` goes
| PRD-05.R18 | PASS      | R18 — The runner passes a replay of the recorded failures
| PRD-07.R4  | PASS      | R4 — Nothing is built on top of an open pull request
| PRD-07.R10 | PASS      | R10 — The breakdown shows which pieces are built at the same time
| PRD-08.R1  | PASS      | R1 — A ticket opened for a piece names the project's people
| PRD-08.R2  | PASS      | R2 — An issue the runner files on Timone names the people of the `timone` project
| PRD-08.R4  | FAIL      | R4 — Nobody is assigned to a ticket because of this
| PRD-08.R5  | PASS      | R5 — When the file names nobody, the ticket still opens
| PRD-09.R2 … PRD-10.R6 | PASS (8 criteria)
21 passing, 1 failing, 0 blocked, 0 with no probe.
```

120 clause labels ran. No call went unanswered by the fake GitHub, and no daemon printed "could not read the steps".

**PRD-07.R4** reads an initiative's steps, so it rests on the fake's new answer. Its real run shows steps 2 and 3 building at once, step 4 waiting while either is open and starting once both closed. In the same run, its break fixture (step 4 blocked only by closed #51) printed `#54 building since 05:57:14`: the check can see a step start through the new answer.

**PRD-08.R1** clause 3 plants an existing step ticket as a child of the initiative; the opening found it and did not open it again. That read also goes through the new answer.

**PRD-05.R7, PRD-05.R18:** every label that could run passed. Six labels are BLOCKED: PRD-05.R7 clause 1 (runner) and PRD-05.R18 clauses 1a, 1b, 1c, 2a and 2b. Each needs a replay against the real model on this build; the newest recorded replay (run 2, commit `03b5c13`) is not in this branch's history.

### PRD-08.R4 — PASS, after its check script was corrected

The clause: *GIVEN either path of R1 and R2 / WHEN it opens a ticket / THEN the ticket has no assignee AND the `gh` command that opens it carries no `--assignee`.* The `Falsified-by` line says: *fails if any of them sets an assignee*.

The first real run failed: `a gh call sets an assignee: gh api graphql -f query= query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { …` (two such calls). The script counted **any** `gh api` call whose text names assignees as setting one. Both calls it named are the daemon's step read, a GraphQL `query` that asks for each step's `assignees`. A read sets nothing. The smoke passed whole, so this was an instrument alarm, resolved on the instrument's side.

The script now counts a `gh api` call only when it writes: a GraphQL mutation that names assignees, or a non-GET call that names them. Its break step now also sends a REST POST to an issue's assignees and a GraphQL `addAssigneesToAssignable` mutation, besides the two `gh issue` forms it already sent. The real run also checks that every one of those four forms is still caught. Run with `PROBE_REAL_ONLY=1 PROBE_BREAK_FOR='PRD-08.R4 clause 1'`:

```
172 gh calls read; 0 set an assignee
2 gh api calls name assignees and only read them (GraphQL 2 queries, 0 mutations); first:  query(…) { repository(…) { issue(number: $number) { subIssues(first: 100) { totalCount …
=== PRD-08.R4 clause 1 — on both paths, the ticket opened has no assignee and the gh command that opens it carries no --assignee
    break leg: RED (as required) — a gh call sets an assignee: gh issue create … --assignee fvermaut | gh issue edit 100 … --add-assignee fvermaut | gh api -X POST repos/probe-owner/fixture/issues/100/assignees -f assignees[]=fvermaut | gh api graphql -f query=mutation(…) { addAssigneesToAssignable(…) …
    green leg: PASS — assertion held
=== PRD-08.R4 clause 2 — … it can be chosen as the next piece to start
    green leg: PASS — assertion held
--- PRD-08.R4: PASS (2 clause labels, 2 passing, real run only)
```

The four opened tickets were read back from the fake GitHub with no assignee.

## HUMAN-CHECK scripts

None. No criterion in scope is on the `human` channel, and the completion report carries none forward.

## Live gates

- **PRD-02.R1** (ticket pickup, `verified`): last gate [phase-32-live-gate.md](phase-32-live-gate.md), 2026-09-04, the marked-ticket clause only. **A fresh gate is owed by the rule**: it declares `src/adapters/`, and this diff changes `src/adapters/github-tickets.ts`.
- **PRD-02.R7** (pull request delivery, `revised`): last gate `never`. **A fresh gate is owed by the rule**, for the same reason.
- No other `live` criterion declares a path this diff touches. PRD-04.R1, PRD-04.R7, PRD-05.R9, R12, R13, R15, PRD-08.R6 and PRD-10.R8 declare no `Depends-on`, so the rule cannot mark them owed.

## Regression

The 22 criteria of the derived set: 22 PASS (see *Verdict summary* and *Evidence*). Six labels of PRD-05.R7 and PRD-05.R18 are BLOCKED, as listed above.

What the narrowing removed (10 criteria), each with the `Depends-on` prefixes this diff does not touch:
- PRD-01.R2 — `src/manifest.ts`, `src/commands/projects.ts`
- PRD-01.R3 — `src/commands/workspace.ts`, `src/git.ts`
- PRD-06.R5 — `src/adapters/credentials.ts`, `src/daemon/container-runtime.ts`
- PRD-07.R1 — `src/daemon/runs.ts`, `src/runner/`
- PRD-07.R2 — `src/daemon/runs.ts`, `src/runner/`, `src/manifest.ts`
- PRD-07.R3 — `src/daemon/runs.ts`, `src/runner/driver.ts`
- PRD-07.R6 — `src/runner/`, `src/daemon/`
- PRD-07.R9 — `src/daemon/`, `src/runner/`
- PRD-07.R12 — `process.md`, `doc/adr/`, `doc/specs/prd/`, `src/daemon/runs.ts`
- PRD-07.R13 — `src/commands/takeover.ts`, `src/daemon/runs.ts`

## Probes

**23 probes proven able to fail, 0 not.** Every probe that ran has a break step.

- **PRD-02.R22** — run from the directory, with six labels written this pass (1a to 1f, the first check of clause 1). Each did its break run, red then green. 1f's instrument was corrected once before that result (see *Evidence*).
- **PRD-08.R4** — run from the directory. Clause 1's check was rewritten this pass because its result was in doubt (the smoke passed, the script failed), so it did its break run: red on all four injected writes, then green. Clause 2 did its real run only.
- **The other 21** — run from the directory, real run only. Each was proven able to fail by an earlier pass.

Probes that ran without a break run this pass, by criterion ID: PRD-05.R2, R3, R4, R5, R7, R10, R11, R18; PRD-07.R4, R10; PRD-08.R1, R2, R5; PRD-09.R2, R4, R5; PRD-10.R2, R3, R4, R5, R6; and PRD-08.R4 clause 2.

Clause coverage: every regression criterion's register clauses have labels (compared by script). PRD-02.R22 has labels for clauses 1, 2, 7 and 8 and prints 3 to 6 as not driven.

Shared instrument changed this pass: `_fake-gh.cjs` (the step query and `--limit`; see *Environment*). PRD-07.R4 and PRD-08.R1 are the regression probes that read steps through it, and both show the daemon acting on its answer.

## Fix-loop accounting

0 of 2 loops consumed. No fault was found in the build, so no brief was issued. The one red real run (PRD-08.R4 clause 1) was a fault in the check script, corrected on the instrument's side and proven by its break run.

## Figures on the preview's data

No screen changed in this phase (the phase file's `Screens changed` line: none).

## Questions for the human

None.

## Register changes

- **PRD-02.R22:** status stays `draft`. One dated marker added (2026-11-30): clause 1 now has verifier evidence from this pass; clauses 3 to 6 are not driven and clauses 2 and 7 were not run, so `draft` stands.
- No other status changed.

## Carried forward

- **Six BLOCKED labels:** PRD-05.R7 clause 1 (runner) and PRD-05.R18 clauses 1a, 1b, 1c, 2a, 2b. They need `npm run --silent replay` on this branch, from a terminal signed in to Claude. Recorded in [phase-67-departures.md](phase-67-departures.md).
- **Two live gates owed by the rule:** PRD-02.R1 and PRD-02.R7 (see *Live gates*).
