import { TasksPage } from "@/components/tasks/tasks-page";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { asSent, listLabels, listProjects, listTasksWithPreviews } from "@/lib/workspace-lists";

/** Tasks (#520). A link to one task, `/tasks?task=<id>`, never gets here: src/proxy.ts sends it to the task's own page. */
export default async function TasksRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [tasks, projects, labels] = await Promise.all([listTasksWithPreviews(user.id), listProjects(user.id), listLabels(user.id)]);
  await syncGithubAfter({ userId: user.id });
  return <TasksPage tasks={asSent(tasks)} projects={asSent(projects)} labels={asSent(labels)} loadedAt={loadedAt} />;
}
