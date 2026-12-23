// Links for the files of a message that the Android app is about to send (#746). The phone PUTs each file straight to the
// bucket, then sends the message with the uploads' IDs.
import { CHAT_UPLOAD_KEEP_SECONDS, NO_FILES_HERE, parseNewFiles } from "@/lib/mobile/chat-core";
import { planUploads } from "@/lib/mobile/chat-files";
import { answer, inChat, problem } from "@/lib/mobile/chat-server";
import { projectChatQuotaConfig } from "@/lib/project-chat-quota";
import { reserveChatUploads } from "@/lib/project-chat-writes";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string }> };

/** `{ files: [{ name, size }] }`: `{ uploads: [{ id, url, headers, expiresAt }] }`, in the same order. */
export async function POST(request: Request, context: RouteContext) {
  return inChat(request, context, "write", async (caller, project) => {
    const parsed = parseNewFiles(await request.json().catch(() => null));
    if (!parsed.ok) return problem(400, parsed.error);
    // The website's limit, for both together.
    const limit = await consumeRateLimit(RATE_LIMITS.uploadPlansUser, caller.userId);
    if (!limit.allowed) return rateLimitedResponse("upload requests", limit);
    const plans = await planUploads(request, parsed.value);
    if (!plans) return problem(400, NO_FILES_HERE);

    const now = Date.now();
    const ids = await reserveChatUploads(
      { projectId: project.id, userId: caller.userId },
      // The link stops working long before the message has to come.
      plans.map(({ stored, seconds }) => ({ stored, expiresAt: new Date(now + Math.max(seconds, CHAT_UPLOAD_KEEP_SECONDS) * 1000) })),
      projectChatQuotaConfig(),
    );
    return answer({ uploads: plans.map(({ url, headers, seconds }, index) => ({ id: ids[index], url, headers, expiresAt: new Date(now + seconds * 1000).toISOString() })) });
  });
}
