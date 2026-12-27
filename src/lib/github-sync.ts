import "server-only";

// Keeping tasks' pull requests current (#283). Nothing runs on a timer: opening a page that shows a connected project's
// tasks, coming back to one, or Sync now sets off a run, unless the project's last one set out less than 2 minutes ago. A
// run asks GitHub what changed since the one before, links the tasks that pull requests name, and moves them as the
// project's switches say. While the project syncs new issues (#488), it also makes a task of each and keeps the tasks it
// made like their issues. And it finds the workflows that fail on the default branch, which the project offers tasks for
// (#491). The rules are in github-sync-core.ts, github-mentions.ts, github-issues-core.ts and github-checks-core.ts, the
// requests in github-app.ts, the issues' tasks in github-issues.ts, and the failing checks in github-checks.ts.
//
// Every change here locks the project first, then its tasks, then writes: a run, a pasted address and a disconnect wait
// for each other, no task leaves the project halfway, and nothing deadlocks.
import { Prisma } from "@prisma/client";
import { after } from "next/server";
import { refreshCalendarFeeds, requestAppUrl } from "@/lib/calendar-feed-store";
import type { GithubConnection, GithubInstallations } from "@/lib/github-app";
import { readChecks, saveChecks } from "@/lib/github-checks";
import { getGithubApp, getGithubInstallations } from "@/lib/github-connect";
import type { GithubProblem } from "@/lib/github-core";
import { GITHUB_IMPORT } from "@/lib/github-import-core";
import { addIssueTasks, updateIssueTasks } from "@/lib/github-issues";
import { issuesSince, wholeSecond } from "@/lib/github-issues-core";
import {
  GITHUB_SYNC_SECONDS,
  changedByGithubSync,
  githubSyncFloor,
  isOpenOnGithub,
  planGithubSync,
  type GithubItemKind,
  type GithubLink,
  type GithubRecord,
  type GithubSyncCounts,
  type GithubSyncRules,
  type LinkableTask,
} from "@/lib/github-sync-core";
import { forgetImport } from "@/lib/import/store";
import { prisma } from "@/lib/prisma";
import { notifyLive } from "@/lib/realtime-server";
import { moveTasksForGithub } from "@/lib/task-writes";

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
export const TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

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
  /** When someone turned "Sync new issues" on (#488); null while it's off. */
  issuesSince: Date | null;
  /** The default branch, for its failing checks (#491); null when nobody has asked GitHub for it yet. */
  defaultBranch: string | null;
  runsEtag: string | null;
};

/** What came of a run: what it changed, or why GitHub couldn't be read. */
export type GithubSyncResult = GithubSyncCounts | { problem: GithubProblem };

/**
 * Takes the runs that are due, so that this request makes them: one statement checks the time and sets it, so of two
 * people opening a project at once only one gets it. The database's clock decides, and `updatedAt` stays as it was.
 * A project that's being changed right now is left to the next page, unless this `waits`: then it checks the time once
 * the change is saved.
 */
