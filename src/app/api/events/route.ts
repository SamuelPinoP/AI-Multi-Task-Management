import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { createEvent, parseEventCreateBody } from "@/lib/event-writes";
import { guestLimitResponse } from "@/lib/guest-limits";
import { listEvents } from "@/lib/workspace-lists";
import { runFollowUps } from "@/lib/writes";

export async function GET() {
  try {
    const authUser = await requireApiUser();
    if (!authUser) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    return NextResponse.json(await listEvents(authUser.id));
  } catch (error) {
    console.error("GET /api/events error:", error);
    return NextResponse.json({ error: "Failed to fetch events" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    // The fields first, then the account; the project check is in createEvent, which the AI's changes use too.
    const body = await req.json();
    const parsed = parseEventCreateBody(body && typeof body === "object" ? body : {});
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const guestLimit = await guestLimitResponse(user, "events");
    if (guestLimit) return guestLimit;

    const result = await createEvent(user, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    console.error("POST /api/events error:", error);
    return NextResponse.json({ error: "Failed to create event" }, { status: 500 });
  }
}
