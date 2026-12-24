import { NextResponse } from "next/server";
import { chatList } from "@/lib/ai/agent-api";
import { agentAccount, deleteAllChats } from "@/lib/ai/chat-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The person's AI chats (#452), the newest first: `{ chats: [{ id, title, updatedAt }] }`, at most
 * MAX_CHATS. Read when the AI bar's chat opens; the AI page brings them along (#777). Nothing is sent to a model.
 */
export async function GET() {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return chatList(user.id);
}

/** Deletes every one of the person's AI chats, for good: `{ deleted }`, how many there were. */
export async function DELETE() {
  const { user, response } = await agentAccount();
  if (!user) return response;
  return NextResponse.json({ deleted: await deleteAllChats(user.id) });
}
