import { NextResponse } from "next/server";
import { deleteAttachment } from "@/lib/attachments/server";
import { requireApiUser } from "@/lib/auth";
import { runFollowUps } from "@/lib/writes";

type RouteContext = { params: Promise<{ id: string }> };

/** Deletes an attachment for every device (#743); each drops its copy of the file when it next says what it holds. */
export async function DELETE(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;
    const result = await deleteAttachment(user, id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value);
  } catch (error) {
    console.error("DELETE /api/attachments/[id] error:", error);
    return NextResponse.json({ error: "Failed to delete the file" }, { status: 500 });
  }
}
