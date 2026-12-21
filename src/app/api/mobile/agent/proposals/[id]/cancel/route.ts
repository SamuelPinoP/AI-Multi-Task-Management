// Cancel on the Android app's proposal card (#715): the web's (src/app/api/agent/proposals/[id]/cancel) with the app's
// token. Nothing in the person's work changes, so a connection that may only read can cancel too.
import { cancelledProposal } from "@/lib/ai/agent-api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return cancelledProposal(access.caller.userId, (await context.params).id);
}
