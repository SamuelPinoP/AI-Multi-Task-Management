import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { getProjectAccess, canEditProjectContent, unauthorizedProjectResponse } from "@/lib/project-access";
import { createProjectChatAttachmentUploadPlan, isProjectChatStorageConfigError } from "@/lib/project-chat-storage";
import {
  assertProjectChatGuestUploadsAllowed,
  isProjectChatQuotaConfigError,
  isProjectChatQuotaError,
  projectChatQuotaConfig,
} from "@/lib/project-chat-quota";
import { attachmentsRefusal } from "@/lib/project-chat-attachment-validation";
import { reserveChatUploads } from "@/lib/project-chat-writes";

type RouteContext = { params: Promise<{ id: string }> };
type AttachmentUploadRequestFile = {
  clientId: string;
  name: string;
  type: string;
  size: number;
};

function parseRequestedFile(value: unknown): AttachmentUploadRequestFile | null {
  if (!value || typeof value !== "object") return null;
  const file = value as Record<string, unknown>;
  if (typeof file.clientId !== "string" || !file.clientId) return null;
  if (typeof file.name !== "string" || !file.name) return null;
  if (typeof file.type !== "string") return null;
  if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size < 0) return null;
  return { clientId: file.clientId, name: file.name, type: file.type, size: file.size };
}

export async function POST(req: Request, context: RouteContext) {
  try {
    const { id: projectId } = await context.params;
    const body = (await req.json().catch(() => null)) as unknown;
    const filesInput = body && typeof body === "object" && "files" in body
      ? (body as { files?: unknown }).files
      : undefined;
    const requestedFiles = Array.isArray(filesInput)
      ? filesInput.map((file: unknown) => parseRequestedFile(file))
      : null;

    if (!requestedFiles || requestedFiles.some((file) => !file)) {
      return NextResponse.json({ error: "Valid attachment metadata is required." }, { status: 400 });
    }

    const files = requestedFiles as AttachmentUploadRequestFile[];
    if (files.length === 0) {
      return NextResponse.json({ error: "At least one attachment is required." }, { status: 400 });
    }
    const refusal = attachmentsRefusal(files);
    if (refusal) return NextResponse.json({ error: refusal }, { status: 400 });

    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const access = await getProjectAccess(projectId, user.id);
    if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    if (!canEditProjectContent(access)) return NextResponse.json(unauthorizedProjectResponse("upload attachments"), { status: 403 });
    const uploadLimit = await consumeRateLimit(RATE_LIMITS.uploadPlansUser, user.id);
    if (!uploadLimit.allowed) return rateLimitedResponse("upload requests", uploadLimit);

    const quotaConfig = projectChatQuotaConfig();
    assertProjectChatGuestUploadsAllowed(user, quotaConfig);

    // Signing is local, so nothing reaches storage until a URL is returned below.
    const preparedFiles = await Promise.all(files.map(async (file) => ({
      file,
      plan: await createProjectChatAttachmentUploadPlan(file),
    })));
    const now = Date.now();
    const expiresAt = (plan: { expiresIn: number }) => new Date(now + plan.expiresIn * 1000);
    // One ID for each file that goes straight to the bucket, in their order.
    const uploadIds = await reserveChatUploads(
      { projectId, userId: user.id },
      preparedFiles.flatMap(({ plan }) => (plan.strategy === "direct-s3" ? [{ stored: plan.storedAttachment, expiresAt: expiresAt(plan) }] : [])),
      quotaConfig,
    );

    return NextResponse.json({
      files: preparedFiles.map(({ file, plan }) =>
        plan.strategy === "multipart"
          ? { clientId: file.clientId, strategy: plan.strategy, provider: plan.provider }
          : {
              clientId: file.clientId,
              strategy: plan.strategy,
              uploadId: uploadIds.shift(),
              uploadUrl: plan.uploadUrl,
              uploadMethod: plan.uploadMethod,
              uploadHeaders: plan.uploadHeaders,
              expiresAt: expiresAt(plan).toISOString(),
            },
      ),
    });
  } catch (error) {
    if (isProjectChatQuotaError(error)) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("POST /api/projects/[id]/attachments/uploads error:", error);
    if (isProjectChatStorageConfigError(error) || isProjectChatQuotaConfigError(error)) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ error: "Failed to prepare attachment uploads" }, { status: 500 });
  }
}
