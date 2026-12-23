import "server-only";

// Creating, changing and trashing tasks: the rules of POST /api/tasks, and of PATCH and DELETE
// /api/tasks/[id], in one place (#310), so the AI assistant's changes follow them too. Each
// function takes the database to use (Prisma, or a transaction's client so several changes apply
// together) and returns the task or a refusal with its status (src/lib/writes.ts). The routes
// check the request body first (src/lib/schemas/task.ts) and run the follow-ups.
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { createActivities, createActivity } from "@/lib/activity";
import { gainsEstimate, newSubtaskFollows } from "@/lib/ai/estimate-core";
import type { Db } from "@/lib/db-client";
import { followsIssueText } from "@/lib/github-links";
import { githubIssueVia, githubVia, type GithubMove } from "@/lib/github-sync-core";
import { dropLabelsOutsideScope, labelScopeFor, resolveTaskLabelIds, setTaskLabels } from "@/lib/labels-server";
import { visibleNoteWhere } from "@/lib/note-access";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, projectAccessWhere, unauthorizedProjectResponse } from "@/lib/project-access";
import type { TaskCreateData, TaskUpdateData } from "@/lib/schemas/task";
import { findSectionFor } from "@/lib/section-writes";
import { nextCompletedAt } from "@/lib/task-completion";
import type { TaskEventKind } from "@/lib/task-history";
import { loadHistoryStates, recordTaskChanges, recordTaskCreated, type HistoryActor } from "@/lib/task-history-server";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";
import { activityText, refuse, type WriteActor, type WriteResult } from "@/lib/writes";

/** A task as the task routes return it. */
export type TaskWithDetails = Prisma.TaskGetPayload<{ include: ReturnType<typeof taskInclude> }>;

/** A task moved to the Trash: what Activity and the calendar feeds need. */
export type TrashedTask = { id: string; title: string; userId: string; projectId: string | null };

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** Tasks the person may change: their own and those in their projects, not in the Trash. */
function changeableTaskWhere(id: string, userId: string): Prisma.TaskWhereInput {
  return { id, deletedAt: null, OR: [{ userId }, { project: projectAccessWhere(userId) }] };
}

export async function createTask(actor: WriteActor, input: TaskCreateData, db: Db = prisma): Promise<WriteResult<TaskWithDetails>> {
  const { parentId, noteId, assigneeId } = input;
  let projectId = input.projectId;
  let sectionId = input.sectionId ?? null;

  // A subtask (SMART-02) goes in its parent's project and section (#650), one level deep.
  let parentDescription: string | null = null;
  if (parentId) {
    const parent = await db.task.findFirst({
      where: { id: parentId, ...visibleTaskWhere(actor.id) },
      select: { projectId: true, parentId: true, description: true, sectionId: true },
    });
    if (!parent) return refuse(400, "Invalid parent task");
    if (parent.parentId) return refuse(400, "Subtasks can't have their own subtasks");
    projectId = parent.projectId;
    sectionId = parent.sectionId;
    parentDescription = parent.description;
  }

  // A task made from a note (SMART-05) goes in the note's project.
  if (noteId) {
    const note = await db.note.findFirst({ where: { id: noteId, ...visibleNoteWhere(actor.id) }, select: { projectId: true } });
    if (!note) return refuse(400, "Invalid note");
    // A subtask keeps its parent's project.
    if (!parentId) projectId = note.projectId;
  }

  if (projectId) {
    const access = await getProjectAccess(projectId, actor.id, db);
    if (!access) return refuse(400, "Invalid project");
    if (!canEditProjectContent(access)) return refuse(403, unauthorizedProjectResponse("create tasks").error);
  }

  if (assigneeId) {
    if (!projectId) return refuse(400, "Assignee requires a project");
    const member = await db.projectMember.findFirst({ where: { id: assigneeId, projectId } });
    if (!member) return refuse(400, "Invalid assignee");
  }

  // A section (#650) must be one of the task's project's.
  if (sectionId && !parentId) {
    const section = await findSectionFor(projectId, sectionId, db);
    if ("ok" in section) return section;
  }

  // Labels (#276) come from the task's project, or from the creator's personal labels.
  const labels = await resolveTaskLabelIds(input.labelIds, projectId ? { projectId } : { userId: actor.id }, db);
  if (labels.error) return refuse(400, labels.error);

  const status = input.status ?? "TODO";
  const task = await db.task.create({
    data: {
      title: input.title,
      description: input.description || null,
      status,
      // No priority unless one is picked (#361).
      priority: input.priority ?? "NONE",
      dueDate: input.dueDate,
      completedAt: status === "DONE" ? new Date() : null,
      recurrence: input.recurrence ?? "NONE",
      userId: actor.id,
      projectId,
      assigneeId,
      sectionId,
      parentId,
      noteId,
      labels: labels.ids?.length ? { create: labels.ids.map((labelId) => ({ labelId })) } : undefined,
    },
    include: taskInclude(actor.id),
  });

  await recordTaskCreated(task.id, actor, db);
  const done = status === "DONE";
  await createActivity(
    {
      userId: actor.id,
      action: done ? "COMPLETED_TASK" : "CREATED_TASK",
      message: activityText(`${done ? "Completed task" : "Created task"}: “${task.title}”`, actor),
      entityType: "TASK",
      entityId: task.id,
      projectId: task.projectId,
    },
    db,
  );
  return {
    ok: true,
    value: task,
    followUp: {
      feeds: { userIds: [actor.id], projectIds: [task.projectId] },
      // The assignee hears about it in their inbox (SMART-08).
      assigned: task.assigneeId ? task : undefined,
      // A subtask of a task with an estimate gets its own once it exists (#540).
      estimate: parentId && newSubtaskFollows(parentDescription, task.description) ? { parentId, subtaskIds: [task.id] } : undefined,
    },
  };
}

