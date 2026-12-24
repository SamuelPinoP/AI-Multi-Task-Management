import { RoadmapPage } from "@/components/roadmap/roadmap-page";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { asSent, listEvents, listProjects, listTasks } from "@/lib/workspace-lists";

/** The Roadmap: what's due and what's on, by when. */
export default async function RoadmapRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [tasks, events, projects] = await Promise.all([listTasks(user.id, { due: true }), listEvents(user.id), listProjects(user.id)]);
  await syncGithubAfter({ userId: user.id });
  return <RoadmapPage tasks={asSent(tasks)} events={asSent(events)} projects={asSent(projects)} loadedAt={loadedAt} />;
}
