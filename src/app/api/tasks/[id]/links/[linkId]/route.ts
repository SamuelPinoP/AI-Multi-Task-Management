import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import { notifyLive } from "@/lib/realtime-server";
import { visibleTaskWhere } from "@/lib/task-include";

type RouteContext = { params: Promise<{ id: string; linkId: string }> };

/**
 * Takes a pasted pull request or issue off a task (#283). One that names the task stays: the next sync would only bring it
 * back, and "Skip AM-142" in the pull request is what takes it off.
 */
export const DELETE = openToApp("tasks/[id]/links/[linkId]", async (_req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id, linkId } = await context.params;
    const task = await prisma.task.findFirst({ where: { id, ...visibleTaskWhere(user.id) }, select: { projectId: true } });
    if (!task) return NextResponse.json({ error: "Task not found" }, { status: 404 });
    if (task.projectId && !canEditProjectContent(await getProjectAccess(task.projectId, user.id))) {
      return NextResponse.json(unauthorizedProjectResponse("edit tasks"), { status: 403 });
    }
    const { count } = await prisma.taskLink.deleteMany({ where: { id: linkId, taskId: id, pasted: true } });
    if (count === 0) return NextResponse.json({ error: "This link can't be removed here. It may be gone already." }, { status: 404 });
    notifyLive({ projectIds: [task.projectId] }, "change", {}, { phones: false });
    return NextResponse.json({ removed: true });
  } catch (error) {
    console.error("DELETE /api/tasks/[id]/links/[linkId] error:", error);
    return NextResponse.json({ error: "Failed to remove the link" }, { status: 500 });
  }
});
