import { NextResponse } from "next/server";
import { readCheckIn } from "@/lib/attachments/core";
import { checkIn, onlyOnDevice, thisDevice } from "@/lib/attachments/mailbox";
import { requireApiUser } from "@/lib/auth";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { mergeLiveScopes } from "@/lib/realtime-core";
import { notifyLive } from "@/lib/realtime-server";

/**
 * A device checks in (#743): it says which attached files it keeps and what it did with others, all in one request, and
 * gets everything it has to do: files to download, to send and to delete. It does so when the files' version changes
 * (`WorkspaceNav.files`) and when it's done with what it was told.
 */
export async function POST(req: Request) {
  try {
    const user = await requireApiUser();
    const device = user && (await thisDevice(user.id));
    if (!user || !device) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const said = readCheckIn(await req.json().catch(() => null));
    if (!said) return NextResponse.json({ error: "That isn't a list of files." }, { status: 400 });
    const limit = await consumeRateLimit(RATE_LIMITS.attachmentCheckInsUser, user.id);
    if (!limit.allowed) return rateLimitedResponse("file updates", limit);

    const { answer, tell } = await checkIn(device, said);
    // Phones don't keep attached files yet, so these aren't worth waking them for.
    if (tell.length) notifyLive(mergeLiveScopes(tell), "change", {}, { phones: false });
    return NextResponse.json(answer);
  } catch (error) {
    console.error("POST /api/attachments/device error:", error);
    return NextResponse.json({ error: "Failed to update this device's files" }, { status: 500 });
  }
}

/** The files only this device has, asked before logging out of it, which deletes them. */
export async function GET() {
  try {
    const user = await requireApiUser();
    const device = user && (await thisDevice(user.id));
    if (!device) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    return NextResponse.json({ files: await onlyOnDevice(device) });
  } catch (error) {
    console.error("GET /api/attachments/device error:", error);
    return NextResponse.json({ error: "Failed to check this device's files" }, { status: 500 });
  }
}
