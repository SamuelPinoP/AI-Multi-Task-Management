import { EventsCalendarPage } from "@/components/events/events-calendar-page";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { asSent, listEvents, listProjects, listTasks } from "@/lib/workspace-lists";

type CalendarRouteProps = { searchParams: Promise<{ task?: string | string[] }> };

/** The Calendar's Month tab: the same as the Agenda's, and the task `?task=` highlights, which may have no due date (#363). */
export default async function EventsCalendarRoute({ searchParams }: CalendarRouteProps) {
  const user = await requirePageUser();
  const { task } = await searchParams;
  const named = typeof task === "string" ? task : null;
  const loadedAt = new Date().toISOString();
  const [events, tasks, projects] = await Promise.all([listEvents(user.id), listTasks(user.id, { due: true, named }), listProjects(user.id)]);
  await syncGithubAfter({ userId: user.id });
  return <EventsCalendarPage events={asSent(events)} tasks={asSent(tasks)} projects={asSent(projects)} loadedAt={loadedAt} />;
}
