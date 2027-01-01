import { TaskStatus, type Prisma } from "@prisma/client";
import { after, NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { tasksFollowIssuesText } from "@/lib/github-links";
import { labelScopeFor, labelScopeWhere } from "@/lib/labels-server";
import { openToApp } from "@/lib/mobile/website-api";
import { notifyTasksAssigned } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import { nextCompletedAtFor, parseBulkChange, parseBulkIds, parseSnapshots, type BulkTaskChange, type TaskSnapshot } from "@/lib/task-bulk";
import { formatTaskDueDateInput, parseTaskDueDateForStorage } from "@/lib/task-date-buckets";
import { loadHistoryStates, recordTaskChanges } from "@/lib/task-history-server";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";
import { notifyLive } from "@/lib/realtime-server";
import { activityText, type WriteActor } from "@/lib/writes";

/**
 * Changes or trashes several tasks in one request (#281). All or nothing:
 * every task must exist and be editable by the caller, or nothing changes and
 * the answer names the ones that failed. Each change returns the tasks'
 * earlier values, which the page sends back to undo it.
 */

const TASK_FIELDS = {
  id: true,
  title: true,
  userId: true,
  projectId: true,
  parentId: true,
  status: true,
  priority: true,
  dueDate: true,
  completedAt: true,
  assigneeId: true,
  sectionId: true,
  labels: { select: { labelId: true } },
  links: { where: { follows: true }, select: { number: true } },
} satisfies Prisma.TaskSelect;

type LoadedTask = Prisma.TaskGetPayload<{ select: typeof TASK_FIELDS }>;

function snapshotOf(task: LoadedTask): TaskSnapshot {
  return {
    id: task.id,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate ? formatTaskDueDateInput(task.dueDate) : null,
    projectId: task.projectId,
    assigneeId: task.assigneeId,
    sectionId: task.sectionId,
    labelIds: task.labels.map((label) => label.labelId),
  };
}

function badRequest(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

/** Whether a task goes on following its GitHub issue (#488), which has its status, labels and assignee, when it's in `projectId` next. */
function followsIn(projectId: string | null | undefined, task: LoadedTask) {
  return task.links.length > 0 && (projectId === undefined || projectId === task.projectId);
}

/** The tasks, when the user can see and edit every one; otherwise the response to send. */
async function loadEditable(ids: string[], userId: string): Promise<{ tasks?: LoadedTask[]; response?: NextResponse }> {
  const tasks = await prisma.task.findMany({ where: { id: { in: ids }, ...visibleTaskWhere(userId) }, select: TASK_FIELDS });
  if (tasks.length !== ids.length) {
    const found = new Set(tasks.map((task) => task.id));
    return {
      response: NextResponse.json({ error: "Some of these tasks no longer exist.", missing: ids.filter((id) => !found.has(id)) }, { status: 404 }),
    };
  }
  const projectIds = [...new Set(tasks.flatMap((task) => (task.projectId ? [task.projectId] : [])))];
  const editable = new Set<string>();
  for (const projectId of projectIds) {
    if (canEditProjectContent(await getProjectAccess(projectId, userId))) editable.add(projectId);
  }
  const refused = tasks.filter((task) => task.projectId && !editable.has(task.projectId)).map((task) => task.id);
  if (refused.length) {
    return {
      response: NextResponse.json(
        { error: `You can't edit ${refused.length === 1 ? "one of these tasks" : `${refused.length} of these tasks`}, so nothing changed.`, refused },
        { status: 403 },
      ),
    };
  }
  return { tasks };
}

/** Checks a target project and assignee shared by all the tasks; returns an error message or null. */
async function checkTargets(change: BulkTaskChange, tasks: LoadedTask[], userId: string) {
  if (change.projectId !== undefined) {
    if (tasks.some((task) => task.parentId)) return "Sub-tasks stay in their parent's project; pick only top-level tasks to move.";
    if (change.projectId) {
      const access = await getProjectAccess(change.projectId, userId);
      if (!access) return "Invalid project";
      if (!canEditProjectContent(access)) return unauthorizedProjectResponse("add tasks").error;
    }
  }
  if (change.assigneeId) {
    const projects = new Set(tasks.map((task) => (change.projectId !== undefined ? change.projectId : task.projectId)));
    const [projectId] = [...projects];
    if (projects.size !== 1 || !projectId) return "Only tasks in one project can be assigned together.";
    const member = await prisma.projectMember.findFirst({ where: { id: change.assigneeId, projectId }, select: { id: true } });
    if (!member) return "Invalid assignee";
  }
  // A section (#650) belongs to one project, and subtasks stay in their parent's.
  if (change.sectionId !== undefined) {
    if (tasks.some((task) => task.parentId)) return "Sub-tasks stay in their parent's section; pick only top-level tasks to move.";
    if (change.sectionId) {
      const projects = new Set(tasks.map((task) => (change.projectId !== undefined ? change.projectId : task.projectId)));
      const [projectId] = [...projects];
      if (projects.size !== 1 || !projectId) return "Only tasks in one project can go into a section together.";
      const section = await prisma.projectSection.findFirst({ where: { id: change.sectionId, projectId }, select: { id: true } });
      if (!section) return "Invalid section";
    }
  }
  if (change.addLabelIds) {
    for (const task of tasks) {
      const scope = labelScopeFor({ projectId: change.projectId !== undefined ? change.projectId : task.projectId, userId: task.userId });
      const fits = await prisma.label.count({ where: { id: { in: change.addLabelIds }, ...labelScopeWhere(scope) } });
      if (fits !== change.addLabelIds.length) return "Those labels don't belong to every chosen task's project.";
    }
  }
  return null;
}

/**
 * Runs after a change: activity for newly done tasks, assignment
 * notifications, and calendar feeds, including those of the projects the
 * tasks moved to.
 */
function afterChange(before: LoadedTask[], user: WriteActor, movedTo: readonly (string | null | undefined)[] = []) {
  const ids = before.map((task) => task.id);
  refreshCalendarFeeds({ userIds: before.map((task) => task.userId), projectIds: [...before.map((task) => task.projectId), ...movedTo] });
  notifyLive({ userIds: before.map((task) => task.userId), projectIds: [...before.map((task) => task.projectId), ...movedTo] });
  after(async () => {
    const tasks = await prisma.task.findMany({
      where: { id: { in: ids } },
      select: { id: true, title: true, userId: true, projectId: true, parentId: true, status: true, assigneeId: true, project: { select: { name: true } } },
    });
    const old = new Map(before.map((task) => [task.id, task]));
    const done = tasks.filter((task) => task.status === TaskStatus.DONE && old.get(task.id)?.status !== TaskStatus.DONE);
    if (done.length) {
      await prisma.activity.createMany({
        data: done.map((task) => ({
          userId: task.userId,
          action: "COMPLETED_TASK" as const,
          message: activityText(`Completed task: “${task.title}”`, user),
          entityType: "TASK" as const,
          entityId: task.id,
          projectId: task.projectId,
        })),
      });
    }
    const assigned = tasks.filter((task) => task.assigneeId && task.assigneeId !== old.get(task.id)?.assigneeId);
    if (assigned.length) await notifyTasksAssigned({ tasks: assigned, actor: user });
  });
}

/**
 * `{ ids, change }` applies one change to every task; `{ restore }` puts
 * each task back to its own earlier values (Undo).
 */
export const PATCH = openToApp("tasks/bulk", async (req: Request) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const body = (await req.json().catch(() => null)) as { ids?: unknown; change?: unknown; restore?: unknown } | null;
    if (!body || typeof body !== "object") return badRequest("Invalid request");

    if (body.restore !== undefined) return restore(body.restore, user);

    const parsedIds = parseBulkIds(body.ids);
    if (!parsedIds.ids) return badRequest(parsedIds.error ?? "Invalid tasks");
    const parsedChange = parseBulkChange(body.change);
    if (!parsedChange.change) return badRequest(parsedChange.error ?? "Invalid change");
    const change = parsedChange.change;

    const loaded = await loadEditable(parsedIds.ids, user.id);
    if (!loaded.tasks) return loaded.response as NextResponse;
    const tasks = loaded.tasks;
    const targetError = await checkTargets(change, tasks, user.id);
    if (targetError) return badRequest(targetError);
    const followers = tasks.filter((task) => followsIn(change.projectId, task));
    if (followers.length && (change.status || change.assigneeId !== undefined || change.addLabelIds || change.removeLabelIds)) {
      return NextResponse.json({ error: tasksFollowIssuesText(followers.map(({ title, links }) => ({ title, issue: links[0].number! }))), refused: followers.map((task) => task.id) }, { status: 409 });
    }

    const now = new Date();
    const ids = tasks.map((task) => task.id);
    const data: Prisma.TaskUpdateManyMutationInput & { projectId?: string | null; assigneeId?: string | null; sectionId?: string | null } = {};
    if (change.priority) data.priority = change.priority;
    if (change.dueDate !== undefined) data.dueDate = change.dueDate ? parseTaskDueDateForStorage(change.dueDate) : null;
    if (change.projectId !== undefined) {
      data.projectId = change.projectId;
      // Assignees, sections and labels belong to a project, so moving clears them (labels below).
      data.assigneeId = change.assigneeId !== undefined ? change.assigneeId : null;
      data.sectionId = change.sectionId !== undefined ? change.sectionId : null;
    } else {
      if (change.assigneeId !== undefined) data.assigneeId = change.assigneeId;
      if (change.sectionId !== undefined) data.sectionId = change.sectionId;
    }

    const writes: Prisma.PrismaPromise<unknown>[] = [];
    if (change.status) {
      const status = change.status;
      // completedAt depends on each task's old status: kept when it stays done.
      const newlyDone = tasks.filter((task) => task.status !== TaskStatus.DONE).map((task) => task.id);
      const wasDone = tasks.filter((task) => task.status === TaskStatus.DONE).map((task) => task.id);
      if (newlyDone.length) writes.push(prisma.task.updateMany({ where: { id: { in: newlyDone } }, data: { ...data, status, completedAt: nextCompletedAtFor("TODO", status, null, now) } }));
      if (wasDone.length) {
        writes.push(
          prisma.task.updateMany({
            where: { id: { in: wasDone } },
            data: status === TaskStatus.DONE ? { ...data, status } : { ...data, status, completedAt: null },
          }),
        );
      }
    } else if (Object.keys(data).length) {
      // One "moved" to the project it's in keeps the assignee its issue gave it.
      const kept = followers.map((task) => task.id);
      const others = ids.filter((id) => !kept.includes(id));
      if (others.length) writes.push(prisma.task.updateMany({ where: { id: { in: others } }, data }));
      if (kept.length) writes.push(prisma.task.updateMany({ where: { id: { in: kept } }, data: { ...data, assigneeId: undefined } }));
    }

    if (change.projectId !== undefined) {
      const subtasks = await prisma.task.findMany({ where: { parentId: { in: ids } }, select: { id: true } });
      const moved = [...ids, ...subtasks.map((subtask) => subtask.id)];
      writes.push(prisma.task.updateMany({ where: { parentId: { in: ids } }, data: { projectId: change.projectId, assigneeId: null, sectionId: data.sectionId ?? null } }));
      // Labels that belonged to the old project, or to the owner's personal set, drop off.
      writes.push(
        prisma.taskLabel.deleteMany({
          where: change.projectId
            ? { taskId: { in: moved }, label: { projectId: { not: change.projectId } } }
            : { taskId: { in: moved }, label: { projectId: { not: null } } },
        }),
      );
    }
    // Subtasks follow their parent into its section (#650).
    if (change.projectId === undefined && change.sectionId !== undefined) {
      writes.push(prisma.task.updateMany({ where: { parentId: { in: ids } }, data: { sectionId: change.sectionId } }));
    }
    if (change.removeLabelIds) writes.push(prisma.taskLabel.deleteMany({ where: { taskId: { in: ids }, labelId: { in: change.removeLabelIds } } }));
    if (change.addLabelIds) {
      const labelIds = change.addLabelIds;
      writes.push(prisma.taskLabel.createMany({ data: ids.flatMap((taskId) => labelIds.map((labelId) => ({ taskId, labelId }))), skipDuplicates: true }));
    }

    const before = await loadHistoryStates(ids);
    await prisma.$transaction(writes);
    await recordTaskChanges(before, user);
    afterChange(tasks, user, [change.projectId]);

    const updated = await prisma.task.findMany({ where: { id: { in: ids } }, include: taskInclude(user.id) });
    return NextResponse.json({ tasks: updated, previous: tasks.map(snapshotOf) });
  } catch (error) {
    console.error("PATCH /api/tasks/bulk error:", error);
    return NextResponse.json({ error: "Failed to update the tasks" }, { status: 500 });
  }
});

