/**
 * Keeping tasks' pull requests current (#283), the parts without a server: how often a project asks GitHub, what GitHub's
 * answers say, and what a run changes. src/lib/github-sync.ts asks GitHub and writes to the database.
 */
import { githubRepoUrl, safeGithubUrl } from "@/lib/github-core";
import { readGithubIssue, type GithubIssue } from "@/lib/github-issues-core";
import { tasksNamedBy, type TaskMention } from "@/lib/github-mentions";

/** A project asks GitHub at most this often, however many people have it open. */
export const GITHUB_SYNC_SECONDS = 2 * 60;

/** Seconds until the project may ask GitHub again: 0 once its last run set out 2 minutes ago, or when none ever did. */
export function secondsUntilGithubSync(startedAt: Date | null, now: Date) {
  if (!startedAt) return 0;
  return Math.max(0, Math.ceil(GITHUB_SYNC_SECONDS - (now.getTime() - startedAt.getTime()) / 1000));
}

/** How long a run may take until what it changed is written down: mostly about a second. */
const RUN_SECONDS = 10;

/** Whether a page drawn now can't show yet what a run changes: opening it sets one off, or one just set out. */
export function githubSyncUnderWay(startedAt: Date | null, now: Date) {
  return secondsUntilGithubSync(startedAt, now) === 0 || secondsUntilGithubSync(startedAt, now) > GITHUB_SYNC_SECONDS - RUN_SECONDS;
}

/** How long after such a page starts it looks again. */
export const GITHUB_LOOK_AGAIN_MS = 3_000;

/** How far a run looks back past the one before it, for clocks that differ and changes GitHub was still writing down. */
const OVERLAP_MS = 5 * 60_000;

/**
 * What came before counts as already seen: the start of the last run that worked, or of the connection before the first
 * one, less a few minutes. Null when neither is known.
 */
export function githubSyncFloor({ syncedAt, connectedAt }: { syncedAt: Date | null; connectedAt: Date | null }) {
  const since = syncedAt ?? connectedAt;
  return since && new Date(since.getTime() - OVERLAP_MS);
}

// ---- GitHub's answers ------------------------------------------------------------------------------------------------

export type GithubItemState = "OPEN" | "DRAFT" | "MERGED" | "CLOSED";
export type GithubItemKind = "PULL_REQUEST" | "ISSUE";

/** A pull request or an issue as GitHub has it now. */
export type GithubRecord = {
  kind: GithubItemKind;
  number: number;
  url: string;
  title: string;
  /** Who opened it: their GitHub username, or null once that account is deleted. */
  author: string | null;
  state: GithubItemState;
  /** When it was merged, closed or, while open, last updated. */
  changedAt: Date;
  updatedAt: Date;
  mergedAt: Date | null;
  /** The tasks a pull request names, by number. An issue names none: only a pasted address links one, or the task it was made from or that was made from it. */
  names: ReadonlyMap<number, TaskMention>;
  /** What a task made from an issue takes from it (#488). Never on a pull request. */
  issue?: GithubIssue;
};

