import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { createSection, orderSections, restoreSection } from "@/lib/section-writes";
import { parseDeletedSection } from "@/lib/sections";
import { runFollowUps } from "@/lib/writes";

/**
 * A project's sections (#650). POST `{ name, color? }` adds one at the end, and POST
 * `{ restore: { section, taskIds } }` brings back a deleted one (Undo). PATCH `{ order: [ids] }`
 * puts them in a new order. The project's tasks come with their `sectionId`; /api/projects lists
 * each project's sections.
 */

type RouteContext = {
  params: Promise<{ id: string }>;
};

async function readBody(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

export const POST = openToApp("projects/[id]/sections", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    const body = await readBody(req);
    if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

    if (body.restore !== undefined) {
      const deleted = parseDeletedSection(body.restore);
      if (!deleted) return NextResponse.json({ error: "Nothing to restore." }, { status: 400 });
      const restored = await prisma.$transaction((tx) => restoreSection(user, id, deleted, tx));
      if (!restored.ok) return NextResponse.json({ error: restored.error }, { status: restored.status });
      runFollowUps(user, [restored.followUp]);
      return NextResponse.json(restored.value, { status: 201 });
    }

    const result = await createSection(user, id, { name: body.name, color: body.color });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    console.error("POST /api/projects/[id]/sections error:", error);
    return NextResponse.json({ error: "Failed to save the section" }, { status: 500 });
  }
});

export const PATCH = openToApp("projects/[id]/sections", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    const body = await readBody(req);
    if (!body || body.order === undefined) return NextResponse.json({ error: "Send the sections' new order." }, { status: 400 });

    const result = await prisma.$transaction((tx) => orderSections(user, id, body.order, tx));
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp]);
    return NextResponse.json(result.value);
  } catch (error) {
    console.error("PATCH /api/projects/[id]/sections error:", error);
    return NextResponse.json({ error: "Failed to order the sections" }, { status: 500 });
  }
});
