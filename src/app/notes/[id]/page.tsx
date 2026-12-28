import type { Metadata } from "next";
import Link from "next/link";
import { NoteOwnPage } from "@/components/notes/note-own-page";
import { attachmentsFor } from "@/lib/attachments/reads";
import { requirePageUser } from "@/lib/auth";
import { visibleNoteWhere } from "@/lib/note-access";
import { noteConnections } from "@/lib/note-connections";
import { prisma } from "@/lib/prisma";
import { asSent, listProjects } from "@/lib/workspace-lists";

type NotePageProps = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "Note" };

/** So many of the other notes come along for the page's link tool, the ones edited last. */
const LINKABLE_NOTES = 200;

/** A note at its own address (#782): what a shared link opens, on any screen, for whoever can see the note. */
export default async function NoteRoute({ params }: NotePageProps) {
  const user = await requirePageUser();
  const { id } = await params;

  const note = await prisma.note.findFirst({
    where: { id, ...visibleNoteWhere(user.id) },
    include: { project: { select: { id: true, name: true, color: true } }, attachments: attachmentsFor(user.id) },
  });
  if (!note) {
    return (
      <div className="mx-auto grid max-w-xl gap-2 px-4 py-16 text-center">
        <h1 className="text-title">Note not found</h1>
        <p className="text-sm text-muted">It may have moved to the Trash, or you may no longer have access to its project.</p>
        <Link href="/notes" className="mx-auto mt-2 text-sm font-semibold text-accent underline underline-offset-4">
          Back to Notes
        </Link>
      </div>
    );
  }

  const [projects, others, connections] = await Promise.all([
    listProjects(user.id),
    prisma.note.findMany({ where: { ...visibleNoteWhere(user.id), id: { not: id } }, orderBy: { updatedAt: "desc" }, take: LINKABLE_NOTES, select: { id: true, title: true } }),
    noteConnections(user.id, id),
  ]);

  return (
    <NoteOwnPage
      note={asSent(note)}
      projects={projects.map(({ id: projectId, name, color }) => ({ id: projectId, name, color }))}
      others={others}
      connections={asSent(connections)}
      isGuest={user.isGuest}
    />
  );
}
