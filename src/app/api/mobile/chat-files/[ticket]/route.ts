// Stands in for the bucket where there's none, in development and the e2e tests, for the files of the Android app's
// chats (#746): the links that src/lib/mobile/chat-files.ts gives lead here, and it answers them as the bucket would. In
// production the links lead to the bucket itself, and this answers 404.
import { bytesResponse } from "@/lib/http-range";
import { isMobileAppEnabled } from "@/lib/mobile/app";
import { readFileTicket, type FileTicket } from "@/lib/mobile/chat-core";
import { standInSecret } from "@/lib/mobile/chat-files";
import { localChatFiles } from "@/lib/project-chat-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ ticket: string }> };

/** The file a request's link is for, or how the bucket would refuse it. */
async function ticketOf(request: Request, context: RouteContext, use: FileTicket["use"]) {
  const secret = isMobileAppEnabled(process.env) ? standInSecret() : null;
  if (!secret) return new Response(null, { status: 404 });
  // The link is the permission. A bucket refuses a request that also brings a token, which must never leave AI Multi.
  if (request.headers.has("authorization")) return new Response("Only one auth mechanism allowed.", { status: 400 });
  return readFileTicket(secret, (await context.params).ticket, use, Date.now()) ?? new Response("The link doesn't work, or not any more.", { status: 403 });
}

/** Takes exactly the file that the link was signed for. */
export async function PUT(request: Request, context: RouteContext) {
  const ticket = await ticketOf(request, context, "send");
  if (ticket instanceof Response) return ticket;
  if (request.headers.get("content-type") !== ticket.type || request.headers.get("content-length") !== String(ticket.size)) {
    return new Response("That isn't the file the link is for.", { status: 403 });
  }
  await localChatFiles.write(ticket.key, new Uint8Array(await request.arrayBuffer()));
  return new Response(null, { status: 200 });
}

/** Gives the file, or the part of it that `Range` asks for. */
export async function GET(request: Request, context: RouteContext) {
  const ticket = await ticketOf(request, context, "get");
  if (ticket instanceof Response) return ticket;
  const bytes = await localChatFiles.read(ticket.key).catch(() => null);
  if (!bytes) return new Response(null, { status: 404 });
  return bytesResponse(request, bytes, { "Content-Type": ticket.type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
}
