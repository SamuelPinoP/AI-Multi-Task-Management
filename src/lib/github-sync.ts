import "server-only";

// Keeping tasks' pull requests current (#283). Nothing runs on a timer: opening a page that shows a connected project's
// tasks, coming back to one, or Sync now sets off a run, unless the project's last one set out less than 2 minutes ago. A
// run asks GitHub what changed since the one before, links the tasks that pull requests name, and moves them as the
// project's switches say. The rules are in github-sync-core.ts and github-mentions.ts, the requests in github-app.ts.
//
// Every change here locks the project first, then its tasks, then writes: a run, a pasted address and a disconnect wait
// for each other, no task leaves the project halfway, and nothing deadlocks.
import { Prisma } from "@prisma/client";
import { after } from "next/server";
import { refreshCalendarFeeds, requestAppUrl } from "@/lib/calendar-feed-store";
import type { GithubConnection } from "@/lib/github-app";
import { getGithubApp, getGithubInstallations } from "@/lib/github-connect";
import type { GithubProblem } from "@/lib/github-core";
import {
  GITHUB_SYNC_SECONDS,
  githubSyncFloor,
  isOpenOnGithub,
  planGithubSync,
  type GithubItemKind,
  type GithubLink,
  type GithubRecord,
  type GithubSyncRules,
  type LinkableTask,
} from "@/lib/github-sync-core";
import { prisma } from "@/lib/prisma";
import { notifyLive } from "@/lib/realtime-server";
import { moveTasksForPulls } from "@/lib/task-writes";

type Tx = Prisma.TransactionClient;

/** The projects a page shows tasks of: all of `userId`'s, or only this one, or the one this task is in. */
export type GithubSyncScope = { userId: string; projectId?: string; taskId?: string };

/** How many projects one page sets off runs for: the ones that waited longest. The next page takes the others. */
const PROJECTS_AT_ONCE = 3;
/** The first run looks through the 120 pull requests that changed last; the later ones go back to the run before. */
const FIRST_RUN_PAGES = 4;
const LATER_RUN_PAGES = 10;
/** How many open pull requests a run asks for one by one, when more changed than it read. */
const MAX_ASKED_ALONE = 20;
/** How long coming back to a tab waits for a run. A slower one goes on by itself. */
const RETURN_WAIT_MS = 3_000;
const TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

/** A project's run, taken by this request, with what the run before it left. */
type Run = GithubConnection & {
  projectId: string;
  /** "owner/name" */
  repo: string;
  startedAt: Date;
  syncedAt: Date | null;
  connectedAt: Date | null;
  pullsEtag: string | null;
  issuesEtag: string | null;
};

/** What came of a run: how many links it changed and tasks it moved, or why GitHub couldn't be read. */
export type GithubSyncResult = { links: number; moved: number } | { problem: GithubProblem };

/**
 * Takes the runs that are due, so that this request makes them: one statement checks the time and sets it, so of two
 * people opening a project at once only one gets it. The database's clock decides, and `updatedAt` stays as it was.
 */
function takeRuns({ userId, projectId, taskId }: GithubSyncScope) {
  const only = projectId
    ? Prisma.sql`AND p."id" = ${projectId}`
    : taskId
      ? Prisma.sql`AND p."id" = (SELECT "projectId" FROM "Task" WHERE "id" = ${taskId})`
      : Prisma.empty;
  return prisma.$queryRaw<Run[]>`
    UPDATE "Project" SET "githubSyncStartedAt" = now() AT TIME ZONE 'utc'
    WHERE "id" = ANY(ARRAY(
      SELECT p."id" FROM "Project" p
      WHERE (p."userId" = ${userId} OR EXISTS (SELECT 1 FROM "ProjectMember" m WHERE m."projectId" = p."id" AND m."userId" = ${userId})) ${only}
        AND p."githubRepo" IS NOT NULL AND p."githubInstallationId" IS NOT NULL AND p."githubRepositoryId" IS NOT NULL
        AND (p."githubSyncStartedAt" IS NULL OR p."githubSyncStartedAt" <= (now() AT TIME ZONE 'utc') - ${GITHUB_SYNC_SECONDS}::int * interval '1 second')
      ORDER BY p."githubSyncStartedAt" NULLS FIRST LIMIT ${PROJECTS_AT_ONCE}::int
      FOR NO KEY UPDATE SKIP LOCKED
    ))
    RETURNING "id" AS "projectId", "githubRepo" AS "repo", "githubInstallationId" AS "installationId", "githubRepositoryId" AS "repositoryId",
      "githubSyncStartedAt" AS "startedAt", "githubSyncedAt" AS "syncedAt", "githubConnectedAt" AS "connectedAt",
      "githubPullsEtag" AS "pullsEtag", "githubIssuesEtag" AS "issuesEtag"`;
}

