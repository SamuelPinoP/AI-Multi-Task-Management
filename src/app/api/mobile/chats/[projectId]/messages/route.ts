// Sends a message to a project's chat from the Android app (#746). It does what one sent on the website does
// (src/lib/project-chat-writes.ts). The phone makes the message's ID, so when an answer gets lost it sends the message
// again, and it's still there once.
import { Prisma } from "@prisma/client";
import { MESSAGE_GONE, MESSAGE_ID_TAKEN, parseNewMessage, phoneMessage, UPLOADS_GONE } from "@/lib/mobile/chat-core";
import { answer, inChat, problem } from "@/lib/mobile/chat-server";
import { prisma } from "@/lib/prisma";
import { addChatMessage, CHAT_MESSAGE_INCLUDE, chatMessageAdded, findChatUploads, takeChatUploads, uploadedFile } from "@/lib/project-chat-writes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string }> };
type Sender = { projectId: string; userId: string };

/** Another message used the uploads of this one while it was being sent. */
class UploadsTakenError extends Error {}

/**
 * The answer to a message with an ID that was here before: the message, if this person sent it to this chat. Null for a
 * new one. The record of it comes first: the other way round, a message saved between the two would seem deleted.
 */
async function answerSentBefore({ projectId, userId }: Sender, id: string) {
  const known = await prisma.projectChatChange.findFirst({ where: { messageId: id }, select: { id: true } });
  const message = await prisma.projectComment.findUnique({ where: { id }, include: CHAT_MESSAGE_INCLUDE });
  if (!message) return known ? problem(410, MESSAGE_GONE) : null;
  const theirs = message.projectId === projectId && message.userId === userId;
  return theirs ? answer({ message: phoneMessage(message, userId) }) : problem(409, MESSAGE_ID_TAKEN);
}

/** The files a message brings along, or null when one can't come: it didn't arrive whole, or it was asked for too long ago. */
async function filesOf(sender: Sender, uploadIds: string[]) {
  if (uploadIds.length === 0) return [];
  const uploads = await findChatUploads(sender, uploadIds);
  const files = uploads.flatMap((upload) => (upload && upload.expiresAt > new Date() ? [uploadedFile(upload)] : []));
  if (files.length < uploadIds.length) return null;
  const { haveArrived } = await import("@/lib/mobile/chat-files");
  return (await haveArrived(files)) ? files : null;
}

/** `{ id, text, uploads?, read? }`: 201 with the message, or 200 when it was sent already. */
export async function POST(request: Request, context: RouteContext) {
  return inChat(request, context, "write", async (caller, project) => {
    const parsed = parseNewMessage(await request.json().catch(() => null));
    if (!parsed.ok) return problem(400, parsed.error);
    const { id, text, uploads, read } = parsed.value;
    const sender = { projectId: project.id, userId: caller.userId };

    const sentBefore = await answerSentBefore(sender, id);
    if (sentBefore) return sentBefore;
    const files = await filesOf(sender, uploads);
    // Or the same message, sent twice at once, has just used them.
    if (!files) return (await answerSentBefore(sender, id)) ?? problem(422, UPLOADS_GONE);

    let message;
    try {
      message = await prisma.$transaction(async (tx) => {
        const added = await addChatMessage(tx, sender, { id, text, files });
        if ((await takeChatUploads(tx, sender, uploads)) < uploads.length) throw new UploadsTakenError();
        return added;
      });
    } catch (error) {
      if (error instanceof UploadsTakenError) return problem(422, UPLOADS_GONE);
      const idIsTaken = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
      const answered = idIsTaken ? await answerSentBefore(sender, id) : null;
      if (answered) return answered;
      throw error;
    }
    await chatMessageAdded({ project, author: caller.actor, text, read }, { fromPhone: true });
    return answer({ message: phoneMessage(message, caller.userId) }, 201);
  });
}