/** What a task takes from the GitHub issue it follows (#488), as the history names it. */
const FROM_ISSUE: readonly TaskEventKind[] = ["TITLE", "DESCRIPTION", "STATUS", "ASSIGNEE", "LABEL_ADDED", "LABEL_REMOVED"];

/** Whether `input` gives a task another title, description or assignee, or other labels. */
async function rewritesTask(
  task: { id: string; title: string; description: string | null; assigneeId: string | null },
  input: Pick<TaskUpdateData, "title" | "description" | "assigneeId"> & { labelIds?: string[] },
  db: Db,
) {
  if (input.title !== task.title || input.assigneeId !== task.assigneeId) return true;
  if (input.description !== undefined && (input.description || null) !== task.description) return true;
  if (!input.labelIds) return false;
  const labels = await db.taskLabel.findMany({ where: { taskId: task.id }, select: { labelId: true } });
  return !sameSet(input.labelIds, labels.map((label) => label.labelId));
}

/** Replaces a task's fields with `input`, as the task's edit form saves it. A description left out stays, as lists save (#768). */
export async function updateTask(actor: WriteActor, id: string, input: TaskUpdateData, db: Db = prisma): Promise<WriteResult<TaskWithDetails>> {
  let { projectId, assigneeId, sectionId, labelIds } = input;

  const kept = await db.task.findUnique({
    where: { id },
    select: {
      projectId: true,
      assigneeId: true,
      parent: { select: { projectId: true, sectionId: true } },
      links: { where: { follows: true }, select: { number: true } },
    },
  });
  // A subtask always stays in its parent's project (SMART-02) and section (#650).
  if (kept?.parent) {
    projectId = kept.parent.projectId;
    sectionId = kept.parent.sectionId;
  }
  // A task that follows a GitHub issue (#488) gets its title, description, status, labels and assignee from there, until it
  // leaves the project. A page sends them back as they were when it was drawn, which says nothing, so they're left alone.
  const issue = kept?.links[0]?.number ?? null;
  const follows = issue !== null && kept?.projectId === projectId;
  if (follows && !actor.via) {
    assigneeId = kept.assigneeId;
    labelIds = undefined;
  }

  if (projectId) {
    const access = await getProjectAccess(projectId, actor.id, db);
    if (!access) return refuse(400, "Invalid project");
    if (!canEditProjectContent(access)) return refuse(403, unauthorizedProjectResponse("edit tasks").error);
  }

  if (assigneeId && !projectId) return refuse(400, "Assignee requires a project");
  if (assigneeId && projectId) {
    const member = await db.projectMember.findFirst({ where: { id: assigneeId, projectId } });
    if (!member) return refuse(400, "Invalid assignee");
  }
  if (!projectId) assigneeId = null;

  const existingTask = await db.task.findFirst({
    where: changeableTaskWhere(id, actor.id),
    select: { id: true, status: true, title: true, userId: true, projectId: true, assigneeId: true, description: true, parentId: true, sectionId: true },
  });
  if (!existingTask) return refuse(404, "Task not found");
  // A save that leaves the status alone doesn't write it: a pull request can merge while the save is under way (#283).
  const keepsStatus = input.status === input.statusSeen;

  if (existingTask.projectId) {
    const existingAccess = await getProjectAccess(existingTask.projectId, actor.id, db);
    if (!canEditProjectContent(existingAccess)) return refuse(403, unauthorizedProjectResponse("edit tasks").error);
  }

  // A task sits in one of its own project's sections (#650). Left out, it keeps its section, unless it moves to another project.
  if (sectionId === undefined) sectionId = existingTask.projectId === projectId ? existingTask.sectionId : null;
  else if (sectionId && !kept?.parent) {
    const section = await findSectionFor(projectId, sectionId, db);
    if ("ok" in section) return section;
  }

  // Labels (#276): `labelIds` replaces the set; leaving it out keeps the labels that still fit.
  const labelScope = labelScopeFor({ projectId, userId: existingTask.userId });
  const labels = await resolveTaskLabelIds(labelIds, labelScope, db);
  if (labels.error) return refuse(400, labels.error);

  if (follows) {
    // A new status is always meant. An AI's change starts from the task as it is now, so anything else that differs is too.
    const restatused = !keepsStatus && input.status !== existingTask.status;
    if (restatused || (actor.via && (await rewritesTask(existingTask, { ...input, assigneeId, labelIds: labels.ids }, db)))) {
      return refuse(409, followsIssueText(existingTask.title, issue));
    }
  }

  // The history (#279) compares the task before and after this change.
  const before = await loadHistoryStates([id], db);

  const updated = await db.task.updateMany({
    where: { id, deletedAt: null },
    data: {
      // The page that moves a followed task out of the project had these from its issue, and may have them as they were.
      ...(issue !== null && !actor.via ? {} : { title: input.title, description: input.description === undefined ? undefined : input.description || null }),
      ...(keepsStatus || follows ? {} : { status: input.status, completedAt: nextCompletedAt(existingTask.status, input.status) }),
      priority: input.priority,
      dueDate: input.dueDate,
      recurrence: input.recurrence,
      projectId,
      ...(follows ? {} : { assigneeId }),
      sectionId,
    },
  });
  if (updated.count === 0) return refuse(404, "Task not found");

  // Moving a task to another project moves its subtasks too; their assignees belonged to the old one.
  if (existingTask.projectId !== projectId) {
    await db.task.updateMany({ where: { parentId: id }, data: { projectId, assigneeId: null, sectionId } });
    // So did the old project's labels.
    const subtasks = await db.task.findMany({ where: { parentId: id }, select: { id: true } });
    await dropLabelsOutsideScope([id, ...subtasks.map((subtask) => subtask.id)], labelScope, db);
  } else if (existingTask.sectionId !== sectionId) {
    // Subtasks follow their parent into its section (#650).
    await db.task.updateMany({ where: { parentId: id }, data: { sectionId } });
  }
  if (labels.ids && !follows) await setTaskLabels(id, labels.ids, db === prisma ? undefined : db);
  await recordTaskChanges(before, actor, db, { except: follows ? FROM_ISSUE : keepsStatus ? ["STATUS"] : [] });

  const task = await db.task.findUnique({ where: { id }, include: taskInclude(actor.id) });
  if (!task) return refuse(404, "Task not found");
  const completed = !keepsStatus && existingTask.status !== "DONE" && task.status === "DONE";
  // Edits in the app show in the task's history only; the AI assistant's show in Activity too (#310).
  if (completed || actor.via) {
    await createActivity(
      {
        userId: existingTask.userId,
        action: completed ? "COMPLETED_TASK" : "UPDATED_TASK",
        message: activityText(`${completed ? "Completed task" : "Updated task"}: “${task.title}”`, actor),
        entityType: "TASK",
        entityId: task.id,
        projectId: task.projectId,
      },
      db,
    );
  }

  return {
    ok: true,
    value: task,
    followUp: {
      // Subtasks moved with it, so both projects' people may see a change.
      feeds: { userIds: [existingTask.userId], projectIds: [existingTask.projectId, projectId] },
      // A new assignee hears about it in their inbox (SMART-08).
      assigned: task.assigneeId && task.assigneeId !== existingTask.assigneeId ? task : undefined,
      // A task that just got its estimate passes it on to its subtasks without one (#540).
      estimate: task.subtasks.length > 0 && gainsEstimate(existingTask, existingTask.description, task.description) ? { parentId: id } : undefined,
    },
  };
}

