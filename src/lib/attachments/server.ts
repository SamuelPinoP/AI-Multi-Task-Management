import "server-only";

// Attachments in the database (#743): attaching a file to a note or a task, and deleting it. How the file gets to
// everyone's devices is in mailbox.ts. The rules a request is read with are in core.ts, which the browser shares.
import type { Prisma } from "@prisma/client";
import type { AttachAnswer, AttachmentParentKind, NewAttachment } from "@/lib/attachments/core";
import { attachmentRefusal } from "@/lib/attachments/core";
import { type Device, makeRoom, SEEN_ITEM, stillNeeded, takeOut } from "@/lib/attachments/mailbox";
import { visibleNoteWhere } from "@/lib/note-access";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import { attachmentContentType, STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import { sniffProjectPhotoType } from "@/lib/project-photo";
import { visibleTaskWhere } from "@/lib/task-include";
import { type FollowUp, refuse, type WriteActor, type WriteResult } from "@/lib/writes";

const PARENT = { id: true, ...SEEN_ITEM } as const;
type Parent = Prisma.NoteGetPayload<{ select: typeof PARENT }>;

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
    find: (id, userId) => prisma.note.findFirst({ where: { id, ...visibleNoteWhere(userId) }, select: PARENT }),
    touch: (id) => prisma.note.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
  task: {
    column: "taskId",
    find: (id, userId) => prisma.task.findFirst({ where: { id, ...visibleTaskWhere(userId) }, select: PARENT }),
    touch: (id) => prisma.task.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
};

/** An item's attachments, as `AttachmentView`s, for any query that brings a note or a task. */
export const ITEM_ATTACHMENTS = {
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  select: { id: true, name: true, type: true, size: true, checksum: true, previewType: true, user: { select: { id: true, name: true } } },
} satisfies Prisma.Note$attachmentsArgs & Prisma.Task$attachmentsArgs;

/** Whose open pages and phones hear that an item's attachments changed. */
function followUp(actor: WriteActor, parent: Parent): FollowUp {
  return { live: { userIds: [actor.id, parent.userId], projectIds: [parent.projectId] } };
}

async function mayEdit(actor: WriteActor, parent: Parent) {
  return !parent.projectId || canEditProjectContent(await getProjectAccess(parent.projectId, actor.id));
}

/** Attaches a file that `device` already keeps. Asking again for the same one, as after a lost answer, answers the same. */
export async function addAttachment(actor: WriteActor, device: Device, input: NewAttachment, now = new Date()): Promise<WriteResult<AttachAnswer>> {
  const { column, find, touch } = PARENTS[input.parent.kind];
  const parent = await find(input.parent.id, actor.id);
  if (!parent) return refuse(404, `This ${input.parent.kind} isn't there any more.`);
  if (!(await mayEdit(actor, parent))) return refuse(403, unauthorizedProjectResponse("attach files").error);

  const { select } = ITEM_ATTACHMENTS;
  const earlier = await prisma.attachment.findUnique({ where: { id: input.id }, select: { ...select, noteId: true, taskId: true, askedAt: true } });
  if (earlier) {
    const { noteId, taskId, askedAt, ...attachment } = earlier;
    if (attachment.user.id !== actor.id || (noteId ?? taskId) !== parent.id) return refuse(409, "That file is attached somewhere else already.");
    const { send, noRoom } = await makeRoom(device, askedAt ? [attachment] : [], now);
    return { ok: true, value: { attachment, send: send[0] ?? null, noRoom: noRoom.length > 0 }, followUp: {} };
  }

  const refusal = attachmentRefusal(input, await prisma.attachment.count({ where: { [column]: parent.id } }));
  if (refusal) return refuse(400, refusal);

  const preview = input.preview ? new Uint8Array(Buffer.from(input.preview, "base64")) : null;
  // Read from its bytes, so nothing that isn't a picture is ever sent back as one.
  const previewType = preview && sniffProjectPhotoType(preview);
  const needed = await stillNeeded([{ item: parent, served: [device.sessionId] }]);
  const [attachment] = await prisma.$transaction([
    prisma.attachment.create({
      data: {
        id: input.id,
        userId: actor.id,
        [column]: parent.id,
        name: input.name,
        type: attachmentContentType(input),
        size: input.size,
        checksum: input.checksum,
        ...(previewType ? { previewType, preview } : {}),
        createdAt: now,
        changedAt: now,
        askedAt: needed.length ? now : null,
        copies: { create: { deviceId: device.id } },
      },
      select,
    }),
    touch(parent.id),
  ]);

  const { send, noRoom } = await makeRoom(device, needed.length ? [attachment] : [], now);
  // A small file is there for everyone in a moment, and they hear about it then. Of the others, the preview shows until they are.
  const soon = send.length > 0 && input.size <= STANDARD_FILE_SIZE_LIMIT;
  return { ok: true, value: { attachment, send: send[0] ?? null, noRoom: noRoom.length > 0 }, followUp: soon ? {} : followUp(actor, parent) };
}

/** Deletes an attachment for everyone: each device drops its copy the next time it checks in. Whoever can edit the item may. */
export async function deleteAttachment(actor: WriteActor, id: string): Promise<WriteResult<{ id: string }>> {
  const attachment = await prisma.attachment.findFirst({
    where: { id, OR: [{ note: visibleNoteWhere(actor.id) }, { task: visibleTaskWhere(actor.id) }] },
    select: { note: { select: PARENT }, task: { select: PARENT }, waiting: { select: { key: true } } },
  });
  const parent = attachment?.note ?? attachment?.task;
  if (!attachment || !parent) return refuse(404, "That file isn't attached any more.");
  if (!(await mayEdit(actor, parent))) return refuse(403, unauthorizedProjectResponse("delete files").error);

  const { touch } = PARENTS[attachment.note ? "note" : "task"];
  await prisma.$transaction([prisma.attachment.deleteMany({ where: { id } }), touch(parent.id)]);
  if (attachment.waiting) await takeOut([attachment.waiting.key]);
  return { ok: true, value: { id }, followUp: followUp(actor, parent) };
}

/** An attachment's preview, for someone who can see the item it's on. */
export async function attachmentPreview(userId: string, id: string) {
  const attachment = await prisma.attachment.findFirst({
    where: { id, OR: [{ note: visibleNoteWhere(userId) }, { task: visibleTaskWhere(userId) }] },
    select: { previewType: true, preview: true },
  });
  return attachment?.preview && attachment.previewType ? { type: attachment.previewType, bytes: attachment.preview } : null;
}