type ApiItem = {
  number?: unknown;
  title?: unknown;
  html_url?: unknown;
  user?: { login?: unknown } | null;
  state?: unknown;
  draft?: unknown;
  merged_at?: unknown;
  closed_at?: unknown;
  updated_at?: unknown;
  created_at?: unknown;
  body?: unknown;
  head?: { ref?: unknown } | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

function time(value: unknown) {
  const date = new Date(text(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Reads one of GitHub's pull requests or issues; null for anything else. `repo` is the repository's name, "owner/name". */
export function readGithubRecord(value: unknown, kind: GithubItemKind, repo: string): GithubRecord | null {
  const item = (value ?? {}) as ApiItem;
  const updatedAt = time(item.updated_at);
  if (typeof item.number !== "number" || !Number.isInteger(item.number) || typeof item.title !== "string" || !updatedAt) return null;
  const mergedAt = kind === "PULL_REQUEST" ? time(item.merged_at) : null;
  // GitHub calls a merged pull request closed, and a draft one open.
  const state = mergedAt ? "MERGED" : item.state === "closed" ? "CLOSED" : kind === "PULL_REQUEST" && item.draft === true ? "DRAFT" : "OPEN";
  const issue = kind === "ISSUE" ? readGithubIssue(item) : undefined;
  return {
    kind,
    number: item.number,
    url: safeGithubUrl(item.html_url, `${githubRepoUrl(repo)}/${kind === "ISSUE" ? "issues" : "pull"}/${item.number}`),
    title: item.title,
    author: text(item.user?.login) || null,
    state,
    changedAt: mergedAt ?? (state === "CLOSED" ? time(item.closed_at) : null) ?? updatedAt,
    updatedAt,
    mergedAt,
    names: kind === "ISSUE" ? new Map() : tasksNamedBy({ branch: text(item.head?.ref), title: item.title, description: text(item.body) }),
    ...(issue ? { issue } : {}),
  };
}

export const isOpenOnGithub = (state: GithubItemState) => state === "OPEN" || state === "DRAFT";

// ---- What a run changes ----------------------------------------------------------------------------------------------

/** What a task's link says about its pull request or issue. */
export type GithubLinkFields = Pick<GithubRecord, "kind" | "number" | "url" | "title" | "author" | "state" | "changedAt"> & {
  /** Merging it finishes the task. */
  closes: boolean;
  /** Only a pasted address holds it to the task. */
  pasted: boolean;
};
export type GithubLink = GithubLinkFields & { id: string; taskId: string; /** The task follows this issue (#488). */ follows: boolean };

type TaskStatus = "TODO" | "IN_PROGRESS" | "DONE";
/** A task of the connected project. One in the Trash keeps its links current, but no pull request moves it. */
export type LinkableTask = { id: string; number: number; status: TaskStatus; trashed: boolean };

export type GithubMove = { taskId: string; status: TaskStatus; /** When it happened. */ at: Date } & (
  | { /** The pull request that moves it. */ pull: number; issue?: undefined }
  | { /** The issue it follows (#488), which was closed or reopened. */ issue: number; pull?: undefined }
);

export type GithubSyncRules = {
  /** The project's two switches. */
  startOnOpen: boolean;
  finishOnMerge: boolean;
  /** Pull requests merged before this were merged before the app was looking, and finish nothing. */
  floor: Date | null;
};

export type GithubSyncPlan = {
  create: Array<GithubLinkFields & { taskId: string }>;
  update: Array<{ id: string; fields: GithubLinkFields }>;
  remove: string[];
  moves: GithubMove[];
};

/** What a link shows of `record`, whoever or whatever made it. */
export function githubLinkFields({ kind, number, url, title, author, state, changedAt }: GithubRecord) {
  return { kind, number, url, title, author, state, changedAt };
}

const LINK_FIELDS = ["kind", "number", "url", "title", "author", "state", "closes", "pasted"] as const;

const sameLink = (a: GithubLinkFields, b: GithubLinkFields) =>
  LINK_FIELDS.every((field) => a[field] === b[field]) && a.changedAt.getTime() === b.changedAt.getTime();

/**
 * What GitHub's `records` change in a project: `tasks` are its own tasks that they name or are linked to, and `links` the
 * ones it has to them. Nothing outside `tasks` can change, whatever a pull request says. `pastedTo` is the task someone
 * pasted the records' address on.
 *
 * - A task's links are what the pull requests say now, plus the pasted ones and the issue it follows.
 * - A task moves only when a pull request opens or merges between two runs, so whoever moves it back afterwards has the
 *   last word. Open: To do becomes In progress. Merged, saying "Fixes AM-142": Done. "Part of AM-142" moves nothing.
 * - A task that follows an issue (#488) is Done once the issue is closed, and To do again when it's reopened, in the Trash
 *   too, where it would otherwise miss it. While the issue is open, pull requests move the task as any other.
 */
export function planGithubSync({
  records,
  tasks,
  links,
  rules,
  pastedTo,
}: {
  records: readonly GithubRecord[];
  tasks: readonly LinkableTask[];
  links: readonly GithubLink[];
  rules: GithubSyncRules;
  pastedTo?: string;
}): GithubSyncPlan {
  const plan: GithubSyncPlan = { create: [], update: [], remove: [], moves: [] };
  const byNumber = new Map(tasks.map((task) => [task.number, task]));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const statuses = new Map(tasks.map((task) => [task.id, task.status]));
  const pastedOn = pastedTo ? byId.get(pastedTo) : undefined;

  // In the order things happened, so a task that one pull request starts and another finishes ends up done.
  for (const record of [...records].sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime() || a.number - b.number)) {
    const held = new Map(links.filter((link) => link.number === record.number).map((link) => [link.taskId, link]));
    const wanted = new Map<LinkableTask, TaskMention | null>();
    for (const [number, says] of record.names) {
      const task = byNumber.get(number);
      if (task) wanted.set(task, says);
    }
    for (const link of held.values()) {
      const task = byId.get(link.taskId);
      if (task && wanted.has(task)) continue;
      if (task && (link.pasted || link.follows)) wanted.set(task, null);
      else plan.remove.push(link.id);
    }
    if (pastedOn && !wanted.has(pastedOn)) wanted.set(pastedOn, null);

    for (const [task, says] of wanted) {
      const link = held.get(task.id);
      const { kind, number, state, changedAt } = record;
      const fields: GithubLinkFields = { ...githubLinkFields(record), closes: says === "closes", pasted: says === null && !link?.follows };
      if (!link) plan.create.push({ taskId: task.id, ...fields });
      else if (!sameLink(link, fields)) plan.update.push({ id: link.id, fields });

      const status = statuses.get(task.id);
      if (link?.follows) {
        const follow = state === "CLOSED" && status !== "DONE" ? "DONE" : state === "OPEN" && link.state === "CLOSED" && status === "DONE" ? "TODO" : null;
        if (!follow) continue;
        statuses.set(task.id, follow);
        plan.moves.push({ taskId: task.id, status: follow, issue: number, at: changedAt });
        continue;
      }
      if (kind !== "PULL_REQUEST" || task.trashed) continue;
      const opened = isOpenOnGithub(state) && !(link && isOpenOnGithub(link.state));
      const merged = record.mergedAt !== null && (link ? link.state !== "MERGED" : rules.floor !== null && record.mergedAt >= rules.floor);
      let move: GithubMove | null = null;
      if (opened && says !== "part-of" && status === "TODO" && rules.startOnOpen) move = { taskId: task.id, status: "IN_PROGRESS", pull: number, at: changedAt };
      if (merged && says === "closes" && status !== "DONE" && rules.finishOnMerge) move = { taskId: task.id, status: "DONE", pull: number, at: changedAt };
      if (!move) continue;
      statuses.set(task.id, move.status);
      plan.moves.push(move);
    }
  }
  return plan;
}

/** What a run changed. A task counts once: made from a new issue, moved, or like its issue again in some other way (#488). */
export type GithubSyncCounts = {
  added?: number;
  moved: number;
  updated?: number;
  /** Links to pull requests and issues, on tasks not counted for them. */
  links: number;
  /** Checks that failed on the default branch, which the project now offers tasks for (#491), and offers that went because the check passes again. */
  failing?: number;
  passing?: number;
};

export function changedByGithubSync({ added = 0, moved, updated = 0, links, failing = 0, passing = 0 }: GithubSyncCounts) {
  return added + moved + updated + links + failing + passing > 0;
}

/** What came of a run, for whoever clicked Sync now. */
export function describeGithubSync({ added = 0, moved, updated = 0, links, failing = 0, passing = 0 }: GithubSyncCounts) {
  const part = (count: number, thing: string, what: string) => (count > 0 ? [`${count} ${thing}${count === 1 ? "" : "s"} ${what}`] : []);
  const parts = [
    ...part(added, "task", "added"),
    ...part(moved, "task", "moved"),
    ...part(updated, "task", "updated"),
    ...part(links, "link", "updated"),
    ...part(failing, "failing check", "found"),
    ...part(passing, "check", passing === 1 ? "passes again" : "pass again"),
  ];
  return parts.length > 0 ? `${parts.join(", ")}.` : "Nothing new on GitHub.";
}

/** The same when the last run set out too recently for another one, such as when opening the page set it off. */
export function describeGithubWait(seconds: number) {
  return `GitHub was asked less than 2 minutes ago. You can sync again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

/** What the task's history says a pull request's move came through: "marked it done via GitHub (PR #12)". */
export function githubVia(pull: number) {
  return `GitHub (PR #${pull})`;
}

/** The same for what came from the issue a task follows (#488). */
export function githubIssueVia(issue: number) {
  return `GitHub (issue #${issue})`;
}

export function isGithubVia(via: string | null) {
  return via !== null && /^GitHub \((?:PR|issue) #\d+\)$/.test(via);
}

// ---- When a run sets out ---------------------------------------------------------------------------------------------

/** The pages with tasks of all the reader's projects. */
const PAGES_WITH_ALL_TASKS = ["/", "/tasks", "/board", "/today", "/events", "/events/calendar", "/roadmap"];

/**
 * Which projects' tasks the page at `pathname` shows, for someone who comes back to it: one project's, the project's of
 * one task, all of the reader's, or null for a page without tasks. Opening these pages sets off a run too.
 */
export function githubSyncScopeOf(pathname: string): { projectId?: string; taskId?: string } | null {
  if (PAGES_WITH_ALL_TASKS.includes(pathname)) return {};
  const [, area, id, view, ...rest] = pathname.split("/");
  if (!id || rest.length > 0) return null;
  if (area === "tasks" && view === undefined) return { taskId: id };
  if (area === "projects" && (view === undefined || view === "board")) return { projectId: id };
  return null;
}
