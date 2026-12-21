import { deletedChat, openedChat, renamedChat } from "@/lib/ai/agent-api";
import { agentAccount } from "@/lib/ai/chat-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * One of the person's AI chats (#452) with its messages, oldest first (`StoredChat` in
 * src/lib/ai/chat-history-core.ts). Opening it starts its 90 days again (the daily cleanup).
 * Another person's chat gets the same 404 as a missing one.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return openedChat(user.id, (await context.params).id);
}

/** Renames a chat: `{ title }`. Its place in the list stays the same. */
export async function PATCH(request: Request, context: RouteContext) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return renamedChat(request, user.id, (await context.params).id);
}

/** Deletes a chat and its messages, for good. */
export async function DELETE(_request: Request, context: RouteContext) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return deletedChat(user.id, (await context.params).id);
}
