// Deleting an attachment on the Android app (#748), and saying what became of a recording's words there (#783): the
// website's (src/app/api/attachments/[id]) with the app's token, which must let the app make changes.
import { changedRecording, deletedFile } from "@/lib/attachments/api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A push message to other phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

/** `{ recordingWords }` in, `{ attachment }` out; 404 when the recording is gone, or the person doesn't get the note's files. */
export async function PATCH(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma, scope: "write" });
  if (!access.ok) return access.response;
  const { actor, grantId } = access.caller;
  return changedRecording(request, actor, (await context.params).id, { phone: grantId });
}

/** `{ id }`; 404 when it's gone already, or the person doesn't get the item's files. */
export async function DELETE(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma, scope: "write" });
  if (!access.ok) return access.response;
  const { actor, grantId } = access.caller;
  return deletedFile(actor, (await context.params).id, { phone: grantId });
}
