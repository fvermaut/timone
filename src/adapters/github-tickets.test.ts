import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";

import {
  MACHINE_MARKER,
  MARK_LABEL,
  type TicketingProject,
} from "./ticketing.js";
import { credentialCommandRunner } from "./command-runner.js";
import {
  GitHubTicketingAdapter,
  repoSlug,
  type CommandOptions,
  type CommandRunner,
} from "./github-tickets.js";

const alpha: TicketingProject = {
  name: "scratch-app",
  repoUrl: "https://github.com/fvermaut/scratch-app.git",
};

/** Recorded invocation: the command and its verbatim argument vector. */
interface Invocation {
  command: string;
  args: string[];
}

/**
 * A fake command runner. `responses` is consulted in order: each call pops
 * the next canned stdout. Every invocation is recorded for assertion, and
 * the network is never touched.
 */
function fakeRunner(...responses: string[]): {
  run: CommandRunner;
  calls: Invocation[];
} {
  const calls: Invocation[] = [];
  const queue = [...responses];
  const run: CommandRunner = async (command, args) => {
    calls.push({ command, args });
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(
        `fake runner: unexpected call ${command} ${args.join(" ")}`,
      );
    }
    return next;
  };
  return { run, calls };
}

/** As {@link fakeRunner}, but recording the options each call carried too. */
function fakeRunnerWithOptions(...responses: string[]): {
  run: CommandRunner;
  calls: { command: string; args: string[]; options?: CommandOptions }[];
} {
  const calls: { command: string; args: string[]; options?: CommandOptions }[] =
    [];
  const queue = [...responses];
  const run: CommandRunner = async (command, args, options) => {
    calls.push({ command, args, options });
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(
        `fake runner: unexpected call ${command} ${args.join(" ")}`,
      );
    }
    return next;
  };
  return { run, calls };
}

/** As {@link fakeRunnerWithOptions}, but the last scripted call throws. */
function fakeRunnerFailing(
  ...responses: (string | Error)[]
): { run: CommandRunner; calls: { command: string; args: string[] }[] } {
  const calls: { command: string; args: string[] }[] = [];
  const queue = [...responses];
  const run: CommandRunner = async (command, args) => {
    calls.push({ command, args });
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(
        `fake runner: unexpected call ${command} ${args.join(" ")}`,
      );
    }
    if (next instanceof Error) throw next;
    return next;
  };
  return { run, calls };
}

/** The branch read a merge makes first, to learn the default branch's name. */
function ghBranchesForMerge(): string {
  return JSON.stringify({
    data: {
      repository: {
        defaultBranchRef: { name: "main", target: { oid: "aaaa111" } },
        ref: null,
      },
    },
  });
}

/** A `gh issue list --json …` element as GitHub actually returns it. */
function ghIssue(overrides: Record<string, unknown> = {}): unknown {
  return {
    number: 7,
    title: "the page feels slow",
    body: "when I add many items it takes ages",
    labels: [{ id: "L1", name: MARK_LABEL, description: "", color: "ededed" }],
    url: "https://github.com/fvermaut/scratch-app/issues/7",
    author: { id: "U1", is_bot: false, login: "fvermaut", name: "Francois" },
    createdAt: "2026-08-02T10:00:00Z",
    ...overrides,
  };
}

describe("repoSlug", () => {
  it.each([
    ["https://github.com/fvermaut/scratch-app.git", "fvermaut/scratch-app"],
    ["https://github.com/fvermaut/scratch-app", "fvermaut/scratch-app"],
    ["git@github.com:fvermaut/scratch-app.git", "fvermaut/scratch-app"],
    ["ssh://git@github.com/fvermaut/scratch-app.git", "fvermaut/scratch-app"],
  ])("derives %s → %s", (url, expected) => {
    expect(repoSlug(url)).toBe(expected);
  });

  it("fails loudly on a URL it cannot read as owner/repo", () => {
    expect(() => repoSlug("file:///tmp/local-repo")).toThrow(
      /file:\/\/\/tmp\/local-repo/,
    );
  });
});

describe("listMarkedTickets", () => {
  it("asks gh for open, mark-labelled issues on the project's repo", async () => {
    const { run, calls } = fakeRunner(JSON.stringify([ghIssue()]));
    await new GitHubTicketingAdapter({ run }).listMarkedTickets(alpha);

    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("gh");
    const args = calls[0].args;
    expect(args.slice(0, 2)).toEqual(["issue", "list"]);
    expect(args).toContain("--repo");
    expect(args[args.indexOf("--repo") + 1]).toBe("fvermaut/scratch-app");
    expect(args[args.indexOf("--label") + 1]).toBe(MARK_LABEL);
    expect(args[args.indexOf("--state") + 1]).toBe("open");
  });

  it("maps gh's shape onto tickets, keeping a naive body verbatim", async () => {
    const body =
      "the page feels slow when I add many items\n\nit's really annoying 😩";
    const { run } = fakeRunner(JSON.stringify([ghIssue({ body })]));

    const tickets = await new GitHubTicketingAdapter({ run }).listMarkedTickets(
      alpha,
    );

    expect(tickets).toEqual([
      {
        number: 7,
        title: "the page feels slow",
        body,
        labels: [MARK_LABEL],
        url: "https://github.com/fvermaut/scratch-app/issues/7",
        author: "fvermaut",
        createdAt: "2026-08-02T10:00:00Z",
      },
    ]);
  });

  it("returns an empty list when nothing is marked", async () => {
    const { run } = fakeRunner("[]\n");
    await expect(
      new GitHubTicketingAdapter({ run }).listMarkedTickets(alpha),
    ).resolves.toEqual([]);
  });

  it("orders tickets oldest first regardless of gh's order", async () => {
    const { run } = fakeRunner(
      JSON.stringify([
        ghIssue({ number: 9, createdAt: "2026-08-02T12:00:00Z" }),
        ghIssue({ number: 4, createdAt: "2026-08-01T09:00:00Z" }),
      ]),
    );
    const tickets = await new GitHubTicketingAdapter({ run }).listMarkedTickets(
      alpha,
    );
    expect(tickets.map((ticket) => ticket.number)).toEqual([4, 9]);
  });

  it("refuses to truncate silently at the page limit", async () => {
    const page = [ghIssue({ number: 1 }), ghIssue({ number: 2 })];
    const { run } = fakeRunner(JSON.stringify(page));

    await expect(
      new GitHubTicketingAdapter({ run, pageLimit: 2 }).listMarkedTickets(alpha),
    ).rejects.toThrow(/page limit/i);
  });

  it("accepts a page one short of the limit", async () => {
    const { run } = fakeRunner(JSON.stringify([ghIssue({ number: 1 })]));
    await expect(
      new GitHubTicketingAdapter({ run, pageLimit: 2 }).listMarkedTickets(alpha),
    ).resolves.toHaveLength(1);
  });

  it("fails loudly with the raw payload when gh returns nonsense", async () => {
    const { run } = fakeRunner("not json at all");
    await expect(
      new GitHubTicketingAdapter({ run }).listMarkedTickets(alpha),
    ).rejects.toThrow(/not json at all/);
  });

  it("fails loudly with the raw payload when a field is missing", async () => {
    const payload = JSON.stringify([{ number: 7, title: "no body field" }]);
    const { run } = fakeRunner(payload);
    await expect(
      new GitHubTicketingAdapter({ run }).listMarkedTickets(alpha),
    ).rejects.toThrow(/no body field/);
  });
});

