import "server-only";

import type { Prisma, ProjectStatus } from "@prisma/client";
import { attachmentsFor } from "@/lib/attachments/reads";
import { normalizeAuthEmail } from "@/lib/auth";
import { connectedRepository } from "@/lib/github-connect";
import { OMIT_GITHUB_CONNECTION } from "@/lib/github-connect-core";
import { LABEL_SELECT, visibleLabelWhere } from "@/lib/labels-server";
import { visibleNoteWhere } from "@/lib/note-access";
import { prisma } from "@/lib/prisma";
import { getProjectAccessForUser, projectAccessWhere } from "@/lib/project-access";
import { normalizeRecurrence } from "@/lib/recurrence";
import { SECTIONS_INCLUDE } from "@/lib/section-writes";
import type { Section } from "@/lib/sections";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";
import { withPreviews } from "@/lib/task-preview-server";
import { trashWhere } from "@/lib/trash";

/**
 * The workspace's lists, read once for both who shows them: the page, which brings its list along so a switch to it
 * never shows a placeholder first (#777), and the API route, which a page asks again after a change.
 */

/** A value as `NextResponse.json()` sends it: its dates are text. */
export type Sent<Value> = Value extends Date
  ? string
  : Value extends Array<infer Item>
    ? Array<Sent<Item>>
    : Value extends object
      ? { [Key in keyof Value]: Sent<Value[Key]> }
      : Value;

/** What a page hands its client component: the very shape the API answers with, so the component can't tell them apart. */
export function asSent<Value>(value: Value) {
  return JSON.parse(JSON.stringify(value)) as Sent<Value>;
}

/** What a note brings along. */
function withNote(userId: string) {
  return { project: { select: { id: true, name: true, color: true } }, attachments: attachmentsFor(userId) } satisfies Prisma.NoteInclude;
}

/** Notes of their own and of their projects, the newest first. */
export function listNotes(userId: string) {
  return prisma.note.findMany({ where: visibleNoteWhere(userId), orderBy: { createdAt: "desc" }, include: withNote(userId) });
}

/** One of those, as the list has it. */
export function readNote(userId: string, id: string) {
  return prisma.note.findFirst({ where: { id, ...visibleNoteWhere(userId) }, include: withNote(userId) });
}

/** Their projects, the newest first, each with what they may do in it, its counts, its sections and its GitHub repository. */
export async function listProjects(userId: string, status: ProjectStatus | null = null) {
  const projects = await prisma.project.findMany({
    where: { AND: [projectAccessWhere(userId), status ? { status } : {}] },
    // What tells whether it's connected comes along, for `github` below, and goes no further.
    omit: { ...OMIT_GITHUB_CONNECTION, githubInstallationId: false, githubRepositoryId: false, githubIssuesSince: false },
    include: {
      members: { where: { userId }, select: { userId: true, role: true } },
      _count: { select: { members: true, tasks: { where: { deletedAt: null, status: { not: "DONE" } } } } },
      photo: { select: { updatedAt: true } },
      // The Tasks page groups each project's tasks under them (#650).
      sections: SECTIONS_INCLUDE,
    },
    orderBy: { createdAt: "desc" },
  });

  return projects.map((project) => {
    const access = getProjectAccessForUser(project, userId);
    const { members, _count, photo, githubInstallationId, githubRepositoryId, githubIssuesSince, ...projectData } = project;
    void members;
    return {
      ...projectData,
      // The database holds a section's color as text; only the ones the app offers are ever written.
      sections: project.sections as Section[],
      // The Tasks page offers "Send to GitHub" on the tasks of a project with one (#490).
      github: connectedRepository({ githubRepo: project.githubRepo, githubInstallationId, githubRepositoryId, githubIssuesSince }),
      photoUpdatedAt: photo?.updatedAt.toISOString() ?? null,
      accessLevel: access?.accessLevel ?? "OWNER",
      memberRole: access?.memberRole ?? "OWNER",
      openTaskCount: _count.tasks,
      memberCount: _count.members,
    };
  });
}

/** `due`: only the tasks with a due date, plus the one `named`, which may have none. */
type TaskListOptions = { due?: boolean; named?: string | null };

