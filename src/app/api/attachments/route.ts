import { NextResponse } from "next/server";
import { readNewAttachment } from "@/lib/attachments/core";
import { thisDevice } from "@/lib/attachments/mailbox";
import { addAttachment } from "@/lib/attachments/server";
import { requireApiUser } from "@/lib/auth";
import { accountRequiredRefusal } from "@/lib/guest-limits-core";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { runFollowUps } from "@/lib/writes";

/**
 * Attaches a file to a note or a task (#743): its name, size and checksum, with a small preview. The file is on the
 * device that sends this, which gets a link to send it to the others with.
 */
export async function POST(req: Request) {
  try {
    const user = await requireApiUser();
    const device = user && !user.isGuest ? await thisDevice(user.id) : null;
    if (user?.isGuest) return NextResponse.json(accountRequiredRefusal("files"), { status: 403 });
    if (!user || !device) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const input = readNewAttachment(await req.json().catch(() => null));
    if (!input) return NextResponse.json({ error: "That file can't be attached." }, { status: 400 });
    const limit = await consumeRateLimit(RATE_LIMITS.attachmentsUser, user.id);
    if (!limit.allowed) return rateLimitedResponse("files", limit);

    const result = await addAttachment(user, device, input);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    console.error("POST /api/attachments error:", error);
    return NextResponse.json({ error: "Failed to attach the file" }, { status: 500 });
  }
}
