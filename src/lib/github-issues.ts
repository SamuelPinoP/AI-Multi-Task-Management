import "server-only";

// Tasks made of a connected repository's issues (#488), in the database. A sync calls these inside its transaction, which
// holds the project locked, and the tasks that follow the issues (src/lib/github-sync.ts), and so does an import
// (src/lib/github-import.ts). What a task takes from its issue is in github-issues-core.ts, and the writes to the tasks in
// task-writes.ts.
import type { Prisma } from "@prisma/client";
import type { GithubIssue } from "@/lib/github-issues-core";
import { issueAssignee, issueDescription, issueLabelNames, issueTitle } from "@/lib/github-issues-core";
import { withoutSentLine } from "@/lib/github-send-core";
import { githubLinkFields, type GithubRecord } from "@/lib/github-sync-core";
import { LABELS_PER_OWNER_MAX, labelNameKey, nextLabelColor } from "@/lib/labels";
import { createIssueTasks, matchTasksToIssues, type IssueTaskFields } from "@/lib/task-writes";

type Tx = Prisma.TransactionClient;
/** The project and the repository it's connected to. */
type Connected = { projectId: string; repositoryId: string };
export type IssueRecord = GithubRecord & { issue: GithubIssue };

/** The project's label for each name, in lower case (`labelNameKey`). It makes the missing ones, as far as a project may have more. */
async function projectLabels(tx: Tx, projectId: string, names: readonly string[]) {
  const load = () => tx.label.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, color: true } });
  const byName = (labels: Awaited<ReturnType<typeof load>>) => new Map(labels.toReversed().map((label) => [labelNameKey(label.name), label.id]));
  const labels = await load();
  const known = byName(labels);
  const missing = new Map(names.filter((name) => !known.has(labelNameKey(name))).map((name) => [labelNameKey(name), name]));
  const colors = labels.map((label) => label.color);
  const data = [...missing.values()].slice(0, Math.max(0, LABELS_PER_OWNER_MAX - labels.length)).map((name) => {
    const color = nextLabelColor(colors);
    colors.push(color);
    return { projectId, name, color };
  });
  if (data.length === 0) return known;
  // Someone can add a label of the same name meanwhile, which is then the one.
  await tx.label.createMany({ data, skipDuplicates: true });
  return byName(await load());
}

/** The project's members by the GitHub username they connected with (#487), in lower case, whoever joined first. */
async function projectMembers(tx: Tx, projectId: string) {
  const members = await tx.projectMember.findMany({
    where: { projectId, user: { githubUsername: { not: null } } },
    orderBy: { createdAt: "desc" },
    select: { id: true, user: { select: { githubUsername: true } } },
  });
  return new Map(members.flatMap(({ id, user }) => (user?.githubUsername ? [[user.githubUsername.toLowerCase(), id] as const] : [])));
}

/** What tasks take from `records` in this project: a new one, or `task`, which follows the issue already. */
async function matchIssues(tx: Tx, projectId: string, records: readonly IssueRecord[]) {
  const names = new Map(records.map((record) => [record.number, issueLabelNames(record.issue.labels)]));
  const labels = await projectLabels(tx, projectId, [...names.values()].flat());
  const members = await projectMembers(tx, projectId);
  return (record: IssueRecord, task?: { number: number; assigneeId: string | null }): IssueTaskFields => ({
    title: issueTitle(record),
    description: issueDescription(task ? withoutSentLine(record.issue.body, task.number) : record.issue.body),
    assigneeId: issueAssignee(record.issue.assignees, members, task?.assigneeId),
    labelIds: names.get(record.number)!.flatMap((name) => labels.get(labelNameKey(name)) ?? []),
  });
}

/**
 * Makes a task of each of `records` that never became one in this project. Each issue's row in `SyncedIssue` says that it
 * did, even once the task is gone, and the database keeps it to one, so no run makes a second one. Gives how many it made.
 *
 * The tasks follow their issues, unless someone imports them (#489) into a project that doesn't sync them: those are people's
 * to change from the start, and keep their issue as one someone pasted, like the tasks left once the switch is turned off.
 */
export async function addIssueTasks(
  tx: Tx,
  { projectId, repositoryId }: Connected,
  records: readonly IssueRecord[],
  { follow = true, importedBy = null }: { follow?: boolean; importedBy?: string | null } = {},
) {
  if (records.length === 0) return 0;
  const keys = await tx.syncedIssue.createManyAndReturn({
    data: records.map(({ number }) => ({ projectId, repositoryId, number })),
    skipDuplicates: true,
    select: { number: true },
  });
  const numbers = new Set(keys.map((key) => key.number));
  const added = records.filter((record) => numbers.has(record.number));
  if (added.length === 0) return 0;
  const { userId } = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { userId: true } });
  const fieldsOf = await matchIssues(tx, projectId, added);
  const issues = added.map((record) => ({
    number: record.number,
    openedAt: record.issue.openedAt,
    closedAt: record.state === "CLOSED" ? record.changedAt : null,
    fields: fieldsOf(record),
    link: { ...githubLinkFields(record), repositoryId, follows: follow, pasted: !follow },
  }));
  await createIssueTasks(issues, { userId, projectId, importedBy }, tx);
  return added.length;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** Makes the tasks that follow `records` like their issues again, but for the status, which moves with the pull requests' tasks. Gives the ones it changed. */
export async function updateIssueTasks(tx: Tx, { projectId, repositoryId }: Connected, records: readonly GithubRecord[]) {
  const issues = new Map(records.filter((record): record is IssueRecord => record.issue !== undefined).map((record) => [record.number, record]));
  if (issues.size === 0) return [];
  const links = await tx.taskLink.findMany({
    where: { follows: true, repositoryId, number: { in: [...issues.keys()] }, task: { projectId } },
    select: { number: true, task: { select: { id: true, number: true, title: true, description: true, assigneeId: true, labels: { select: { labelId: true } } } } },
  });
  if (links.length === 0) return [];
  const fieldsOf = await matchIssues(tx, projectId, links.map((link) => issues.get(link.number!)!));
  const changes = new Map<string, { issue: number; fields: IssueTaskFields }>();
  for (const { number, task } of links) {
    const fields = fieldsOf(issues.get(number!)!, task);
    const { title, description, assigneeId, labelIds } = fields;
    const same = title === task.title && description === task.description && assigneeId === task.assigneeId && sameSet(labelIds, task.labels.map((label) => label.labelId));
    if (!same) changes.set(task.id, { issue: number!, fields });
  }
  await matchTasksToIssues(changes, tx);
  return [...changes.keys()];
}
