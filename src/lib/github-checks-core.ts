/**
 * A task for each check that fails on the default branch of a connected repository (#491), the parts without a server: what
 * GitHub's runs say about the branch, which failures a project offers a task for, and what the task says.
 * src/lib/github-app.ts asks GitHub, and src/lib/github-checks.ts writes to the database.
 */
import { serializeDescription } from "@/lib/description-sections";
import { githubRepoUrl } from "@/lib/github-core";

/** A workflow's run that says whether the branch passes the workflow. */
export type CheckRun = {
  /** GitHub's own IDs, which are 64-bit numbers. */
  workflowId: string;
  runId: string;
  /** The run's number in its workflow, as in "CI #812": the later the run, the higher. Running one again keeps it. */
  runNumber: number;
  failed: boolean;
  /** The workflow's name, such as "CI". */
  name: string;
  branch: string;
  commitSha: string;
  /** The first line of the commit's message. */
  commitTitle: string;
  endedAt: Date;
};

type ApiRun = {
  id?: unknown;
  workflow_id?: unknown;
  run_number?: unknown;
  name?: unknown;
  path?: unknown;
  event?: unknown;
  conclusion?: unknown;
  head_branch?: unknown;
  head_sha?: unknown;
  head_commit?: { message?: unknown } | null;
  repository?: { id?: unknown } | null;
  head_repository?: { id?: unknown } | null;
  updated_at?: unknown;
};

/** How GitHub says that a run failed. A run that was cancelled or skipped, or waits for someone's approval, says nothing. */
const FAILURES: readonly unknown[] = ["failure", "timed_out", "startup_failure"];

/** The most characters kept of a workflow's name and of a commit's first line, which are as long as people make them. */
const LINE_MAX = 200;

/** Someone else's text on one line. A cut never leaves half an emoji. */
function oneLine(value: unknown) {
  const line = typeof value === "string" ? value.replaceAll("\0", "").replace(/\s+/g, " ").trim() : "";
  const characters = [...line];
  return characters.length > LINE_MAX ? `${characters.slice(0, LINE_MAX - 1).join("").trimEnd()}…` : line;
}

/**
 * Reads one of the runs GitHub lists for a branch; null for one that doesn't say whether the branch passes. A pull request's
 * doesn't: it checks what the pull request changes. GitHub lists one from a fork here too, when the fork's branch goes by the
 * same name.
 */
export function readCheckRun(value: unknown): CheckRun | null {
  const run = (value ?? {}) as ApiRun;
  const failed = FAILURES.includes(run.conclusion);
  if (!failed && run.conclusion !== "success") return null;
  if (typeof run.event !== "string" || run.event.startsWith("pull_request") || run.head_repository?.id !== run.repository?.id) return null;
  const { id, workflow_id: workflowId, run_number: runNumber, head_branch: branch, head_sha: commitSha } = run;
  const endedAt = new Date(typeof run.updated_at === "string" ? run.updated_at : "");
  if (typeof id !== "number" || typeof workflowId !== "number" || typeof runNumber !== "number" || typeof branch !== "string" || typeof commitSha !== "string") return null;
  if (Number.isNaN(endedAt.getTime())) return null;
  const message = typeof run.head_commit?.message === "string" ? run.head_commit.message.trim() : "";
  return {
    workflowId: String(workflowId),
    runId: String(id),
    runNumber,
    failed,
    name: oneLine(run.name) || oneLine(run.path),
    branch,
    commitSha,
    commitTitle: oneLine(message.split(/[\r\n]/, 1)[0]),
    endedAt,
  };
}

/** The names of GitHub's workflows, by their IDs. A run can go by a name of its own: GitHub calls CodeQL's "Push on main". */
export function readWorkflowNames(workflows: unknown): Map<string, string> {
  const names = new Map<string, string>();
  for (const { id, name } of Array.isArray(workflows) ? (workflows as { id?: unknown; name?: unknown }[]) : []) {
    if (typeof id === "number" && oneLine(name)) names.set(String(id), oneLine(name));
  }
  return names;
}

