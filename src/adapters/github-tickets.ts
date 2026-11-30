import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  isFromTimone,
  isMachineComment,
  MARK_LABEL,
  stampMachineComment,
  type PullRequest,
  type PullRequestComment,
  type MergeOutcome,
  type PullRequestThread,
  type RepositoryBranches,
  type Step,
  type Ticket,
  type TicketingAdapter,
  type TicketingProject,
  type TicketThread,
} from "./ticketing.js";

// The runner moved to its own module when the preview adapter became its
// second user: a Docker adapter importing its subprocess seam from the GitHub
// adapter would be a dependency between two implementations that share
// nothing. Re-exported here so every existing importer is unaffected.
export {
  execCommandRunner,
  type CommandOptions,
  type CommandRunner,
} from "./command-runner.js";
import type { CommandRunner } from "./command-runner.js";
import { execCommandRunner } from "./command-runner.js";

/**
 * Reduce a clone URL to GitHub's `owner/repo`. Handles the three forms a
 * manifest realistically carries: https, scp-style ssh, and ssh:// URLs.
 *
 * Throws naming the offending URL rather than guessing — a project whose
 * repo cannot be addressed must fail where it is configured, not later as
 * a confusing `gh` error.
 */
export function repoSlug(repoUrl: string): string {
  const match = /(?:github\.com[/:])([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
    repoUrl,
  );
  if (match === null) {
    throw new Error(
      `Cannot derive a GitHub owner/repo from repo_url "${repoUrl}"`,
    );
  }
  return `${match[1]}/${match[2]}`;
}

/** The `labels` element as `gh --json labels` returns it. */
const ghLabelSchema = z.looseObject({ name: z.string() });

/** The `author` object as `gh --json author` returns it. */
const ghAuthorSchema = z.looseObject({ login: z.string() });

/**
 * The issue shape this adapter asks `gh` for. Loose on purpose: gh adds
 * fields over time and unknown extras are not this seam's business — but
 * every field we map is required, so a shape change we do depend on fails
 * loudly instead of yielding undefined.
 */
const ghIssueSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  labels: z.array(ghLabelSchema),
  url: z.string(),
  author: ghAuthorSchema,
  createdAt: z.string(),
});

const ghCommentSchema = z.looseObject({
  author: ghAuthorSchema,
  body: z.string(),
  createdAt: z.string(),
  /**
   * The comment's permalink, e.g. `…/pull/9#issuecomment-1234567` or
   * `…/issues/7#issuecomment-1234567`. The only place `gh pr view` and
   * `gh issue view --json comments` surface the numeric id that the REST
   * endpoint for editing a comment addresses — the `id` field they return is
   * GraphQL's opaque node id, which that endpoint does not accept. One
   * endpoint serves both: to GitHub a ticket comment and a pull request's
   * conversation comment are the same resource.
   */
  url: z.string().optional(),
});

/** One `blockedBy` node: its own state travels with it, and its own repo. */
const ghDependencySchema = z.looseObject({
  number: z.number().int().positive(),
  state: z.enum(["OPEN", "CLOSED"]),
  url: z.string(),
});

/**
 * A GraphQL connection: `totalCount` is how many there are, `nodes` the ones
 * that came back. When the two differ, the answer is incomplete.
 */
function ghConnectionSchema<T extends z.ZodType>(node: T) {
  return z.looseObject({
    totalCount: z.number().int().nonnegative(),
    nodes: z.array(node),
  });
}

/**
 * One child of an initiative, as {@link STEPS_QUERY} answers it. Its labels,
 * assignees and dependencies each come as a connection, so the answer itself
 * says whether any of the three was cut short.
 */
const ghStepNodeSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  labels: ghConnectionSchema(ghLabelSchema),
  assignees: ghConnectionSchema(z.looseObject({ login: z.string() })),
  blockedBy: ghConnectionSchema(ghDependencySchema),
});

/** GraphQL's answer to {@link STEPS_QUERY}. */
const ghStepsSchema = z.looseObject({
  data: z.looseObject({
    repository: z.looseObject({
      /** Null when the number is not an issue of this repository. */
      issue: z
        .looseObject({ subIssues: ghConnectionSchema(ghStepNodeSchema) })
        .nullable(),
    }),
  }),
});

const ghIssueWithCommentsSchema = ghIssueSchema.extend({
  comments: z.array(ghCommentSchema),
});

/** The JSON fields requested from `gh issue list`. */
const LIST_FIELDS = "number,title,body,labels,url,author,createdAt";
/** `gh issue view` additionally carries the thread. */
const VIEW_FIELDS = `${LIST_FIELDS},comments`;

/** How `gh` spells a pull request's state, mapped to how the process does. */
const GH_PR_STATES = {
  OPEN: "open",
  MERGED: "merged",
  CLOSED: "closed",
} as const;

const ghPullStateSchema = z.enum(
  Object.keys(GH_PR_STATES) as [keyof typeof GH_PR_STATES],
);

