import "server-only";

// Attachments in the database (#743): who may attach a file to what, and which devices have it. The file itself never
// comes here. The rules a request is read with are in core.ts, which the browser shares.
import type { Prisma } from "@prisma/client";
import type { AttachmentParentKind, AttachmentView, HeldAnswer, NewAttachment } from "@/lib/attachments/core";
import { ATTACHMENTS_PER_ITEM, COPY_COUNTS_DAYS } from "@/lib/attachments/core";
import { visibleNoteWhere } from "@/lib/note-access";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import { visibleTaskWhere } from "@/lib/task-include";
import { type FollowUp, refuse, type WriteActor, type WriteResult } from "@/lib/writes";

/** What an attachment needs to know of the note or task it's on. */
type Parent = { id: string; userId: string; projectId: string | null };
const PARENT_SELECT = { id: true, userId: true, projectId: true } as const;

type ParentRules = {
  column: "noteId" | "taskId";
  /** The item, if the person can see it. */
  find(id: string, userId: string): Promise<Parent | null>;
  /** Marks the item changed, which makes the pages that show it, on this device and others, refresh. */
  touch(id: string): Prisma.PrismaPromise<unknown>;
};

/** Each kind of item a file can be attached to. */
const PARENTS: Record<AttachmentParentKind, ParentRules> = {
  note: {
    column: "noteId",
    find: (id, userId) => prisma.note.findFirst({ where: { id, ...visibleNoteWhere(userId) }, select: PARENT_SELECT }),
    touch: (id) => prisma.note.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
  task: {
    column: "taskId",
    find: (id, userId) => prisma.task.findFirst({ where: { id, ...visibleTaskWhere(userId) }, select: PARENT_SELECT }),
    touch: (id) => prisma.task.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
};

/**
 * An item's attachments as `userId` sees them, for any query that brings a note or a task. Everyone who sees the item
 * sees what's attached; which devices have a file is only for the person who attached it.
 */
export function attachmentsFor(userId: string) {
  return {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      type: true,
      size: true,
      checksum: true,
      user: { select: { id: true, name: true } },
      copies: {
        where: { attachment: { userId } },
        orderBy: [{ seenAt: "desc" }, { deviceId: "asc" }],
        select: { deviceId: true, deviceName: true, seenAt: true },
      },
    },
  } satisfies Prisma.Note$attachmentsArgs & Prisma.Task$attachmentsArgs;
}

/** Whose open pages and phones hear that an item's attachments changed. */
function followUp(actor: WriteActor, parent: Parent): FollowUp {
  return { live: { userIds: [actor.id, parent.userId], projectIds: [parent.projectId] } };
}

/** Attaches a file that `deviceName` already keeps under `input.id`. Asking again for the same one answers with it. */
export async function addAttachment(actor: WriteActor, input: NewAttachment, deviceName: string): Promise<WriteResult<AttachmentView>> {
  const { column, find, touch } = PARENTS[input.parent.kind];
  const parent = await find(input.parent.id, actor.id);
  if (!parent) return refuse(404, `This ${input.parent.kind} isn't there any more.`);
  if (parent.projectId && !canEditProjectContent(await getProjectAccess(parent.projectId, actor.id))) {
    return refuse(403, unauthorizedProjectResponse("attach files").error);
  }

  const select = attachmentsFor(actor.id).select;
  const existing = await prisma.attachment.findUnique({ where: { id: input.id }, select: { ...select, userId: true, noteId: true, taskId: true } });
  if (existing) {
    const { userId, noteId, taskId, ...view } = existing;
    if (userId !== actor.id || (noteId ?? taskId) !== parent.id) return refuse(409, "That file is attached somewhere else already.");
    return { ok: true, value: view, followUp: {} };
  }
  if ((await prisma.attachment.count({ where: { [column]: parent.id } })) >= ATTACHMENTS_PER_ITEM) {
    return refuse(409, `There's room for ${ATTACHMENTS_PER_ITEM} files here.`);
  }

  const [attachment] = await prisma.$transaction([
    prisma.attachment.create({
      data: {
        id: input.id,
        userId: actor.id,
        [column]: parent.id,
        name: input.name,
        type: input.type,
        size: input.size,
        checksum: input.checksum,
        copies: { create: { deviceId: input.deviceId, deviceName } },
      },
      select,
    }),
    touch(parent.id),
  ]);
  return { ok: true, value: attachment, followUp: followUp(actor, parent) };
}

/** Deletes an attachment for every device: each drops its copy when it next says what it holds. Only the person who attached it may. */
export async function deleteAttachment(actor: WriteActor, id: string): Promise<WriteResult<{ id: string }>> {
  const attachment = await prisma.attachment.findFirst({
    where: { id, OR: [{ userId: actor.id }, { note: visibleNoteWhere(actor.id) }, { task: visibleTaskWhere(actor.id) }] },
    select: { userId: true, note: { select: PARENT_SELECT }, task: { select: PARENT_SELECT } },
  });
  const parent = attachment?.note ?? attachment?.task;
  if (!attachment || !parent) return refuse(404, "That file isn't attached any more.");
  if (attachment.userId !== actor.id) return refuse(403, "Only the person who attached a file can delete it.");

  const { touch } = PARENTS[attachment.note ? "note" : "task"];
  await prisma.$transaction([prisma.attachment.deleteMany({ where: { id } }), touch(parent.id)]);
  return { ok: true, value: { id }, followUp: followUp(actor, parent) };
}

/**
 * Takes a device's word for which files it holds, after each one it gets or removes and once a day, and corrects the
 * record both ways. So a call that never arrived, or a browser whose files were cleared, is put right by the next one.
 */
export async function recordHeld(userId: string, device: { id: string; name: string }, held: string[]): Promise<HeldAnswer> {
  const now = new Date();
  const countsSince = new Date(now.getTime() - COPY_COUNTS_DAYS * 24 * 60 * 60_000);
  const [attachments, recorded] = await Promise.all([
    prisma.attachment.findMany({
      where: { id: { in: held }, userId },
      select: { id: true, name: true, _count: { select: { copies: { where: { deviceId: { not: device.id }, seenAt: { gt: countsSince } } } } } },
    }),
    prisma.attachmentCopy.findMany({ where: { deviceId: device.id, attachment: { userId } }, select: { attachmentId: true } }),
  ]);
  const here = new Set(attachments.map((attachment) => attachment.id));
  const known = new Set(recorded.map((copy) => copy.attachmentId));
  const added = [...here].filter((id) => !known.has(id));
  const dropped = [...known].filter((id) => !here.has(id));
  if (known.size > dropped.length) {
    await prisma.attachmentCopy.updateMany({ where: { deviceId: device.id, attachment: { userId } }, data: { seenAt: now, deviceName: device.name } });
  }
  if (added.length) {
    await prisma.attachmentCopy.createMany({ data: added.map((attachmentId) => ({ attachmentId, deviceId: device.id, deviceName: device.name })), skipDuplicates: true });
  }
  if (dropped.length) await prisma.attachmentCopy.deleteMany({ where: { deviceId: device.id, attachmentId: { in: dropped } } });

  return {
    gone: held.filter((id) => !here.has(id)),
    onlyHere: attachments.filter((attachment) => attachment._count.copies === 0).map(({ id, name }) => ({ id, name })),
  };
}
