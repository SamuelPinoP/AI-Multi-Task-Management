import "server-only";

import { visibleEventWhere, visibleNoteWhere } from "@/lib/note-access";
import { extractNoteLinks, linksTo, noteLinkKey } from "@/lib/note-links";
import { prisma } from "@/lib/prisma";
import { projectAccessWhere } from "@/lib/project-access";

const DAY_MS = 86_400_000;

/**
 * What a note is connected to (SMART-05): tasks made from it, its event, the notes it links to with [[title]], and the
 * notes that link to it. `events` lists the events it could belong to (same project, -30 to +60 days). Null when there's
 * no such note, or this person can't see it. The API answers with this, and the note's page brings it.
 */
export async function noteConnections(userId: string, id: string) {
  const note = await prisma.note.findFirst({
    where: { id, ...visibleNoteWhere(userId) },
    select: { id: true, title: true, content: true, projectId: true, eventId: true },
  });
  if (!note) return null;

  const linkTitles = extractNoteLinks(note.content);
  const now = Date.now();
  const [tasks, event, events, linked, mentioning] = await Promise.all([
    prisma.task.findMany({
      where: { noteId: note.id, deletedAt: null, OR: [{ userId }, { project: projectAccessWhere(userId) }] },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, status: true, dueDate: true, project: { select: { id: true, name: true, color: true } } },
    }),
    note.eventId ? prisma.event.findFirst({ where: { id: note.eventId, ...visibleEventWhere(userId) }, select: { id: true, title: true, startTime: true } }) : null,
    prisma.event.findMany({
      where: {
        ...visibleEventWhere(userId),
        projectId: note.projectId,
        ...(note.projectId ? {} : { userId }),
        startTime: { gte: new Date(now - 30 * DAY_MS), lte: new Date(now + 60 * DAY_MS) },
      },
      orderBy: { startTime: "asc" },
      take: 100,
      select: { id: true, title: true, startTime: true },
    }),
    linkTitles.length
      ? prisma.note.findMany({
          where: { ...visibleNoteWhere(userId), OR: linkTitles.map((title) => ({ title: { equals: title, mode: "insensitive" as const } })) },
          orderBy: { createdAt: "asc" },
          select: { id: true, title: true },
        })
      : [],
    note.title.trim()
      ? prisma.note.findMany({
          where: { ...visibleNoteWhere(userId), id: { not: note.id }, content: { contains: "[[", mode: "insensitive" } },
          orderBy: { updatedAt: "desc" },
          take: 200,
          select: { id: true, title: true, content: true },
        })
      : [],
  ]);

  const byTitle = new Map(linked.map((item) => [noteLinkKey(item.title), item]));
  return {
    tasks,
    event,
    events: event && !events.some((item) => item.id === event.id) ? [event, ...events] : events,
    links: linkTitles.map((title) => ({ title, note: byTitle.get(noteLinkKey(title)) ?? null })),
    backlinks: mentioning.filter((item) => linksTo(item.content, note.title)).map(({ id: noteId, title }) => ({ id: noteId, title })),
  };
}