/** Makes the runs of `scope` that are due, and gives what came of each. It never throws: the next page tries again. */
async function syncDue(scope: GithubSyncScope, appUrl: string | null): Promise<GithubSyncResult[]> {
  if (!getGithubApp()) return [];
  try {
    return await Promise.all((await takeRuns(scope)).map((run) => sync(run, appUrl)));
  } catch (error) {
    return [failed(error)];
  }
}

function failed(error: unknown): GithubSyncResult {
  // Only which error it was: its message can quote what GitHub said, which can be private.
  const { name, code } = error instanceof Error ? (error as Error & { code?: unknown }) : { name: "UnknownError" };
  console.error("github_sync_failed", { error: name, ...(typeof code === "string" ? { code } : {}) });
  return { problem: "unavailable" };
}

/** For a page or a request that shows tasks: once it's sent, asks GitHub about the projects that are due. */
export async function syncGithubAfter(scope: GithubSyncScope) {
  if (!getGithubApp()) return;
  // After a page's response there's no request left to read this from.
  const appUrl = await requestAppUrl();
  after(() => syncDue(scope, appUrl));
}

/**
 * For someone coming back to a tab, say after merging on GitHub: a due run goes before the question whether anything
 * changed, so what it brings shows right away. A slow GitHub doesn't hold up the answer.
 */
export async function syncGithubOnReturn(scope: GithubSyncScope) {
  if (!getGithubApp()) return;
  const running = syncDue(scope, await requestAppUrl());
  after(() => running);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([running, new Promise((resolve) => (timer = setTimeout(resolve, RETURN_WAIT_MS)))]);
  clearTimeout(timer);
}

/** For Sync now, which waits for it: what came of the project's run, or null when the last one set out too recently. */
export async function syncGithubNow(userId: string, projectId: string): Promise<GithubSyncResult | null> {
  const [result] = await syncDue({ userId, projectId }, await requestAppUrl());
  return result ?? null;
}

// ---- One run ---------------------------------------------------------------------------------------------------------

type Changes = { records: GithubRecord[]; pullsEtag: string | null; issuesEtag: string | null };

async function sync(run: Run, appUrl: string | null): Promise<GithubSyncResult> {
  try {
    const changes = await readChanges(run);
    if ("problem" in changes) return changes;
    const applied = await prisma.$transaction(async (tx) => {
      const rules = await lockConnection(tx, run);
      // The repository changed meanwhile, or this run took so long that another one started.
      if (!rules || rules.startedAt?.getTime() !== run.startedAt.getTime()) return NOTHING;
      const applied = changes.records.length > 0 ? await applyRecords(tx, run, changes.records, rules) : NOTHING;
      await tx.$executeRaw`
        UPDATE "Project" SET "githubSyncedAt" = "githubSyncStartedAt", "githubPullsEtag" = ${changes.pullsEtag}, "githubIssuesEtag" = ${changes.issuesEtag}
        WHERE "id" = ${run.projectId}`;
      return applied;
    }, TRANSACTION);
    tellPeople(run.projectId, applied, { appUrl, everyTab: true });
    return { links: applied.links, moved: applied.moved };
  } catch (error) {
    return failed(error);
  }
}

