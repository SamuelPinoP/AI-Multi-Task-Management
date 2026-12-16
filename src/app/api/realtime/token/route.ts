import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { liveTicketFor } from "@/lib/realtime-server";

/**
 * A ticket for the signed-in person's live-updates socket (#496): the Worker's address and a token, signed with
 * REALTIME_SECRET, that opens their channel and no one else's for an hour. `{ off: true }` while live updates
 * aren't set up, so the browser stops trying until it reloads.
 */
export async function GET() {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  const ticket = await liveTicketFor(user.id);
  return NextResponse.json(ticket ? { ticket } : { off: true }, { headers: { "Cache-Control": "no-store" } });
}
