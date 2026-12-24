import { EventsPage } from "@/components/events/events-page";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { asSent, listEvents, listProjects, listTasks } from "@/lib/workspace-lists";

/** The Calendar's Agenda tab: events, and the tasks with a due date (DES-17). */
export default async function EventsRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [events, tasks, projects] = await Promise.all([listEvents(user.id), listTasks(user.id, { due: true }), listProjects(user.id)]);
  await syncGithubAfter({ userId: user.id });
  return <EventsPage events={asSent(events)} tasks={asSent(tasks)} projects={asSent(projects)} loadedAt={loadedAt} />;
}
