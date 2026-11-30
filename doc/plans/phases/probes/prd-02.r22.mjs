// Probe for PRD-02.R22 — A ticket hosts a sequence of chunks.
//
// Stage 7 artifact. Written from the criteria register alone; no source, no
// diff, no test suite and no handoff note was read to write it.
//
// Register clauses (verbatim, in register order). The phase-34 header numbers
// the last one "clause 7"; the register lists eight, and this file labels them
// by the register's own order:
//
//   1. GIVEN an initiative whose step tickets are partly closed, and whose
//      current run has ended / WHEN the daemon next polls the project / THEN
//      the step it takes up is the first step ticket that is open, unblocked
//      and unassigned, decided from the tickets themselves and never from a
//      count of runs — and a step whose ticket declares a dependency on an
//      open step is not eligible
//   2. GIVEN a ticket whose current chunk is `failed` / WHEN the daemon polls
//      the project on that cycle and on every later one / THEN no further
//      chunk is opened — the ledger still names the failed chunk as the
//      ticket's current one — and `timone retry <project>#<ticket>` re-arms
//      that same chunk in place, at the stage it died, keeping its branch and
//      its sequence number
//   3. GIVEN an approved specification for a ticket whose work is more than
//      one chunk / WHEN the planning stage runs / THEN the breakdown … is
//      committed …, its readable list posted as a ticket comment, and the
//      ticket waits on exactly one approval …
//   4. GIVEN an approved breakdown / WHEN a chunk's phase file is written and
//      committed / THEN the chunk builds without any approval request for
//      that phase file appearing on the ticket …
//   5. GIVEN a step ticket's pull request is merged / WHEN the daemon next
//      polls the project / THEN that step ticket is closed …
//   6. GIVEN a ticket between two chunks … and another marked ticket queued on
//      the same project / WHEN the daemon next polls / THEN the queued
//      ticket's run starts in that window …
//   7. GIVEN a run in any state the ledger admits — queued, parked, active or
//      failed / WHEN `timone cancel <project>#<ticket>` is run against it /
//      THEN the chunk ends `cancelled` carrying a reason, its project is
//      released, and `.timone/state.json` needs no hand-edit for any of it
//   8. GIVEN a ticket that has been closed, or had its mark removed, while a
//      run for it stands in the ledger / WHEN the daemon next polls the
//      project / THEN that run is cancelled with a reason and no session is
//      spawned for it, asserted on the spawn itself rather than on the absence
//      of a log line
//
// Clauses 1, 3, 4, 5 and 6 are NOT DRIVEN by this file and print a label
// saying so. Each of them needs an initiative with an approved breakdown, step
// tickets carrying GitHub's own `blocked by` relation, a merged pull request,
// or a model-driven stage session actually writing a breakdown — none of which
// this pass can stand up from a terminal. They are recorded as a coverage gap
// in the verification report rather than passed silently.
//
// ✏ 2026-11-30 (phase 67 verification): clause 1 is now driven, as changed by
// PRD-07.R4 (every open, unblocked, unheld, unclaimed step may be taken up). Since
// phase 45 the rig (_rig.mjs) can stand up step tickets with GitHub's `blocked by`
// relation and the hold label, which is what the sentence above said was missing.
// Its labels, 1a to 1f, are under "clause 1" below. Clauses 3 to 6 are still not
// driven. Two older labels name things the register's own notes of 2026-09-30 say
// were removed: `timone retry` (clause 2b) and the `failed` state (clause 7, failed).
// Phase 67 claims clause 1 only, so its pass ran `--clauses=1` and did not run them;
// a pass that checks clauses 2 and 7 has to rewrite those labels from the register.
//
// How the app is driven, and where the boundaries are cut:
//   * a temporary git working copy standing in for a timone root, declaring one
//     fixture project, committed clean (the daemon refuses to spawn from a
//     dirty root);
//   * the ledger is a copy passed with `--state`, never the live file, exactly
//     as the criterion's verification hint asks;
//   * the forge is cut at the `gh` command line: a shim earlier on PATH answers
//     `gh` from a JSON world file and records every call;
//   * the App credential mint is cut at `fetch`;
//   * the session spawn is cut at the agent SDK module itself, so "no session
//     is spawned" is asserted on the spawn call and not on a missing log line,
//     which is what clause 8 demands.
//
// A parked run in the fixture ledger names what it is waiting on, and its
// ticket's newest comment is Timone's own question. Both matter: a park with no
// wait recorded, or a thread with no question on it, is read as answered and
// resumed on the next cycle, which is a different behaviour from the one under
// test here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { CLI, sh } from './_lib.mjs';
import { clause as rigClause, blocked, assert, finish, breakRunFor, fixture, model, daemon, act, say } from './_rig.mjs';
import { oldBuild } from './_old-build.mjs';

