import "server-only";

// Importing the issues a connected repository already has (#489). An issue becomes a task the way a new one does while the
// project syncs them (#488), so whichever comes first, it makes one task. How far an import gets, and what happens to a page
// that can't be saved, is the shared importer's business (src/lib/import/); this is GitHub's part, for the route.
import type { GithubConnection, GithubInstallations } from "@/lib/github-app";
import { GITHUB_IMPORT, type IssueScope } from "@/lib/github-import-core";
import { addIssueTasks, type IssueRecord } from "@/lib/github-issues";
import { lockConnection, TRANSACTION } from "@/lib/github-sync";
import type { ImportRun } from "@/lib/import/core";
import { forgetImport, loadImport, saveImportPage, startImport, tellWhenImportPauses } from "@/lib/import/store";
import { prisma } from "@/lib/prisma";
import { activityText, type WriteActor } from "@/lib/writes";

const importOf = (projectId: string) => ({ projectId, source: GITHUB_IMPORT });

/** The project's import of issues: unfinished, or the last one that finished. */
export const loadIssueImport = (projectId: string) => loadImport(importOf(projectId));

/** Forgets how far it got. Its tasks stay, and importing again skips their issues. */
export const forgetIssueImport = (projectId: string) => forgetImport(importOf(projectId));

type Connected = { projectId: string; connection: GithubConnection };

/** Starts an import of `total` issues, or gives null when the project isn't connected to that repository any more. */
export function startIssueImport({ projectId, connection }: Connected, { scope, total }: { scope: IssueScope; total: number }) {
  return prisma.$transaction(async (tx) => ((await lockConnection(tx, { projectId, ...connection })) ? startImport(importOf(projectId), { scope, total }, tx) : null), TRANSACTION);
}

type IssuePage = Exclude<Awaited<ReturnType<GithubInstallations["issuePage"]>>, { problem: unknown }>;

/**
 * Makes tasks of the issues on `run`'s next page, for `user`, who imports them. They follow their issues when the project
 * syncs new ones. Gives the import as it is then, or null when it's gone, with its repository or without.
 */
export async function saveIssuePage({ projectId, connection, repo, user }: Connected & { repo: string; user: WriteActor }, run: ImportRun, { records, unreadable, next }: IssuePage) {
  const connected = { projectId, ...connection };
  const page = {
    // What can't be read has no `issue` and is in `unreadable`.
    items: records.filter((record): record is IssueRecord => record.issue !== undefined),
    unreadable: unreadable.map((number) => ({ item: number === null ? "One issue" : `#${number}`, reason: "What GitHub said about it couldn't be read." })),
    next,
  };
  const saved = await prisma.$transaction(async (tx) => {
    const rules = await lockConnection(tx, connected);
    if (!rules) return null;
    const now = await saveImportPage(
      importOf(projectId),
      run,
      page,
      {
        save: (issues, part) => addIssueTasks(part, connected, issues, { follow: rules.issuesSince !== null, importedBy: user.id }),
        nameOf: (issue) => `#${issue.number}`,
        userId: user.id,
        activity: activityText(`Imported issues from ${repo}`, user),
      },
      tx,
    );
    // A sync can have seen one of these issues change since GitHub gave this page, before it had a task to change. Without
    // GitHub's tag, the next one reads the latest changes again.
    await tx.$executeRaw`UPDATE "Project" SET "githubIssuesEtag" = NULL WHERE "id" = ${projectId}`;
    return now;
  }, TRANSACTION);
  if (saved) tellWhenImportPauses(importOf(projectId), saved);
  return saved;
}