describe("listOpenTickets", () => {
  it("asks gh for every open issue, with no label filter at all", async () => {
    // The discriminating assertion is the absence: `--label` present here
    // would make this listing a second copy of the marked one, and the
    // unmarked ticket ADR-0024 exists for would stay invisible.
    const { run, calls } = fakeRunner(JSON.stringify([ghIssue()]));
    await new GitHubTicketingAdapter({ run }).listOpenTickets(alpha);

    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("gh");
    const args = calls[0].args;
    expect(args.slice(0, 2)).toEqual(["issue", "list"]);
    expect(args).not.toContain("--label");
    expect(args[args.indexOf("--repo") + 1]).toBe("fvermaut/scratch-app");
    expect(args[args.indexOf("--state") + 1]).toBe("open");
  });

  it("returns an unlabelled issue, which the marked listing never would", async () => {
    const { run } = fakeRunner(
      JSON.stringify([ghIssue({ number: 5, labels: [] })]),
    );

    const tickets = await new GitHubTicketingAdapter({ run }).listOpenTickets(
      alpha,
    );

    expect(tickets).toHaveLength(1);
    expect(tickets[0].number).toBe(5);
    expect(tickets[0].labels).toEqual([]);
  });

  it("orders tickets oldest first regardless of gh's order", async () => {
    const { run } = fakeRunner(
      JSON.stringify([
        ghIssue({ number: 9, createdAt: "2026-08-02T12:00:00Z" }),
        ghIssue({ number: 4, createdAt: "2026-08-01T09:00:00Z", labels: [] }),
      ]),
    );
    const tickets = await new GitHubTicketingAdapter({ run }).listOpenTickets(
      alpha,
    );
    expect(tickets.map((ticket) => ticket.number)).toEqual([4, 9]);
  });

  it("refuses to truncate silently at the page limit", async () => {
    // A backlog is precisely where this listing gets large, and a truncated
    // one would introduce Timone to an arbitrary page of it.
    const page = [ghIssue({ number: 1 }), ghIssue({ number: 2 })];
    const { run } = fakeRunner(JSON.stringify(page));

    await expect(
      new GitHubTicketingAdapter({ run, pageLimit: 2 }).listOpenTickets(alpha),
    ).rejects.toThrow(/page limit/i);
  });

  it("fails loudly with the raw payload when gh returns nonsense", async () => {
    const { run } = fakeRunner("not json at all");
    await expect(
      new GitHubTicketingAdapter({ run }).listOpenTickets(alpha),
    ).rejects.toThrow(/not json at all/);
  });
});

describe("getTicket", () => {
  it("reads one issue with its comment thread", async () => {
    const { run, calls } = fakeRunner(
      JSON.stringify(
        ghIssue({
          comments: [
            {
              author: { login: "timone-bot" },
              body: "picked this up",
              createdAt: "2026-08-02T10:05:00Z",
            },
          ],
        }),
      ),
    );

    const thread = await new GitHubTicketingAdapter({ run }).getTicket(alpha, 7);

    expect(calls[0].args.slice(0, 3)).toEqual(["issue", "view", "7"]);
    expect(calls[0].args[calls[0].args.indexOf("--repo") + 1]).toBe(
      "fvermaut/scratch-app",
    );
    expect(thread.number).toBe(7);
    expect(thread.comments).toEqual([
      {
        author: "timone-bot",
        body: "picked this up",
        createdAt: "2026-08-02T10:05:00Z",
        fromTimone: false,
      },
    ]);
  });

  it("reads a thread with no comments as an empty thread", async () => {
    const { run } = fakeRunner(JSON.stringify(ghIssue({ comments: [] })));
    const thread = await new GitHubTicketingAdapter({ run }).getTicket(alpha, 7);
    expect(thread.comments).toEqual([]);
  });

  it("tells its own comments from the human's, whatever the author says", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghIssue({
          comments: [
            {
              author: { login: "fvermaut" },
              body: `${MACHINE_MARKER}\n\n---\n\nPicked this up.`,
              createdAt: "2026-08-02T10:05:00Z",
            },
            {
              author: { login: "fvermaut" },
              body: "it's worse on the archive page",
              createdAt: "2026-08-02T10:10:00Z",
            },
          ],
        }),
      ),
    );

    const thread = await new GitHubTicketingAdapter({ run }).getTicket(alpha, 7);

    // Both comments are authored by the same account — only the marker separates them.
    expect(thread.comments.map((comment) => comment.author)).toEqual([
      "fvermaut",
      "fvermaut",
    ]);
    expect(thread.comments.map((comment) => comment.fromTimone)).toEqual([
      true,
      false,
    ]);
  });

  it("knows its own comment by its author once it has an identity", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghIssue({
          comments: [
            {
              // No marker: written by a stage that posted through the forge
              // rather than through `postComment`.
              author: { login: "timone-agent[bot]" },
              body: "Picked this up.",
              createdAt: "2026-08-02T10:05:00Z",
            },
            {
              author: { login: "fvermaut" },
              body: "it's worse on the archive page",
              createdAt: "2026-08-02T10:10:00Z",
            },
          ],
        }),
      ),
    );

    const thread = await new GitHubTicketingAdapter({
      run,
      machineLogin: "timone-agent[bot]",
    }).getTicket(alpha, 7);

    expect(thread.comments.map((comment) => comment.fromTimone)).toEqual([
      true,
      false,
    ]);
  });

  it("knows the same bot under either spelling the forge uses for it", async () => {
    // GitHub renders one identity two ways, and this adapter reads both
    // surfaces: GraphQL — which `gh --json` speaks — answers `timone-agent`,
    // while REST answers `timone-agent[bot]`. Watched on `fvermaut/scratch-app`
    // on 2026-08-22. A comparison against one spelling silently fails to
    // recognise half of Timone's own comments.
    const { run } = fakeRunner(
      JSON.stringify(
        ghIssue({
          comments: [
            {
              author: { login: "timone-agent" },
              body: "Read on the GraphQL surface.",
              createdAt: "2026-08-02T10:05:00Z",
            },
            {
              author: { login: "timone-agent[bot]" },
              body: "Read on the REST surface.",
              createdAt: "2026-08-02T10:06:00Z",
            },
            {
              author: { login: "timone-agent-helper" },
              body: "A different account whose name merely starts the same.",
              createdAt: "2026-08-02T10:07:00Z",
            },
          ],
        }),
      ),
    );

    const thread = await new GitHubTicketingAdapter({
      run,
      machineLogin: "timone-agent[bot]",
    }).getTicket(alpha, 7);

    expect(thread.comments.map((comment) => comment.fromTimone)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("keeps the marker fallback, so history written under a borrowed login still reads right", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghIssue({
          comments: [
            {
              // Every comment Timone wrote before it had an identity is
              // authored by fvermaut. Losing them would make a whole backlog
              // of the machine's own questions read as the human's answers.
              author: { login: "fvermaut" },
              body: `${MACHINE_MARKER}\n\n---\n\nPicked this up.`,
              createdAt: "2026-08-02T10:05:00Z",
            },
            {
              author: { login: "fvermaut" },
              body: "it's worse on the archive page",
              createdAt: "2026-08-02T10:10:00Z",
            },
          ],
        }),
      ),
    );

    const thread = await new GitHubTicketingAdapter({
      run,
      machineLogin: "timone-agent[bot]",
    }).getTicket(alpha, 7);

    expect(thread.comments.map((comment) => comment.fromTimone)).toEqual([
      true,
      false,
    ]);
  });
});