/** Moves a task to the Trash, where whoever trashed it, or its owner, can restore it. */
export async function trashTask(actor: WriteActor, id: string, db: Db = prisma): Promise<WriteResult<TrashedTask>> {
  const existingTask = await db.task.findFirst({
    where: changeableTaskWhere(id, actor.id),
    select: { id: true, title: true, userId: true, projectId: true },
  });
  if (!existingTask) return refuse(404, "Task not found");

  if (existingTask.projectId) {
    const existingAccess = await getProjectAccess(existingTask.projectId, actor.id, db);
    if (!canEditProjectContent(existingAccess)) return refuse(403, unauthorizedProjectResponse("delete tasks").error);
  }

  const deleted = await db.task.updateMany({
    where: { id, deletedAt: null },
    data: { deletedAt: new Date(), deletedById: actor.id },
  });
  if (deleted.count === 0) return refuse(404, "Task not found");

  await createActivity(
    {
      userId: existingTask.userId,
      action: "DELETED_ITEM",
      message: activityText(`Deleted task: “${existingTask.title}”`, actor),
      entityType: "TASK",
      entityId: existingTask.id,
      projectId: existingTask.projectId,
    },
    db,
  );
  return { ok: true, value: existingTask, followUp: { feeds: { userIds: [existingTask.userId], projectIds: [existingTask.projectId] } } };
}