/** The pull-request shape `gh pr list`/`gh pr view` return. */
const ghPullSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  state: ghPullStateSchema,
  /** GitHub's name for the commit at the head of the PR's branch. */
  headRefOid: z.string(),
  /** The PR's head branch. Asked for only where it is read. */
  headRefName: z.string().optional(),
});

/** A PR review summary as `gh pr view --json reviews` returns it. */
const ghReviewSchema = z.looseObject({
  author: ghAuthorSchema,
  body: z.string(),
  submittedAt: z.string().optional(),
});

const ghPullWithThreadSchema = ghPullSchema.extend({
  comments: z.array(ghCommentSchema),
  reviews: z.array(ghReviewSchema),
});

/** An inline review comment as the REST `pulls/N/comments` endpoint returns it. */
const ghInlineCommentSchema = z.looseObject({
  id: z.number(),
  in_reply_to_id: z.number().optional(),
  user: ghAuthorSchema,
  body: z.string(),
  created_at: z.string(),
});

/** The JSON fields requested for pull requests. */
const PR_FIELDS = "number,title,url,state,headRefOid";
const PR_VIEW_FIELDS = `${PR_FIELDS},comments,reviews`;

function toPullRequest(pull: z.infer<typeof ghPullSchema>): PullRequest {
  return {
    number: pull.number,
    title: pull.title,
    url: pull.url,
    state: GH_PR_STATES[pull.state],
    headSha: pull.headRefOid,
  };
}

/**
 * Whether `branch` is a branch of `ticket`: `timone/<ticket>`, or one that
 * starts with `timone/<ticket>-`. `timone/670-…` is not a branch of ticket 67.
 */
function isBranchOfTicket(branch: string | undefined, ticket: number): boolean {
  const own = `timone/${ticket}`;
  return branch === own || branch?.startsWith(`${own}-`) === true;
}

/**
 * The numeric id the REST comment-editing endpoint addresses, out of a
 * comment's permalink (`…#issuecomment-1234567`).
 *
 * Throws rather than falling back to posting a fresh comment: the whole point
 * of editing is that a client's pull request does not accumulate near-copies
 * of the same statement, and a silent fallback would produce exactly that.
 */
export function commentDatabaseId(url: string): string {
  const match = /#issuecomment-(\d+)$/.exec(url.trim());
  if (match === null) {
    throw new Error(`Cannot derive a comment id from "${url}"`);
  }
  return match[1];
}

/**
 * The number of an issue `gh issue create` just opened, read from the issue
 * url it prints.
 *
 * Throws rather than answering a guess: the issue exists by now, and a caller
 * that went on with a wrong number would comment on, label or block somebody
 * else's issue. `opened` says which call it was, for the message.
 */
function createdIssueNumber(raw: string, opened: string): number {
  const created = /\/issues\/(\d+)\s*$/.exec(raw.trim());
  if (created === null) {
    throw new Error(
      `${opened} but could not read its ` +
        `number from an answer that is not an issue url: ${raw.trim()}`,
    );
  }
  return Number(created[1]);
}

/**
 * Parse `gh` stdout as JSON against `schema`, failing loudly with the raw
 * payload in the message. A truncated or unexpected payload is the one
 * failure mode that silently poisons everything downstream, so the raw text
 * is preserved in the error rather than summarized.
 */