/** Asks GitHub what changed since the last run: the pull requests, and the issues only when someone pasted one's address. */
async function readChanges(run: Run): Promise<Changes | { problem: GithubProblem }> {
  const github = getGithubInstallations();
  if (!github) return { problem: "unavailable" };
  const since = run.syncedAt && githubSyncFloor(run);
  const [joined, links] = await Promise.all([
    // Pull requests that haven't changed since may name a task that only now came to the project, so they're read again.
    since && prisma.taskEvent.findFirst({ where: { kind: "PROJECT", createdAt: { gte: since }, task: { projectId: run.projectId } }, select: { id: true } }),
    prisma.taskLink.findMany({
      where: { repositoryId: run.repositoryId, task: { projectId: run.projectId }, OR: [{ kind: "ISSUE" }, { state: { in: ["OPEN", "DRAFT"] } }] },
      select: { kind: true, number: true, state: true },
      distinct: ["number"],
    }),
  ]);
  const read = (kind: GithubItemKind, etag: string | null) =>
    github.changes(run, kind, { repo: run.repo, etag, since, pages: since ? LATER_RUN_PAGES : FIRST_RUN_PAGES });
  const issueNumbers = new Set(links.filter((link) => link.kind === "ISSUE").map((link) => link.number));
  const [pulls, issues] = await Promise.all([
    read("PULL_REQUEST", joined ? null : run.pullsEtag),
    issueNumbers.size > 0 ? read("ISSUE", run.issuesEtag) : null,
  ]);
  if ("problem" in pulls) return pulls;
  // Issues can be turned off on GitHub, which leaves pull requests as they are.
  const listed = issues && "records" in issues ? issues : null;
  const records = [...(pulls.records ?? []), ...(listed?.records ?? []).filter((issue) => issueNumbers.has(issue.number))];

  // When more changed than a run reads, the open links it didn't reach are asked for by number, or they'd stay open.
  const seen = new Set(records.map((record) => record.number));
  const missed = links.filter(
    ({ kind, number, state }) => number !== null && !seen.has(number) && state && isOpenOnGithub(state) && !(kind === "ISSUE" ? (listed?.complete ?? true) : pulls.complete),
  );
  for (const answer of await Promise.all(missed.slice(0, MAX_ASKED_ALONE).map(({ kind, number }) => github.item(run, kind === "ISSUE" ? "ISSUE" : "PULL_REQUEST", number!, run.repo)))) {
    if ("record" in answer) records.push(answer.record);
  }
  return { records, pullsEtag: pulls.etag, issuesEtag: listed ? listed.etag : run.issuesEtag };
}

// ---- Writing it down ---------------------------------------------------------------------------------------------------

type Connected = GithubConnection & { projectId: string };
type Rules = GithubSyncRules & { startedAt: Date | null };

/** Locks the project for this transaction, and reads its switches; null when it's no longer connected to the repository. */
async function lockConnection(tx: Tx, { projectId, repositoryId }: Connected): Promise<Rules | null> {
  const [project] = await tx.$queryRaw<{ startOnOpen: boolean; finishOnMerge: boolean; startedAt: Date | null; syncedAt: Date | null; connectedAt: Date | null }[]>`
    SELECT "githubStartOnOpen" AS "startOnOpen", "githubFinishOnMerge" AS "finishOnMerge", "githubSyncStartedAt" AS "startedAt",
      "githubSyncedAt" AS "syncedAt", "githubConnectedAt" AS "connectedAt"
    FROM "Project" WHERE "id" = ${projectId} AND "githubRepositoryId" = ${repositoryId} AND "githubInstallationId" IS NOT NULL
    FOR NO KEY UPDATE`;
  return project ? { ...project, floor: githubSyncFloor(project) } : null;
}

type Applied = { links: number; moved: number; /** Whose tasks moved. */ owners: string[] };
const NOTHING: Applied = { links: 0, moved: 0, owners: [] };

/** Who pasted a pull request's or an issue's address, and on which task. */
type Paste = { taskId: string; userId: string };