describe("postComment", () => {
  it("marks every comment as the machine's, above the body", async () => {
    const { run, calls } = fakeRunner("");
    const body = "Picked this up.\n\n**What I need from you:** nothing yet.";

    await new GitHubTicketingAdapter({ run }).postComment(alpha, 7, body);

    expect(calls[0].args.slice(0, 3)).toEqual(["issue", "comment", "7"]);
    const posted = calls[0].args[calls[0].args.indexOf("--body") + 1];
    expect(posted.startsWith(MACHINE_MARKER)).toBe(true);
    expect(posted).toContain(body);
    expect(posted.trimEnd().endsWith("nothing yet.")).toBe(true);
    expect(calls[0].args[calls[0].args.indexOf("--repo") + 1]).toBe(
      "fvermaut/scratch-app",
    );
  });

  it("does not stack a second marker on an already-marked body", async () => {
    const { run, calls } = fakeRunner("");
    const body = `${MACHINE_MARKER}\n\n---\n\nalready marked`;

    await new GitHubTicketingAdapter({ run }).postComment(alpha, 7, body);

    const posted = calls[0].args[calls[0].args.indexOf("--body") + 1];
    expect(posted).toBe(body);
    expect(posted.split(MACHINE_MARKER)).toHaveLength(2);
  });
});

describe("applyLabel", () => {
  it("adds the label to the issue", async () => {
    const { run, calls } = fakeRunner("");
    await new GitHubTicketingAdapter({ run }).applyLabel(alpha, 7, "triage:bug");

    expect(calls[0].args.slice(0, 3)).toEqual(["issue", "edit", "7"]);
    expect(calls[0].args[calls[0].args.indexOf("--add-label") + 1]).toBe(
      "triage:bug",
    );
  });
});

/** One `blockedBy` node, as gh returns it — its own state, and its own repo. */
function ghDependency(
  number: number,
  state: "OPEN" | "CLOSED",
  repo = "fvermaut/scratch-app",
): unknown {
  return {
    id: `I_${number}`,
    number,
    state,
    title: `whatever #${number} is`,
    url: `https://github.com/${repo}/issues/${number}`,
  };
}

/**
 * One child of the initiative as GraphQL's `subIssues` answers it: labels,
 * assignees and dependencies each as a counted connection. The shape was
 * checked against `fvermaut/scratch-app` #45 on 2026-11-30.
 */
function ghStepNode(overrides: Record<string, unknown> = {}): unknown {
  return {
    number: 51,
    title: "The ledger learns steps",
    body: "when I add many items it takes ages",
    url: "https://github.com/fvermaut/scratch-app/issues/51",
    state: "OPEN",
    labels: { totalCount: 1, nodes: [{ name: MARK_LABEL }] },
    assignees: { totalCount: 0, nodes: [] },
    blockedBy: { totalCount: 0, nodes: [] },
    ...overrides,
  };
}

/** The whole GraphQL answer: the initiative's children, and how many it has. */
function ghSubIssues(nodes: unknown[], totalCount = nodes.length): unknown {
  return {
    data: { repository: { issue: { subIssues: { totalCount, nodes } } } },
  };
}

/** The parent every step in these tests hangs from. */
const INITIATIVE = 50;

