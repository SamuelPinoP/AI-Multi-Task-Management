// The Android app's questions to the assistant (#715): the web's chat (src/app/api/agent/chat) with the app's token in
// place of the browser's session, and the phone's time zone in the request in place of the browser's cookie. The
// contract is the app's (SamuelPinoP/Multi, ARCHITECTURE.md, "The assistant's API"); the work is shared with the web
// in src/lib/ai/agent-api.ts.
import { NextResponse } from "next/server";
import { answerQuestion } from "@/lib/ai/agent-api";
import { parseMobileChatRequest } from "@/lib/ai/chat";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The agent's own deadline is 30 seconds (src/lib/ai/agent-loop.ts); this leaves room for the planner and the log.
export const maxDuration = 60;

/** `{ message, chatId?, timeZone }`: answers as a stream of JSON lines, as the web's chat does. */
export async function POST(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  const parsed = parseMobileChatRequest(await request.json().catch(() => null));
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  return answerQuestion({ request, userId: access.caller.userId, question: parsed.request, timeZone: parsed.timeZone });
}
