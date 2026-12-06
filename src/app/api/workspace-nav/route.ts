import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { getWorkspaceNavSince } from "@/lib/workspace-nav";
import { WORKSPACE_STAMP_HEADER } from "@/lib/workspace-stamp-core";

/**
 * The sidebar's counts. A page that sends the stamp of the counts it has (in `x-workspace-stamp`) gets only
 * `{ unchanged: true }` while nothing changed: one query instead of a dozen, which is all coming back to a tab
 * usually costs (#685).
 */
export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    return NextResponse.json(await getWorkspaceNavSince(user, request.headers.get(WORKSPACE_STAMP_HEADER)));
  } catch (error) {
    console.error("GET /api/workspace-nav error:", error);
    return NextResponse.json({ error: "Failed to load navigation" }, { status: 500 });
  }
}
