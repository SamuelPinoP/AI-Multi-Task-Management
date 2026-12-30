import { NextResponse } from "next/server";
import { changedRecording, deletedFile } from "@/lib/attachments/api";
import { requireApiUser } from "@/lib/auth";

// A push message to people's phones may wait up to PHONE_PUSH_WINDOW_MS after the response (#689).
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

/** Says what became of the words in a note's recording (#783). */
export async function PATCH(req: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  return changedRecording(req, user, (await context.params).id);
}

/** Deletes an attachment for everyone (#743). */
export async function DELETE(_req: Request, context: RouteContext) {
  const user = await requireApiUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  return deletedFile(user, (await context.params).id);
}
