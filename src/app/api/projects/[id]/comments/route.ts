import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireApiUser } from "@/lib/auth";
import { chatVersion } from "@/lib/chat-checks-core";
import { getProjectAccess, canEditProjectContent, unauthorizedProjectResponse } from "@/lib/project-access";
import {
  confirmProjectChatDirectUploadedAttachment,
  isProjectChatStorageConfigError,
  projectChatS3UploadBytes,
  ProjectChatUploadMissingError,
  uploadAndPersistProjectChatAttachments,
  type ProjectChatStoredAttachment,
} from "@/lib/project-chat-storage";
import {
  assertProjectChatGuestUploadsAllowed,
  assertProjectChatS3Quota,
  CHAT_UPLOAD_TOO_SLOW_MESSAGE,
  isProjectChatQuotaConfigError,
  isProjectChatQuotaError,
  lockProjectChatQuota,
  projectChatQuotaConfig,
} from "@/lib/project-chat-quota";
import { attachmentsRefusal } from "@/lib/project-chat-attachment-validation";
import { addChatMessage, chatMessageAdded, findChatUploads, takeChatUploads, UnusableUploadsError, uploadedFile, UPLOADS_GONE } from "@/lib/project-chat-writes";

type RouteContext = { params: Promise<{ id: string }> };

class ProjectChatCommentRequestError extends Error {}

function serializeAttachment(attachment: ProjectChatStoredAttachment & { id: string; createdAt: Date }) {
  return {
    id: attachment.id,
    fileName: attachment.fileName,
    originalName: attachment.originalName,
    fileType: attachment.fileType,
    fileSize: attachment.fileSize,
    url: attachment.url,
    createdAt: attachment.createdAt.toISOString(),
  };
}

function parsePreparedAttachmentIds(value: unknown) {
  if (value === undefined || value === null || value === "") return [];

  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new ProjectChatCommentRequestError("Invalid prepared attachment metadata.");
    }
  }

  if (!Array.isArray(parsed)) throw new ProjectChatCommentRequestError("Invalid prepared attachment metadata.");

  const ids = parsed.map((item) => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object" && typeof (item as Record<string, unknown>).uploadId === "string") {
      return (item as { uploadId: string }).uploadId;
    }
    return null;
  });

  if (ids.some((id) => !id)) throw new ProjectChatCommentRequestError("Invalid prepared attachment metadata.");
  return ids as string[];
}

async function parseCommentRequest(req: Request) {
  const contentType = req.headers.get("content-type") || "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await req.formData();
    const messageInput = formData.get("message");
    const message = typeof messageInput === "string" ? messageInput.trim() : "";
    const files = formData
      .getAll("attachments")
      .filter((value): value is File => value instanceof File && value.size > 0);

    return {
      message,
      files,
      preparedAttachmentIds: parsePreparedAttachmentIds(formData.get("preparedAttachmentIds")),
    };
  }

  const body = await req.json().catch(() => ({}));
  const message = typeof body.message === "string" ? body.message.trim() : "";
  return {
    message,
    files: [] as File[],
    preparedAttachmentIds: parsePreparedAttachmentIds(body.preparedAttachmentIds),
  };
}

/** Whether all of an upload is where it's kept. Throws when the storage couldn't say. */
async function hasArrived(file: ProjectChatStoredAttachment) {
  try {
    await confirmProjectChatDirectUploadedAttachment(file);
    return true;
  } catch (error) {
    if (error instanceof ProjectChatUploadMissingError) return false;
    throw error;
  }
}

/** The files of the uploads that a message brings along. Throws an UnusableUploadsError with every one that can't come. */
async function confirmedPreparedAttachments({
  projectId,
  userId,
  uploadIds,
}: {
  projectId: string;
  userId: string;
  uploadIds: string[];
}) {
  if (uploadIds.length === 0) return [];
  if (new Set(uploadIds).size !== uploadIds.length) {
    throw new ProjectChatCommentRequestError("Duplicate prepared attachments are not allowed.");
  }

  const now = new Date();
  const files = (await findChatUploads({ projectId, userId }, uploadIds)).map((upload) => (upload && upload.expiresAt > now ? uploadedFile(upload) : null));
  const arrived = await Promise.all(files.map((file) => file !== null && hasArrived(file)));
  const unusable = uploadIds.filter((_, index) => !arrived[index]);
  // One that's gone was cleaned up, so it's too late for it as well. Or an earlier try at this message has it, and only its
  // answer got lost: then the page uploads the file again by itself, and nobody reads the reason.
  if (unusable.length > 0) throw new UnusableUploadsError(unusable, files.includes(null) ? CHAT_UPLOAD_TOO_SLOW_MESSAGE : UPLOADS_GONE);
  return files.filter((file) => file !== null);
}