function takeRuns({ userId, projectId, taskId }: GithubSyncScope, waits: boolean) {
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
      FOR NO KEY UPDATE ${waits ? Prisma.empty : Prisma.sql`SKIP LOCKED`}
    ))
    RETURNING "id" AS "projectId", "githubRepo" AS "repo", "githubInstallationId" AS "installationId", "githubRepositoryId" AS "repositoryId",
      "githubSyncStartedAt" AS "startedAt", "githubSyncedAt" AS "syncedAt", "githubConnectedAt" AS "connectedAt",
      "githubPullsEtag" AS "pullsEtag", "githubIssuesEtag" AS "issuesEtag", "githubIssuesSince" AS "issuesSince",
      "githubDefaultBranch" AS "defaultBranch", "githubRunsEtag" AS "runsEtag"`;
}

/** Makes the runs of `scope` that are due, and gives what came of each. It never throws: the next page tries again. */
async function syncDue(scope: GithubSyncScope, appUrl: string | null, waits = false): Promise<GithubSyncResult[]> {
  if (!getGithubApp()) return [];
  try {
    return await Promise.all((await takeRuns(scope, waits)).map((run) => sync(run, appUrl)));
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

/**
 * For Sync now, which waits for it: what came of the project's run, or null when the last one set out too recently. It
 * waits for a change to the project that's being saved too, because null says that GitHub was just asked.
 */
export async function syncGithubNow(userId: string, projectId: string): Promise<GithubSyncResult | null> {
  const [result] = await syncDue({ userId, projectId }, await requestAppUrl(), true);
  return result ?? null;
}

// ---- One run ---------------------------------------------------------------------------------------------------------

type Changes = { records: GithubRecord[]; pullsEtag: string | null; issuesEtag: string | null };

async function sync(run: Run, appUrl: string | null): Promise<GithubSyncResult> {
  const github = getGithubInstallations();
  if (!github) return { problem: "unavailable" };
  try {
    const [changes, checks] = await Promise.all([readChanges(run, github), readChecks(run, github)]);
    if ("problem" in changes) return changes;
    const applied = await prisma.$transaction(async (tx) => {
      const rules = await lockConnection(tx, run);
      // The repository changed meanwhile, or this run took so long that another one started.
      if (!rules || rules.startedAt?.getTime() !== run.startedAt.getTime()) return NOTHING;
      const applied = changes.records.length > 0 ? await applyRecords(tx, run, changes.records, rules) : NOTHING;
      const added = rules.issuesSince ? await addIssueTasks(tx, run, issuesSince(changes.records, rules.issuesSince)) : 0;
      const checked = checks.runs ? await saveChecks(tx, run.projectId, checks.runs) : {};
      // The panel may have written down another default branch meanwhile, which is newer than this run's.
      await tx.$executeRaw`
        UPDATE "Project" SET "githubSyncedAt" = "githubSyncStartedAt", "githubPullsEtag" = ${changes.pullsEtag}, "githubIssuesEtag" = ${changes.issuesEtag},
          "githubRunsEtag" = ${checks.etag}, "githubDefaultBranch" = COALESCE("githubDefaultBranch", ${checks.branch})
        WHERE "id" = ${run.projectId}`;
      return { ...applied, added, ...checked };
    }, TRANSACTION);
    tellPeople(run.projectId, applied, { appUrl, everyTab: true });
    return applied;
  } catch (error) {
    return failed(error);
  }
}

/** Asks GitHub what changed since the last run: the pull requests, and the issues only when tasks follow them or someone pasted one's address. */
async function readChanges(run: Run, github: GithubInstallations): Promise<Changes | { problem: GithubProblem }> {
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
  const read = (kind: GithubItemKind, etag: string | null, since: Date | null) =>
    github.changes(run, kind, { repo: run.repo, etag, since, pages: since ? LATER_RUN_PAGES : FIRST_RUN_PAGES });
  const [pulls, issues] = await Promise.all([
    read("PULL_REQUEST", joined ? null : run.pullsEtag, since),
    // The first run needn't look for issues from before the repository was connected, as it does for pull requests.
    run.issuesSince || links.some((link) => link.kind === "ISSUE") ? read("ISSUE", run.issuesEtag, run.issuesSince ? (githubSyncFloor(run) ?? run.issuesSince) : since) : null,
  ]);
  if ("problem" in pulls) return pulls;
  // Without the issues, a new one would never become a task: the next run has to look as far back as this one.
  if (run.issuesSince && issues && "problem" in issues) return issues;
  const listed = issues && "records" in issues ? issues : null;
  // Each issue GitHub listed goes on, followed or not: someone can turn "Sync new issues" on right now, and the next run won't see them again.
  const records = [...(pulls.records ?? []), ...(listed?.records ?? [])];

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
type Rules = GithubSyncRules & { startedAt: Date | null; issuesSince: Date | null };

/** Locks the project for this transaction, and reads its switches; null when it's no longer connected to the repository. */
export async function lockConnection(tx: Tx, { projectId, repositoryId }: Connected): Promise<Rules | null> {
  const [project] = await tx.$queryRaw<(Omit<Rules, "floor"> & { syncedAt: Date | null; connectedAt: Date | null })[]>`
    SELECT "githubStartOnOpen" AS "startOnOpen", "githubFinishOnMerge" AS "finishOnMerge", "githubSyncStartedAt" AS "startedAt",
      "githubSyncedAt" AS "syncedAt", "githubConnectedAt" AS "connectedAt", "githubIssuesSince" AS "issuesSince"
    FROM "Project" WHERE "id" = ${projectId} AND "githubRepositoryId" = ${repositoryId} AND "githubInstallationId" IS NOT NULL
    FOR NO KEY UPDATE`;
  return project ? { ...project, floor: githubSyncFloor(project) } : null;
}

type Applied = GithubSyncCounts & { /** Whose tasks moved. */ owners?: string[] };
const NOTHING = { added: 0, moved: 0, updated: 0, links: 0, owners: [] } satisfies Applied;

/** Who pasted a pull request's or an issue's address, and on which task. */
type Paste = { taskId: string; userId: string };

/** Links the project's tasks to `records`, moves them, and brings the ones that follow an issue up to date, inside a transaction that holds the project (`lockConnection`). */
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
    select: { id: true, taskId: true, kind: true, number: true, url: true, title: true, author: true, state: true, changedAt: true, closes: true, pasted: true, follows: true },
  });

  const plan = planGithubSync({ records, tasks, links: links as GithubLink[], rules, pastedTo: paste?.taskId });
  if (plan.create.length > 0) await tx.taskLink.createMany({ data: plan.create.map((link) => ({ ...link, repositoryId })) });
  for (const { id, fields } of plan.update) await tx.taskLink.updateMany({ where: { id }, data: fields });
  if (plan.remove.length > 0) await tx.taskLink.deleteMany({ where: { id: { in: plan.remove } } });
  // What an issue says first, so the news that it was closed has its title as it is now.
  const edited = links.some((link) => link.follows) ? await updateIssueTasks(tx, { projectId, repositoryId }, records) : [];
  const owners = await moveTasksForGithub(plan.moves, paste?.userId ?? null, tx);

  // What people see of it. A task in the Trash keeps up unseen, and one can move twice, when a pull request opened it and
  // another one's merge finished it since the last run.
  const seen = new Set(tasks.filter((task) => !task.trashed).map((task) => task.id));
  const moved = new Set(plan.moves.map((move) => move.taskId).filter((id) => seen.has(id)));
  const updated = edited.filter((id) => seen.has(id) && !moved.has(id));
  // A changed issue changes the link of the task that follows it too, which says nothing more.
  const followed = new Map(links.filter((link) => link.follows).map((link) => [link.id, link.taskId]));
  const told = new Set([...plan.moves.filter((move) => move.issue !== undefined).map((move) => move.taskId), ...edited]);
  const relinked = plan.update.filter(({ id }) => !told.has(followed.get(id) ?? ""));
  return { ...NOTHING, moved: moved.size, updated: updated.length, links: plan.create.length + relinked.length + plan.remove.length, owners };
}

/** Tells the project's people what changed: their open pages, and when a task did, their phones and calendar feeds. */
export function tellPeople(projectId: string, applied: Applied, { appUrl, everyTab }: { appUrl: string | null; everyTab: boolean }) {
  if (!changedByGithubSync(applied)) return;
  const { added = 0, moved, updated = 0, owners = [] } = applied;
  const scope = { userIds: owners, projectIds: [projectId] };
  const tasks = added + moved + updated > 0;
  notifyLive(scope, "change", {}, { everyTab, phones: tasks });
  if (tasks) refreshCalendarFeeds(scope, appUrl);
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

type Repository = { githubRepo: string | null; githubInstallationId: string | null; githubRepositoryId: string | null; githubDefaultBranch: string | null };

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
      githubRunsEtag: null,
      githubIssuesSince: null,
    },
  });
  if (count === 0) return false;
  await tx.taskLink.deleteMany({ where: { repositoryId: { not: null }, task: { projectId } } });
  await tx.syncedIssue.deleteMany({ where: { projectId } });
  await tx.failingCheck.deleteMany({ where: { projectId } });
  await forgetImport({ projectId, source: GITHUB_IMPORT }, tx);
  return true;
}

/**
 * Turns "Sync new issues" on or off (#488), in a transaction. On: issues opened from now on become tasks. Off: the tasks
 * stay, keep their issue as one someone pasted, and are people's to change. False, changing nothing, when the project isn't
 * connected to a repository.
 */
export async function setIssueSync(tx: Tx, projectId: string, on: boolean) {
  const [project] = await tx.$queryRaw<{ issuesSince: Date | null }[]>`
    SELECT "githubIssuesSince" AS "issuesSince" FROM "Project" WHERE "id" = ${projectId} AND "githubInstallationId" IS NOT NULL AND "githubRepositoryId" IS NOT NULL
    FOR NO KEY UPDATE`;
  if (!project) return false;
  // Two people can flip it at once: turned on already, it keeps its time.
  if (on !== (project.issuesSince !== null)) {
    await tx.project.update({ where: { id: projectId }, data: { githubIssuesSince: on ? wholeSecond(new Date()) : null }, select: { id: true } });
  }
  if (!on) await tx.taskLink.updateMany({ where: { follows: true, task: { projectId } }, data: { follows: false, pasted: true } });
  return true;
}
