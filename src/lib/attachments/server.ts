import "server-only";

// Attachments in the database (#743): attaching a file to a note or a task, saying what became of a recording's words
// (#783), and deleting it. How the file gets to everyone's devices is in mailbox.ts. The rules a request is read with are
// in core.ts, which the browser shares.
import type { AttachAnswer, AttachmentView, NewAttachment } from "@/lib/attachments/core";
import { attachmentRefusal } from "@/lib/attachments/core";
import { type AttachedTo, ITEM_KINDS, itemOf, ON_ITEM, openAttachmentWhere } from "@/lib/attachments/items";
import { type Device, makeRoom, stillNeeded, takeOut } from "@/lib/attachments/mailbox";
import { VIEW } from "@/lib/attachments/reads";
import { type RecordingWords, recordingType, wordsBefore } from "@/lib/attachments/recordings";
import { madeAt } from "@/lib/made-at";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import { attachmentContentType, STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import { sniffProjectPhotoType } from "@/lib/project-photo";
import { type FollowUp, refuse, type WriteActor, type WriteResult } from "@/lib/writes";

/** Whose open pages and phones hear that an item's attachments changed. */
function followUp(actor: WriteActor, parent: AttachedTo): FollowUp {
  return { live: { userIds: [actor.id, parent.userId], projectIds: [parent.projectId] } };
}

/** An attachment for an answer, from its row. */
const viewOf = <Row extends { createdAt: Date }>(row: Row) => ({ ...row, createdAt: row.createdAt.toISOString() });

async function mayEdit(actor: WriteActor, parent: AttachedTo) {
  return !parent.projectId || canEditProjectContent(await getProjectAccess(parent.projectId, actor.id));
}

/** Attaches a file that `device` already keeps. Asking again for the same one, as after a lost answer, answers the same. */
export async function addAttachment(actor: WriteActor, device: Device, input: NewAttachment, now = new Date()): Promise<WriteResult<AttachAnswer>> {
  const { column, find, touch } = ITEM_KINDS[input.parent.kind];
  const parent = await find(input.parent.id, actor.id);
  if (!parent) return refuse(404, `This ${input.parent.kind} isn't there any more.`);
  if (!(await mayEdit(actor, parent))) return refuse(403, unauthorizedProjectResponse("attach files").error);

  const earlier = await prisma.attachment.findUnique({ where: { id: input.id }, select: { userId: true, askedAt: true, ...ON_ITEM } });
  if (earlier) {
    if (earlier.userId !== actor.id || itemOf(earlier).id !== parent.id) return refuse(409, "That file is attached somewhere else already.");
    const attachment = await prisma.attachment.findUniqueOrThrow({ where: { id: input.id }, select: VIEW });
    const { send, noRoom } = await makeRoom(device, earlier.askedAt ? [attachment] : [], now);
    return { ok: true, value: { attachment: viewOf(attachment), send: send[0] ?? null, noRoom: noRoom.length > 0 }, followUp: {} };
  }

  const refusal = attachmentRefusal(input, await prisma.attachment.count({ where: { [column]: parent.id } }));
  if (refusal) return refuse(400, refusal);

  const preview = input.preview ? new Uint8Array(Buffer.from(input.preview, "base64")) : null;
  // Read from its bytes, so nothing that isn't a picture is ever sent back as one.
  const previewType = preview && sniffProjectPhotoType(preview);
  const needed = await stillNeeded([{ item: parent, served: [device.signIn] }]);
  const { recording } = input;
  const [attachment] = await prisma.$transaction([
    prisma.attachment.create({
      data: {
        id: input.id,
        userId: actor.id,
        [column]: parent.id,
        name: input.name,
        type: (recording && recordingType(input.name)) ?? attachmentContentType(input),
        size: input.size,
        checksum: input.checksum,
        ...(previewType ? { previewType, preview } : {}),
        ...(recording ? { recordingSeconds: recording.seconds, recordingWords: recording.words } : {}),
        // Several that waited for a connection can come in any order: they show in the one they were made in.
        createdAt: recording ? madeAt(recording.madeAt, now) : now,
        changedAt: now,
        askedAt: needed.length ? now : null,
        copies: { create: { deviceId: device.id } },
      },
      select: VIEW,
    }),
    touch(parent.id),
  ]);

  const { send, noRoom } = await makeRoom(device, needed.length ? [attachment] : [], now);
  // A small file is there for everyone in a moment, and they hear about it then. Of the others, the preview shows until they are.
  const soon = send.length > 0 && input.size <= STANDARD_FILE_SIZE_LIMIT;
  return { ok: true, value: { attachment: viewOf(attachment), send: send[0] ?? null, noRoom: noRoom.length > 0 }, followUp: soon ? {} : followUp(actor, parent) };
}

/**
 * Says what became of a recording's words (#783), for a device that wrote them, or heard none, after it was attached. The
 * words themselves are saved with the note. What was said before this changes nothing. Whoever can edit the note may.
 */
export async function changeRecordingWords(actor: WriteActor, id: string, words: RecordingWords): Promise<WriteResult<AttachmentView>> {
  const gone = refuse(404, "That recording isn't there any more.");
  const attachment = await prisma.attachment.findFirst({ where: { AND: [{ id }, openAttachmentWhere(actor.id)] }, select: { recordingWords: true, ...ON_ITEM } });
  if (!attachment) return gone;
  const parent = itemOf(attachment);
  if (!(await mayEdit(actor, parent))) return refuse(403, unauthorizedProjectResponse("change recordings").error);
  if (!attachment.recordingWords) return refuse(400, "That file isn't a recording.");

  const before = wordsBefore(words);
  const news = before.includes(attachment.recordingWords);
  if (news) {
    await prisma.$transaction([
      prisma.attachment.updateMany({ where: { id, recordingWords: { in: before } }, data: { recordingWords: words } }),
      ITEM_KINDS[parent.kind].touch(parent.id),
    ]);
  }
  // As it is now: someone may have deleted it, or written its words, meanwhile.
  const now = await prisma.attachment.findUnique({ where: { id }, select: VIEW });
  return now ? { ok: true, value: viewOf(now), followUp: news ? followUp(actor, parent) : {} } : gone;
}

/** Deletes an attachment for everyone: each device drops its copy the next time it checks in. Whoever can edit the item may. */
export async function deleteAttachment(actor: WriteActor, id: string): Promise<WriteResult<{ id: string }>> {
  const attachment = await prisma.attachment.findFirst({ where: { AND: [{ id }, openAttachmentWhere(actor.id)] }, select: { ...ON_ITEM, waiting: { select: { key: true } } } });
  if (!attachment) return refuse(404, "That file isn't attached any more.");
  const parent = itemOf(attachment);
  if (!(await mayEdit(actor, parent))) return refuse(403, unauthorizedProjectResponse("delete files").error);

  await prisma.$transaction([prisma.attachment.deleteMany({ where: { id } }), ITEM_KINDS[parent.kind].touch(parent.id)]);
  if (attachment.waiting) await takeOut([attachment.waiting.key]);
  return { ok: true, value: { id }, followUp: followUp(actor, parent) };
}
