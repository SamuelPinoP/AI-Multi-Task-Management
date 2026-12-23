// The person's project chats, for the Android app (#746): the website's Chats page as a list. The contract for all of
// /api/mobile/chats is in #746 (SamuelPinoP/Multi#858); the work is in src/lib/mobile/chat-server.ts.
import { answer, forPerson, listChats } from "@/lib/mobile/chat-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `{ chats }`: each with its last message and how many are unread, in the Chats page's order. */
export async function GET(request: Request) {
  return forPerson(request, "read", async (caller) => answer({ chats: await listChats(caller.userId) }));
}