describe("listSteps", () => {
  /**
   * One call, to the initiative itself (timone#267). Listing every issue in
   * the repository and picking out the children stopped at 200 issues, and
   * ivtrends has more than that.
   */
  it("reads the children from the initiative in one GraphQL call", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      JSON.stringify(ghSubIssues([])),
    );

    await new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE);

    expect(calls).toHaveLength(1);
    const { command, args, options } = calls[0];
    expect(command).toBe("gh");
    expect(args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(args[args.indexOf("number=50") - 1]).toBe("-F");
    expect(args).toContain("owner=fvermaut");
    expect(args).toContain("name=scratch-app");
    const query = args.find((arg) => arg.startsWith("query=")) ?? "";
    for (const field of [
      "subIssues",
      "state",
      "labels",
      "assignees",
      "blockedBy",
    ]) {
      expect(query).toContain(field);
    }
    expect(options).toEqual({ repository: "fvermaut/scratch-app" });
    expect(
      calls.some((c) => c.args.includes("issue") && c.args.includes("list")),
    ).toBe(false);
  });

  /**
   * The repository's size is no obstacle (timone#267). The page limit is for
   * listing a repository's issues; an initiative's children are not such a
   * list, so a repository with more issues than the limit still has its
   * steps read.
   */
  it("returns every child even when there are more than the page limit", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({ number: 51 }),
          ghStepNode({ number: 52 }),
          ghStepNode({ number: 53 }),
        ]),
      ),
    );

    const steps = await new GitHubTicketingAdapter({
      run,
      pageLimit: 2,
    }).listSteps(alpha, INITIATIVE);

    expect(steps.map((s) => s.number)).toEqual([51, 52, 53]);
  });

  /**
   * A short page of children is refused. The missing child could be the one
   * that should run next, so choosing from what came back could start the
   * wrong step.
   */
  it("refuses an answer that holds fewer children than the initiative has", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([ghStepNode({ number: 51 }), ghStepNode({ number: 52 })], 3),
      ),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE),
    ).rejects.toThrow(/#50.*truncated/);
  });

  /**
   * A short page of labels is refused. The hold is a label, so a child whose
   * labels came back short could be held and still read as free.
   */
  it("refuses a child whose labels came back short, naming it", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({ number: 51 }),
          ghStepNode({
            number: 52,
            labels: { totalCount: 2, nodes: [{ name: MARK_LABEL }] },
          }),
        ]),
      ),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE),
    ).rejects.toThrow("#52");
  });

  /**
   * The same for assignees: a person who took a child shows only there, so a
   * child whose assignees came back short could be taken and still read as
   * free.
   */
  it("refuses a child whose assignees came back short, naming it", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({ number: 51 }),
          ghStepNode({
            number: 53,
            assignees: { totalCount: 2, nodes: [{ login: "fvermaut" }] },
          }),
        ]),
      ),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE),
    ).rejects.toThrow("#53");
  });

  /** A number that is not an issue has no steps, and says so by its number. */
  it("refuses an initiative that is not an issue", async () => {
    const { run } = fakeRunner(
      JSON.stringify({ data: { repository: { issue: null } } }),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE),
    ).rejects.toThrow("#50 is not an issue");
  });

  /**
   * (1) The breakdown's order, not the tracker's. 29c opens the step tickets
   * in the order the human approved, so ascending number *is* that order —
   * whereas the tracker's own order of the children can be changed by hand.
   */
  it("returns the children in the breakdown's order, not the tracker's", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({ number: 53 }),
          ghStepNode({ number: 51 }),
          ghStepNode({ number: 52 }),
        ]),
      ),
    );

    const steps = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(steps.map((s) => s.number)).toEqual([51, 52, 53]);
  });

  /** (2) No dependency at all is unblocked — not malformed, not incomplete. */
  it("reads a child with no dependencies as free", async () => {
    const { run } = fakeRunner(JSON.stringify(ghSubIssues([ghStepNode()])));

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.blockedBy).toEqual([]);
    expect(step.dependenciesIncomplete).toBe(false);
    expect(step.bodyDependencyLine).toBeUndefined();
  });

  /**
   * (3) A dependency list the tracker counted but did not hand over. The step
   * waits on something nobody can name, and saying so is the whole point: a
   * step that should have been held back and was not is the failure mode
   * ADR-0040 names as the one to watch.
   */
  it("reports an incomplete dependency list rather than reading it as free", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({
            blockedBy: { totalCount: 2, nodes: [ghDependency(49, "CLOSED")] },
          }),
        ]),
      ),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.dependenciesIncomplete).toBe(true);
  });

  /**
   * (4) The body line is read and refused, never parsed. A human following
   * the wayfinding skill's prose writes one in good faith; the machine says
   * it saw it and does not respect it, rather than walking straight past a
   * dependency they thought they had declared.
   */
  it("reports a `Blocked by:` line in the body without acting on it", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({ body: "does the thing\n\nBlocked by: #49, #48\n" }),
        ]),
      ),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.bodyDependencyLine).toBe("Blocked by: #49, #48");
    expect(step.blockedBy).toEqual([]);
  });

  /**
   * (5) The machine's hold, on the label. An implementation that reads the
   * assignees alone sees nothing here and reports the step as free — and then
   * the daemon rebuilds work that was deliberately stopped, with every call
   * succeeding.
   */
  it("reads a child carrying the hold label as held", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({
            labels: {
              totalCount: 2,
              nodes: [{ name: MARK_LABEL }, { name: "timone:held" }],
            },
          }),
        ]),
      ),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.labels).toEqual([MARK_LABEL, "timone:held"]);
  });

  /** (6) A human's takeover, on the other field. Both halves or neither. */
  it("reads a child assigned to a person as claimed by that person", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({
            assignees: { totalCount: 1, nodes: [{ login: "fvermaut" }] },
          }),
        ]),
      ),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.assignees).toEqual(["fvermaut"]);
  });

  it("carries a closed child, and its state, rather than hiding it", async () => {
    const { run } = fakeRunner(
      JSON.stringify(ghSubIssues([ghStepNode({ state: "CLOSED" })])),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.state).toBe("closed");
  });

  /**
   * A dependency's number says nothing about which repository it lives in —
   * `timone#8` and `scratch-app#8` are the same number — so its own state
   * travels with it and no number is ever looked up.
   */
  it("keeps a dependency's own state, including one in another repository", async () => {
    const { run } = fakeRunner(
      JSON.stringify(
        ghSubIssues([
          ghStepNode({
            blockedBy: {
              totalCount: 2,
              nodes: [
                ghDependency(8, "OPEN", "fvermaut/timone"),
                ghDependency(49, "CLOSED"),
              ],
            },
          }),
        ]),
      ),
    );

    const [step] = await new GitHubTicketingAdapter({ run }).listSteps(
      alpha,
      INITIATIVE,
    );

    expect(step.blockedBy).toEqual([
      {
        number: 8,
        url: "https://github.com/fvermaut/timone/issues/8",
        open: true,
      },
      {
        number: 49,
        url: "https://github.com/fvermaut/scratch-app/issues/49",
        open: false,
      },
    ]);
    expect(step.dependenciesIncomplete).toBe(false);
  });

  it("reaches no network", async () => {
    const { run, calls } = fakeRunner(JSON.stringify(ghSubIssues([ghStepNode()])));

    await new GitHubTicketingAdapter({ run }).listSteps(alpha, INITIATIVE);

    expect(calls.every((c) => c.command === "gh")).toBe(true);
  });
});

