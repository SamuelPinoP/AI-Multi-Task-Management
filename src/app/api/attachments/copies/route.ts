import { NextResponse } from "next/server";
import { readHeld } from "@/lib/attachments/core";
import { recordHeld } from "@/lib/attachments/server";
import { requireApiUser } from "@/lib/auth";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { describeDevice } from "@/lib/sign-in-history-core";

/**
 * A device saying which attached files it holds (#743): after it gets or removes one, and once a day. The answer says
 * which of them no longer exist, so it drops them, and which no other device has.
 */
export async function POST(req: Request) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const input = readHeld(await req.json().catch(() => null));
    if (!input) return NextResponse.json({ error: "That isn't a list of files." }, { status: 400 });
    const limit = await consumeRateLimit(RATE_LIMITS.attachmentsUser, user.id);
    if (!limit.allowed) return rateLimitedResponse("files", limit);

    const name = describeDevice(req.headers.get("user-agent")) ?? "Another device";
    return NextResponse.json(await recordHeld(user.id, { id: input.deviceId, name }, input.held));
  } catch (error) {
    console.error("POST /api/attachments/copies error:", error);
    return NextResponse.json({ error: "Failed to record this device's files" }, { status: 500 });
  }
}
