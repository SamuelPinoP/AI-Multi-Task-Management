import type { Prisma } from "@prisma/client";
import { projectAccessWhere } from "@/lib/project-access-core";

/** Tasks the user can see: their own, and tasks in projects they belong to. */
export function visibleTaskWhere(userId: string) {
  return { deletedAt: null, OR: [{ userId }, { project: projectAccessWhere(userId) }] } satisfies Prisma.TaskWhereInput;
}

/**
 * A task's pull requests and issues on GitHub (#283), the last changed first. The repository can be private, so only the
 * project's people get them: someone who left it still sees the tasks they made there, without these.
 */
export function githubLinksFor(userId: string) {
  return {
    where: { kind: { not: "SOURCE" }, task: { project: projectAccessWhere(userId) } },
    orderBy: [{ changedAt: "desc" }, { id: "asc" }],
    select: { id: true, kind: true, number: true, title: true, url: true, author: true, state: true, closes: true, pasted: true, follows: true, changedAt: true },
  } satisfies Prisma.Task$linksArgs;
}

/**
 * What task responses include: project, assignee, subtasks and blockers
 * (SMART-02). Subtasks and blockers are limited to tasks the user can see.
 */
export function taskInclude(userId: string) {
  const visible = visibleTaskWhere(userId);
  return {
    project: { select: { id: true, name: true, color: true } },
    assignee: { select: { id: true, name: true, email: true, role: true } },
    subtasks: { where: visible, orderBy: { createdAt: "asc" }, select: { id: true, title: true, status: true } },
    blockedBy: {
      where: { blockedBy: visible },
      orderBy: { createdAt: "asc" },
      select: { blockedBy: { select: { id: true, title: true, status: true } } },
    },
    // Labels (#276), as `{ label }` rows like `blockedBy`; `labelsOfTask` flattens them.
    labels: { orderBy: { label: { name: "asc" } }, select: { label: { select: { id: true, name: true, color: true, projectId: true } } } },
    links: githubLinksFor(userId),
  } satisfies Prisma.TaskInclude;
}
