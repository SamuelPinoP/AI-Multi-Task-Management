import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiUser } from "@/lib/auth";
import { openToApp } from "@/lib/mobile/website-api";
import { getProjectAccess, canEditProjectContent, unauthorizedProjectResponse } from "@/lib/project-access";
import { deleteChatMessage, editChatMessage, findOwnChatMessage, OWN_MESSAGES_ONLY } from "@/lib/project-chat-writes";

type RouteContext = { params: Promise<{ id: string; commentId: string }> };

function serializeComment(comment: {
  id: string;
  message: string;
  pinned: boolean;
  createdAt: Date;
  updatedAt: Date;
  user: { name: string | null; email: string };
  attachments: {
    id: string;
    fileName: string;
    originalName: string;
    fileType: string;
    fileSize: number;
    url: string;
    createdAt: Date;
  }[];
}) {
  return {
    id: comment.id,
    message: comment.message,
    pinned: comment.pinned,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
    author: { name: comment.user.name, email: comment.user.email },
    attachments: comment.attachments.map((attachment) => ({
      id: attachment.id,
      fileName: attachment.fileName,
      originalName: attachment.originalName,
      fileType: attachment.fileType,
      fileSize: attachment.fileSize,
      url: attachment.url,
      createdAt: attachment.createdAt.toISOString(),
    })),
  };
}

async function getOwnedProjectComment(projectId: string, commentId: string) {
  const user = await requireApiUser();
  if (!user) return { error: NextResponse.json({ error: "Authentication required" }, { status: 401 }) };

  const access = await getProjectAccess(projectId, user.id);
  if (!access) return { error: NextResponse.json({ error: "Project not found" }, { status: 404 }) };
  if (!canEditProjectContent(access)) return { error: NextResponse.json(unauthorizedProjectResponse("change comments or attachments"), { status: 403 }) };
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return { error: NextResponse.json({ error: "Project not found" }, { status: 404 }) };

  const comment = await findOwnChatMessage({ projectId: project.id, userId: user.id }, commentId);
  if (comment === "missing") return { error: NextResponse.json({ error: "Comment not found" }, { status: 404 }) };
  if (comment === "someone-else's") return { error: NextResponse.json({ error: OWN_MESSAGES_ONLY }, { status: 403 }) };

  return { comment };
}

export const PATCH = openToApp("projects/[id]/comments/[commentId]", async (req: Request, context: RouteContext) => {
  try {
    const { id: projectId, commentId } = await context.params;
    const result = await getOwnedProjectComment(projectId, commentId);
    if (result.error) return result.error;

    const body = await req.json().catch(() => ({}));
    const hasMessageUpdate = typeof body.message === "string";
    const hasPinnedUpdate = typeof body.pinned === "boolean";

    if (!hasMessageUpdate && !hasPinnedUpdate) {
      return NextResponse.json({ error: "Message or pinned state is required" }, { status: 400 });
    }

    const message = hasMessageUpdate ? body.message.trim() : result.comment.message;

    if (!message && result.comment.attachments.length === 0) {
      return NextResponse.json({ error: "Edited message cannot be empty unless it has attachments." }, { status: 400 });
    }

    const updatedComment = await editChatMessage(result.comment, {
      text: hasMessageUpdate ? message : undefined,
      pinned: hasPinnedUpdate ? body.pinned : undefined,
    });
    return NextResponse.json(serializeComment(updatedComment));
  } catch (error) {
    console.error("PATCH /api/projects/[id]/comments/[commentId] error:", error);
    return NextResponse.json({ error: "Failed to update project comment" }, { status: 500 });
  }
});

export async function DELETE(_req: Request, context: RouteContext) {
  try {
    const { id: projectId, commentId } = await context.params;
    const result = await getOwnedProjectComment(projectId, commentId);
    if ("error" in result) return result.error;

    await deleteChatMessage(result.comment);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("DELETE /api/projects/[id]/comments/[commentId] error:", error);
    return NextResponse.json({ error: "Failed to delete project comment" }, { status: 500 });
  }
}
