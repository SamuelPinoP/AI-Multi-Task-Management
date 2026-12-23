import "server-only";

// Sending a task to GitHub as a new issue (#490), in the repository its project is connected to. The task links to the issue
// from then on. While the project syncs new issues (#488), it also follows it, as if a sync had made the task of the issue.
// What the issue says is in github-send-core.ts, and the requests to GitHub are in github-app.ts.
import type { GithubConnection, GithubInstallations } from "@/lib/github-app";
import { updateIssueTasks } from "@/lib/github-issues";
import { issueText, type GithubSendProblem } from "@/lib/github-send-core";
import { lockConnection, tellPeople } from "@/lib/github-sync";
import { githubLinkFields, type GithubRecord } from "@/lib/github-sync-core";
import { prisma } from "@/lib/prisma";

/** Longer than GitHub can take to answer, and than a new token before it. */
const TRANSACTION = { maxWait: 10_000, timeout: 45_000 };

/** The task's new issue, by its number, or why there's none: `linked` when it had one, `changed` when it left the project or the repository did, and `lost` when GitHub opened `issue` but the task couldn't be linked to it. */
export type SentTask = { issue: number; problem?: undefined } | { problem: GithubSendProblem | "changed" } | { problem: "linked" | "lost"; issue: number };

/**
 * Opens an issue from the task and links the task to it.
 *
 * GitHub is asked while the project and the task are locked. So two people who send a task at once open one issue, and no
 * sync or import comes across the new issue before the task has it, and makes a second task of it.
 */
export async function sendTaskToGithub(
  { taskId, projectId, repo, connection, github }: { taskId: string; projectId: string; repo: string; connection: GithubConnection; github: GithubInstallations },
  appUrl: string,
): Promise<SentTask> {
  const names = await prisma.label.findMany({ where: { tasks: { some: { taskId } } }, select: { name: true } });
  const known = await github.issueLabels(connection, names.map((label) => label.name));
  if ("problem" in known) return known;

  const connected = { projectId, ...connection };
  let opened = null as GithubRecord | null;
  try {
    const { updated = 0, ...sent } = await prisma.$transaction(async (tx): Promise<SentTask & { updated?: number }> => {
      const rules = await lockConnection(tx, connected);
      const [locked] = rules ? await tx.$queryRaw<unknown[]>`SELECT 1 FROM "Task" WHERE "id" = ${taskId} AND "projectId" = ${projectId} AND "deletedAt" IS NULL FOR NO KEY UPDATE` : [];
      if (!rules || !locked) return { problem: "changed" };
      const task = await tx.task.findUniqueOrThrow({
        where: { id: taskId },
        select: {
          number: true,
          title: true,
          description: true,
          assignee: { select: { user: { select: { githubUsername: true } } } },
          links: { where: { kind: "ISSUE" }, select: { number: true } },
        },
      });
      if (task.links.length > 0) return { problem: "linked", issue: task.links[0].number! };
      const text = issueText(task, appUrl);
      if (!text) return { problem: "too-long" };

      const username = task.assignee?.user?.githubUsername;
      const answer = await github.openIssue(connection, { ...text, labels: known.labels, assignees: username ? [username] : [] }, repo);
      if ("problem" in answer) return answer;
      opened = answer.record;
      const { number } = opened;
      const follows = rules.issuesSince !== null;
      await tx.syncedIssue.createMany({ data: [{ projectId, repositoryId: connection.repositoryId, number }], skipDuplicates: true });
      await tx.taskLink.create({ data: { ...githubLinkFields(opened), taskId, repositoryId: connection.repositoryId, follows, pasted: !follows }, select: { id: true } });
      return { issue: number, updated: (await updateIssueTasks(tx, connected, [opened])).length };
    }, TRANSACTION);
    if (sent.problem === undefined) tellPeople(projectId, { moved: 0, updated, links: 1 }, { appUrl, everyTab: false });
    return sent;
  } catch (error) {
    if (!opened) throw error;
    // Only which error it was: its message can quote the issue.
    const { name, code } = error instanceof Error ? (error as Error & { code?: unknown }) : { name: "UnknownError" };
    console.error("github_send_failed", { error: name, ...(typeof code === "string" ? { code } : {}) });
    return { problem: "lost", issue: opened.number };
  }
}
