import { NextResponse } from "next/server";
import { agentStatus } from "@/lib/ai/server";
import { requireApiUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the chat shows before the first question (`AgentStatus`). Read when the AI bar's chat opens; the AI page brings it along (#777). */
export async function GET(request: Request) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (user.isGuest) return NextResponse.json({ error: "Create an account to use the AI assistant." }, { status: 403 });
  return NextResponse.json(await agentStatus(user.id, request.headers.get("x-vercel-ip-country")), { headers: { "Cache-Control": "no-store" } });
}
