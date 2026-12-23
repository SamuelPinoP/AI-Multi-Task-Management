import { NextResponse } from "next/server";
import { attachedFile } from "@/lib/attachments/api";
import { thisDevice } from "@/lib/attachments/mailbox";
import { requireApiUser } from "@/lib/auth";
import { accountRequiredRefusal } from "@/lib/guest-limits-core";

// A push message to people's phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

/** Attaches a file that this browser has to a note or a task (#743). */
export async function POST(req: Request) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (user.isGuest) return NextResponse.json(accountRequiredRefusal("files"), { status: 403 });
  return attachedFile(req, user, await thisDevice(user.id));
}