/**
 * The project chat for any member, polled by the open chat.
 * `version` sums up the thread: count, latest edit and pinned count, so adds,
 * edits, deletes and pins all change it. When the caller already has the
 * current version, only that is returned.
 */
export async function GET(req: Request, context: RouteContext) {
  try {
    const { id: projectId } = await context.params;
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const access = await getProjectAccess(projectId, user.id);
    if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    const [summary, pinned] = await Promise.all([
      prisma.projectComment.aggregate({ where: { projectId }, _count: { _all: true }, _max: { updatedAt: true } }),
      prisma.projectComment.count({ where: { projectId, pinned: true } }),
    ]);
    const version = chatVersion(summary._count._all, summary._max.updatedAt?.getTime() ?? 0, pinned);
    if (new URL(req.url).searchParams.get("version") === version) {
      return NextResponse.json({ version, changed: false });
    }

    const comments = await prisma.projectComment.findMany({
      where: { projectId },
      orderBy: { createdAt: "asc" },
      include: { user: { select: { name: true, email: true } }, attachments: { orderBy: { createdAt: "asc" } } },
    });
    return NextResponse.json({
      version,
      changed: true,
      comments: comments.map((comment) => ({
        id: comment.id,
        message: comment.message,
        pinned: comment.pinned,
        createdAt: comment.createdAt.toISOString(),
        updatedAt: comment.updatedAt.toISOString(),
        author: { name: comment.user.name, email: comment.user.email },
        attachments: comment.attachments.map(serializeAttachment),
      })),
    });
  } catch (error) {
    console.error("GET /api/projects/[id]/comments error:", error);
    return NextResponse.json({ error: "Failed to load the project chat" }, { status: 500 });
  }
}

export async function POST(req: Request, context: RouteContext) {
  try {
    const { id: projectId } = await context.params;
    const { message, files, preparedAttachmentIds } = await parseCommentRequest(req);

    if (!message && files.length === 0 && preparedAttachmentIds.length === 0) {
      return NextResponse.json({ error: "Message or attachment is required" }, { status: 400 });
    }

    const refusal = attachmentsRefusal(files, files.length + preparedAttachmentIds.length);
    if (refusal) return NextResponse.json({ error: refusal }, { status: 400 });

    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const access = await getProjectAccess(projectId, user.id);
    if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    if (!canEditProjectContent(access)) return NextResponse.json(unauthorizedProjectResponse("post comments or upload attachments"), { status: 403 });
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, userId: true } });
    if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    // Prepared uploads were counted when their upload URLs were issued; only
    // files sent in this request add new bytes to S3.
    const quotaConfig = files.length > 0 || preparedAttachmentIds.length > 0 ? projectChatQuotaConfig() : null;
    if (quotaConfig) assertProjectChatGuestUploadsAllowed(user, quotaConfig);
    const incomingS3Bytes = projectChatS3UploadBytes(files);
    if (quotaConfig && incomingS3Bytes > 0) {
      await assertProjectChatS3Quota(prisma, { userId: user.id, incomingBytes: incomingS3Bytes, config: quotaConfig });
    }

    const inChat = { projectId: project.id, userId: user.id };
    const preparedAttachments = await confirmedPreparedAttachments({ ...inChat, uploadIds: preparedAttachmentIds });

    const comment = await uploadAndPersistProjectChatAttachments(
      files,
      (storedAttachments) => prisma.$transaction(async (tx) => {
        if (quotaConfig && incomingS3Bytes > 0) {
          // Check again under the lock: a parallel request may have used the
          // space while these files uploaded. Failing here deletes them again.
          await lockProjectChatQuota(tx);
          await assertProjectChatS3Quota(tx, { userId: user.id, incomingBytes: incomingS3Bytes, config: quotaConfig });
        }
        const createdComment = await addChatMessage(tx, inChat, { text: message, files: storedAttachments });
        await takeChatUploads(tx, inChat, preparedAttachmentIds);
        return createdComment;
      }),
      preparedAttachments,
    );

    await chatMessageAdded({ project, author: user, text: comment.message });

    return NextResponse.json(
      {
        id: comment.id,
        message: comment.message,
        pinned: comment.pinned,
        createdAt: comment.createdAt.toISOString(),
        updatedAt: comment.updatedAt.toISOString(),
        author: { name: comment.user.name, email: comment.user.email },
        attachments: comment.attachments.map(serializeAttachment),
      },
      { status: 201 },
    );
  } catch (error) {
    if (isProjectChatQuotaError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof UnusableUploadsError) {
      return NextResponse.json({ error: error.message, unusableUploadIds: error.uploadIds }, { status: 422 });
    }
    console.error("POST /api/projects/[id]/comments error:", error);
    if (error instanceof ProjectChatCommentRequestError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (isProjectChatStorageConfigError(error) || isProjectChatQuotaConfigError(error)) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ error: "Failed to create project comment" }, { status: 500 });
  }
}
