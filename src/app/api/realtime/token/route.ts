import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { liveTicketFor } from "@/lib/realtime-server";
import { getWorkspaceStamp } from "@/lib/workspace-stamp";
import { WORKSPACE_STAMP_HEADER } from "@/lib/workspace-stamp-core";

/**
 * A ticket for the signed-in person's live-updates socket (#496): the Worker's address and a token, signed with
 * REALTIME_SECRET, that opens their channel and no one else's for an hour. `{ off: true }` while live updates
 * aren't set up, so the browser stops trying until it reloads.
 *
 * A page that sends the stamp of what it shows (in `x-workspace-stamp`) also hears whether something changed since,
 * while it was loading and had no socket yet to be told through (#777).
 */
export async function GET(request: Request) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  const ticket = await liveTicketFor(user.id);
  const headers = { "Cache-Control": "no-store" };
  if (!ticket) return NextResponse.json({ off: true }, { headers });
  const shown = request.headers.get(WORKSPACE_STAMP_HEADER);
  const changed = shown !== null && shown !== (await getWorkspaceStamp(user));
  return NextResponse.json({ ticket, changed }, { headers });
}
