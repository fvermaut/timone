# Phase 67 — Departures

## 2026-11-30 — the check: six labels could not run

- **What could not run:** PRD-05.R7 clause 1 (runner), and PRD-05.R18 clauses 1a, 1b, 1c, 2a and 2b. Both criteria are in the regression set because they declare no `Depends-on`. Every other label of both passed.
- **Why:** each needs a replay of the recorded runner failures against the real model on this build. The newest recorded replay (run 2, commit `03b5c13`) is not in this branch's history, and the check cannot call the real model.
- **What is owed:** `npm run --silent replay` on the branch `timone/267-the-daemon-cannot-read-an-initiative-s-s`, from a terminal signed in to Claude.
- **Evidence:** [phase-67-verification.md](phase-67-verification.md), *Evidence*, standing regression set.