describe("the writes that open an initiative's steps", () => {
  it("creates a step as a child of its initiative, in one call", async () => {
    const { run, calls } = fakeRunner(
      "https://github.com/fvermaut/scratch-app/issues/51\n",
    );

    const number = await new GitHubTicketingAdapter({ run }).createStep(
      alpha,
      INITIATIVE,
      { title: "The ledger learns steps", body: "does the thing" },
    );

    expect(number).toBe(51);
    expect(calls[0].args).toEqual([
      "issue",
      "create",
      "--repo",
      "fvermaut/scratch-app",
      "--title",
      "The ledger learns steps",
      "--body",
      "does the thing",
      "--label",
      MARK_LABEL,
      "--parent",
      String(INITIATIVE),
    ]);
  });

  /**
   * A step is born carrying neither half of a claim. A step born held, or
   * born assigned, is one the frontier never returns — and fourteen of them
   * is an initiative that never starts.
   */
  it("creates a step carrying neither the hold label nor an assignee", async () => {
    const { run, calls } = fakeRunner(
      "https://github.com/fvermaut/scratch-app/issues/51\n",
    );

    await new GitHubTicketingAdapter({ run }).createStep(alpha, INITIATIVE, {
      title: "The ledger learns steps",
      body: "does the thing",
    });

    expect(calls[0].args).not.toContain("timone:held");
    expect(calls[0].args).not.toContain("--assignee");
    expect(calls[0].args[calls[0].args.indexOf("--body") + 1]).toBe("does the thing");
  });

  it("refuses a create whose answer is not an issue url", async () => {
    const { run } = fakeRunner("something went sideways\n");

    await expect(
      new GitHubTicketingAdapter({ run }).createStep(alpha, INITIATIVE, {
        title: "The ledger learns steps",
        body: "does the thing",
      }),
    ).rejects.toThrow(/issue url/i);
  });

  it("declares a dependency as the native relation", async () => {
    const { run, calls } = fakeRunner("");

    await new GitHubTicketingAdapter({ run }).blockStep(alpha, 52, 51);

    expect(calls[0].args).toEqual([
      "issue",
      "edit",
      "52",
      "--repo",
      "fvermaut/scratch-app",
      "--add-blocked-by",
      "51",
    ]);
  });

  it("rewrites an initiative's body into the map of its steps", async () => {
    const { run, calls } = fakeRunner("");

    await new GitHubTicketingAdapter({ run }).setTicketBody(
      alpha,
      INITIATIVE,
      "1. #51\n2. #52",
    );

    expect(calls[0].args).toEqual([
      "issue",
      "edit",
      String(INITIATIVE),
      "--repo",
      "fvermaut/scratch-app",
      "--body",
      "1. #51\n2. #52",
    ]);
  });

  it("creates the hold label when it is missing", async () => {
    const { run, calls } = fakeRunner("");

    await new GitHubTicketingAdapter({ run }).ensureLabel(
      alpha,
      "timone:held",
      "Timone stopped this step and will not take it up again",
    );

    expect(calls[0].args.slice(0, 4)).toEqual([
      "label",
      "create",
      "timone:held",
      "--repo",
    ]);
  });

  /**
   * `gh label create` fails on a duplicate, and a label that already exists is
   * the ordinary case on every run after the first. Swallowing that one
   * failure is the create-or-ignore this slice's idempotence needs; any other
   * failure still travels.
   */
  it("treats a label that already exists as done, not as a failure", async () => {
    const run: CommandRunner = async () => {
      throw new Error("failed to create label: already exists");
    };

    await expect(
      new GitHubTicketingAdapter({ run }).ensureLabel(alpha, "timone:held"),
    ).resolves.toBeUndefined();
  });

  it("lets any other label failure travel", async () => {
    const run: CommandRunner = async () => {
      throw new Error("HTTP 403: Resource not accessible by integration");
    };

    await expect(
      new GitHubTicketingAdapter({ run }).ensureLabel(alpha, "timone:held"),
    ).rejects.toThrow(/403/);
  });
});

describe("readBranches — branch state comes from the forge, not from a checkout", () => {
  /** GraphQL's answer shape for a repository with the named branch present. */
  function ghBranches(
    overrides: {
      defaultBranchRef?: unknown;
      ref?: unknown;
    } = {},
  ): string {
    return JSON.stringify({
      data: {
        repository: {
          defaultBranchRef:
            "defaultBranchRef" in overrides
              ? overrides.defaultBranchRef
              : { name: "main", target: { oid: "aaaa111" } },
          ref: "ref" in overrides ? overrides.ref : { target: { oid: "bbbb222" } },
        },
      },
    });
  }

  it("answers a known branch with its tip", async () => {
    const { run } = fakeRunner(ghBranches());

    const state = await new GitHubTicketingAdapter({ run }).readBranches(
      alpha,
      "timone/7-execute",
    );

    expect(state.head).toBe("bbbb222");
  });

  it("answers the default branch and its tip", async () => {
    const { run } = fakeRunner(ghBranches());

    const state = await new GitHubTicketingAdapter({ run }).readBranches(alpha);

    expect(state.defaultBranch).toBe("main");
    expect(state.defaultHead).toBe("aaaa111");
  });

  it("answers an absent branch with no tip, and does not call that an error", async () => {
    // The distinction this preserves: "no branch yet" is how the daemon
    // detects that a stage produced nothing. A thrown error here would take
    // the run down instead.
    const { run } = fakeRunner(ghBranches({ ref: null }));

    const state = await new GitHubTicketingAdapter({ run }).readBranches(
      alpha,
      "timone/7-execute",
    );

    expect(state.head).toBeUndefined();
    expect(state.defaultBranch).toBe("main");
  });

  it("answers a repository with no commits at all without inventing a tip", async () => {
    const { run } = fakeRunner(ghBranches({ defaultBranchRef: null, ref: null }));

    const state = await new GitHubTicketingAdapter({ run }).readBranches(alpha);

    expect(state.defaultHead).toBeUndefined();
    expect(state.head).toBeUndefined();
  });

  it("reports a transport failure, and never renders one as an absent branch", async () => {
    // This is the case the whole seam exists to keep honest. A stage that did
    // its work, reported as having done none, is a run that stops silently and
    // a human told nothing happened.
    const run: CommandRunner = async () => {
      throw new Error("gh api graphql failed after 3 attempts: ECONNRESET");
    };

    await expect(
      new GitHubTicketingAdapter({ run }).readBranches(alpha, "timone/7-execute"),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("reports an answer it cannot read, rather than treating it as no branch", async () => {
    const { run } = fakeRunner("not json at all");

    await expect(
      new GitHubTicketingAdapter({ run }).readBranches(alpha, "timone/7-execute"),
    ).rejects.toThrow(/unparseable/);
  });

  it("names the repository, so the credential it runs under is scoped to it", async () => {
    const { run, calls } = fakeRunnerWithOptions(ghBranches());

    await new GitHubTicketingAdapter({ run }).readBranches(
      alpha,
      "timone/7-execute",
    );

    expect(calls[0].options?.repository).toBe("fvermaut/scratch-app");
  });

  it("asks for the branch as a fully qualified ref", async () => {
    const { run, calls } = fakeRunnerWithOptions(ghBranches());

    await new GitHubTicketingAdapter({ run }).readBranches(
      alpha,
      "timone/7-execute",
    );

    expect(calls[0].args).toContain("ref=refs/heads/timone/7-execute");
  });

  it("does not ask for a branch when none was named", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      ghBranches({ ref: null }),
    );

    await new GitHubTicketingAdapter({ run }).readBranches(alpha);

    expect(calls[0].args.join(" ")).not.toContain("refs/heads/undefined");
  });
});

describe("mergeIntoDefault — the one merge with no pull request, done on the forge", () => {
  /** What GitHub answers for a merge it made. */
  const created = JSON.stringify({
    sha: "cccc333",
    commit: { message: "Merge branch 'timone/7-slow'" },
  });

  it("reports a clean merge, and says what it merged into", async () => {
    const { run } = fakeRunner(ghBranchesForMerge(), created);

    const outcome = await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(outcome).toEqual({ merged: true, into: "main" });
  });

  it("reports a merge that had already happened as done, not as a failure", async () => {
    // GitHub answers 204 with an empty body when there is nothing to merge.
    // Failing the run here would stop a chunk whose work is already on the
    // default branch — the run would be told to redo what it had done.
    const { run } = fakeRunner(ghBranchesForMerge(), "");

    const outcome = await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(outcome).toEqual({ merged: true, into: "main", alreadyThere: true });
  });

  it("reports a conflict as a conflict, and names it as one", async () => {
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error("gh api repos/... failed: gh: Merge conflict (HTTP 409)"),
    );

    const outcome = await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(outcome.merged).toBe(false);
    expect(outcome).toMatchObject({ conflict: true });
  });

  it("reports any other refusal as a refusal, carrying what the forge said", async () => {
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error("gh api repos/... failed: gh: Not Found (HTTP 404)"),
    );

    const outcome = await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(outcome.merged).toBe(false);
    expect(outcome).not.toMatchObject({ conflict: true });
    if (!outcome.merged) expect(outcome.reason).toContain("404");
  });

  it("lets a dropped connection through as an error, never as a refusal to merge", async () => {
    // A refusal goes on a ticket and stops the run for a reason the human can
    // act on. A connection that dropped is not that, and dressing it up as one
    // would tell the reader the merge was declined when nobody ever asked.
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error("gh api repos/... failed after 3 attempts: ECONNRESET"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).mergeIntoDefault(
        alpha,
        "timone/7-slow",
        "the approved breakdown",
      ),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("merges into the default branch the forge names, not a guessed one", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      JSON.stringify({
        data: {
          repository: {
            defaultBranchRef: { name: "trunk", target: { oid: "aaaa111" } },
            ref: null,
          },
        },
      }),
      created,
    );

    await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(calls[1].args).toContain("base=trunk");
    expect(calls[1].args).toContain("head=timone/7-slow");
  });

  it("opens no pull request — that is the whole point of this path", async () => {
    const { run, calls } = fakeRunnerWithOptions(ghBranchesForMerge(), created);

    await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(calls.some((call) => call.args.includes("pr"))).toBe(false);
  });

  it("names the repository, so the credential it runs under is scoped to it", async () => {
    const { run, calls } = fakeRunnerWithOptions(ghBranchesForMerge(), created);

    await new GitHubTicketingAdapter({ run }).mergeIntoDefault(
      alpha,
      "timone/7-slow",
      "the approved breakdown",
    );

    expect(calls[1].options?.repository).toBe("fvermaut/scratch-app");
  });
});