/** Undo: each task back to its snapshot, with the same access checks. */
async function restore(input: unknown, user: WriteActor) {
  const parsed = parseSnapshots(input);
  if (!parsed.snapshots) return badRequest(parsed.error ?? "Nothing to restore");
  const snapshots = parsed.snapshots;
  const loaded = await loadEditable(snapshots.map((snapshot) => snapshot.id), user.id);
  if (!loaded.tasks) return loaded.response as NextResponse;
  const tasks = new Map(loaded.tasks.map((task) => [task.id, task]));

  // The projects tasks go back to must still be editable; labels and assignees that are gone are skipped.
  for (const projectId of new Set(snapshots.flatMap((snapshot) => (snapshot.projectId ? [snapshot.projectId] : [])))) {
    if (!canEditProjectContent(await getProjectAccess(projectId, user.id))) return badRequest("One of those projects can't be edited anymore.", 403);
  }
  const memberIds = new Set(
    (await prisma.projectMember.findMany({ where: { id: { in: snapshots.flatMap((snapshot) => (snapshot.assigneeId ? [snapshot.assigneeId] : [])) } }, select: { id: true, projectId: true } }))
      .map((member) => `${member.projectId}:${member.id}`),
  );
  const labels = await prisma.label.findMany({ where: { id: { in: snapshots.flatMap((snapshot) => snapshot.labelIds) } }, select: { id: true, projectId: true, userId: true } });
  // Sections (#650) come back if they still exist in the project the task goes back to.
  const sectionKeys = new Set(
    (await prisma.projectSection.findMany({ where: { id: { in: snapshots.flatMap((snapshot) => (snapshot.sectionId ? [snapshot.sectionId] : [])) } }, select: { id: true, projectId: true } }))
      .map((section) => `${section.projectId}:${section.id}`),
  );

  const now = new Date();
  const writes: Prisma.PrismaPromise<unknown>[] = [];
  for (const snapshot of snapshots) {
    const task = tasks.get(snapshot.id) as LoadedTask;
    const assigneeId = snapshot.assigneeId && snapshot.projectId && memberIds.has(`${snapshot.projectId}:${snapshot.assigneeId}`) ? snapshot.assigneeId : null;
    const projectId = task.parentId ? task.projectId : snapshot.projectId;
    // A subtask stays in its parent's section; a snapshot without one leaves the section as it is, if the project is.
    const sectionId = task.parentId
      ? task.sectionId
      : snapshot.sectionId === undefined
        ? projectId === task.projectId
          ? task.sectionId
          : null
        : snapshot.sectionId && projectId && sectionKeys.has(`${projectId}:${snapshot.sectionId}`)
          ? snapshot.sectionId
          : null;
    const labelIds = labels
      .filter((label) => snapshot.labelIds.includes(label.id))
      .filter((label) => (snapshot.projectId ? label.projectId === snapshot.projectId : !label.projectId && label.userId === task.userId))
      .map((label) => label.id);
    const follows = followsIn(projectId, task);
    writes.push(
      prisma.task.update({
        where: { id: snapshot.id },
        data: {
          ...(follows ? {} : { status: snapshot.status, completedAt: nextCompletedAtFor(task.status, snapshot.status, task.completedAt, now), assigneeId }),
          priority: snapshot.priority,
          dueDate: snapshot.dueDate ? parseTaskDueDateForStorage(snapshot.dueDate) : null,
          projectId,
          sectionId,
        },
      }),
    );
    if (!follows) {
      writes.push(
        prisma.taskLabel.deleteMany({ where: { taskId: snapshot.id, labelId: { notIn: labelIds } } }),
        prisma.taskLabel.createMany({ data: labelIds.map((labelId) => ({ taskId: snapshot.id, labelId })), skipDuplicates: true }),
      );
    }
    if (!task.parentId && snapshot.projectId !== task.projectId) {
      writes.push(prisma.task.updateMany({ where: { parentId: snapshot.id }, data: { projectId: snapshot.projectId, assigneeId: null, sectionId } }));
    } else if (!task.parentId && sectionId !== task.sectionId) {
      writes.push(prisma.task.updateMany({ where: { parentId: snapshot.id }, data: { sectionId } }));
    }
  }
  const before = await loadHistoryStates(snapshots.map((snapshot) => snapshot.id));
  await prisma.$transaction(writes);
  await recordTaskChanges(before, user);
  afterChange(loaded.tasks, user, snapshots.map((snapshot) => snapshot.projectId));

  const updated = await prisma.task.findMany({ where: { id: { in: snapshots.map((snapshot) => snapshot.id) } }, include: taskInclude(user.id) });
  return NextResponse.json({ tasks: updated });
}

