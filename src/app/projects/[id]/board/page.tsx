import { BackLink } from "@/components/ui";
import { ProjectKanbanBoard } from "@/components/project-kanban-board";
import { requirePageUser } from "@/lib/auth";
import { syncGithubAfter } from "@/lib/github-sync";
import { canEditProjectContent, getProjectAccessForUser, projectAccessWhereForProject } from "@/lib/project-access";
import { prisma } from "@/lib/prisma";
import { taskInclude } from "@/lib/task-include";
import { withPreviews } from "@/lib/task-preview-server";
import { notFound } from "next/navigation";

type ProjectBoardPageProps = {
  params: Promise<{ id: string }>;
};

export default async function ProjectBoardPage({ params }: ProjectBoardPageProps) {
  const user = await requirePageUser();
  const { id } = await params;

  const loadedAt = new Date().toISOString();
  const project = await prisma.project.findFirst({
    where: projectAccessWhereForProject(id, user.id),
    select: {
      id: true,
      name: true,
      userId: true,
      members: {
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, email: true, role: true, userId: true },
      },
      tasks: {
        // Subtasks show as a progress ring on their parent's card (SMART-02).
        where: { deletedAt: null, OR: [{ parentId: null }, { parent: { deletedAt: { not: null } } }] },
        orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
        omit: { description: true },
        include: taskInclude(user.id),
      },
    },
  });

  if (!project) notFound();
  const tasks = await withPreviews(project.tasks);
  await syncGithubAfter({ userId: user.id, projectId: project.id });

  const access = getProjectAccessForUser(project, user.id);
  const canEdit = canEditProjectContent(access);

  return (
    <main className="min-h-screen px-6 py-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <BackLink href={`/projects/${project.id}`}>Back to Project</BackLink>
        </div>
        <ProjectKanbanBoard
          projectId={project.id}
          projectName={project.name}
          canEdit={canEdit}
          members={project.members.map((member) => ({
            id: member.id,
            name: member.name,
            email: member.email,
            role: member.role,
          }))}
          loadedAt={loadedAt}
          initialTasks={tasks.map((task) => ({
            ...task,
            dueDate: task.dueDate ? task.dueDate.toISOString() : null,
          }))}
        />
      </div>
    </main>
  );
}
