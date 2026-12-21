// The Android app's agreement to the assistant's data notice (#715), which the app shows from the 403 that a question
// gets before it: `{ version }`, as the web's (src/app/api/agent/notice). Another version answers 409 with the notice
// of today. The agreement is the person's, so a question on the web needs none after it, and the other way round.
import { noticeAgreement } from "@/lib/ai/agent-api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return noticeAgreement(request, access.caller.userId);
}