// ---- What a project offers -------------------------------------------------------------------------------------------

/** The last failure of a workflow that a project offered a task for, and whether it still does. */
export type KnownCheck = { workflowId: string; runNumber: number; offered: boolean };

/**
 * What the branch's latest runs change in what a project offers:
 *
 * - `failing`: a workflow whose last run failed is offered, unless the project offered that failure before, or a later one.
 * - `passing`: an offer goes once a later run passes, or the one it's for does when it's run again.
 *
 * GitHub's list leaves out a run while it runs again, and then the one before it can seem the last. So a failure counts only
 * when it's later than the one the project knows of, and a success only when it isn't earlier.
 */
export function planChecks(runs: readonly CheckRun[], known: readonly KnownCheck[]) {
  const last = new Map<string, CheckRun>();
  for (const run of runs) {
    const other = last.get(run.workflowId);
    if (!other || run.runNumber > other.runNumber) last.set(run.workflowId, run);
  }
  const offers = new Map(known.map((check) => [check.workflowId, check]));
  const failing: CheckRun[] = [];
  const passing: CheckRun[] = [];
  for (const run of last.values()) {
    const offer = offers.get(run.workflowId);
    if (run.failed && (!offer || run.runNumber > offer.runNumber)) failing.push(run);
    if (!run.failed && offer?.offered && run.runNumber >= offer.runNumber) passing.push(run);
  }
  return { failing, passing };
}

// ---- What people see -------------------------------------------------------------------------------------------------

type ShownRun = Pick<CheckRun, "runId" | "runNumber" | "name" | "branch" | "commitSha" | "commitTitle">;

/** A failure that a project's GitHub panel offers a task for. */
export type OfferedCheck = ShownRun & {
  /** ISO time. */
  failedAt: string;
  /** The task made for an earlier failure of this workflow, until it's done: it may well be for this one too. */
  openTask: { id: string; number: number } | null;
};

/** Where GitHub shows a run and a commit of `repo`, "owner/name". */
export const checkRunUrl = (repo: string, runId: string) => `${githubRepoUrl(repo)}/actions/runs/${encodeURIComponent(runId)}`;
export const commitUrl = (repo: string, sha: string) => `${githubRepoUrl(repo)}/commit/${encodeURIComponent(sha)}`;

/** A commit's name as GitHub shortens it: 598b4ae. */
export const shortSha = (sha: string) => sha.slice(0, 7);

/** What the offer says, and then the task's title. */
export const checkTaskTitle = (name: string) => `Fix failing check: ${name}`;

/**
 * Someone else's words in Markdown that shows them as they are, so nothing in them makes a picture, or a link that hides
 * where it goes. The "_" inside a name and a lone "&" mean nothing there, and stay without the backslash that people would
 * find when they edit the task.
 */
const asWritten = (text: string) => text.replace(/[\\`*~[\]<]|&(?=[#\w]+;)|(?<![a-z\d])_|_(?![a-z\d])/gi, "\\$&");

/**
 * The task's description: which run failed, and at which commit, with links to both. It's in a section, because the task's
 * page shows Markdown as links only there (src/lib/description-sections.ts).
 */
export function checkTaskDescription({ name, runId, runNumber, branch, commitSha, commitTitle }: ShownRun, repo: string) {
  const run = `[${asWritten(name)} #${runNumber}](${checkRunUrl(repo, runId)})`;
  const commit = `[${shortSha(commitSha)}](${commitUrl(repo, commitSha)})`;
  const body = `${run} failed on ${asWritten(branch)}, at commit ${commit}${commitTitle ? `: ${asWritten(commitTitle)}` : "."}`;
  return serializeDescription({ intro: "", sections: [{ title: "Failed run", body }] });
}
