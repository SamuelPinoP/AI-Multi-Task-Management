// A phone with the Android app checks in about attached files (#748), as a browser does (src/app/api/attachments/device),
// when its sync's `files` says to. From the first time on it's a device that keeps them, until it's disconnected.
import { checkedIn, filesOnlyHere } from "@/lib/attachments/api";
import { phoneDevice } from "@/lib/attachments/mailbox";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A push message to other phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

/** `CheckIn` in, `CheckInAnswer` out (src/lib/attachments/core.ts). */
export async function POST(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return checkedIn(request, await phoneDevice(access.caller), { phone: access.caller.grantId });
}

/** The files only this phone has, asked before disconnecting it. */
export async function GET(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return filesOnlyHere(await phoneDevice(access.caller));
}
