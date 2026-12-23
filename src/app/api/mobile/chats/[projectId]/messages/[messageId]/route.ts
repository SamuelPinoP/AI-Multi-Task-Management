// Edits or deletes one of the person's own messages in a project's chat, from the Android app (#746), as on the website.
// The app edits with POST, as it renames an assistant chat.
import { Prisma } from "@prisma/client";
import { EMPTY_EDIT, MESSAGE_GONE, parseEdit, phoneMessage } from "@/lib/mobile/chat-core";
import { answer, inChat, problem } from "@/lib/mobile/chat-server";
import { deleteChatMessage, editChatMessage, findOwnChatMessage, OWN_MESSAGES_ONLY } from "@/lib/project-chat-writes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string; messageId: string }> };

/** `{ text }`: 200 with the edited message. */
export async function POST(request: Request, context: RouteContext) {
  return inChat(request, context, "write", async (caller, project) => {
    const parsed = parseEdit(await request.json().catch(() => null));
    if (!parsed.ok) return problem(400, parsed.error);
    const message = await findOwnChatMessage({ projectId: project.id, userId: caller.userId }, (await context.params).messageId);
    if (message === "missing") return problem(410, MESSAGE_GONE);
    if (message === "someone-else's") return problem(403, OWN_MESSAGES_ONLY);
    if (!parsed.value && message.attachments.length === 0) return problem(400, EMPTY_EDIT);
    try {
      return answer({ message: phoneMessage(await editChatMessage(message, { text: parsed.value }, { fromPhone: true }), caller.userId) });
    } catch (error) {
      // Deleted on another device meanwhile.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return problem(410, MESSAGE_GONE);
      throw error;
    }
  });
}

/** 200 once it's gone, also when it was already. */
export async function DELETE(request: Request, context: RouteContext) {
  return inChat(request, context, "write", async (caller, project) => {
    const message = await findOwnChatMessage({ projectId: project.id, userId: caller.userId }, (await context.params).messageId);
    if (message === "someone-else's") return problem(403, OWN_MESSAGES_ONLY);
    if (message !== "missing") await deleteChatMessage(message, { fromPhone: true });
    return answer({ deleted: true });
  });
}