/** Links the project's tasks to `records` and moves them, inside a transaction that holds the project (`lockConnection`). */
async function applyRecords(tx: Tx, { projectId, repositoryId }: Connected, records: GithubRecord[], rules: GithubSyncRules, paste?: Paste): Promise<Applied> {
  const items = records.map((record) => record.number);
  const named = [...new Set(records.flatMap((record) => [...record.names.keys()]))];
  // Locked, so that none of them changes or leaves the project before its links are written.
  const tasks = await tx.$queryRaw<LinkableTask[]>`
    SELECT "id", "number", "status"::text AS "status", "deletedAt" IS NOT NULL AS "trashed" FROM "Task"
    WHERE "projectId" = ${projectId} AND ("number" = ANY(${named}::int[]) OR "id" = ${paste?.taskId ?? null}
      OR "id" IN (SELECT "taskId" FROM "TaskLink" WHERE "repositoryId" = ${repositoryId} AND "number" = ANY(${items}::int[])))
    ORDER BY "id" FOR NO KEY UPDATE`;
  if (tasks.length === 0) return NOTHING;
  const links = await tx.taskLink.findMany({
    where: { repositoryId, number: { in: items }, taskId: { in: tasks.map((task) => task.id) } },
    select: { id: true, taskId: true, kind: true, number: true, url: true, title: true, author: true, state: true, changedAt: true, closes: true, pasted: true },
  });

  const plan = planGithubSync({ records, tasks, links: links as GithubLink[], rules, pastedTo: paste?.taskId });
  if (plan.create.length > 0) await tx.taskLink.createMany({ data: plan.create.map((link) => ({ ...link, repositoryId })) });
  for (const { id, fields } of plan.update) await tx.taskLink.update({ where: { id }, data: fields });
  if (plan.remove.length > 0) await tx.taskLink.deleteMany({ where: { id: { in: plan.remove } } });
  const owners = await moveTasksForPulls(plan.moves, paste?.userId ?? null, tx);
  // One task can move twice, when a pull request opened it and another one's merge finished it since the last run.
  return { links: plan.create.length + plan.update.length + plan.remove.length, moved: new Set(plan.moves.map((move) => move.taskId)).size, owners };
}

/** Tells the project's people what changed: their open pages, and when a task moved, their phones and calendar feeds. */
function tellPeople(projectId: string, { links, moved, owners }: Applied, { appUrl, everyTab }: { appUrl: string | null; everyTab: boolean }) {
  if (links + moved === 0) return;
  const scope = { userIds: owners, projectIds: [projectId] };
  notifyLive(scope, "change", {}, { everyTab, phones: moved > 0 });
  if (moved > 0) refreshCalendarFeeds(scope, appUrl);
}

// ---- Pasted addresses ------------------------------------------------------------------------------------------------

/** Links a task to a pull request or an issue someone pasted the address of. False when the task or the repository left the project meanwhile. */
export async function linkPastedRecord(connected: Connected, record: GithubRecord, paste: Paste) {
  const applied = await prisma.$transaction(async (tx) => {
    const rules = await lockConnection(tx, connected);
    if (!rules) return null;
    const applied = await applyRecords(tx, connected, [record], rules, paste);
    const linked = await tx.taskLink.count({ where: { taskId: paste.taskId, repositoryId: connected.repositoryId, number: record.number } });
    return linked > 0 ? applied : null;
  }, TRANSACTION);
  if (applied) tellPeople(connected.projectId, applied, { appUrl: null, everyTab: false });
  return applied !== null;
}

// ---- The project's repository ------------------------------------------------------------------------------------------

type Repository = { githubRepo: string | null; githubInstallationId: string | null; githubRepositoryId: string | null };

/**
 * Gives a project another repository, or none, in a transaction. What the last one's sync left goes with it, on the
 * project and on its tasks. Connecting the same one again, say after installing the app anew, keeps all of it. False,
 * changing nothing, when the project isn't as `where` asks.
 */
export async function setProjectRepository(tx: Tx, projectId: string, repository: Repository, where: Prisma.ProjectWhereInput = {}) {
  const { githubRepositoryId } = repository;
  if (githubRepositoryId) {
    const again = await tx.project.updateMany({ where: { AND: [where], id: projectId, githubRepositoryId }, data: repository });
    if (again.count > 0) return true;
  }
  const { count } = await tx.project.updateMany({
    where: { AND: [where], id: projectId },
    data: {
      ...repository,
      githubConnectedAt: githubRepositoryId ? new Date() : null,
      githubSyncStartedAt: null,
      githubSyncedAt: null,
      githubPullsEtag: null,
      githubIssuesEtag: null,
    },
  });
  if (count === 0) return false;
  await tx.taskLink.deleteMany({ where: { repositoryId: { not: null }, task: { projectId } } });
  return true;
}
