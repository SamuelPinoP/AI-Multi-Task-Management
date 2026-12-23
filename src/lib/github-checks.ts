import "server-only";

// A task for each check that fails on the default branch of a connected repository (#491). A sync (github-sync.ts) reads the
// branch's latest runs and writes down which workflows fail there. The project's GitHub panel offers a task for each, and
// remembers which ones someone made or dismissed. The rules and the words are in github-checks-core.ts.
import type { Prisma } from "@prisma/client";
import type { GithubConnection, GithubInstallations } from "@/lib/github-app";
import { checkRunUrl, checkTaskDescription, checkTaskTitle, planChecks, type CheckRun, type OfferedCheck } from "@/lib/github-checks-core";
import type { Db } from "@/lib/db-client";
import { prisma } from "@/lib/prisma";
import { taskCreateSchema } from "@/lib/schemas/task";
import { addSourceLink, createTask, type TaskWithDetails } from "@/lib/task-writes";
import { refuse, type WriteActor, type WriteResult } from "@/lib/writes";

type Tx = Prisma.TransactionClient;

/** What a sync read of the default branch, to keep with the project. */
export type ReadChecks = {
  /** Null when nothing changed since the last time, or GitHub didn't say. */
  runs: CheckRun[] | null;
  /** What GitHub gave with them, for the next time. */
  etag: string | null;
  branch: string | null;
};

async function knownChecks(projectId: string, db: Db) {
  const checks = await db.failingCheck.findMany({ where: { projectId }, select: { workflowId: true, runNumber: true, state: true } });
  return checks.map(({ workflowId, runNumber, state }) => ({ workflowId, runNumber, offered: state === "OFFERED" }));
}

/**
 * Asks GitHub for the default branch's latest runs: one request, and another for the workflows' names when there's a failure
 * to offer. When GitHub doesn't answer, the offers stay as they are, and the rest of the sync goes on.
 */
export async function readChecks(
  { projectId, ...run }: GithubConnection & { projectId: string; defaultBranch: string | null; runsEtag: string | null },
  github: GithubInstallations,
): Promise<ReadChecks> {
  const answer = await github.checkRuns(run, { branch: run.defaultBranch, etag: run.runsEtag });
  if ("problem" in answer) return { runs: null, etag: run.runsEtag, branch: run.defaultBranch };
  const { runs, etag, branch } = answer;
  if (!runs || planChecks(runs, await knownChecks(projectId, prisma)).failing.length === 0) return { runs, etag, branch };
  const names = await github.workflowNames(run);
  return { runs: runs.map((check) => ({ ...check, name: names.get(check.workflowId) ?? check.name })), etag, branch };
}

/** Writes down what `runs` change, inside a transaction that holds the project, and says how many offers came and went. */
export async function saveChecks(tx: Tx, projectId: string, runs: readonly CheckRun[]) {
  const { failing, passing } = planChecks(runs, await knownChecks(projectId, tx));
  for (const { workflowId, runId, runNumber, name, branch, commitSha, commitTitle, endedAt } of failing) {
    const failure = { runId, runNumber, name, branch, commitSha, commitTitle, failedAt: endedAt, state: "OFFERED" } as const;
    await tx.failingCheck.upsert({ where: { projectId_workflowId: { projectId, workflowId } }, create: { projectId, workflowId, ...failure }, update: failure });
  }
  if (passing.length > 0) {
    await tx.failingCheck.updateMany({ where: { projectId, workflowId: { in: passing.map((run) => run.workflowId) } }, data: { state: "PASSED" } });
  }
  return { failing: failing.length, passing: passing.length };
}

/** The failures the project's panel offers a task for, the last one first, in the repository `repo`, "owner/name". */
export async function offeredChecks(projectId: string, repo: string): Promise<OfferedCheck[]> {
  const checks = await prisma.failingCheck.findMany({
    where: { projectId, state: "OFFERED" },
    orderBy: [{ failedAt: "desc" }, { workflowId: "asc" }],
    select: {
      runId: true,
      runNumber: true,
      name: true,
      branch: true,
      commitSha: true,
      commitTitle: true,
      failedAt: true,
      task: { select: { id: true, number: true, status: true, projectId: true, deletedAt: true } },
    },
  });
  if (checks.length === 0) return [];
  // An AI app may have made the task already, from the run's address (#479).
  const made = await prisma.taskLink.findMany({
    where: { kind: "SOURCE", url: { in: checks.map((check) => checkRunUrl(repo, check.runId)) }, task: { projectId, deletedAt: null } },
    select: { url: true },
  });
  return checks
    .filter((check) => !made.some((link) => link.url === checkRunUrl(repo, check.runId)))
    .map(({ task, failedAt, ...check }) => {
      const open = task && task.projectId === projectId && !task.deletedAt && task.status !== "DONE";
      return { ...check, failedAt: failedAt.toISOString(), openTask: open ? { id: task.id, number: task.number } : null };
    });
}

/** Longer than Prisma's own limits: a cold database can take seconds to answer. */
const TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

/** Makes the task that the project offers for the failure of `runId`. Of two people at once, one makes it. */
export async function createCheckTask(actor: WriteActor, projectId: string, runId: string): Promise<WriteResult<TaskWithDetails>> {
  return prisma.$transaction(async (tx) => {
    const [project] = await tx.$queryRaw<{ repo: string | null }[]>`SELECT "githubRepo" AS "repo" FROM "Project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
    const check = await tx.failingCheck.findFirst({ where: { projectId, runId, state: "OFFERED" } });
    if (!project?.repo || !check) return refuse(409, "Someone already took care of this check, or it has run again since.");
    const created = await createTask(actor, taskCreateSchema.parse({ title: checkTaskTitle(check.name), description: checkTaskDescription(check, project.repo), projectId }), tx);
    if (!created.ok) return created;
    // So that an AI app that's given the run's address finds this task (#479).
    await addSourceLink(created.value.id, checkRunUrl(project.repo, runId), tx);
    await tx.failingCheck.update({ where: { projectId_workflowId: { projectId, workflowId: check.workflowId } }, data: { state: "CREATED", taskId: created.value.id } });
    return created;
  }, TRANSACTION);
}

/** Dismisses the failure of `runId` for good. False when the project didn't offer it any more. */
export async function dismissCheck(projectId: string, runId: string) {
  const { count } = await prisma.failingCheck.updateMany({ where: { projectId, runId, state: "OFFERED" }, data: { state: "DISMISSED" } });
  return count > 0;
}
