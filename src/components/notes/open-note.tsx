"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { toast } from "@/components/ui/toaster";
import type { AttachmentView } from "@/lib/attachments/core";
import { taskFromSelection } from "@/lib/note-links";
import { titleFromFile } from "@/lib/note-page";
import { isBlank, type NoteHost } from "@/lib/note-saver";
import { useHydrated } from "@/lib/use-hydrated";
import { useWideScreen } from "@/lib/use-wide-screen";
import { openGuestSignup } from "@/lib/workspace-events";
import { copyNoteLink, makeNamedNote, makeTaskFrom, moveNoteToTrash, openOwnPage, shareNote } from "./note-actions";
import { NotePage } from "./note-page";
import { NoteSheet } from "./note-sheet";
import { useNoteEditor, type Note, type NoteEditor, type NoteProject } from "./use-note-editor";
import { useNoteLinks, type NoteConnections, type NoteLinks } from "./use-note-links";

/** What the page around an open note does for it. */
export type OpenNoteHost = NoteHost<Note> & {
  close: () => void;
  /** Opens another note, from a link. */
  open: (id: string) => void;
  /** A link's note was made: it opens. */
  onMade: (note: Note) => void;
  /** The note is in the Trash: it closes. */
  onDeleted: (id: string) => void;
  /** Undo took it out again. */
  onRestored: (id: string) => void;
  onAttachments: (id: string, change: (attachments: readonly AttachmentView[]) => AttachmentView[]) => void;
};

/** An open note, and what can be done with it: the same for its page and the side sheet. */
export type OpenNoteView = {
  editor: NoteEditor;
  /** The server's copy, once there is one. */
  note: Note | null;
  updatedAt: string | null;
  /** The project chosen in the editor. */
  project: NoteProject | null;
  projects: readonly NoteProject[];
  /** The other notes, which it can link to. */
  others: readonly { id: string; title: string }[];
  connections: NoteConnections;
  close: () => void;
  openNote: (id: string) => void;
  /** Makes the note that a link names. */
  makeNote: (title: string) => Promise<void>;
  /** Makes a task from the words marked in the text. */
  makeTask: (box: HTMLTextAreaElement) => Promise<void>;
  share: () => Promise<void>;
  copyLink: () => Promise<void>;
  askToDelete: () => void;
  /** Whether files can be attached. A guest gets the sign-up pop-up instead. */
  canAttach: () => boolean;
  /** Before files are attached: a new note is made first, with the first one's name if it has no words yet. */
  readyForFiles: (files: readonly File[]) => Promise<boolean>;
  changeAttachments: (change: (attachments: readonly AttachmentView[]) => AttachmentView[]) => void;
};

/**
 * An open note (#782). Over the list (`overList`) it's a page on a phone and a tablet, which covers the screen, and the side
 * sheet on a computer; at its own address it's a page everywhere. The text and its saving are the same through all of it,
 * so turning a tablet changes nothing.
 */
export function OpenNote({ id, note, projectId = null, projects, notes, isGuest, focus, links = null, overList, host }: {
  id: string;
  /** The server's copy as the page has it now; null for a new note. */
  note: Note | null;
  /** The project a new note starts in. */
  projectId?: string | null;
  projects: readonly NoteProject[];
  notes: readonly { id: string; title: string }[];
  isGuest: boolean;
  focus: "title" | "content" | null;
  /** What it's connected to, when the page came with it. */
  links?: NoteLinks | null;
  overList: boolean;
  host: OpenNoteHost;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const wide = useWideScreen();
  const editor = useNoteEditor(id, note, projectId, host);
  const connections = useNoteLinks(id, { stored: editor.stored && ready, saved: editor.saved }, links);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { fields } = editor;
  const project = projects.find((option) => option.id === fields.projectId) ?? (note?.project?.id === fields.projectId ? note.project : null);

  /** Whether the server has the note, or gets it now. Not one without words: the notice says why when it can't be saved. */
  async function onServer() {
    if (editor.stored) return true;
    if (!isBlank(fields)) return editor.save();
    toast.info("Write something first.");
    return false;
  }

  async function openPage() {
    if (isBlank(fields)) toast.info("Write something first.");
    else if (await onServer()) {
      // The page gets the note from the server, so all of it goes there first. What can't is kept in this browser.
      await editor.save();
      openOwnPage(router, id);
    }
  }

  function canAttach() {
    if (isGuest) openGuestSignup("files");
    return !isGuest;
  }

  async function deleteNote() {
    setDeleting(true);
    // A new note that's still on its way to the server goes to the Trash like any other, so Undo can bring it back.
    const stored = editor.stored || (editor.status === "saving" && (await editor.save()));
    if (!stored || (await moveNoteToTrash({ id, title: fields.title }, () => host.onRestored(id)))) {
      editor.forget();
      host.onDeleted(id);
    }
    setDeleting(false);
    setAsking(false);
  }

  const view: OpenNoteView = {
    editor,
    note,
    updatedAt: note?.updatedAt ?? null,
    project,
    projects,
    others: notes.filter((other) => other.id !== id),
    connections,
    close: host.close,
    openNote: host.open,
    async makeNote(title) {
      const made = await makeNamedNote(title, fields.projectId || null);
      if (made) host.onMade(made);
    },
    async makeTask(box) {
      const words = box.value.slice(box.selectionStart, box.selectionEnd);
      if (!taskFromSelection(words).title) {
        toast.info("Mark the words for the task first.");
        return;
      }
      if ((await onServer()) && (await makeTaskFrom(id, words, (taskId) => router.push(`/tasks?task=${taskId}`)))) connections.reload();
    },
    async share() {
      if (await onServer()) await shareNote({ id, title: fields.title }, project);
    },
    async copyLink() {
      if (await onServer()) await copyNoteLink(id, project);
    },
    askToDelete: () => (editor.stored || !isBlank(fields) ? setAsking(true) : host.close()),
    canAttach,
    async readyForFiles(files) {
      if (!canAttach()) return false;
      if (editor.stored) return true;
      if (isBlank(fields)) editor.change({ title: titleFromFile(files[0]) });
      if (await editor.save()) return true;
      toast.error("Could not save the note, so nothing was attached.");
      return false;
    },
    changeAttachments: (change) => host.onAttachments(id, change),
  };

  return (
    <>
      {overList && ready && wide ? (
        <NoteSheet view={view} focus={focus ?? "content"} onOpenPage={() => void openPage()} />
      ) : (
        <NotePage key={id} view={view} overList={overList} ready={ready} focus={focus} />
      )}
      <ConfirmDialog
        open={asking}
        title="Delete this note?"
        message={
          editor.stored || editor.status === "saving"
            ? `“${fields.title.trim() || "Untitled note"}” moves to Trash, where you can restore it.`
            : "It isn't saved anywhere else yet, so it can't be restored."
        }
        loading={deleting}
        onCancel={() => setAsking(false)}
        onConfirm={() => void deleteNote()}
      />
    </>
  );
}