/** `{ ids }`: moves the tasks to the Trash, where each can be restored. */
export const DELETE = openToApp("tasks/bulk", async (req: Request) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
    const parsedIds = parseBulkIds(body?.ids);
    if (!parsedIds.ids) return badRequest(parsedIds.error ?? "Invalid tasks");

    const loaded = await loadEditable(parsedIds.ids, user.id);
    if (!loaded.tasks) return loaded.response as NextResponse;
    const tasks = loaded.tasks;

    await prisma.$transaction([
      prisma.task.updateMany({ where: { id: { in: tasks.map((task) => task.id) }, deletedAt: null }, data: { deletedAt: new Date(), deletedById: user.id } }),
      prisma.activity.createMany({
        data: tasks.map((task) => ({
          userId: task.userId,
          action: "DELETED_ITEM" as const,
          message: activityText(`Deleted task: “${task.title}”`, user),
          entityType: "TASK" as const,
          entityId: task.id,
          projectId: task.projectId,
        })),
      }),
    ]);
    refreshCalendarFeeds({ userIds: tasks.map((task) => task.userId), projectIds: tasks.map((task) => task.projectId) });
    notifyLive({ userIds: tasks.map((task) => task.userId), projectIds: tasks.map((task) => task.projectId) });
    return NextResponse.json({ deleted: tasks.length });
  } catch (error) {
    console.error("DELETE /api/tasks/bulk error:", error);
    return NextResponse.json({ error: "Failed to delete the tasks" }, { status: 500 });
  }
});
