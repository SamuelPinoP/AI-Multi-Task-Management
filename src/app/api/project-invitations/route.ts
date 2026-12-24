import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { listProjectInvitations } from "@/lib/workspace-lists";

export async function GET() {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    return NextResponse.json(await listProjectInvitations(user));
  } catch (error) {
    console.error("GET /api/project-invitations error:", error);
    return NextResponse.json({ error: "Failed to fetch invitations" }, { status: 500 });
  }
}
