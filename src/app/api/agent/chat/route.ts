import { NextResponse } from "next/server";
import { answerQuestion } from "@/lib/ai/agent-api";
import { parseChatRequest } from "@/lib/ai/chat";
import { agentAccount } from "@/lib/ai/chat-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The agent's own deadline is 30 seconds (src/lib/ai/agent-loop.ts); this leaves room for the planner and the log.
export const maxDuration = 60;

/**
 * The AI assistant (#307): `{ message, chatId? }`, the person's question and the stored chat it
 * continues (#452; none starts a new one). The model's earlier messages come from that chat in the
 * database, never from the browser. Answers with a stream of JSON lines (see `ChatEvent` in
 * src/lib/ai/chat.ts), whose `done` names the chat the question and answer were stored in.
 * Signed-in accounts only, not guests, and only once they've agreed to the data notice: until then
 * nothing of theirs is sent to a model provider. The Android app asks at /api/mobile/agent/chat (#715).
 */
export async function POST(request: Request) {
  const { user, response } = await agentAccount();
  if (!user) return response;
  const parsed = parseChatRequest(await request.json().catch(() => null));
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  return answerQuestion({ request, userId: user.id, question: parsed.request });
}
