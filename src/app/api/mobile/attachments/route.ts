// Attaching a file on the Android app (#748): the website's (src/app/api/attachments) with the app's token, which must
// let the app make changes. The phone is the device that has the file.
import { attachedFile } from "@/lib/attachments/api";
import { phoneDevice } from "@/lib/attachments/mailbox";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A push message to other phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

/** `NewAttachment` in, `AttachAnswer` out (src/lib/attachments/core.ts). A new note or task syncs first: 404 until then. */
export async function POST(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma, scope: "write" });
  if (!access.ok) return access.response;
  const { caller } = access;
  return attachedFile(request, caller.actor, await phoneDevice(caller), { phone: caller.grantId });
}
