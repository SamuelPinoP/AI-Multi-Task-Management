import "server-only";

// The files of project chats in the Android app (#746): links the phone sends and gets their bytes with, each signed for
// one file and a few minutes. They lead straight to the bucket (Cloudflare R2), so no bytes pass through AI Multi, and the
// app's token stays with AI Multi. Where there's no bucket, as in development and the e2e tests, they lead to
// /api/mobile/chat-files/<ticket>, which stands in for it with the local folder of the website's chat. This loads the
// storage's code, which is big, so only requests with files load this.
import { mcpTokenSecret } from "@/lib/mcp/access-token";
import { signInOrigin } from "@/lib/mcp/oauth";
import { MOBILE_API_PATH } from "@/lib/mobile/app";
import { signFileTicket, type FileTicket, type NewFile } from "@/lib/mobile/chat-core";
import {
  checkS3Upload,
  createProjectChatAttachmentUploadPlan,
  directUploadTarget,
  localChatFiles,
  readProjectChatAttachment,
  saysUploadIsMissing,
  type ProjectChatStoredAttachment,
} from "@/lib/project-chat-storage";

/** How long the stand-in's links work, like the bucket's. */
const STAND_IN_SECONDS = 600;

/** A link, and for how many seconds it works. */
type Link = { url: string; seconds: number };

/** The secret that signs the stand-in's links, or null where AI Multi doesn't stand in: with a bucket, or on Vercel, which keeps no folder. */
export function standInSecret() {
  return process.env.VERCEL || directUploadTarget() ? null : mcpTokenSecret(process.env);
}

function standInLink(request: Request, secret: string, ticket: Omit<FileTicket, "until">): Link {
  const origin = signInOrigin(process.env, request.headers, request.url);
  const signed = signFileTicket(secret, { ...ticket, until: Date.now() + STAND_IN_SECONDS * 1000 });
  return { url: `${origin}${MOBILE_API_PATH}/chat-files/${signed}`, seconds: STAND_IN_SECONDS };
}

/** Where the phone PUTs each of these files, with which headers, and what it's kept as; or null when this AI Multi has nowhere to keep them. */
export async function planUploads(request: Request, files: NewFile[]): Promise<(Link & { headers: Record<string, string>; stored: ProjectChatStoredAttachment })[] | null> {
  if (directUploadTarget()) {
    // The website may send some kinds of files through itself instead. The phone never does.
    const plans = await Promise.all(files.map((file) => createProjectChatAttachmentUploadPlan({ ...file, type: "" }, "aws-s3")));
    return plans.flatMap((plan) =>
      plan.strategy === "direct-s3" ? [{ url: plan.uploadUrl, seconds: plan.expiresIn, headers: plan.uploadHeaders, stored: plan.storedAttachment }] : [],
    );
  }
  const secret = standInSecret();
  if (!secret) return null;
  return files.map((file) => {
    const stored = localChatFiles.plan(file);
    const link = standInLink(request, secret, { use: "send", key: stored.storageKey, type: stored.fileType, size: stored.fileSize });
    return { ...link, headers: { "Content-Type": stored.fileType }, stored };
  });
}

/** Whether all of each file is there. Throws when the bucket couldn't say, which is no reason to send the files again. */
export async function haveArrived(files: ProjectChatStoredAttachment[]) {
  const arrived = await Promise.all(
    files.map(async ({ storageProvider, storageKey: key, fileType: type, fileSize: size }) => {
      if (storageProvider === "LOCAL") return (await localChatFiles.size(key)) === size;
      const bucket = directUploadTarget();
      if (!bucket) return false;
      try {
        await checkS3Upload(bucket, { key, type, size });
        return true;
      } catch (error) {
        if (saysUploadIsMissing(error)) return false;
        throw error;
      }
    }),
  );
  return arrived.every(Boolean);
}

/** A link to a message's file, which needs no token, or null when the file isn't anywhere the phone can reach. */
export async function downloadLink(request: Request, file: ProjectChatStoredAttachment): Promise<Link | null> {
  if (file.storageProvider === "LOCAL") {
    const secret = standInSecret();
    return secret ? standInLink(request, secret, { use: "get", key: file.storageKey, type: file.fileType, size: file.fileSize }) : null;
  }
  // Vercel Blob's own address works for good; the phone asks again anyway.
  if (file.storageProvider === "VERCEL_BLOB") return { url: file.url, seconds: STAND_IN_SECONDS };
  const signed = await readProjectChatAttachment(file, { fileName: file.originalName || file.fileName });
  return signed.kind === "redirect" ? { url: signed.url, seconds: signed.expiresIn } : null;
}
