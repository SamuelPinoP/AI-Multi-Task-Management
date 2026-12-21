// The person's AI chats for the Android app (#715): the same list as the web's (src/app/api/agent/chats), with the
// app's token. The phone asks for it only when the person opens Chat history.
import { chatList } from "@/lib/ai/agent-api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ chats: [{ id, title, updatedAt }] }`, the newest first. */
export async function GET(request: Request) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return chatList(access.caller.userId);
}
