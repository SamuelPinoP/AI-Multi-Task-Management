// Marks a project's chat as read up to now, for the Android app (#746), as an open chat does on the website. It changes
// nothing for others, so a connection that may only read can do it.
import { answer, inChat } from "@/lib/mobile/chat-server";
import { markChatsRead } from "@/lib/project-chat-unread";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string }> };

export async function POST(request: Request, context: RouteContext) {
  return inChat(request, context, "read", async (caller, project) => {
    await markChatsRead(caller.userId, [project.id]);
    return answer({ read: true });
  });
}
