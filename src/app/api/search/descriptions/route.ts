import { prisma } from "@/lib/prisma";
import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { visibleTaskWhere } from "@/lib/task-include";

/**
 * The ids of the tasks with `q` anywhere in their description, for the lists' own search boxes: a list has only the start of
 * each description, or none of it (#768). `due=1` looks only at tasks with a due date.
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    // As typed: % and _ stand for any text in the database's search, and \ says that they don't.
    const text = (searchParams.get("q") ?? "").trim().replace(/[\\%_]/g, "\\$&");

    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!text) return NextResponse.json({ ids: [] });

    const tasks = await prisma.task.findMany({
      where: {
        AND: [
          visibleTaskWhere(user.id),
          { description: { contains: text, mode: "insensitive" } },
          searchParams.get("due") === "1" ? { dueDate: { not: null } } : {},
        ],
      },
      select: { id: true },
    });
    return NextResponse.json({ ids: tasks.map((task) => task.id) });
  } catch (error) {
    console.error("GET /api/search/descriptions error:", error);
    return NextResponse.json({ error: "Failed to search" }, { status: 500 });
  }
}
