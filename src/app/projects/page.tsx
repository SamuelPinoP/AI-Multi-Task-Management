import { ProjectsPage } from "@/components/projects/projects-page";
import { requirePageUser } from "@/lib/auth";
import { asSent, listProjectInvitations, listProjects } from "@/lib/workspace-lists";

/** Projects: their cards, and the invitations waiting for an answer. */
export default async function ProjectsRoute() {
  const user = await requirePageUser();
  const loadedAt = new Date().toISOString();
  const [projects, invitations] = await Promise.all([listProjects(user.id), listProjectInvitations(user)]);
  return <ProjectsPage projects={asSent(projects)} invitations={asSent(invitations)} loadedAt={loadedAt} />;
}
