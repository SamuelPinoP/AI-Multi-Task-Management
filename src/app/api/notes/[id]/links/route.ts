import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { noteConnections } from "@/lib/note-connections";

type RouteContext = { params: Promise<{ id: string }> };

/** What a note is connected to (SMART-05): src/lib/note-connections.ts says what that is. */
export async function GET(_req: Request, context: RouteContext) {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id } = await context.params;
    const connections = await noteConnections(user.id, id);
    return connections ? NextResponse.json(connections) : NextResponse.json({ error: "Note not found" }, { status: 404 });
  } catch (error) {
    console.error("GET /api/notes/[id]/links error:", error);
    return NextResponse.json({ error: "Failed to load links" }, { status: 500 });
  }
}
