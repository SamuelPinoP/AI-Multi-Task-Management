import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { editableTaskWhere } from "@/lib/goals";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { notifyLive } from "@/lib/realtime-server";

type RouteContext = { params: Promise<{ id: string; taskId: string }> };

/** Unlinks a task from the goal; the task itself stays. */
export const DELETE = openToApp("goals/[id]/tasks/[taskId]", async (_req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { id, taskId } = await context.params;
    const goal = await prisma.weeklyGoal.findFirst({ where: { id, userId: user.id }, select: { id: true } });
    if (!goal) return NextResponse.json({ error: "Goal not found" }, { status: 404 });

    const unlinked = await prisma.task.updateMany({ where: { id: taskId, goalId: goal.id, ...editableTaskWhere(user.id) }, data: { goalId: null } });
    if (unlinked.count === 0) return NextResponse.json({ error: "Task not found" }, { status: 404 });
    // Goals are personal, so only the person's phones show it (#787).
    notifyLive({ userIds: [user.id] });
    return NextResponse.json({ message: "Task unlinked" });
  } catch (error) {
    console.error("DELETE /api/goals/[id]/tasks/[taskId] error:", error);
    return NextResponse.json({ error: "Failed to unlink the task" }, { status: 500 });
  }
});
