import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { TaskPageView } from "@/components/tasks/task-page-view";
import type { Task } from "@/components/tasks/types";
import { estimateButtonFor } from "@/lib/ai/estimate-server";
import { attachmentsFor } from "@/lib/attachments/reads";
import { requirePageUser } from "@/lib/auth";
import { hasEstimate } from "@/lib/estimates";
import { CONNECTED_REPOSITORY_FIELDS, connectedRepository, getGithubApp } from "@/lib/github-connect";
import { followedIssue } from "@/lib/github-links";
import { syncGithubAfter } from "@/lib/github-sync";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess } from "@/lib/project-access";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";
import { asSent } from "@/lib/workspace-lists";

type TaskPageProps = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "Task" };

/** The repository a project is connected to through the AI Multi app, whose pull requests its tasks show (#283). */
async function repositoryOf(projectId: string) {
  if (!getGithubApp()) return null;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: CONNECTED_REPOSITORY_FIELDS });
  const repository = project && connectedRepository(project);
  return repository && { projectId, ...repository };
}

/**
 * A task as its own page (#352, design 2A), like a Linear issue: title,
 * description, sub-tasks and activity, with its properties beside them.
 */
export default async function TaskPage({ params }: TaskPageProps) {
  const user = await requirePageUser();
  const { id } = await params;

  const found = await prisma.task.findFirst({
    where: { id, ...visibleTaskWhere(user.id) },
    include: { ...taskInclude(user.id), attachments: attachmentsFor(user.id) },
  });
  if (!found) {
    return (
      <div className="mx-auto grid max-w-xl gap-2 px-4 py-16 text-center">
        <h1 className="text-title">Task not found</h1>
        <p className="text-sm text-muted">It may have moved to the Trash, or you may no longer have access to its project.</p>
        <Link href="/tasks" className="mx-auto mt-2 text-sm font-semibold text-accent underline underline-offset-4">
          Back to Tasks
        </Link>
      </div>
    );
  }

  // The attached files (#743) go apart from the task, whose later copies from the API come without them.
  const { attachments, ...task } = found;
  // Someone who left the project still sees the tasks they made there, but not its repository, nor its files.
  const access = task.projectId ? await getProjectAccess(task.projectId, user.id) : null;
  const canEdit = !task.projectId || canEditProjectContent(access);
  const [parent, github, estimate] = await Promise.all([
    task.parentId
      ? prisma.task.findFirst({ where: { id: task.parentId, ...visibleTaskWhere(user.id) }, select: { id: true, title: true, status: true } })
      : null,
    task.projectId && access ? repositoryOf(task.projectId) : null,
    // The Estimate button (#540): on a task without an estimate, for someone who may change its description (an issue it
    // follows has that, #488) and use the AI. Vercel's header says where they are, as for the chat.
    canEdit && !user.isGuest && !hasEstimate(task.description) && !followedIssue(task.links) ? estimateButtonFor(user.id, (await headers()).get("x-vercel-ip-country")) : null,
  ]);

  if (github) await syncGithubAfter({ userId: user.id, projectId: github.projectId });

  // The same shape /api/tasks returns, with dates as strings.
  const initialTask = JSON.parse(JSON.stringify(task)) as Task;
  return (
    <TaskPageView initialTask={initialTask} attachments={asSent(attachments)} parent={parent} canEdit={canEdit} estimate={estimate} github={github} />
  );
}