function tasksQuery(userId: string, { due = false, named = null }: TaskListOptions) {
  return {
    where: { AND: [visibleTaskWhere(userId), due ? { OR: [{ dueDate: { not: null } }, ...(named ? [{ id: named }] : [])] } : {}] },
    orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
    include: taskInclude(userId),
  } satisfies Prisma.TaskFindManyArgs;
}

/** The tasks someone can see, without their descriptions (#768). */
export function listTasks(userId: string, options: TaskListOptions = {}) {
  return prisma.task.findMany({ ...tasksQuery(userId, options), omit: { description: true } });
}

/** The same, each with the start of its description as `preview` (#768). */
export async function listTasksWithPreviews(userId: string, options: TaskListOptions = {}) {
  return withPreviews(await listTasks(userId, options));
}

/** The same with their whole descriptions: only for a page still open from before #768, as `GET /api/tasks` explains. */
export function listWholeTasks(userId: string, options: TaskListOptions = {}) {
  return prisma.task.findMany(tasksQuery(userId, options));
}

/** Events of their own and of their projects, by when they start, with the notes about them this reader can see. */
export async function listEvents(userId: string) {
  const events = await prisma.event.findMany({
    where: { deletedAt: null, OR: [{ userId }, { project: projectAccessWhere(userId) }] },
    orderBy: [{ startTime: "asc" }, { createdAt: "desc" }],
    include: {
      project: { select: { id: true, name: true, color: true } },
      notes: { where: visibleNoteWhere(userId), orderBy: { createdAt: "asc" }, select: { id: true, title: true } },
    },
  });
  return events.map((event) => ({ ...event, recurrence: normalizeRecurrence(event.recurrence) }));
}

/** Their personal labels and those of every project they belong to (#276). */
export function listLabels(userId: string) {
  return prisma.label.findMany({ where: visibleLabelWhere(userId), select: LABEL_SELECT, orderBy: { name: "asc" } });
}

/** Invitations to projects they haven't answered yet. */
export async function listProjectInvitations(user: { id: string; email: string; emailVerifiedAt: Date | null }) {
  // Someone who signed up with another person's address must not see what that person was invited to (#130).
  if (!user.emailVerifiedAt) return [];
  return prisma.projectInvitation.findMany({
    where: { status: "PENDING", OR: [{ invitedUserId: user.id }, { invitedEmail: normalizeAuthEmail(user.email) }] },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      invitedEmail: true,
      status: true,
      createdAt: true,
      project: { select: { id: true, name: true, description: true, color: true, status: true } },
      inviterUser: { select: { name: true, email: true } },
    },
  });
}

const trashSelect = {
  id: true,
  title: true,
  deletedAt: true,
  deletedById: true,
  userId: true,
  project: { select: { name: true } },
} as const;

/** What's in their Trash, the latest deleted first. */
export async function listTrash(userId: string) {
  const where = trashWhere(userId);
  const [notes, tasks, events] = await Promise.all([
    prisma.note.findMany({ where, select: trashSelect, orderBy: { deletedAt: "desc" } }),
    prisma.task.findMany({ where, select: trashSelect, orderBy: { deletedAt: "desc" } }),
    prisma.event.findMany({ where, select: trashSelect, orderBy: { deletedAt: "desc" } }),
  ]);

  // Name whoever deleted each item, unless it was the reader.
  const deleterIds = [...new Set([...notes, ...tasks, ...events].map((item) => item.deletedById))].filter(
    (id): id is string => Boolean(id) && id !== userId,
  );
  const deleters = deleterIds.length
    ? await prisma.user.findMany({ where: { id: { in: deleterIds } }, select: { id: true, name: true, email: true } })
    : [];
  const deleterNames = new Map(deleters.map((deleter) => [deleter.id, deleter.name || deleter.email]));

  const serialize = (item: (typeof notes)[number]) => ({
    id: item.id,
    title: item.title,
    deletedAt: item.deletedAt,
    projectName: item.project?.name ?? null,
    deletedByName: item.deletedById ? (deleterNames.get(item.deletedById) ?? null) : null,
    ownedByYou: item.userId === userId,
  });

  return { notes: notes.map(serialize), tasks: tasks.map(serialize), events: events.map(serialize) };
}
