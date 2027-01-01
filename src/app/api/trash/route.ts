import { prisma } from "@/lib/prisma";
import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { createActivity } from "@/lib/activity";
import { refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { openToApp } from "@/lib/mobile/website-api";
import { parseBulkIds } from "@/lib/task-bulk";
import { trashWhere } from "@/lib/trash";
import { notifyLive } from "@/lib/realtime-server";
import { listTrash } from "@/lib/workspace-lists";
import { activityText } from "@/lib/writes";

const TRASH_TYPES = ["note", "task", "event"] as const;
type TrashType = (typeof TRASH_TYPES)[number];

export const GET = openToApp("trash", async () => {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  return NextResponse.json(await listTrash(user.id));
});

export const PATCH = openToApp("trash", async (req: Request) => {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { type?: unknown; id?: unknown; ids?: unknown } | null;
  const type = TRASH_TYPES.find((value) => value === body?.type);

  // Several tasks at once: Undo after moving a selection to the Trash (#281).
  if (type === "task" && body?.ids !== undefined) {
    const parsed = parseBulkIds(body.ids);
    if (!parsed.ids) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const where = { id: { in: parsed.ids }, ...trashWhere(user.id) };
    const tasks = await prisma.task.findMany({ where, select: { id: true, title: true, userId: true, projectId: true } });
    if (!tasks.length) return NextResponse.json({ error: "Items not found" }, { status: 404 });
    await prisma.$transaction([
      prisma.task.updateMany({ where, data: { deletedAt: null, deletedById: null } }),
      prisma.activity.createMany({
        data: tasks.map((task) => ({
          userId: user.id,
          action: "RESTORED_ITEM" as const,
          message: activityText(`Restored task: “${task.title}”`, user),
          entityType: "TASK" as const,
          entityId: task.id,
          projectId: task.projectId,
        })),
      }),
    ]);
    refreshCalendarFeeds({ userIds: tasks.map((task) => task.userId), projectIds: tasks.map((task) => task.projectId) });
    notifyLive({ userIds: tasks.map((task) => task.userId), projectIds: tasks.map((task) => task.projectId) });
    return NextResponse.json({ restored: tasks.length }, { status: 200 });
  }

  const id = typeof body?.id === "string" ? body.id : "";

  if (!id || !type) return NextResponse.json({ error: "Type (note, task or event) and id are required" }, { status: 400 });

  const where = { id, ...trashWhere(user.id) };
  const data = { deletedAt: null, deletedById: null };
  const select = { id: true, title: true, userId: true, projectId: true } as const;

  const item =
    type === "note"
      ? await prisma.note.findFirst({ where, select })
      : type === "task"
      ? await prisma.task.findFirst({ where, select })
      : await prisma.event.findFirst({ where, select });

  const updated =
    type === "note"
      ? await prisma.note.updateMany({ where, data })
      : type === "task"
      ? await prisma.task.updateMany({ where, data })
      : await prisma.event.updateMany({ where, data });

  if (updated.count === 0 || !item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

  await createActivity({
    userId: user.id,
    action: "RESTORED_ITEM",
    message: activityText(`Restored ${type}: “${item.title}”`, user),
    entityType: type.toUpperCase() as Uppercase<TrashType>,
    entityId: item.id,
    projectId: item.projectId,
  });
  if (type !== "note") refreshCalendarFeeds({ userIds: [item.userId], projectIds: [item.projectId] });
  notifyLive({ userIds: [item.userId], projectIds: [item.projectId] });

  return NextResponse.json({ message: "Item restored" }, { status: 200 });
});


// Emptying only removes items you own; teammates' items stay in their trash.
export const DELETE = openToApp("trash", async () => {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

  const where = { userId: user.id, deletedAt: { not: null } };
  const inProjects = { where: { ...where, projectId: { not: null } }, select: { projectId: true }, distinct: ["projectId" as const] };
  const [parents, ...projects] = await Promise.all([
    // Deleting a task deletes its subtasks, which calendar feeds show even while the task is in the Trash.
    prisma.task.findMany({
      where: { ...where, subtasks: { some: { deletedAt: null } } },
      select: { projectId: true, subtasks: { where: { deletedAt: null }, select: { userId: true } } },
    }),
    prisma.note.findMany(inProjects),
    prisma.task.findMany(inProjects),
    prisma.event.findMany(inProjects),
  ]);

  const [notes, tasks, events] = await Promise.all([prisma.note.deleteMany({ where }), prisma.task.deleteMany({ where }), prisma.event.deleteMany({ where })]);
  const subtaskOwners = parents.flatMap((parent) => parent.subtasks.map((subtask) => subtask.userId));
  if (parents.length) refreshCalendarFeeds({ userIds: subtaskOwners, projectIds: parents.map((parent) => parent.projectId) });
  // It was in the Trash of everyone who can edit its project (trashWhere), and in the copy that the person's phones keep.
  if (notes.count || tasks.count || events.count) {
    notifyLive({ userIds: [user.id, ...subtaskOwners], projectIds: projects.flat().map((item) => item.projectId) });
  }

  return NextResponse.json({
    message: "Trash emptied",
    deleted: { notes: notes.count, tasks: tasks.count, events: events.count },
  }, { status: 200 });
});
