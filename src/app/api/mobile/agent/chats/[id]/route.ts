// One of the person's AI chats, for the Android app (#715): the web's (src/app/api/agent/chats/[id]) with the app's
// token. The app renames a chat with POST, where the web uses PATCH. Another person's chat gets the same 404 as a
// missing one, with an `error`, which the app reads as "gone".
import { deletedChat, openedChat, renamedChat } from "@/lib/ai/agent-api";
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** The chat with its messages, oldest first. */
export async function GET(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return openedChat(access.caller.userId, (await context.params).id);
}

/** Renames it: `{ title }`. */
export async function POST(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return renamedChat(request, access.caller.userId, (await context.params).id);
}

/** Deletes it and its messages, for good. */
export async function DELETE(request: Request, context: RouteContext) {
  const access = await authorizeMobileRequest(request, { env: process.env, db: prisma });
  if (!access.ok) return access.response;
  return deletedChat(access.caller.userId, (await context.params).id);
}
