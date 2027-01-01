import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { deleteSection, updateSection } from "@/lib/section-writes";
import { runFollowUps } from "@/lib/writes";

/**
 * One section of a project (#650). PATCH `{ name?, color? }` renames or recolors it. DELETE removes
 * it and keeps its tasks, which are left with no section; the answer is what Undo sends back.
 */

type RouteContext = {
  params: Promise<{ id: string; sectionId: string }>;
};

export const PATCH = openToApp("projects/[id]/sections/[sectionId]", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id, sectionId } = await context.params;
    const body = (await req.json().catch(() => null)) as { name?: unknown; color?: unknown } | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

    const result = await updateSection(user, id, sectionId, { name: body.name, color: body.color });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value);
  } catch (error) {
    console.error("PATCH /api/projects/[id]/sections/[sectionId] error:", error);
    return NextResponse.json({ error: "Failed to change the section" }, { status: 500 });
  }
});

export const DELETE = openToApp("projects/[id]/sections/[sectionId]", async (_req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id, sectionId } = await context.params;

    const result = await prisma.$transaction((tx) => deleteSection(user, id, sectionId, tx));
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value);
  } catch (error) {
    console.error("DELETE /api/projects/[id]/sections/[sectionId] error:", error);
    return NextResponse.json({ error: "Failed to delete the section" }, { status: 500 });
  }
});
