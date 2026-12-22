// Apply on the Android app's proposal card (#715): the web's (src/app/api/agent/proposals/[id]/apply) with the app's
// token, which must let the app make changes. What it made reaches the phone with its next sync, and the person's
// open pages at once (#744).
import { appliedProposal } from "@/lib/ai/agent-api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// New subtasks under a task with an estimate get theirs after the response (#540), with a 20-second deadline.
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

/** `{ steps: [0, 2] }`: the changes the person picked, applied as theirs, all or none. */
export async function POST(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma, scope: "write" });
  if (!access.ok) return access.response;
  return appliedProposal(request, access.caller.actor, (await context.params).id, { phone: true });
}