// ---- What a sync with GitHub writes ----------------------------------------------------------------------------------
//
// One transaction can bring 300 issues and as many pull requests, with the project locked meanwhile. So these take all of
// them at once and make one short query for each changed task at most: with the dozen it takes to change one alone, 300
// ran out of the transaction's 20 seconds, and so would every sync after that one.

/**
 * Moves tasks as their pull requests say (#283), and as the issues they follow do (#488); the history and Activity say "via
 * GitHub (PR #12)". Nothing here asks who may: the caller chose the moves among the tasks of the repository's own project,
 * which it holds locked. `actorId` is who pasted the pull request's address, or null when a sync found it. Returns whose
 * tasks moved, for the follow-ups.
 */
export async function moveTasksForGithub(moves: readonly GithubMove[], actorId: HistoryActor["id"], db: Db): Promise<string[]> {
  const owners = new Set<string>();
  const now = new Date();
  // Whoever pasted an address, closing the issue was GitHub's news.
  const actorOf = ({ pull, issue }: GithubMove) => (pull === undefined ? { id: null, via: githubIssueVia(issue) } : { id: actorId, via: githubVia(pull) });
  let left = moves;
  while (left.length > 0) {
    // A task can move twice, when one pull request opened it and another one's merge finished it. The history tells both.
    const round = new Map<string, GithubMove>();
    const later: GithubMove[] = [];
    for (const move of left) {
      if (round.has(move.taskId)) later.push(move);
      else round.set(move.taskId, move);
    }
    left = later;
    const ids = [...round.keys()];
    const before = await loadHistoryStates(ids, db);
    for (const { taskId, status, at } of round.values()) {
      // Done when it merged or was closed, which can be a while before anyone opened the project.
      await db.task.updateMany({ where: { id: taskId }, data: { status, completedAt: status === "DONE" ? (at < now ? at : now) : null } });
    }
    await recordTaskChanges(before, (taskId) => actorOf(round.get(taskId)!), db);
    // An issue's task keeps up in the Trash as well, which is nobody's news.
    const tasks = await db.task.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, title: true, userId: true, projectId: true } });
    await createActivities(
      tasks.map(({ id, title, userId, projectId }) => {
        const move = round.get(id)!;
        const done = move.status === "DONE";
        return {
          userId,
          action: done ? "COMPLETED_TASK" : "UPDATED_TASK",
          message: `${done ? "Completed task" : "Updated task"}: “${title}” via ${actorOf(move).via}`,
          entityType: "TASK",
          entityId: id,
          projectId,
        };
      }),
      db,
    );
    for (const { userId } of tasks) owners.add(userId);
  }
  return [...owners];
}

/** What a task takes from the issue it follows (#488), besides its status. */
export type IssueTaskFields = { title: string; description: string | null; assigneeId: string | null; labelIds: string[] };