describe("reading a branch's files from the forge", () => {
  function ghBlob(text: string | null): string {
    return JSON.stringify({
      data: { repository: { object: text === null ? null : { text } } },
    });
  }

  function ghTree(entries: { name: string; type: string }[] | null): string {
    return JSON.stringify({
      data: { repository: { object: entries === null ? null : { entries } } },
    });
  }

  it("answers a file's content on the branch that carries it", async () => {
    const { run } = fakeRunner(ghBlob("> **Status:** Complete\n"));

    const text = await new GitHubTicketingAdapter({ run }).readFile(
      alpha,
      "timone/7-execute",
      "doc/plans/phases/phase-03.md",
    );

    expect(text).toBe("> **Status:** Complete\n");
  });

  it("answers undefined for a file the branch does not carry", async () => {
    const { run } = fakeRunner(ghBlob(null));

    const text = await new GitHubTicketingAdapter({ run }).readFile(
      alpha,
      "timone/7-execute",
      "doc/plans/phases/phase-03.md",
    );

    expect(text).toBeUndefined();
  });

  it("reports a dropped connection instead of calling the file absent", async () => {
    const run: CommandRunner = async () => {
      throw new Error("gh api graphql failed after 3 attempts: ECONNRESET");
    };

    await expect(
      new GitHubTicketingAdapter({ run }).readFile(alpha, "b", "some/path.md"),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("lists the files directly under a directory, as repository paths", async () => {
    const { run } = fakeRunner(
      ghTree([
        { name: "phase-03.md", type: "blob" },
        { name: "phase-04.md", type: "blob" },
        { name: "reports", type: "tree" },
      ]),
    );

    const files = await new GitHubTicketingAdapter({ run }).listFiles(
      alpha,
      "timone/7-execute",
      "doc/plans/phases",
    );

    // Directories are not files, and the paths are the ones that identify a
    // file whichever branch it was read from.
    expect(files).toEqual([
      "doc/plans/phases/phase-03.md",
      "doc/plans/phases/phase-04.md",
    ]);
  });

  it("lists the repository root without putting a slash in front of every path", async () => {
    // Found on 2026-08-22 by asking for the root and getting `/compose.yaml`
    // back — a path that matches nothing and made `scratch-app` look as
    // though it committed no compose file. The root is a real thing to ask
    // for: a compose file lives there.
    const { run } = fakeRunner(
      ghTree([
        { name: "compose.yaml", type: "blob" },
        { name: "doc", type: "tree" },
      ]),
    );

    const files = await new GitHubTicketingAdapter({ run }).listFiles(
      alpha,
      "main",
      "",
    );

    expect(files).toEqual(["compose.yaml"]);
  });

  it("treats \".\" as the root too, since that is what a caller writes", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      ghTree([{ name: "compose.yaml", type: "blob" }]),
    );

    const files = await new GitHubTicketingAdapter({ run }).listFiles(
      alpha,
      "main",
      ".",
    );

    expect(files).toEqual(["compose.yaml"]);
    // And it asks for the root the way the forge spells it, which is with
    // nothing after the colon. `main:.` matches nothing and answers null,
    // which reads as "the branch has no such directory".
    expect(calls[0].args).toContain("expression=main:");
  });

  it("answers undefined for a directory the branch does not carry", async () => {
    const { run } = fakeRunner(ghTree(null));

    const files = await new GitHubTicketingAdapter({ run }).listFiles(
      alpha,
      "timone/7-execute",
      "doc/plans/phases",
    );

    expect(files).toBeUndefined();
  });

  it("asks for the path as a branch-qualified expression", async () => {
    const { run, calls } = fakeRunnerWithOptions(ghBlob("x"));

    await new GitHubTicketingAdapter({ run }).readFile(
      alpha,
      "timone/7-execute",
      "doc/plans/phases/phase-03.md",
    );

    expect(calls[0].args).toContain(
      "expression=timone/7-execute:doc/plans/phases/phase-03.md",
    );
    expect(calls[0].options?.repository).toBe("fvermaut/scratch-app");
  });
});

describe("every call this adapter makes can be scoped to a repository", () => {
  /**
   * ✏ Written 2026-08-22, after the first real daemon run refused its own
   * comment update.
   *
   * The claim that "every `gh` invocation passes `--repo`" came from grepping
   * for `--repo` and finding what it looked for. Four `gh api` call sites name
   * their repository in the **path** instead, and the credential runner could
   * not see them — so the daemon could not say where a ticket stood.
   *
   * This drives **every method on the port**, collects the argument vector
   * each one actually builds, and pushes every vector back through the real
   * credential runner. A call the runner cannot scope fails here, by name,
   * instead of in a daemon log at the worst moment.
   */
  const project: TicketingProject = alpha;

  /** Enough of a canned answer for each method to reach its `gh` call. */
  function answers(): string {
    return JSON.stringify({
      data: {
        repository: {
          defaultBranchRef: { name: "main", target: { oid: "aaa" } },
          ref: null,
          object: null,
        },
      },
      number: 7,
      title: "t",
      body: "b",
      labels: [],
      url: "https://github.com/fvermaut/scratch-app/issues/7",
      author: { login: "fvermaut" },
      createdAt: "2026-08-02T10:00:00Z",
      comments: [],
      reviews: [],
      state: "OPEN",
      headRefOid: "aaa",
      assignees: [],
      blockedBy: { nodes: [], totalCount: 0 },
    });
  }

  async function vectorsFromEveryMethod(): Promise<
    { args: string[]; options?: CommandOptions }[]
  > {
    const vectors: { args: string[]; options?: CommandOptions }[] = [];
    const run: CommandRunner = async (_command, args, options) => {
      vectors.push({ args, options });
      return answers();
    };
    const adapter = new GitHubTicketingAdapter({ run });

    // Every method on the port. A new one that forgets its scope shows up
    // here as a compile error first, and as a failure second.
    const calls: (() => Promise<unknown>)[] = [
      () => adapter.readBranches(project, "b"),
      () => adapter.readFile(project, "b", "p.md"),
      () => adapter.listFiles(project, "b", "doc"),
      () => adapter.mergeIntoDefault(project, "b", "m"),
      () => adapter.listMarkedTickets(project),
      () => adapter.listOpenTickets(project),
      () => adapter.listSteps(project, 7),
      () => adapter.createStep(project, 7, { title: "t", body: "b" }),
      () => adapter.blockStep(project, 8, 7),
      () => adapter.setTicketBody(project, 7, "b"),
      () => adapter.ensureLabel(project, "timone:held", "d"),
      () => adapter.getTicket(project, 7),
      () => adapter.postComment(project, 7, "hello"),
      () => adapter.closeTicket(project, 7, "completed"),
      () => adapter.findPullRequest(project, "b"),
      () => adapter.getPullRequestThread(project, 9),
      () => adapter.applyLabel(project, 7, "timone:held"),
      () => adapter.postPullRequestComment(project, 9, "hi"),
      () => adapter.upsertPullRequestComment(project, 9, "📌", "hi"),
      () => adapter.removeLabel(project, 7, "timone:held"),
      () => adapter.createIssue(project, { title: "t", body: "b", labels: ["bug"] }),
      () => adapter.getPullRequestBody(project, 9),
      () => adapter.listPullRequestFiles(project, 9),
      () => adapter.setPullRequestBody(project, 9, "b"),
      () => adapter.aheadOfDefault(project, "b"),
      () => adapter.behindDefault(project, "b"),
      () => adapter.branchHolds(project, "b", "abc1234"),
    ];

    for (const call of calls) {
      // A method that throws on the canned answer still recorded its vector,
      // which is all this test reads.
      await call().catch(() => undefined);
    }
    return vectors;
  }

  it("names a repository in every argument vector it builds", async () => {
    const vectors = await vectorsFromEveryMethod();
    expect(vectors.length).toBeGreaterThan(15);

    // Both routes count, because both are how the adapter scopes a call: the
    // repository in the arguments, or declared in the options for a `gh api
    // graphql` call whose vector cannot carry one.
    const unscoped: string[] = [];
    for (const { args, options } of vectors) {
      const run = credentialCommandRunner({
        credentials: { async tokenFor() { return "ghs_x"; } },
        run: async () => "",
      });
      await run("gh", args, options).catch((error: unknown) => {
        if (/names no repository/.test(String(error))) {
          unscoped.push(args.join(" ").slice(0, 90));
        }
      });
    }

    expect(unscoped, `unscoped:\n${unscoped.join("\n")}`).toEqual([]);
  });
});

describe("the forge calls the runner needs", () => {
  it("takes a label off an issue", async () => {
    const { run, calls } = fakeRunner("");

    await new GitHubTicketingAdapter({ run }).removeLabel(
      alpha,
      7,
      "timone:held",
    );

    expect(calls[0].args).toEqual([
      "issue",
      "edit",
      "7",
      "--repo",
      "fvermaut/scratch-app",
      "--remove-label",
      "timone:held",
    ]);
  });

  it("opens an issue with each label as its own argument, and answers its number", async () => {
    const { run, calls } = fakeRunner(
      "https://github.com/fvermaut/scratch-app/issues/88\n",
    );

    const number = await new GitHubTicketingAdapter({ run }).createIssue(alpha, {
      title: "The fix round on #7 found a fault in Timone",
      body: "The check stopped because the forge refused a call.",
      labels: ["bug", "live-gate"],
    });

    expect(number).toBe(88);
    expect(calls[0].args).toEqual([
      "issue",
      "create",
      "--repo",
      "fvermaut/scratch-app",
      "--title",
      "The fix round on #7 found a fault in Timone",
      "--body",
      "The check stopped because the forge refused a call.",
      "--label",
      "bug",
      "--label",
      "live-gate",
    ]);
    expect(calls[0].args[calls[0].args.indexOf("--body") + 1]).toBe(
      "The check stopped because the forge refused a call.",
    );
    expect(calls[0].args).not.toContain("--assignee");
  });

  it("reads a pull request's body as it stands on the forge", async () => {
    const body =
      "<!-- timone:departures -->\n**Not checked.** Reason: a spelling fix.\n" +
      "<!-- /timone:departures -->\n\nCloses #7";
    const { run, calls } = fakeRunner(JSON.stringify({ body }));

    const read = await new GitHubTicketingAdapter({ run }).getPullRequestBody(
      alpha,
      9,
    );

    expect(read).toBe(body);
    expect(calls[0].args).toEqual([
      "pr",
      "view",
      "9",
      "--repo",
      "fvermaut/scratch-app",
      "--json",
      "body",
    ]);
  });

  it("lists the paths of the files a pull request changes (ADR-0065 D3)", async () => {
    // `gh pr view --json files` gives each file with its line counts; only
    // the path is read.
    const { run, calls } = fakeRunner(
      JSON.stringify({
        files: [
          { path: "src/daemon/runs.ts", additions: 40, deletions: 3 },
          { path: "src/runner/actions.ts", additions: 12, deletions: 0 },
        ],
      }),
    );

    const files = await new GitHubTicketingAdapter({ run }).listPullRequestFiles(alpha, 9);

    expect(files).toEqual(["src/daemon/runs.ts", "src/runner/actions.ts"]);
    expect(calls[0].args).toEqual([
      "pr",
      "view",
      "9",
      "--repo",
      "fvermaut/scratch-app",
      "--json",
      "files",
    ]);
  });

  it("lets a forge failure travel when it lists a pull request's files, and never answers an empty list for it", async () => {
    const { run } = fakeRunnerFailing(
      new Error("gh pr view 9 failed after 3 attempts: ECONNRESET"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).listPullRequestFiles(alpha, 9),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("counts the commits on a branch that the default branch the forge names does not have", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      JSON.stringify({
        data: {
          repository: {
            defaultBranchRef: { name: "trunk", target: { oid: "aaaa111" } },
            ref: null,
          },
        },
      }),
      "3\n",
    );

    const ahead = await new GitHubTicketingAdapter({ run }).aheadOfDefault(
      alpha,
      "timone/7-slow",
    );

    expect(ahead).toBe(3);
    expect(calls[1].args).toEqual([
      "api",
      "repos/fvermaut/scratch-app/compare/trunk...timone/7-slow",
      "--jq",
      ".ahead_by",
    ]);
    expect(calls[1].options?.repository).toBe("fvermaut/scratch-app");
  });

  it("answers undefined for a branch the forge does not know, and does not call that an error", async () => {
    // What `gh api` says, word for word, when the compare names a branch that
    // does not exist (read from fvermaut/timone on 2026-09-27).
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error(
        "gh api repos/fvermaut/scratch-app/compare/main...timone/7-slow --jq .ahead_by failed: gh: Not Found (HTTP 404)",
      ),
    );

    const ahead = await new GitHubTicketingAdapter({ run }).aheadOfDefault(
      alpha,
      "timone/7-slow",
    );

    expect(ahead).toBeUndefined();
  });

  it("reports a dropped connection, and never renders one as a missing branch", async () => {
    // For readBranches' reason: work that is on the forge, reported as a
    // branch that does not exist, would be a step judged to have done nothing.
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error("gh api repos/... failed after 3 attempts: ECONNRESET"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).aheadOfDefault(alpha, "timone/7-slow"),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("counts the commits the default branch has that a branch does not, and names the default branch's head, in one compare", async () => {
    const { run, calls } = fakeRunnerWithOptions(
      ghBranchesForMerge(),
      '{"behind":2,"defaultHead":"abc1234def5678abc1234def5678abc1234def56"}\n',
    );

    const behind = await new GitHubTicketingAdapter({ run }).behindDefault(alpha, "timone/7-x");

    expect(behind).toEqual({ behind: 2, defaultHead: "abc1234def5678abc1234def5678abc1234def56" });
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toEqual([
      "api",
      "repos/fvermaut/scratch-app/compare/main...timone/7-x",
      "--jq",
      "{behind: .behind_by, defaultHead: .base_commit.sha}",
    ]);
    expect(calls[1].options?.repository).toBe("fvermaut/scratch-app");
  });

  it("answers undefined when the compare does not know the branch", async () => {
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error(
        "gh api repos/fvermaut/scratch-app/compare/main...timone/7-x --jq ... failed: gh: Not Found (HTTP 404)",
      ),
    );

    const behind = await new GitHubTicketingAdapter({ run }).behindDefault(alpha, "timone/7-x");

    expect(behind).toBeUndefined();
  });

  it("reports a failed compare other than a 404, and never renders it as a missing branch", async () => {
    const { run } = fakeRunnerFailing(
      ghBranchesForMerge(),
      new Error("gh api repos/... failed after 3 attempts: ECONNRESET"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).behindDefault(alpha, "timone/7-x"),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it("says a branch holds a commit when the compare from that commit finds the branch 0 behind, and not when it finds it behind", async () => {
    const { run, calls } = fakeRunnerWithOptions("0\n", "4\n");
    const adapter = new GitHubTicketingAdapter({ run });

    const holds = await adapter.branchHolds(alpha, "timone/7-x", "abc1234");
    const holdsNot = await adapter.branchHolds(alpha, "timone/7-x", "def5678");

    expect(holds).toBe(true);
    expect(holdsNot).toBe(false);
    expect(calls.map((call) => call.args)).toEqual([
      ["api", "repos/fvermaut/scratch-app/compare/abc1234...timone/7-x", "--jq", ".behind_by"],
      ["api", "repos/fvermaut/scratch-app/compare/def5678...timone/7-x", "--jq", ".behind_by"],
    ]);
    expect(calls[0]?.options?.repository).toBe("fvermaut/scratch-app");
  });

  it("answers undefined when the compare knows neither the commit nor the branch", async () => {
    const { run } = fakeRunnerFailing(
      new Error(
        "gh api repos/fvermaut/scratch-app/compare/abc1234...timone/7-x --jq ... failed: gh: Not Found (HTTP 404)",
      ),
    );

    const holds = await new GitHubTicketingAdapter({ run }).branchHolds(alpha, "timone/7-x", "abc1234");

    expect(holds).toBeUndefined();
  });

  it("reports a failed compare other than a 404, and never renders it as an answer", async () => {
    const { run } = fakeRunnerFailing(
      new Error("gh api repos/... failed: gh: Server Error (HTTP 500)"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).branchHolds(alpha, "timone/7-x", "abc1234"),
    ).rejects.toThrow(/HTTP 500/);
  });

  it("hands gh the new description in a file that holds exactly the body", async () => {
    // Long, and with characters a shell would read: the body must reach the
    // forge as it was written, and never as an argument.
    const body =
      "<!-- timone:departures -->\n**Not checked.** Reason: `$(date)` & \"quotes\".\n" +
      "<!-- /timone:departures -->\n\n" +
      "Closes #7\n".repeat(2_000);
    const calls: string[][] = [];
    let heldWhenRun: string | undefined;
    const run: CommandRunner = async (_command, args) => {
      calls.push(args);
      heldWhenRun = readFileSync(args[args.indexOf("--body-file") + 1], "utf8");
      return "";
    };

    await new GitHubTicketingAdapter({ run }).setPullRequestBody(alpha, 9, body);

    const path = calls[0][calls[0].indexOf("--body-file") + 1];
    expect(calls[0]).toEqual([
      "pr",
      "edit",
      "9",
      "--repo",
      "fvermaut/scratch-app",
      "--body-file",
      path,
    ]);
    expect(path.startsWith(tmpdir())).toBe(true);
    expect(heldWhenRun).toBe(body);
  });

  it("leaves no file behind once the description is replaced", async () => {
    const { run, calls } = fakeRunner("");

    await new GitHubTicketingAdapter({ run }).setPullRequestBody(alpha, 9, "b");

    const path = calls[0].args[calls[0].args.indexOf("--body-file") + 1];
    expect(existsSync(dirname(path))).toBe(false);
  });

  it("leaves no file behind when the forge refuses the edit, and lets the refusal travel", async () => {
    const { run, calls } = fakeRunnerFailing(
      new Error("gh pr edit 9 failed: GraphQL: Resource not accessible by integration"),
    );

    await expect(
      new GitHubTicketingAdapter({ run }).setPullRequestBody(alpha, 9, "b"),
    ).rejects.toThrow(/Resource not accessible/);

    const path = calls[0].args[calls[0].args.indexOf("--body-file") + 1];
    expect(existsSync(dirname(path))).toBe(false);
  });
});
