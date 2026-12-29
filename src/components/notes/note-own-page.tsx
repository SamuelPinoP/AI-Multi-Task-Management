"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { notePath, titleFromFile } from "@/lib/note-page";
import { forgetOwnPage, moveNoteToTrash, nameNote, opensToWrite } from "./note-actions";
import { OpenNote, type OpenNoteHost } from "./open-note";
import { canGoBack } from "./use-note-address";
import type { Note, NoteProject } from "./use-note-editor";
import type { NoteLinks } from "./use-note-links";

/** A note at its own address, /notes/<id>: src/app/notes/[id]/page.tsx brings what it shows. */
export function NoteOwnPage({ note: brought, projects, others, connections, isGuest }: {
  note: Note;
  projects: NoteProject[];
  others: { id: string; title: string }[];
  connections: NoteLinks | null;
  isGuest: boolean;
}) {
  const router = useRouter();
  const [writing] = useState(() => opensToWrite(brought.id));
  useEffect(forgetOwnPage, []);
  const [note, setNote] = useState(brought);
  // The page comes again with changes made on another device, or by a teammate.
  const [seen, setSeen] = useState(brought);
  if (brought !== seen) {
    setSeen(brought);
    setNote(brought.updatedAt >= note.updatedAt ? brought : { ...note, attachments: brought.attachments });
  }

  async function onEmptied(id: string) {
    if (note.attachments?.length) await nameNote(id, titleFromFile(note.attachments[0]));
    else await moveNoteToTrash(note, () => router.push(notePath(id)));
    router.refresh();
  }

  const host: OpenNoteHost = {
    close: () => (canGoBack() ? router.back() : router.replace("/notes")),
    open: (id) => router.push(notePath(id)),
    onSaved: (saved, shown) =>
      setNote((current) => ({
        ...saved,
        title: shown.title,
        content: shown.content,
        projectId: shown.projectId || null,
        project: projects.find(({ id }) => id === shown.projectId) ?? (saved.project?.id === shown.projectId ? saved.project : null),
        attachments: current.attachments,
      })),
    onEmptied: (id) => void onEmptied(id),
    onMade: (made) => router.push(notePath(made.id)),
    onDeleted: () => router.replace("/notes"),
    onRestored: (id) => router.push(notePath(id)),
    onAttachments: (_id, change) => setNote((current) => ({ ...current, attachments: change(current.attachments ?? []) })),
  };

  return <OpenNote id={note.id} note={note} projects={projects} notes={others} isGuest={isGuest} focus={writing ? "content" : null} links={connections} overList={false} host={host} />;
}