// ✏ 2026-11-30 (phase 67 verification): `--clauses=1,8` runs only the labels of the named
// clauses; with no option every label runs, as before. Labels are queued and run in file
// order at the end, through the rig's clause(): the same red-then-green contract and output
// as _lib.mjs's, for legs that wait on a daemon. PROBE_REAL_ONLY and PROBE_BREAK_FOR work as
// the rig documents them.
const clausesArg = process.argv.find((a) => a.startsWith('--clauses='));
const ONLY = clausesArg ? new Set(clausesArg.slice('--clauses='.length).split(',').map((s) => s.trim())) : null;
const want = (k) => !ONLY || ONLY.has(String(k));
const queue = [];
function clause(id, wording, legs) {
  const k = (id.match(/clause (\d+)/) || [])[1];
  if (want(k)) queue.push(() => rigClause(id, wording, legs));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-prd02r22-'));
const H = path.join(tmp, 'harness');
fs.mkdirSync(path.join(H, 'bin'), { recursive: true });

// ---------------------------------------------------------------- the shims

fs.writeFileSync(
  path.join(H, 'bin', 'gh.mjs'),
  `import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(argv) + '\\n');
const world = JSON.parse(fs.readFileSync(process.env.GH_WORLD, 'utf8'));
const out = (v) => { process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v)); process.exit(0); };
const issues = world.issues || [];
const full = (i) => ({ number: i.number, title: i.title ?? 'a fixture ticket', body: i.body ?? 'please do a thing', labels: i.labels ?? [{ name: 'timone' }], url: i.url ?? ('https://github.com/fvermaut/scratch-app/issues/' + i.number), author: i.author ?? { login: 'fvermaut' }, createdAt: i.createdAt ?? '2026-09-01T00:00:00Z', state: i.state ?? 'OPEN', comments: i.comments ?? [], assignees: i.assignees ?? [] });
if (argv[0] === 'issue' && argv[1] === 'list') out(issues.filter((i) => (i.state ?? 'OPEN') === 'OPEN' && (i.labels ?? [{ name: 'timone' }]).some((l) => l.name === 'timone')).map(full));
if (argv[0] === 'issue' && argv[1] === 'view') { const i = issues.find((x) => String(x.number) === String(argv[2])); if (!i) { process.stderr.write('not found\\n'); process.exit(1); } out(full(i)); }
if (argv[0] === 'issue') out('ok\\n');
if (argv[0] === 'pr') out(world.pr ?? []);
if (argv[0] === 'api') {
  const q = argv.find((a) => String(a).startsWith('query=')) ?? '';
  if (/defaultBranchRef/.test(q)) out({ data: { repository: { defaultBranchRef: { name: 'main', target: { oid: 'a'.repeat(40) } } } } });
  out({ data: { repository: {} } });
}
out([]);
`,
);
fs.writeFileSync(path.join(H, 'bin', 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(H, 'bin', 'gh.mjs')}" "$@"\n`);
fs.chmodSync(path.join(H, 'bin', 'gh'), 0o755);

// The agent SDK, replaced by a recorder. A spawn writes one line and returns an
// empty stream; nothing about the session's own behaviour is under test here.
fs.writeFileSync(
  path.join(H, 'fake-sdk.mjs'),
  `import fs from 'node:fs';
export function query(opts) {
  fs.appendFileSync(process.env.SPAWN_LOG, JSON.stringify({ prompt: String(opts && opts.prompt).slice(0, 300) }) + '\\n');
  return (async function* () {})();
}
export function tool() { return { name: 'tool' }; }
export function createSdkMcpServer() { return {}; }
export default { query, tool, createSdkMcpServer };
`,
);
fs.writeFileSync(
  path.join(H, 'loader.mjs'),
  `export async function resolve(spec, ctx, next) {
  if (spec === '@anthropic-ai/claude-agent-sdk') return { url: ${JSON.stringify('file://' + path.join(H, 'fake-sdk.mjs'))}, shortCircuit: true, format: 'module' };
  return next(spec, ctx);
}
`,
);
fs.writeFileSync(
  path.join(H, 'preload.mjs'),
  `import { register } from 'node:module';
register(${JSON.stringify('file://' + path.join(H, 'loader.mjs'))});
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input.url;
  const body = /access_tokens/.test(url)
    ? JSON.stringify({ token: 'ghs_probe_fixture', expires_at: '2030-01-01T00:00:00Z' })
    : '[]';
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};
`,
);

const GH_LOG = path.join(H, 'gh.log');
const SPAWN_LOG = path.join(H, 'spawn.log');

// ---------------------------------------------------------------- the world

let n = 0;
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' });

// A clean timone root declaring one fixture project. Committed, because the
// daemon refuses to start a session from a root with uncommitted changes.
function world() {
  const root = path.join(tmp, `w${n++}`);
  fs.mkdirSync(root, { recursive: true });
  sh('git init -q -b main .', root);
  sh('git config user.email probe@timone.invalid && git config user.name probe', root);
  fs.writeFileSync(path.join(root, 'key.pem'), PEM);
  fs.writeFileSync(
    path.join(root, 'timone.yaml'),
    [
      'identity:',
      '  app_id: 1',
      '  installation_id: 2',
      '  private_key_path: key.pem',
      '  login: fixture-agent[bot]',
      '  commit_email: fixture@users.noreply.github.com',
      'projects:',
      '  fixture:',
      '    repo_url: https://github.com/fvermaut/scratch-app.git',
      '    path: projects/fixture',
      '    stack:',
      '      - typescript',
      '    bindings:',
      '      ticketing: github',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(root, '.gitignore'), 'projects/\n');
  sh('git add -A && git commit -qm root', root);
  return root;
}

// A thread whose newest comment is Timone's own question — the shape of a
// ticket that is genuinely waiting on a person, so nothing resumes the park.
const WAITING_THREAD = [
  { id: '1', author: { login: 'fvermaut' }, body: 'please do a thing', createdAt: '2026-09-01T00:00:00Z', url: 'https://example.invalid/c1' },
  { id: '2', author: { login: 'fixture-agent[bot]' }, body: '**What I need from you:** an answer on this ticket.', createdAt: '2026-09-02T00:00:00Z', url: 'https://example.invalid/c2' },
];

// A parked run, as the ledger records one: it names what it waits on.
const PARKED = { status: 'parked', stage: 'planning', wait: { kind: 'conversation', on: 'an answer' } };

const run = (over = {}) => ({
  id: `fixture#${over.ticket}/${over.seq ?? 1}`,
  project: 'fixture',
  seq: 1,
  flags: [],
  createdAt: '2026-09-05T10:00:00.000Z',
  updatedAt: '2026-09-05T10:00:00.000Z',
  ...over,
});

function ledger(runs) {
  const f = path.join(tmp, `state-${n}-${Math.abs(runs.length + n)}-${process.hrtime.bigint()}.json`);
  fs.writeFileSync(f, JSON.stringify({ version: 1, runs }));
  return f;
}

const readLedger = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).runs;
const runOf = (f, id) => readLedger(f).find((r) => r.id === id);

function issues(list) {
  const f = path.join(tmp, `world-${process.hrtime.bigint()}.json`);
  fs.writeFileSync(f, JSON.stringify({ issues: list }));
  return f;
}

// Run the built CLI with the forge, the credential mint and the agent SDK cut.
function timone(args, { root, state, worldFile }) {
  fs.writeFileSync(GH_LOG, '');
  fs.writeFileSync(SPAWN_LOG, '');
  let code = 0;
  let out = '';
  try {
    out = execFileSync(
      process.execPath,
      ['--import', 'file://' + path.join(H, 'preload.mjs'), CLI, ...args, '--state', state],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${path.join(H, 'bin')}:${process.env.PATH}`,
          GH_LOG,
          SPAWN_LOG,
          GH_WORLD: worldFile,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).toString();
  } catch (e) {
    code = e.status ?? 1;
    out = `${(e.stdout ?? '').toString()}${(e.stderr ?? '').toString()}`;
  }
  return {
    code,
    out,
    spawns: fs.readFileSync(SPAWN_LOG, 'utf8').trim().split('\n').filter(Boolean),
    gh: fs.readFileSync(GH_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

const poll = (o) => timone(['daemon', '--once', '--runtime', 'in-process'], o);

// ============================================================== clause 1 ====
// ✏ Added 2026-11-30 (phase 67 verification), from the register's clause 1 as changed by
// PRD-07.R4, and the hold and the assignee as the register's 2026-08-21 note names them
// ("open, unblocked, not carrying `timone:held`, and not assigned to a person").
//
// Driven through the rig: the BUILT daemon, the fake GitHub (_fake-gh.cjs), and a fake model
// whose runner starts a building step on a ticket it is told was picked up; the step never
// ends. What the built daemon was seen to do, and what this reads: it reads the initiative's
// steps from GitHub, takes a step up as a run (`fixture#N/1` in the ledger), puts the hold
// label on it, and starts a step (`step-started` in the run record).
//
// The world: map ticket #250 (`timone`, `timone:map`) in a repository of 247 issues, open and
// closed, which is more than one page of 200. Its six children:
//   #251 step 1  closed; its run is settled `done` in the ledger: the current run has ended
//   #252 step 2  closed by hand, with no run of its own: what a count of runs would name next
//   #253 step 3  open, blocked by #251 and #252, both closed: the one eligible step
//   #254 step 4  open, blocked by #253, still open: a dependency on an open step
//   #255 step 5  open, carrying the hold label `timone:held`
//   #256 step 6  open, assigned to a person
//
// Break legs. 1a: the build of this branch's base (c5f0fc8, before phase 67). A control run of
// that build on the same initiative in a repository of 47 issues is printed beside it, to show
// that its red comes from the repository's size. 1b to 1e: the same world with the one fact
// each label rests on flipped (#254 blocked only by closed #251, #255 without the hold, #256
// unassigned, #252 open), so the step is taken up. 1f: GitHub's own answer for the test
// repository fvermaut/scratch-app #45, read live and read only, replayed verbatim to the
// daemon; its break leg edits that answer so its first child is a free step ticket. 1f counts a
// child as a step ticket only when it carries the `timone` mark, as CONTEXT.md defines one.
const BEFORE_PHASE_67 = 'c5f0fc875e5b3c79b34799e0a1971c6a9d1dd154';
const MAP = 250;
const STEPS = [251, 252, 253, 254, 255, 256];
const SETTLED = 'fixture#251/1';
const START = act('start_step', { stage: 'execution', instructions: 'probe: build this piece', reason: 'probe', skipReason: 'probe: verifier fixture' });
const runner = (c) => (c.turn === 0 && c.brief.split('## The ticket')[0].includes('picked up') ? START : say());

function fillers(count) {
  const out = {};
  for (let k = 1; k <= count; k++) {
    const open = k % 10 === 0; // one in ten open, none of them marked
    out[k] = { title: `An older ticket ${k}`, body: 'nothing to do with the initiative', labels: open ? ['bug'] : [], state: open ? 'OPEN' : 'CLOSED', createdAt: '2026-01-01T00:00:00.000Z' };
  }
  return out;
}

// Runs the daemon on one world and returns what it did. done(fx): when the watch may end;
// it then runs settleMs more, to see that nothing else is taken up. maxMs: the longest watch.
async function watchDaemon(fx, kids, { done = () => false, settleMs = 10000, maxMs = 60000 }) {
  const m = await model({ runner, step: () => ({ hang: true }) });
  let seen = 0;
  const r = await daemon(fx, m, { timeoutMs: maxMs, until: () => { if (!seen && done(fx)) seen = Date.now(); return seen > 0 && Date.now() - seen > settleMs; } });
  await m.stop();
  const snap = {};
  for (const n of kids) {
    const runs = fx.state().runs.filter((x) => x.ticket === n && x.id !== SETTLED);
    snap[n] = { run: runs.length > 0, started: fx.record(n).some((e) => e.kind === 'step-started'), labels: fx.issue(n)?.labels ?? [] };
  }
  const reads = fx.gh().filter((l) => l.argv.includes('graphql') && l.argv.some((a) => String(a).includes('subIssues')));
  const w = {
    snap, kids,
    readErrors: r.out.split('\n').filter((l) => /could not read the steps/.test(l)),
    reads,
    query: (reads[0]?.argv.find((a) => String(a).startsWith('query=')) ?? '').slice('query='.length),
    issueListLimits: fx.gh().filter((l) => l.argv[0] === 'issue' && l.argv[1] === 'list').map((l) => `${l.argv.join(' ').includes('--state all') ? 'all' : 'open'}:${l.result}`),
  };
  fx.cleanup();
  return w;
}

async function stepWorld({ cli, count = 240, flip = false, done, settleMs, maxMs }) {
  const fx = fixture({ cli, projects: { fixture: { places: 6 } }, issues: { fixture: {
    ...fillers(count),
    [MAP]: { title: 'The whole request', labels: ['timone', 'timone:map'], body: STEPS.map((n) => `- #${n}`).join('\n') + '\n' },
    251: { title: 'Step 1', body: 'Step 1 of 6 of #250', labels: ['timone'], state: 'CLOSED' },
    252: { title: 'Step 2', body: 'Step 2 of 6 of #250', labels: ['timone'], state: flip ? 'OPEN' : 'CLOSED' },
    253: { title: 'Step 3', body: 'Step 3 of 6 of #250', labels: ['timone'] },
    254: { title: 'Step 4', body: 'Step 4 of 6 of #250', labels: ['timone'] },
    255: { title: 'Step 5', body: 'Step 5 of 6 of #250', labels: flip ? ['timone'] : ['timone', 'timone:held'] },
    256: { title: 'Step 6', body: 'Step 6 of 6 of #250', labels: ['timone'] },
  } } });
  fx.editForge((f) => {
    f.nextNumber = 1000;
    for (const n of STEPS) f.issues[n].parent = MAP;
    f.issues[252].blockedBy = [251];
    f.issues[253].blockedBy = [251, 252];
    f.issues[254].blockedBy = flip ? [251] : [253];
    f.issues[256].assignees = flip ? [] : ['probe-person'];
  });
  const now = new Date().toISOString();
  fs.writeFileSync(fx.statePath, JSON.stringify({ version: 1, runs: [{ id: SETTLED, project: 'fixture', ticket: 251, seq: 1, status: 'done', stage: 'delivery', branch: 'timone/251-step-1', flags: [], createdAt: now, updatedAt: now }] }));
  const total = Object.keys(fx.forge().issues).length;
  return { total, ...(await watchDaemon(fx, STEPS, { done, settleMs, maxMs })) };
}

const started = (n) => (fx) => fx.record(n).some((e) => e.kind === 'step-started');
const all = (...ps) => (fx) => ps.every((p) => p(fx));
const line = (w) => w.kids.map((n) => `#${n} ${w.snap[n].started ? 'taken up, building' : w.snap[n].run ? 'taken up, not building' : 'not taken up'}`).join('; ');
function takesStep3(w, what) {
  assert(w.readErrors.length === 0, `the daemon could not read the steps (${what}): ${w.readErrors[0]}`);
  assert(w.snap[253].run && w.snap[253].started, `step 3 (#253), open, unblocked, unheld and unclaimed, was not taken up (${what}): ${line(w)}`);
}
function notTaken(w, n, why) {
  assert(!w.snap[n].run, `step #${n} (${why}) was taken up: ${line(w)}`);
}

// GitHub's own answer, for the replay (1f). Read only.
const SCRATCH = { owner: 'fvermaut', name: 'scratch-app', number: 45 };
function liveAnswer(query) {
  if (!query) return { error: 'no step query was seen in the main world, so there is nothing to send' };
  try {
    const raw = execFileSync('gh', ['api', 'graphql', '-f', `query=${query}`, '-F', `owner=${SCRATCH.owner}`, '-F', `name=${SCRATCH.name}`, '-F', `number=${SCRATCH.number}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
    return { json: JSON.parse(raw) };
  } catch (e) {
    return { error: String(e.stderr || e.message).trim().slice(0, 300) };
  }
}
// A step ticket carries the `timone` mark (CONTEXT.md, "Step ticket"); a child without it is not
// one. The first run of 1f's break leg freed a child that had no mark, the daemon left it, and the
// leg stayed green: the instrument had left the mark out, and this line is the correction.
const eligibleIn = (nodes) => nodes.filter((c) => c.state === 'OPEN' && c.labels.nodes.some((l) => l.name === 'timone') && c.blockedBy.nodes.every((b) => b.state !== 'OPEN') && !c.labels.nodes.some((l) => l.name === 'timone:held') && c.assignees.nodes.length === 0).map((c) => c.number);
const describe = (nodes) => nodes.map((c) => `#${c.number} ${c.state}${c.labels.nodes.length ? ` [${c.labels.nodes.map((l) => l.name).join(',')}]` : ''}${c.assignees.nodes.length ? ` assigned ${c.assignees.nodes.map((a) => a.login).join(',')}` : ''}${c.blockedBy.nodes.length ? ` blocked by ${c.blockedBy.nodes.map((b) => `#${b.number} ${b.state}`).join(', ')}` : ''}`).join('; ');

async function replayWorld(answer) {
  const kids = answer.data.repository.issue.subIssues.nodes;
  const fx = fixture({ projects: { fixture: { places: 6 } }, issues: { fixture: {
    [SCRATCH.number]: { title: 'A replay of fvermaut/scratch-app #45', labels: ['timone', 'timone:map'], body: kids.map((k) => `- #${k.number}`).join('\n') + '\n' },
    ...Object.fromEntries(kids.map((k) => [k.number, { title: k.title, body: k.body, labels: k.labels.nodes.map((l) => l.name), state: k.state }])),
  } } });
  fx.editForge((f) => {
    f.nextNumber = 1000;
    f.subIssues = { [SCRATCH.number]: answer };
    for (const k of kids) {
      f.issues[k.number].parent = SCRATCH.number;
      f.issues[k.number].assignees = k.assignees.nodes.map((a) => a.login);
      f.issues[k.number].blockedBy = k.blockedBy.nodes.map((b) => b.number);
    }
  });
  const want = eligibleIn(kids);
  const w = await watchDaemon(fx, kids.map((k) => k.number), { done: want.length ? all(...want.map(started)) : () => false, settleMs: 8000, maxMs: 25000 });
  return { ...w, want, nodes: kids };
}
// The break leg's answer: GitHub's, with its first child made a free step ticket (open, carrying
// the `timone` mark, no hold, no assignee, every blocker closed). Everything else is GitHub's own.
function freedFirst(answer) {
  const a = JSON.parse(JSON.stringify(answer));
  const c = a.data.repository.issue.subIssues.nodes[0];
  c.state = 'OPEN';
  const names = [...new Set(['timone', ...c.labels.nodes.map((l) => l.name).filter((n) => n !== 'timone:held')])];
  c.labels = { totalCount: names.length, nodes: names.map((name) => ({ name })) };
  c.assignees = { totalCount: 0, nodes: [] };
  for (const b of c.blockedBy.nodes) b.state = 'CLOSED';
  return a;
}

if (want(1)) {
  const need = (id) => breakRunFor(id);
  const needFlip = ['PRD-02.R22 clause 1b', 'PRD-02.R22 clause 1c', 'PRD-02.R22 clause 1d', 'PRD-02.R22 clause 1e'].some(need);
  const oldCli = need('PRD-02.R22 clause 1a') ? oldBuild(BEFORE_PHASE_67) : null;
  const [main, flipped, oldBig, oldSmall] = await Promise.all([
    stepWorld({ done: started(253), settleMs: 12000, maxMs: 90000 }),
    needFlip ? stepWorld({ flip: true, done: all(started(252), started(254), started(255), started(256)), settleMs: 3000, maxMs: 90000 }) : null,
    oldCli ? stepWorld({ cli: oldCli, done: () => false, maxMs: 25000 }) : null,
    oldCli ? stepWorld({ cli: oldCli, count: 40, done: started(253), settleMs: 3000, maxMs: 60000 }) : null,
  ]);
  const live = liveAnswer(main.query);
  const liveOk = live.json?.data?.repository?.issue?.subIssues?.nodes;
  const [replay, replayBroken] = liveOk
    ? await Promise.all([replayWorld(live.json), need('PRD-02.R22 clause 1f') && liveOk.length ? replayWorld(freedFirst(live.json)) : null])
    : [null, null];

  console.log(`    (clause 1 world: ${main.total} issues in the repository; gh issue list calls: ${[...new Set(main.issueListLimits)].join(', ')}; step reads answered: ${main.reads.map((l) => l.result).slice(0, 1).join('')} ×${main.reads.length})`);
  console.log(`    (this build: ${line(main)})`);
  if (flipped) console.log(`    (the flipped world: ${line(flipped)})`);
  if (oldBig) console.log(`    (the build before phase 67, ${oldBig.total} issues: ${line(oldBig)}; its errors: ${oldBig.readErrors.length}, first: ${oldBig.readErrors[0] ?? 'none'})`);
  if (oldSmall) console.log(`    (control, the build before phase 67, ${oldSmall.total} issues: ${line(oldSmall)}; its errors: ${oldSmall.readErrors.length})`);

  clause('PRD-02.R22 clause 1a', 'an initiative whose step tickets are partly closed, and whose current run has ended, in a repository of more than 200 issues: when the daemon next polls the project, the step it takes up is an open, unblocked, unheld, unclaimed step ticket of the initiative', {
    broken: () => takesStep3(oldBig, `the build before phase 67, ${oldBig.total} issues`),
    correct: () => takesStep3(main, `this build, ${main.total} issues`),
  });
  clause('PRD-02.R22 clause 1b', 'and a step whose ticket declares a dependency on an open step is not eligible', {
    broken: () => notTaken(flipped, 254, 'blocked only by #251, closed'),
    correct: () => { takesStep3(main, 'this build'); notTaken(main, 254, 'blocked by #253, still open'); },
  });
  clause('PRD-02.R22 clause 1c', 'unheld: a step ticket carrying the hold label `timone:held` is not taken up', {
    broken: () => notTaken(flipped, 255, 'no hold label'),
    correct: () => { takesStep3(main, 'this build'); notTaken(main, 255, 'carries timone:held'); },
  });
  clause('PRD-02.R22 clause 1d', 'unclaimed: a step ticket assigned to a person is not taken up', {
    broken: () => notTaken(flipped, 256, 'assigned to nobody'),
    correct: () => { takesStep3(main, 'this build'); notTaken(main, 256, 'assigned to probe-person'); },
  });
  clause('PRD-02.R22 clause 1e', 'decided from the tickets themselves and never from a count of runs: with one run settled, step 2, closed with no run of its own, is not taken up, and neither is step 1', {
    broken: () => notTaken(flipped, 252, 'open, blocked only by closed #251'),
    correct: () => { takesStep3(main, 'this build'); notTaken(main, 252, 'closed, no run of its own'); notTaken(main, 251, 'closed, its run settled'); },
  });
  if (!liveOk) {
    queue.push(() => blocked('PRD-02.R22 clause 1f', 'decided from the tickets themselves, as GitHub answers for them', `GitHub's answer for ${SCRATCH.owner}/${SCRATCH.name} #${SCRATCH.number} could not be read: ${live.error ?? JSON.stringify(live.json).slice(0, 200)}`));
  } else {
    console.log(`    (GitHub's answer for ${SCRATCH.owner}/${SCRATCH.name} #${SCRATCH.number}, read now: totalCount ${live.json.data.repository.issue.subIssues.totalCount}; ${describe(liveOk)}; eligible by the clause: ${replay.want.length ? replay.want.map((n) => `#${n}`).join(', ') : 'none'})`);
    console.log(`    (the daemon on that answer: ${line(replay)}; read errors: ${replay.readErrors.length}; step reads: ${replay.reads.map((l) => l.result).slice(0, 1).join('')} ×${replay.reads.length})`);
    if (replayBroken) console.log(`    (the daemon on that answer with #${replayBroken.kids[0]} freed: ${line(replayBroken)})`);
    const matches = (w, what) => {
      assert(w.readErrors.length === 0, `the daemon could not read the steps (${what}): ${w.readErrors[0]}`);
      assert(w.reads.length > 0 && w.reads.every((l) => /canned/.test(l.result)), `the daemon did not read the steps from GitHub's answer (${what}): ${w.reads.map((l) => l.result).join(', ') || 'no step read'}`);
      const got = w.kids.filter((n) => w.snap[n].run);
      const expected = replay.want;
      assert(got.length === expected.length && got.every((n) => expected.includes(n)), `GitHub's answer makes ${expected.length ? expected.map((n) => `#${n}`).join(', ') : 'no step'} eligible; the daemon took up ${got.length ? got.map((n) => `#${n}`).join(', ') : 'none'} (${what})`);
    };
    clause('PRD-02.R22 clause 1f', 'decided from the tickets themselves, as GitHub answers for them: the daemon reads GitHub\'s own answer for fvermaut/scratch-app #45 and takes up exactly the step tickets that answer makes open, unblocked, unheld and unclaimed', {
      broken: () => matches(replayBroken, `the same answer with #${replayBroken.kids[0]} freed`),
      correct: () => matches(replay, 'GitHub\'s answer, verbatim'),
    });
  }
}

// ============================================================== clause 8 ====
// The clause phase 34 claimed.

function pollWithParkedOccupier(ticket) {
  const root = world();
  const state = ledger([run({ ticket: 7, ...PARKED, branch: 'timone/7-fixture' })]);
  const worldFile = issues(ticket ? [{ ...ticket, comments: WAITING_THREAD }] : []);
  const r = poll({ root, state, worldFile });
  return { r, state };
}

// open and still marked — the run must be left alone
const STILL_LISTED = { number: 7, labels: [{ name: 'timone' }] };
// open, but the mark was taken off
const UNMARKED = { number: 7, labels: [{ name: 'bug' }] };
// closed, still marked — gone from the cycle's listing of open marked tickets
const CLOSED = { number: 7, state: 'CLOSED', labels: [{ name: 'timone' }] };

clause(
  'PRD-02.R22 clause 8a',
  'a ticket closed while a run for it stands in the ledger — that run is cancelled with a reason',
  {
    broken: () => {
      // The ticket is still open and marked, so the run must be left alone and
      // the "it was cancelled" assertion has to go red.
      const { r, state } = pollWithParkedOccupier(STILL_LISTED);
      assertCancelledWithReason(state, r);
    },
    correct: () => {
      // The ticket is closed, so it is gone from the cycle's listing.
      const { r, state } = pollWithParkedOccupier(CLOSED);
      assertCancelledWithReason(state, r);
    },
  },
);

function assertCancelledWithReason(state, r) {
  const run7 = runOf(state, 'fixture#7/1');
  assert(run7 !== undefined, 'the fixture run vanished from the ledger');
  assert(
    run7.status === 'cancelled',
    `the run holding the project is still "${run7.status}" after the poll:\n${r.out}`,
  );
  assert(
    typeof run7.cancellation === 'string' && run7.cancellation.trim().length > 0,
    'the run was cancelled without a reason recorded',
  );
}

clause(
  'PRD-02.R22 clause 8b',
  'a ticket whose mark was removed while a run for it stands in the ledger — that run is cancelled with a reason',
  {
    broken: () => {
      // The mark is still on the ticket, so nothing may be cancelled.
      const { r, state } = pollWithParkedOccupier(STILL_LISTED);
      assertCancelledWithReason(state, r);
    },
    correct: () => {
      const { r, state } = pollWithParkedOccupier(UNMARKED);
      assertCancelledWithReason(state, r);
    },
  },
);

clause(
  'PRD-02.R22 clause 8c',
  'and no session is spawned for it, asserted on the spawn itself rather than on the absence of a log line',
  {
    broken: () => {
      // A marked ticket with nothing in the ledger: the daemon picks it up and
      // starts a session, the recorder sees the agent SDK called, and "no
      // spawn" goes red. This is the transport proof — it shows the recorder
      // is wired to the path a real spawn takes.
      const root = world();
      const state = ledger([]);
      const worldFile = issues([{ number: 7 }]);
      const r = poll({ root, state, worldFile });
      assertNoSpawn(r);
    },
    correct: () => {
      const { r } = pollWithParkedOccupier(CLOSED);
      assertNoSpawn(r);
    },
  },
);

function assertNoSpawn(r) {
  assert(
    r.spawns.length === 0,
    `a session was spawned: ${r.spawns.length} agent-SDK call(s) — first prompt: ${r.spawns[0] ?? ''}`,
  );
}

// ============================================================== clause 7 ====

for (const status of ['queued', 'parked', 'active', 'failed']) {
  clause(
    `PRD-02.R22 clause 7 (${status})`,
    'timone cancel against a run in any state the ledger admits — the chunk ends cancelled carrying a reason',
    {
      broken: () => {
        // No run for that ticket at all: nothing can end cancelled.
        const root = world();
        const state = ledger([run({ ticket: 99, status, branch: 'timone/99-x', stage: 'planning' })]);
        const worldFile = issues([]);
        const r = timone(['cancel', 'fixture#9', '--reason', 'probe: stopping this on purpose'], { root, state, worldFile });
        assertCancelled(state, 'fixture#9/1', r);
      },
      correct: () => {
        const root = world();
        const state = ledger([run({ ticket: 9, status, branch: 'timone/9-x', stage: 'planning' })]);
        const worldFile = issues([]);
        const r = timone(['cancel', 'fixture#9', '--reason', 'probe: stopping this on purpose'], { root, state, worldFile });
        assertCancelled(state, 'fixture#9/1', r);
      },
    },
  );
}

function assertCancelled(state, id, r) {
  const run9 = runOf(state, id);
  assert(run9 !== undefined, `no run ${id} in the ledger:\n${r.out}`);
  assert(run9.status === 'cancelled', `the run is "${run9.status}", not cancelled:\n${r.out}`);
  assert(
    typeof run9.cancellation === 'string' && run9.cancellation.includes('probe: stopping this on purpose'),
    `the reason given on the command line was not recorded: ${JSON.stringify(run9.cancellation)}`,
  );
}

clause(
  'PRD-02.R22 clause 7 (release)',
  'its project is released, and `.timone/state.json` needs no hand-edit for any of it',
  {
    broken: () => {
      // The occupier is not cancelled, so it keeps holding the project and the
      // queued run behind it cannot move.
      const root = world();
      const state = ledger([
        run({ ticket: 9, ...PARKED, branch: 'timone/9-x' }),
        run({ ticket: 10, status: 'queued' }),
      ]);
      const worldFile = issues([{ number: 9, comments: WAITING_THREAD }, { number: 10 }]);
      poll({ root, state, worldFile });
      assertReleased(state);
    },
    correct: () => {
      const root = world();
      const state = ledger([
        run({ ticket: 9, ...PARKED, branch: 'timone/9-x' }),
        run({ ticket: 10, status: 'queued' }),
      ]);
      const worldFile = issues([{ number: 9, comments: WAITING_THREAD }, { number: 10 }]);
      // The command alone, with no hand-edit of the ledger file.
      const before = fs.statSync(state).mtimeMs;
      const c = timone(['cancel', 'fixture#9', '--reason', 'probe: stopping this on purpose'], { root, state, worldFile });
      assert(c.code === 0, `cancel exited ${c.code}:\n${c.out}`);
      assert(fs.statSync(state).mtimeMs !== before, 'the ledger was not written by the command');
      poll({ root, state, worldFile });
      assertReleased(state);
    },
  },
);

function assertReleased(state) {
  const queued = runOf(state, 'fixture#10/1');
  assert(queued !== undefined, 'the queued run vanished');
  assert(
    queued.status !== 'queued',
    'the project was not released: the run queued behind the cancelled one is still queued',
  );
}

// ============================================================== clause 2 ====

clause(
  'PRD-02.R22 clause 2a',
  'a ticket whose current chunk is `failed` — no further chunk is opened, and the ledger still names the failed chunk as the ticket\'s current one',
  {
    broken: () => {
      // The chunk is `done` instead of `failed`: the ticket is still open and
      // marked, so a successor chunk is opened and the assertion goes red.
      const root = world();
      const state = ledger([run({ ticket: 9, status: 'done', branch: 'timone/9-x', stage: 'delivery' })]);
      const worldFile = issues([{ number: 9 }]);
      poll({ root, state, worldFile });
      poll({ root, state, worldFile });
      assertNoSuccessor(state);
    },
    correct: () => {
      const root = world();
      const state = ledger([run({ ticket: 9, status: 'failed', branch: 'timone/9-x', stage: 'planning', failure: 'the session stopped' })]);
      const worldFile = issues([{ number: 9 }]);
      poll({ root, state, worldFile }); // that cycle
      poll({ root, state, worldFile }); // and every later one
      assertNoSuccessor(state);
    },
  },
);

function assertNoSuccessor(state) {
  const rs = readLedger(state).filter((r) => r.ticket === 9);
  assert(
    rs.length === 1,
    `a further chunk was opened: ${rs.map((r) => `${r.id}=${r.status}`).join(', ')}`,
  );
  assert(rs[0].id === 'fixture#9/1', `the ledger no longer names the first chunk: ${rs[0].id}`);
}

clause(
  'PRD-02.R22 clause 2b',
  '`timone retry <project>#<ticket>` re-arms that same chunk in place, at the stage it died, keeping its branch and its sequence number',
  {
    broken: () => {
      // Nothing failed, so there is nothing to re-arm.
      const root = world();
      const state = ledger([run({ ticket: 9, status: 'done', branch: 'timone/9-x', stage: 'delivery' })]);
      const worldFile = issues([{ number: 9 }]);
      const r = timone(['retry', 'fixture#9'], { root, state, worldFile });
      assertReArmed(state, r);
    },
    correct: () => {
      const root = world();
      const state = ledger([run({ ticket: 9, status: 'failed', branch: 'timone/9-x', stage: 'planning', failure: 'the session stopped' })]);
      const worldFile = issues([{ number: 9 }]);
      const r = timone(['retry', 'fixture#9'], { root, state, worldFile });
      assertReArmed(state, r);
    },
  },
);

function assertReArmed(state, r) {
  const rs = readLedger(state).filter((x) => x.ticket === 9);
  assert(rs.length === 1, `retry did not re-arm in place — the ledger now holds ${rs.length} chunks for #9`);
  const only = rs[0];
  assert(only.status !== 'failed' && only.status !== 'done', `the chunk was not re-armed: still "${only.status}"\n${r.out}`);
  assert(only.seq === 1, `the sequence number moved to ${only.seq}`);
  assert(only.branch === 'timone/9-x', `the branch changed to ${only.branch}`);
  assert(only.stage === 'planning', `the stage moved to ${only.stage}, not the one it died at`);
}

// ==================================================== clauses not driven ====
// Printed, never silently skipped. Each names what would be needed.

for (const [id, why] of [
  ['PRD-02.R22 clause 3', 'the breakdown and the one approval — needs a model-driven planning session actually writing the breakdown file'],
  ['PRD-02.R22 clause 4', 'no gate between the breakdown\'s approval and the chunk\'s pull request — needs a chunk built end to end'],
  ['PRD-02.R22 clause 5', 'a merged pull request closing its step ticket — needs a real pull request on a real forge'],
  ['PRD-02.R22 clause 6', 'a queued ticket starting between two chunks of an initiative — needs the initiative and its breakdown, as clause 3 does'],
]) {
  if (!want((id.match(/clause (\d+)/) || [])[1])) continue;
  console.log(`=== ${id} — NOT DRIVEN`);
  console.log(`    ${why}`);
}

for (const run of queue) await run();
finish(`PRD-02.R22 (clauses ${ONLY ? [...ONLY].join(', ') : '1, 2, 7 and 8'})`);
