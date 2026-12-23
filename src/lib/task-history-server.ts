import "server-only";
import type { Prisma } from "@prisma/client";
import type { Db } from "@/lib/db-client";
import { prisma } from "@/lib/prisma";
import { getProjectAccess } from "@/lib/project-access";
import { formatTaskDueDateInput } from "@/lib/task-date-buckets";
import { diffTaskHistory, mayCommentOnTask, type TaskEventKind, type TaskHistoryState } from "@/lib/task-history";

/** What a task's history compares (#279). */
export const HISTORY_SELECT = {
  id: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  dueDate: true,
  project: { select: { name: true } },
  section: { select: { name: true } },
  assignee: { select: { name: true } },
  labels: { select: { label: { select: { name: true } } } },
} satisfies Prisma.TaskSelect;

type HistoryRow = Prisma.TaskGetPayload<{ select: typeof HISTORY_SELECT }>;

function stateOf(task: HistoryRow): TaskHistoryState {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate ? formatTaskDueDateInput(task.dueDate) : null,
    projectName: task.project?.name ?? null,
    sectionName: task.section?.name ?? null,
    assigneeName: task.assignee?.name ?? null,
    labelNames: task.labels.map((row) => row.label.name).sort(),
  };
}

/** The tasks' current state, to compare after a change. `db` is a transaction's client inside one (#310). */
export async function loadHistoryStates(ids: string[], db: Db = prisma) {
  const rows = await db.task.findMany({ where: { id: { in: ids } }, select: HISTORY_SELECT });
  return new Map(rows.map((row) => [row.id, stateOf(row)]));
}

/**
 * Who changed a task, and what through when it wasn't the app itself, such as "Claude" (#479). `id` is null for a change
 * AI Multi made by itself, as when a pull request merges (#283).
 */
export type HistoryActor = { id: string | null; via?: string };

/**
 * Records what changed on each task between `before` and now. `actor` can differ from task to task. `except` is what this
 * change left alone: when that's different too, something else changed it meanwhile, and says so itself.
 */
export async function recordTaskChanges(
  before: Map<string, TaskHistoryState>,
  actor: HistoryActor | ((taskId: string) => HistoryActor),
  db: Db = prisma,
  { except = [] }: { except?: readonly TaskEventKind[] } = {},
) {
  const after = await loadHistoryStates([...before.keys()], db);
  const data = [...before].flatMap(([taskId, old]) => {
    const now = after.get(taskId);
    const changes = now ? diffTaskHistory(old, now).filter((event) => !except.includes(event.kind)) : [];
    const { id: actorId, via = null } = typeof actor === "function" ? actor(taskId) : actor;
    return changes.map((event) => ({ ...event, taskId, actorId, via }));
  });
  if (data.length) await db.taskEvent.createMany({ data });
}

export async function recordTaskCreated(taskId: string, actor: HistoryActor, db: Db = prisma) {
  await db.taskEvent.create({ data: { taskId, actorId: actor.id, via: actor.via ?? null, kind: "CREATED" } });
}

/**
 * Who may comment on a task: its owner for a personal task; for a project
 * task, Owners and Editors, and its assignee even with view-only access.
 */
export async function canCommentOnTask(
  task: { userId: string; projectId: string | null; assignee: { userId: string | null } | null },
  userId: string,
  db: Db = prisma,
) {
  const assigneeUserId = task.assignee?.userId ?? null;
  // Only a project task that isn't assigned to this person needs their role in the project.
  const access = task.projectId && assigneeUserId !== userId ? await getProjectAccess(task.projectId, userId, db) : null;
  return mayCommentOnTask({ userId: task.userId, projectId: task.projectId, assigneeUserId }, userId, access?.accessLevel ?? null);
}
