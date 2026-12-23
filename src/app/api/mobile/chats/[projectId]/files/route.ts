// Links to files of a project chat's messages, for the Android app (#746): straight to the bucket, for a few minutes,
// without the app's token.
import { parseFileIds } from "@/lib/mobile/chat-core";
import { downloadLink } from "@/lib/mobile/chat-files";
import { answer, inChat, problem } from "@/lib/mobile/chat-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ projectId: string }> };

/** `?ids=a,b`: `{ files: [{ id, url, expiresAt }] }`, without the ones that are gone or aren't in this chat. */
export async function GET(request: Request, context: RouteContext) {
  return inChat(request, context, "read", async (_caller, project) => {
    const parsed = parseFileIds(new URL(request.url).searchParams.get("ids"));
    if (!parsed.ok) return problem(400, parsed.error);
    const files = await prisma.projectCommentAttachment.findMany({ where: { id: { in: parsed.value }, comment: { projectId: project.id } } });
    const now = Date.now();
    const links = await Promise.all(
      files.map(async (file) => {
        const link = await downloadLink(request, file);
        return link ? [{ id: file.id, url: link.url, expiresAt: new Date(now + link.seconds * 1000).toISOString() }] : [];
      }),
    );
    return answer({ files: links.flat() });
  });
}
