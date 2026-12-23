// One project's chat, for the Android app (#746): its newest messages, then only what changed, and older ones a page at a
// time. The phone asks when the person opens the chat or a push message says there's a new one; it never polls.
import { readPageEnd, UNREADABLE_CHAT_REQUEST } from "@/lib/mobile/chat-core";
import { answer, inChat, messagePage, openChat, problem } from "@/lib/mobile/chat-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string }> };

/**
 * The newest messages; with `since`, what changed since that answer's `cursor`; with `before`, the page before an
 * answer's `older`. `read=1` also marks the chat as read, which a connection that may only read can do too.
 */
export async function GET(request: Request, context: RouteContext) {
  return inChat(request, context, "read", async (caller, project) => {
    const chat = { projectId: project.id, userId: caller.userId };
    const query = new URL(request.url).searchParams;
    const before = query.get("before");
    if (before === null) return answer(await openChat(chat, { since: query.get("since"), read: query.get("read") === "1" }));
    const end = readPageEnd(before);
    return end ? answer(await messagePage(chat, end)) : problem(400, UNREADABLE_CHAT_REQUEST);
  });
}
