import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { refreshCalendarFeeds } from "@/lib/calendar-feed-store";
import { editableTaskWhere, loadGoalsWeek } from "@/lib/goals";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { parseTaskDueDateForStorage } from "@/lib/task-date-buckets";
import { loadHistoryStates, recordTaskChanges } from "@/lib/task-history-server";
import { getUserTimeZone } from "@/lib/user-time-server";
import { nextWeekDayKey, shiftWeek, weekStart } from "@/lib/weekly-review";
import { notifyLive } from "@/lib/realtime-server";

/**
 * The weekly review's one click (SMART-04): moves the week's slipped tasks to
 * the same weekday next week, and its unachieved goals to next week.
 * Body: `{ week }`. Tasks you can't edit stay where they are.
 */
export const POST = openToApp("goals/carry-forward", async (req: Request) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const body = await req.json().catch(() => null);
    const week = typeof body?.week === "string" ? body.week : "";
    if (!weekStart(week)) return NextResponse.json({ error: "Invalid week" }, { status: 400 });

    const { review } = await loadGoalsWeek(user.id, week, await getUserTimeZone());
    const before = await loadHistoryStates(review.slipped.map((task) => task.id));
    const movedIds: string[] = [];
    for (const task of review.slipped) {
      const dueDate = task.dueDate ? parseTaskDueDateForStorage(nextWeekDayKey(task.dueDate)) : null;
      if (!dueDate) continue;
      const moved = await prisma.task.updateMany({ where: { id: task.id, ...editableTaskWhere(user.id) }, data: { dueDate } });
      if (moved.count) movedIds.push(task.id);
    }
    const tasks = movedIds.length;
    if (tasks) {
      await recordTaskChanges(new Map([...before].filter(([id]) => movedIds.includes(id))), user);
      const moved = await prisma.task.findMany({ where: { id: { in: movedIds } }, select: { userId: true, projectId: true } });
      refreshCalendarFeeds({ userIds: moved.map((task) => task.userId), projectIds: moved.map((task) => task.projectId) });
      notifyLive({ userIds: moved.map((task) => task.userId), projectIds: moved.map((task) => task.projectId) });
    }
    const goals = await prisma.weeklyGoal.updateMany({
      where: { id: { in: review.openGoals.map((goal) => goal.id) }, userId: user.id },
      data: { targetWeek: shiftWeek(week, 1) },
    });

    return NextResponse.json({ tasks, goals: goals.count });
  } catch (error) {
    console.error("POST /api/goals/carry-forward error:", error);
    return NextResponse.json({ error: "Failed to carry work forward" }, { status: 500 });
  }
});