/** An issue that becomes a task: what the task takes from it, and its link to it, which says whether it follows it. */
export type NewIssueTask = {
  number: number;
  openedAt: Date;
  /** Null while it's open. */
  closedAt: Date | null;
  fields: IssueTaskFields;
  link: Omit<Prisma.TaskLinkCreateManyInput, "taskId">;
};

/**
 * Makes a task of each issue (#488). They belong to the project's owner, and are as old as their issues, so they take their
 * place among the project's other tasks. With `importedBy`, someone imported them (#489): the history names them, and
 * Activity has one entry for the whole import (src/lib/import/store.ts) rather than up to 2,000.
 */
export async function createIssueTasks(
  issues: readonly NewIssueTask[],
  { userId, projectId, importedBy = null }: { userId: string; projectId: string; importedBy?: string | null },
  db: Db,
) {
  const tasks = issues.map((issue) => ({ ...issue, id: randomUUID(), via: githubIssueVia(issue.number) }));
  await db.task.createMany({
    data: tasks.map(({ id, openedAt, closedAt, fields: { title, description, assigneeId } }) => ({
      id,
      title,
      description,
      status: closedAt ? "DONE" : "TODO",
      completedAt: closedAt,
      priority: "NONE",
      createdAt: openedAt,
      userId,
      projectId,
      assigneeId,
    })),
  });
  await db.taskLabel.createMany({ data: tasks.flatMap(({ id, fields }) => fields.labelIds.map((labelId) => ({ taskId: id, labelId }))) });
  await db.taskLink.createMany({ data: tasks.map(({ id, link }) => ({ ...link, taskId: id })) });
  await db.taskEvent.createMany({ data: tasks.map(({ id, via }) => ({ taskId: id, actorId: importedBy, via, kind: "CREATED" })) });
  if (importedBy) return;
  await createActivities(
    tasks.map(({ id, closedAt, fields, via }) => ({
      userId,
      action: closedAt ? "COMPLETED_TASK" : "CREATED_TASK",
      message: `${closedAt ? "Completed task" : "Created task"}: “${fields.title}” via ${via}`,
      entityType: "TASK",
      entityId: id,
      projectId,
    })),
    db,
  );
}

/**
 * Makes tasks like the issues they follow again (#488), after someone edited, labeled or assigned those on GitHub. The
 * history says so. `changes` has each task's issue and what it takes from it, by the task's ID.
 */
export async function matchTasksToIssues(changes: ReadonlyMap<string, { issue: number; fields: IssueTaskFields }>, db: Db) {
  if (changes.size === 0) return;
  const before = await loadHistoryStates([...changes.keys()], db);
  for (const [id, { fields }] of changes) {
    const { title, description, assigneeId } = fields;
    await db.task.updateMany({ where: { id }, data: { title, description, assigneeId } });
  }
  const labels = [...changes].map(([taskId, { fields }]) => ({ taskId, labelIds: fields.labelIds }));
  await db.taskLabel.deleteMany({ where: { OR: labels.map(({ taskId, labelIds }) => ({ taskId, labelId: { notIn: labelIds } })) } });
  await db.taskLabel.createMany({ data: labels.flatMap(({ taskId, labelIds }) => labelIds.map((labelId) => ({ taskId, labelId }))), skipDuplicates: true });
  await recordTaskChanges(before, (taskId) => ({ id: null, via: githubIssueVia(changes.get(taskId)!.issue) }), db);
}

/** Records the web address a new task comes from (#479), such as the pull request an AI app made it for. */
export async function addSourceLink(taskId: string, url: string, db: Db = prisma) {
  await db.taskLink.create({ data: { taskId, url, kind: "SOURCE" } });
}

/**
 * The task already made for `url` in the same place, if the person can see one: in project
 * `projectId`, or among their own tasks outside projects when it's null. Tasks in the Trash don't
 * count. Inside a transaction it first takes a lock on the address for that place, held until the
 * transaction ends, so two calls at once can't both add a task for it.
 */
export async function findTaskForSourceLink(actorId: string, url: string, projectId: string | null, db: Db = prisma) {
  const place = projectId ? `project:${projectId}` : `user:${actorId}`;
  // A function returning void: $queryRaw can't read its result, $executeRaw doesn't try.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-link:${place}:${url}`}))`;
  return db.task.findFirst({
    where: {
      AND: [visibleTaskWhere(actorId), projectId ? { projectId } : { projectId: null, userId: actorId }, { links: { some: { url, kind: "SOURCE" } } }],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, title: true },
  });
}