function parseGhJson<T>(schema: z.ZodType<T>, raw: string, context: string): T {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${context}: gh returned unparseable JSON (${reason}). Raw payload:\n${raw}`,
    );
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `${context}: gh returned an unexpected shape (${details}). Raw payload:\n${raw}`,
    );
  }
  return result.data;
}

/** Map gh's issue shape onto the tracker-neutral {@link Ticket}. */
function toTicket(issue: z.infer<typeof ghIssueSchema>): Ticket {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    labels: issue.labels.map((label) => label.name),
    url: issue.url,
    author: issue.author.login,
    createdAt: issue.createdAt,
  };
}

/**
 * A `Blocked by:` line written in a body, verbatim.
 *
 * Matched to be **reported, never obeyed**: a dependency is GitHub's native
 * relation and nothing else ([ADR-0044](../../doc/adr/0044-a-run-belongs-to-a-step-ticket-and-the-assignee-is-what-holds-it.md)
 * D6). The line is still offered by `.claude/skills/timone-wayfind/SKILL.md`,
 * which is how a human comes to write one in good faith, and silence is the
 * failure mode ADR-0040 names as the one to watch. Nothing parses the numbers
 * out of it — the whole line goes back so the machine can quote it.
 */
const BODY_DEPENDENCY_LINE = /^[ \t]*(?:\*\*|__)?Blocked by:.*$/im;

type GhStepNode = z.infer<typeof ghStepNodeSchema>;

/**
 * The fields of one child that {@link toStep} reads. Labels and assignees are
 * plain lists here: their counts are checked in `listSteps` before a child is
 * read, so only the nodes are left to map.
 */
type StepFields = Pick<
  GhStepNode,
  "number" | "title" | "body" | "state" | "blockedBy"
> & {
  labels: GhStepNode["labels"]["nodes"];
  assignees: GhStepNode["assignees"]["nodes"];
};

function toStep(issue: StepFields): Step {
  const line = BODY_DEPENDENCY_LINE.exec(issue.body)?.[0].trim();
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state === "CLOSED" ? "closed" : "open",
    labels: issue.labels.map((label) => label.name),
    assignees: issue.assignees.map((who) => who.login),
    blockedBy: issue.blockedBy.nodes.map((node) => ({
      number: node.number,
      url: node.url,
      open: node.state === "OPEN",
    })),
    dependenciesIncomplete:
      issue.blockedBy.totalCount > issue.blockedBy.nodes.length,
    ...(line === undefined ? {} : { bodyDependencyLine: line }),
  };
}

/** A ref as GraphQL answers it: an object with a target, or null. */
const ghRefSchema = z
  .looseObject({
    name: z.string().optional(),
    target: z.looseObject({ oid: z.string() }).nullish(),
  })
  .nullish();

/** GraphQL's answer to {@link BRANCH_QUERY} and {@link DEFAULT_BRANCH_QUERY}. */
const ghBranchesSchema = z.looseObject({
  data: z.looseObject({
    repository: z.looseObject({
      defaultBranchRef: ghRefSchema,
      ref: ghRefSchema,
    }),
  }),
});

/** The default branch and its tip, for a call that named no branch. */
const DEFAULT_BRANCH_QUERY =
  "query($owner:String!,$name:String!){" +
  "repository(owner:$owner,name:$name){" +
  "defaultBranchRef{name target{oid}}}}";

/** The same, plus one named branch's tip — null when it does not exist. */
const BRANCH_QUERY =
  "query($owner:String!,$name:String!,$ref:String!){" +
  "repository(owner:$owner,name:$name){" +
  "defaultBranchRef{name target{oid}} " +
  "ref(qualifiedName:$ref){target{oid}}}}";

/** GraphQL's answer to {@link BLOB_QUERY} and {@link TREE_QUERY}. */
const ghObjectSchema = z.looseObject({
  data: z.looseObject({
    repository: z.looseObject({
      object: z
        .looseObject({
          text: z.string().nullish(),
          entries: z
            .array(z.looseObject({ name: z.string(), type: z.string() }))
            .nullish(),
        })
        .nullish(),
    }),
  }),
});

/** One file's text at `branch:path`; null when the branch has no such file. */
const BLOB_QUERY =
  "query($owner:String!,$name:String!,$expression:String!){" +
  "repository(owner:$owner,name:$name){" +
  "object(expression:$expression){... on Blob{text}}}}";

/** One directory's entries at `branch:dir`; null when there is no such tree. */
const TREE_QUERY =
  "query($owner:String!,$name:String!,$expression:String!){" +
  "repository(owner:$owner,name:$name){" +
  "object(expression:$expression){... on Tree{entries{name type}}}}}";

/**
 * An initiative's children, read from the initiative itself: its sub-issues,
 * each with the fields a step needs. `closed` is deliberately not asked for:
 * `state` already says it, and two fields for one fact is two chances to
 * disagree. Every list asks for its `totalCount` too, so a list that came
 * back short can be told from a complete one.
 */
const STEPS_QUERY = `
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
`;

export interface GitHubTicketingOptions {
  /** Injected subprocess runner; defaults to running `gh` for real. */
  run?: CommandRunner;
  /** The permission-boundary label. Defaults to {@link MARK_LABEL}. */
  markLabel?: string;
  /**
   * The login Timone acts under on the forge — `timone-agent[bot]`, from the
   * manifest's `identity` block. Undefined where no identity is configured,
   * which leaves comment attribution reading the marker alone, exactly as it
   * did before Timone had one.
   */
  machineLogin?: string;
  /**
   * How many issues one `gh issue list` may return. Reaching it is treated
   * as an error rather than a truncation, so a backlog larger than the page
   * is never silently invisible to the daemon.
   */
  pageLimit?: number;
}

/**
 * {@link TicketingAdapter} over the `gh` CLI (ADR-0009: CLI-first). Holds no
 * state beyond its options; every call is one `gh` invocation.
 */
export class GitHubTicketingAdapter implements TicketingAdapter {
  private readonly run: CommandRunner;
  private readonly markLabel: string;
  private readonly machineLogin: string | undefined;
  private readonly pageLimit: number;

  constructor(options: GitHubTicketingOptions = {}) {
    this.run = options.run ?? execCommandRunner;
    this.markLabel = options.markLabel ?? MARK_LABEL;
    this.machineLogin = options.machineLogin;
    this.pageLimit = options.pageLimit ?? 200;
  }

  /**
   * The repository's branch state, read from GitHub's GraphQL API.
   *
   * **GraphQL rather than REST, and that choice is the answer to case (2).** A
   * missing ref comes back as `ref: null` — a *value* in a successful
   * response. REST's `/git/ref/heads/...` answers 404, which arrives here as a
   * failed process indistinguishable at a glance from a connection that
   * dropped, and telling the two apart by matching an error string is exactly
   * the confusion this seam exists to forbid.
   *
   * Both facts come back in one round trip. A poll cycle asks this per stage
   * per project, and every extra call is one more chance to hit
   * [timone#49](https://github.com/fvermaut/timone/issues/49).
   */
  async readBranches(
    project: TicketingProject,
    branch?: string,
  ): Promise<RepositoryBranches> {
    const slug = repoSlug(project.repoUrl);
    const [owner, name] = slug.split("/");

    const query = branch === undefined ? DEFAULT_BRANCH_QUERY : BRANCH_QUERY;
    const args = [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-F",
      `owner=${owner}`,
      "-F",
      `name=${name}`,
      ...(branch === undefined ? [] : ["-F", `ref=refs/heads/${branch}`]),
    ];

    // `gh api` takes no `--repo`, so the scope of the credential this runs
    // under is declared rather than read out of the argument vector.
    const raw = await this.run("gh", args, { repository: slug });

    const answer = parseGhJson(
      ghBranchesSchema,
      raw,
      `reading the branches of ${slug}`,
    );

    const repository = answer.data.repository;
    const defaultRef = repository.defaultBranchRef;
    return {
      defaultBranch: defaultRef?.name ?? "main",
      ...(defaultRef?.target?.oid === undefined
        ? {}
        : { defaultHead: defaultRef.target.oid }),
      ...(repository.ref?.target?.oid === undefined
        ? {}
        : { head: repository.ref.target.oid }),
    };
  }

  /**
   * Merge a branch into the default branch through GitHub's own merge
   * endpoint — `POST /repos/{owner}/{repo}/merges`.
   *
   * **The four outcomes are HTTP status codes, not prose**, which is what
   * makes them safe to branch on: `201` with a commit is a merge, `204` with
   * an empty body is "there was nothing to merge", `409` is a conflict, and
   * anything else is a refusal carrying whatever GitHub said. The status is
   * read out of `gh`'s error line, which always renders `(HTTP nnn)`.
   *
   * A transport failure is **rethrown**, never turned into a refusal. The
   * retry layer in `command-runner.ts` has already tried three times by the
   * time one arrives here, and calling it a declined merge would put a
   * sentence on a ticket that nobody on the other end ever said.
   */
  async mergeIntoDefault(
    project: TicketingProject,
    branch: string,
    message: string,
  ): Promise<MergeOutcome> {
    const slug = repoSlug(project.repoUrl);
    // The forge names its own default branch; guessing `main` would merge
    // into a branch that does not exist on a repository that calls it
    // something else, and answer 404 for a reason nobody could read.
    const { defaultBranch } = await this.readBranches(project);

    try {
      const raw = await this.run(
        "gh",
        [
          "api",
          `repos/${slug}/merges`,
          "--method",
          "POST",
          "-f",
          `base=${defaultBranch}`,
          "-f",
          `head=${branch}`,
          "-f",
          `commit_message=${message}`,
        ],
        { repository: slug },
      );

      // 204 No Content: the head is already contained in the base. An empty
      // body is the whole signal, and it is a success.
      return raw.trim() === ""
        ? { merged: true, into: defaultBranch, alreadyThere: true }
        : { merged: true, into: defaultBranch };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);

      if (/\(HTTP 409\)/.test(text) || /Merge conflict/i.test(text)) {
        return {
          merged: false,
          conflict: true,
          reason: `${branch} and ${defaultBranch} disagree, and the forge will not merge them`,
        };
      }

      // Only a status the forge actually returned is a refusal. Everything
      // else — a dropped connection, a killed command — is a failure to ask.
      if (/\(HTTP \d{3}\)/.test(text)) {
        return { merged: false, reason: text };
      }
      throw error;
    }
  }

  /**
   * Commits on `branch` that the default branch lacks, through the REST
   * compare endpoint — `GET /repos/{owner}/{repo}/compare/{base}...{head}`.
   *
   * A branch name with a slash goes into the path as it is; the forge reads
   * `compare/main...timone/165-…` correctly (checked on fvermaut/timone on
   * 2026-09-27). GitHub is also known to answer 404 when the two branches
   * share no history at all, which would read as undefined here too; that
   * case was not checked live.
   */
  async aheadOfDefault(
    project: TicketingProject,
    branch: string,
  ): Promise<number | undefined> {
    const slug = repoSlug(project.repoUrl);
    // The forge names its own default branch, for mergeIntoDefault's reason.
    const { defaultBranch } = await this.readBranches(project);

    let raw: string;
    try {
      raw = await this.run(
        "gh",
        [
          "api",
          `repos/${slug}/compare/${defaultBranch}...${branch}`,
          "--jq",
          ".ahead_by",
        ],
        { repository: slug },
      );
    } catch (error) {
      // REST answers an unknown branch with 404, so here, unlike in
      // readBranches, "not there" arrives as a failed command. Only that
      // status is read as an answer. Anything else, a dropped connection
      // above all, means the question was never answered, so it is thrown.
      const said = error instanceof Error ? error.message : String(error);
      if (/\(HTTP 404\)/.test(said)) return undefined;
      throw error;
    }

    return parseGhJson(
      z.number().int().nonnegative(),
      raw,
      `comparing ${branch} with ${defaultBranch} on ${slug}`,
    );
  }

  /**
   * How far `branch` is behind the default branch, and the default branch's
   * head, through the same compare as {@link aheadOfDefault}.
   *
   * `base_commit` is the head of the base side of the compare, the default
   * branch here, so the count and the head come from one answer.
   */
  async behindDefault(
    project: TicketingProject,
    branch: string,
  ): Promise<{ behind: number; defaultHead: string } | undefined> {
    const slug = repoSlug(project.repoUrl);
    // The forge names its own default branch, for mergeIntoDefault's reason.
    const { defaultBranch } = await this.readBranches(project);

    let raw: string;
    try {
      raw = await this.run(
        "gh",
        [
          "api",
          `repos/${slug}/compare/${defaultBranch}...${branch}`,
          "--jq",
          "{behind: .behind_by, defaultHead: .base_commit.sha}",
        ],
        { repository: slug },
      );
    } catch (error) {
      // For aheadOfDefault's reason: only the 404 is an answer.
      const said = error instanceof Error ? error.message : String(error);
      if (/\(HTTP 404\)/.test(said)) return undefined;
      throw error;
    }

    return parseGhJson(
      z.object({ behind: z.number().int().nonnegative(), defaultHead: z.string().min(1) }),
      raw,
      `comparing ${branch} with ${defaultBranch} on ${slug}`,
    );
  }

  /**
   * Whether `branch` holds `commit`, through a compare from that commit:
   * the branch holds it when the compare finds the branch nothing behind.
   */
  async branchHolds(
    project: TicketingProject,
    branch: string,
    commit: string,
  ): Promise<boolean | undefined> {
    const slug = repoSlug(project.repoUrl);

    let raw: string;
    try {
      raw = await this.run(
        "gh",
        ["api", `repos/${slug}/compare/${commit}...${branch}`, "--jq", ".behind_by"],
        { repository: slug },
      );
    } catch (error) {
      // For aheadOfDefault's reason: only the 404 is an answer.
      const said = error instanceof Error ? error.message : String(error);
      if (/\(HTTP 404\)/.test(said)) return undefined;
      throw error;
    }

    const behind = parseGhJson(
      z.number().int().nonnegative(),
      raw,
      `comparing ${branch} with ${commit} on ${slug}`,
    );
    return behind === 0;
  }

  /**
   * One file's content on a branch, through GraphQL's `object(expression:)`.
   *
   * GraphQL again, and for the reason `readBranches` gives: an absent path
   * comes back as `object: null` in a **successful** response, so "not there"
   * is a value rather than a status code to be told apart from a dropped
   * connection.
   */
  async readFile(
    project: TicketingProject,
    branch: string,
    path: string,
  ): Promise<string | undefined> {
    const answer = await this.readObject(project, `${branch}:${path}`, BLOB_QUERY);
    return answer?.text ?? undefined;
  }

  async listFiles(
    project: TicketingProject,
    branch: string,
    directory: string,
  ): Promise<string[] | undefined> {
    // The repository root is a real thing to ask for — a compose file lives
    // there — and the forge spells it with **nothing** after the colon.
    // `main:.` matches nothing and answers null, which reads as "the branch
    // has no such directory"; and joining onto an empty prefix produced
    // `/compose.yaml`, a path that matches nothing either. Both were found on
    // 2026-08-22, together, by a check that concluded a project committed no
    // compose file when it does.
    const root = directory === "" || directory === ".";
    const answer = await this.readObject(
      project,
      `${branch}:${root ? "" : directory}`,
      TREE_QUERY,
    );
    if (answer?.entries === undefined || answer.entries === null) {
      return undefined;
    }
    return answer.entries
      .filter((entry) => entry.type === "blob")
      .map((entry) => (root ? entry.name : `${directory}/${entry.name}`));
  }

  /** One `object(expression:)` read, shared by the blob and tree queries. */
  private async readObject(
    project: TicketingProject,
    expression: string,
    query: string,
  ): Promise<
    { text?: string | null; entries?: { name: string; type: string }[] | null } | undefined
  > {
    const slug = repoSlug(project.repoUrl);
    const [owner, name] = slug.split("/");

    const raw = await this.run(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-F",
        `owner=${owner}`,
        "-F",
        `name=${name}`,
        "-F",
        `expression=${expression}`,
      ],
      { repository: slug },
    );

    const answer = parseGhJson(
      ghObjectSchema,
      raw,
      `reading ${expression} on ${slug}`,
    );
    return answer.data.repository.object ?? undefined;
  }

  async listMarkedTickets(project: TicketingProject): Promise<Ticket[]> {
    return this.listIssues(project, this.markLabel);
  }

  async listOpenTickets(project: TicketingProject): Promise<Ticket[]> {
    return this.listIssues(project, undefined);
  }

  /**
   * An initiative's step tickets, open and closed alike, in the order its
   * approved breakdown put them.
   *
   * The children are read from the initiative itself — its sub-issues, in one
   * GraphQL call — so how many issues the repository holds does not matter,
   * and the page limit of {@link listIssues} does not apply. The refusal of a
   * short answer still does: if GitHub returned fewer children than the
   * initiative has, or fewer labels or assignees than a child has, the read
   * fails. A missing child could be the one that should run next, and a
   * missing label could be the hold. A short dependency list is not refused
   * here: `dependenciesIncomplete` carries it, and the step reads as blocked.
   *
   * Ordering is by **number ascending**, which is the breakdown's order
   * because 29c opens one ticket per step in the order the human approved.
   * The tracker's own order is not used: gh listed newest first, which would
   * run the initiative backwards, and a human can reorder sub-issues by hand.
   *
   * ✏ 2026-11-30 (timone#267): the old read listed every issue in the
   * repository (`gh issue list --state all --limit 200`) and picked out the
   * children. It stopped at 200 issues; ivtrends had 201, so it refused, and
   * no step of ivtrends#319 could start.
   */
  async listSteps(
    project: TicketingProject,
    initiative: number,
  ): Promise<Step[]> {
    const slug = repoSlug(project.repoUrl);
    const [owner, name] = slug.split("/");

    // `gh api` takes no `--repo`, so the repository is declared to the runner.
    const raw = await this.run(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${STEPS_QUERY}`,
        "-F",
        `owner=${owner}`,
        "-F",
        `name=${name}`,
        "-F",
        `number=${initiative}`,
      ],
      { repository: slug },
    );

    const answer = parseGhJson(
      ghStepsSchema,
      raw,
      `listing the steps of ${slug}#${initiative}`,
    );
    const issue = answer.data.repository.issue;
    if (issue === null) {
      throw new Error(
        `${slug}: #${initiative} is not an issue — no steps to read`,
      );
    }

    const { totalCount, nodes: children } = issue.subIssues;

    if (children.length < totalCount) {
      throw new Error(
        `${slug}#${initiative}: GitHub returned ${children.length} of its ` +
          `${totalCount} steps — refusing to choose a step from a truncated list`,
      );
    }

    const cutShort = children.find(
      (child) =>
        child.labels.nodes.length < child.labels.totalCount ||
        child.assignees.nodes.length < child.assignees.totalCount,
    );
    if (cutShort !== undefined) {
      throw new Error(
        `${slug}#${cutShort.number}: its labels or assignees were cut short ` +
          `— refusing to read it as free`,
      );
    }

    return children
      .map((child) =>
        toStep({
          ...child,
          labels: child.labels.nodes,
          assignees: child.assignees.nodes,
        }),
      )
      .sort((a, b) => a.number - b.number);
  }

  /**
   * The two listings, which differ only in whether the permission boundary is
   * applied. One implementation rather than two because the truncation
   * refusal is a *decision* — a page-limited listing is one to fail on, never
   * one to work from — and phase 20's unlabelled listing is precisely where
   * the page fills up first, on a repository onboarded with a backlog.
   */
  private async listIssues(
    project: TicketingProject,
    label: string | undefined,
  ): Promise<Ticket[]> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "issue",
      "list",
      "--repo",
      slug,
      ...(label === undefined ? [] : ["--label", label]),
      "--state",
      "open",
      "--json",
      LIST_FIELDS,
      "--limit",
      String(this.pageLimit),
    ]);

    const what = label === undefined ? "open" : `${label}-marked`;
    const issues = parseGhJson(
      z.array(ghIssueSchema),
      raw,
      `listing ${what} issues on ${slug}`,
    );

    if (issues.length >= this.pageLimit) {
      throw new Error(
        `${slug}: ${issues.length} ${what} issues hit the page limit of ` +
          `${this.pageLimit} — refusing to work from a truncated list`,
      );
    }

    return issues
      .map(toTicket)
      .sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
      );
  }

  async createStep(
    project: TicketingProject,
    initiative: number,
    step: { title: string; body: string },
  ): Promise<number> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "issue",
      "create",
      "--repo",
      slug,
      "--title",
      step.title,
      "--body",
      step.body,
      "--label",
      this.markLabel,
      // The parent in the same call as the create, so a step can never exist
      // as an orphan: an initiative's children are found *by* their parent,
      // and one that failed to be linked is invisible to the frontier while
      // being perfectly visible to a human reading the tracker.
      "--parent",
      String(initiative),
    ]);

    return createdIssueNumber(raw, `${slug}: opened a step for #${initiative}`);
  }

  async createIssue(
    project: TicketingProject,
    issue: { title: string; body: string; labels: string[] },
  ): Promise<number> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "issue",
      "create",
      "--repo",
      slug,
      "--title",
      issue.title,
      "--body",
      issue.body,
      ...issue.labels.flatMap((label) => ["--label", label]),
    ]);

    return createdIssueNumber(raw, `${slug}: opened an issue`);
  }

  async blockStep(
    project: TicketingProject,
    step: number,
    waitsFor: number,
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "edit",
      String(step),
      "--repo",
      repoSlug(project.repoUrl),
      "--add-blocked-by",
      String(waitsFor),
    ]);
  }

  async setTicketBody(
    project: TicketingProject,
    number: number,
    body: string,
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "edit",
      String(number),
      "--repo",
      repoSlug(project.repoUrl),
      "--body",
      body,
    ]);
  }

  async ensureLabel(
    project: TicketingProject,
    label: string,
    description = "",
  ): Promise<void> {
    try {
      await this.run("gh", [
        "label",
        "create",
        label,
        "--repo",
        repoSlug(project.repoUrl),
        "--description",
        description,
      ]);
    } catch (error) {
      // The label already being there is the ordinary case on every run after
      // the first, and this method's whole promise is that it is one. Any
      // other failure — no permission, no repository — still travels, because
      // swallowing those would turn a claim that is never applied into
      // silence, which is the failure mode this phase watches for.
      const said = error instanceof Error ? error.message : String(error);
      if (!/already exists/i.test(said)) throw error;
    }
  }

  async getTicket(
    project: TicketingProject,
    number: number,
  ): Promise<TicketThread> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "issue",
      "view",
      String(number),
      "--repo",
      slug,
      "--json",
      VIEW_FIELDS,
    ]);

    const issue = parseGhJson(
      ghIssueWithCommentsSchema,
      raw,
      `reading ${slug}#${number}`,
    );

    return {
      ...toTicket(issue),
      comments: issue.comments.map((comment) => ({
        author: comment.author.login,
        body: comment.body,
        createdAt: comment.createdAt,
        fromTimone: isFromTimone(
          { author: comment.author.login, body: comment.body },
          this.machineLogin,
        ),
      })),
    };
  }

  async postComment(
    project: TicketingProject,
    number: number,
    body: string,
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "comment",
      String(number),
      "--repo",
      repoSlug(project.repoUrl),
      "--body",
      stampMachineComment(body),
    ]);
  }

  async applyLabel(
    project: TicketingProject,
    number: number,
    label: string,
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "edit",
      String(number),
      "--repo",
      repoSlug(project.repoUrl),
      "--add-label",
      label,
    ]);
  }

  async removeLabel(
    project: TicketingProject,
    number: number,
    label: string,
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "edit",
      String(number),
      "--repo",
      repoSlug(project.repoUrl),
      "--remove-label",
      label,
    ]);
  }

  async closeTicket(
    project: TicketingProject,
    number: number,
    reason: "completed" | "not-planned",
  ): Promise<void> {
    await this.run("gh", [
      "issue",
      "close",
      String(number),
      "--repo",
      repoSlug(project.repoUrl),
      "--reason",
      reason === "completed" ? "completed" : "not planned",
    ]);
  }

  async findPullRequest(
    project: TicketingProject,
    branch: string,
  ): Promise<PullRequest | undefined> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "pr",
      "list",
      "--repo",
      slug,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      PR_FIELDS,
      "--limit",
      String(this.pageLimit),
    ]);

    const pulls = parseGhJson(
      z.array(ghPullSchema),
      raw,
      `listing pull requests for ${slug} head ${branch}`,
    );
    if (pulls.length === 0) return undefined;

    // The liveliest PR wins: a stale closed one must not hide the one under
    // review. Within a state, the newest (highest number) is the answer.
    const rank: Record<PullRequest["state"], number> = {
      open: 0,
      merged: 1,
      closed: 2,
    };
    return pulls
      .map(toPullRequest)
      .sort((a, b) => rank[a.state] - rank[b.state] || b.number - a.number)[0];
  }

  async findOpenPullRequestOfTicket(
    project: TicketingProject,
    ticket: number,
  ): Promise<{ pullRequest: PullRequest; branch: string } | undefined> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "pr",
      "list",
      "--repo",
      slug,
      "--state",
      "open",
      "--json",
      `${PR_FIELDS},headRefName`,
      "--limit",
      String(this.pageLimit),
    ]);

    const pulls = parseGhJson(
      z.array(ghPullSchema),
      raw,
      `listing open pull requests for ${slug}`,
    );
    const found = pulls
      .filter((pull) => isBranchOfTicket(pull.headRefName, ticket))
      .sort((a, b) => b.number - a.number)[0];
    if (found?.headRefName === undefined) return undefined;
    return { pullRequest: toPullRequest(found), branch: found.headRefName };
  }

  async getPullRequestThread(
    project: TicketingProject,
    number: number,
  ): Promise<PullRequestThread> {
    const slug = repoSlug(project.repoUrl);

    const viewRaw = await this.run("gh", [
      "pr",
      "view",
      String(number),
      "--repo",
      slug,
      "--json",
      PR_VIEW_FIELDS,
    ]);
    const pull = parseGhJson(
      ghPullWithThreadSchema,
      viewRaw,
      `reading ${slug}!${number}`,
    );

    // Inline review comments live behind a REST endpoint `gh pr view` does
    // not surface; `--paginate` so a long review is never silently cut off.
    const inlineRaw = await this.run("gh", [
      "api",
      "--paginate",
      `repos/${slug}/pulls/${number}/comments`,
    ]);
    const inline = parseGhJson(
      z.array(ghInlineCommentSchema),
      inlineRaw,
      `reading inline review comments on ${slug}!${number}`,
    );

    const comments: PullRequestComment[] = [
      ...pull.comments.map((comment) => ({
        author: comment.author.login,
        body: comment.body,
        createdAt: comment.createdAt,
        fromTimone: isFromTimone(
          { author: comment.author.login, body: comment.body },
          this.machineLogin,
        ),
      })),
      // A review's summary text is a comment; a review that carried none
      // (inline remarks only, or a bare verdict) contributes nothing here.
      ...pull.reviews
        .filter(
          (review) => review.body !== "" && review.submittedAt !== undefined,
        )
        .map((review) => ({
          author: review.author.login,
          body: review.body,
          createdAt: review.submittedAt as string,
          fromTimone: isFromTimone(
            { author: review.author.login, body: review.body },
            this.machineLogin,
          ),
        })),
      // Replying threads under the *root* of an inline thread, so a reply
      // to a reply names the same root its sibling does.
      ...inline.map((comment) => ({
        author: comment.user.login,
        body: comment.body,
        createdAt: comment.created_at,
        fromTimone: isFromTimone(
          { author: comment.user.login, body: comment.body },
          this.machineLogin,
        ),
        replyTo: String(comment.in_reply_to_id ?? comment.id),
      })),
    ];

    return {
      ...toPullRequest(pull),
      comments: comments.sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      ),
    };
  }

  async getPullRequestBody(
    project: TicketingProject,
    number: number,
  ): Promise<string> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "pr",
      "view",
      String(number),
      "--repo",
      slug,
      "--json",
      "body",
    ]);

    return parseGhJson(
      z.looseObject({ body: z.string() }),
      raw,
      `reading the description of ${slug}!${number}`,
    ).body;
  }

  async listPullRequestFiles(project: TicketingProject, pr: number): Promise<string[]> {
    const slug = repoSlug(project.repoUrl);
    const raw = await this.run("gh", [
      "pr",
      "view",
      String(pr),
      "--repo",
      slug,
      "--json",
      "files",
    ]);

    return parseGhJson(
      z.looseObject({ files: z.array(z.looseObject({ path: z.string() })) }),
      raw,
      `reading the files of ${slug}!${pr}`,
    ).files.map((file) => file.path);
  }

  /**
   * Replace a description through `gh pr edit --body-file`, with the body in
   * a file of its own.
   *
   * **A file, never an argument.** A description can be long, and Linux
   * limits the size of a single argument; every other body this adapter
   * sends goes as an argument. The injected {@link CommandRunner} cannot pass
   * stdin, so `--body-file -` is not available either. A file needs no change
   * to the `CommandRunner` (phase 40's plan, amended 2026-09-27).
   *
   * The file lives in a fresh directory, so two edits at once never share
   * one, and the directory is removed in `finally`, whether the forge
   * accepted the edit or refused it. A refusal is thrown, as every other
   * method's is.
   */
  async setPullRequestBody(
    project: TicketingProject,
    number: number,
    body: string,
  ): Promise<void> {
    const slug = repoSlug(project.repoUrl);
    const dir = await mkdtemp(join(tmpdir(), "timone-pr-body-"));
    try {
      const file = join(dir, "body.md");
      await writeFile(file, body, "utf8");
      await this.run("gh", [
        "pr",
        "edit",
        String(number),
        "--repo",
        slug,
        "--body-file",
        file,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async postPullRequestComment(
    project: TicketingProject,
    number: number,
    body: string,
    replyTo?: string,
  ): Promise<void> {
    const slug = repoSlug(project.repoUrl);
    const stamped = stampMachineComment(body);

    if (replyTo === undefined) {
      await this.run("gh", [
        "pr",
        "comment",
        String(number),
        "--repo",
        slug,
        "--body",
        stamped,
      ]);
      return;
    }

    await this.run("gh", [
      "api",
      "--method",
      "POST",
      `repos/${slug}/pulls/${number}/comments/${replyTo}/replies`,
      "-f",
      `body=${stamped}`,
    ]);
  }

  async upsertPullRequestComment(
    project: TicketingProject,
    number: number,
    marker: string,
    body: string,
  ): Promise<void> {
    const slug = repoSlug(project.repoUrl);

    const raw = await this.run("gh", [
      "issue",
      "view",
      String(number),
      "--repo",
      slug,
      "--json",
      "comments",
    ]);
    const { comments } = parseGhJson(
      z.looseObject({ comments: z.array(ghCommentSchema) }),
      raw,
      `reading comments on ${slug}!${number}`,
    );

    // Ours *and* carrying the marker. Matching the marker alone would let a
    // human quoting the preview comment back at the machine capture the edit.
    const existing = comments.find(
      (comment) => isMachineComment(comment.body) && comment.body.includes(marker),
    );
    if (existing === undefined) {
      await this.postPullRequestComment(project, number, body);
      return;
    }
    if (existing.url === undefined) {
      throw new Error(
        `gh returned a comment on ${slug}!${number} with no url, so it cannot be edited`,
      );
    }

    await this.run("gh", [
      "api",
      "--method",
      "PATCH",
      `repos/${slug}/issues/comments/${commentDatabaseId(existing.url)}`,
      "-f",
      `body=${stampMachineComment(body)}`,
    ]);
  }
}
