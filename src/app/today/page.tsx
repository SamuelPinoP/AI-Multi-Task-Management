import { prisma } from "@/lib/prisma";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { normalizeRecurrence } from "@/lib/recurrence";
import { TodayWorkspace } from "@/components/today-workspace";


export default async function TodayPage() {
  const user = await requirePageUser();

  const loadedAt = new Date().toISOString();
  const [tasks, events] = user
    ? await Promise.all([
        prisma.task.findMany({
          where: { userId: user.id, deletedAt: null },
          orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
          // Today shows no descriptions, and saves a task without its own (#768).
          omit: { description: true },
          include: { project: { select: { id: true, name: true, color: true } } },
        }),
        prisma.event.findMany({
          where: { userId: user.id, deletedAt: null },
          orderBy: [{ startTime: "asc" }, { createdAt: "desc" }],
          include: { project: { select: { id: true, name: true, color: true } } },
        }),
      ])
    : [[], []];
  if (user) await syncGithubAfter({ userId: user.id });

  return (
    <TodayWorkspace
      loadedAt={loadedAt}
      initialTasks={tasks.map((task) => ({ ...task, dueDate: task.dueDate ? task.dueDate.toISOString() : null }))}
      initialEvents={events.map((event) => ({
        ...event,
        startTime: event.startTime.toISOString(),
        endTime: event.endTime?.toISOString() ?? null,
        recurrence: normalizeRecurrence(event.recurrence),
        repeatUntil: event.repeatUntil?.toISOString() ?? null,
        skippedDates: event.skippedDates.map((date) => date.toISOString()),
      }))}
    />
  );
}
