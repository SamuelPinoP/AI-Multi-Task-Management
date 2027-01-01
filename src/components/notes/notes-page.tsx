"use client";

/**
 * Notes: the list first, the editor second (DES-02).
 *
 * - Quick add takes a title and opens the new note for writing. On phones and tablets, + Note opens an empty one.
 * - Search and a project filter above a grid of note cards.
 * - A note opens over the whole screen on a phone and a tablet, and in a side sheet on a computer (open-note.tsx, #782).
 *   It saves while it's typed, and what the server doesn't have yet is kept in the browser until it does (#619).
 * - Every open note is in the address (src/lib/note-page.ts), so a reload keeps it open and a phone's Back closes it.
 */

import { Plus, Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { QUICK_ADD_INPUT_ID, QuickAdd } from "@/components/home/quick-add";
import { uiButtonClass } from "@/components/ui";
import { cn } from "@/lib/cn";
import { readDraft, readDrafts } from "@/lib/local-drafts";
import { keptNote, noteBox } from "@/lib/local-drafts-core";
import { newNotePath, noteInAddress, openNotePath, titleFromFile, withNewerNotes } from "@/lib/note-page";
import { fieldsOf, isBlank, sameFields } from "@/lib/note-saver";
import { useHeldNotes } from "@/lib/open-notes";
import { useHydrated } from "@/lib/use-hydrated";
import { NO_ITEMS, usePageData } from "@/lib/use-page-data";
import { useWideScreen } from "@/lib/use-wide-screen";
import { isRecording, recordingsOf } from "@/lib/voice-notes/core";
import { useRecordingsHere } from "@/lib/voice-notes/recordings-here";
import { useWordsFromSound, wordsComing } from "@/lib/voice-notes/words-from-sound";
import { openGuestSignup } from "@/lib/workspace-events";
import { moveNoteToTrash, nameNote } from "./note-actions";
import { NoteCard, type ListedNote } from "./note-card";
import { NoteMissing } from "./note-missing";
import { OpenNote, type OpenNoteHost } from "./open-note";
import { useNoteAddress } from "./use-note-address";
import type { Note, NoteProject } from "./use-note-editor";

const controlClass =
  "min-w-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent/25";

/** The name of the note in the list, for giving the keyboard back to it. */
const cardId = (id: string) => `note-${id}`;

export function NotesPage(brought: {
  notes: Note[];
  projects: NoteProject[];
  loadedAt: string;
  /** How many more notes a guest's workspace takes (#458); null for accounts. */
  guestRoom: number | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const hydrated = useHydrated();
  const wide = useWideScreen();
  const [projects] = usePageData(brought.projects, { address: "/api/projects", loadedAt: brought.loadedAt, before: NO_ITEMS });
  const [notes, setNotes] = usePageData(brought.notes, {
    address: "/api/notes",
    loadedAt: brought.loadedAt,
    before: NO_ITEMS,
    merge: (fresh, shown) => withNewerNotes(fresh, shown, brought.loadedAt),
  });
  // What the server's page is drawn with, too: a reload shows an open note from the first frame.
  const allNotes = hydrated ? notes : brought.notes;
  const allProjects = hydrated ? projects : brought.projects;
  const [searchQuery, setSearchQuery] = useState("");
  // `?project=<id>` (or `none`) opens filtered, from the Tasks page's project cards (#348).
  const [projectFilter, setProjectFilter] = useState(() => (searchParams.has("openNote") ? "" : (searchParams.get("project") ?? "")));

  const address = useNoteAddress();
  /** The notes moved to the Trash here. Undo shows them again, where they were. */
  const [trashed, setTrashed] = useState<readonly string[]>([]);
  const open = address.open && !trashed.includes(address.open.id) ? address.open : null;
  const openNote = open ? (allNotes.find((note) => note.id === open.id) ?? null) : null;
  // Not in the list, it's one to be made, or one of those that only this browser has. Or it's gone, or newer than the list.
  const isNew = Boolean(open && !openNote && (open.isNew || (hydrated && readDraft(noteBox(open.id), keptNote)?.isNew)));
  const unknown = open && !openNote && !isNew ? open.id : null;
  const [lookedFor, setLookedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!hydrated || !unknown || unknown === lookedFor) return;
    let current = true;
    async function look() {
      try {
        const response = await fetch("/api/notes");
        const fresh = response.ok ? ((await response.json()) as Note[]) : null;
        if (current && fresh) setNotes(fresh);
      } catch {
        // Offline, the note isn't found either.
      }
      if (current) setLookedFor(unknown);
    }
    void look();
    return () => {
      current = false;
    };
  }, [hydrated, lookedFor, setNotes, unknown]);

  const held = useHeldNotes();
  const recordedHere = useRecordingsHere();
  const wordsFromSound = useWordsFromSound();
  const listed = useMemo((): ListedNote[] => {
    if (!hydrated) return [];
    const known = new Set(notes.map(({ id }) => id));
    const projectOf = (id: string) => projects.find((project) => project.id === id) ?? null;
    const filesOf = (id: string, attachments: Note["attachments"] = []) => {
      const here = recordedHere.filter(({ noteId }) => noteId === id);
      return {
        recordings: recordingsOf(attachments, here.map(({ attachment }) => attachment)),
        isWriting: here.some(({ words }) => words === "coming") || wordsComing(wordsFromSound, id).isWriting,
        files: attachments.filter((attachment) => !isRecording(attachment)).length,
      };
    };
    // New notes that the server doesn't have: one that was just closed, or that couldn't be saved.
    const onlyHere = readDrafts(noteBox(""), keptNote).flatMap(({ name: id, value }) => {
      if (!value.isNew || known.has(id)) return [];
      const saving = held.some((saver) => saver.id === id && saver.getView().status !== "failed");
      return [{ id, title: value.title, content: value.content, project: projectOf(value.projectId), updatedAt: null, ...filesOf(id), saving, unsaved: !saving && id !== open?.id }];
    });
    return [
      ...onlyHere,
      ...notes.map((note) => {
        // Until it's saved, what's written there is newer than the page's copy.
        const writing = held.find((saver) => saver.id === note.id)?.getView();
        const saving = writing?.status === "saving";
        const fields = writing && writing.status !== "saved" ? writing.fields : null;
        const kept = saving || note.id === open?.id ? null : readDraft(noteBox(note.id), keptNote);
        return {
          ...note,
          ...(fields && !isBlank(fields) ? { title: fields.title, content: fields.content, project: projectOf(fields.projectId) } : {}),
          ...filesOf(note.id, note.attachments),
          saving,
          unsaved: Boolean(kept && !sameFields(kept, fieldsOf(note))),
        };
      }),
    ].filter(({ id }) => !trashed.includes(id));
  }, [held, hydrated, notes, open?.id, projects, recordedHere, trashed, wordsFromSound]);

  const query = searchQuery.trim().toLowerCase();
  const visibleNotes = listed.filter(
    (note) =>
      (!projectFilter || (projectFilter === "none" ? !note.project : note.project?.id === projectFilter)) &&
      (!query || note.title.toLowerCase().includes(query) || (note.content ?? "").toLowerCase().includes(query)),
  );

  // Closing a note gives the keyboard back to its card.
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    const before = lastOpen.current;
    lastOpen.current = open?.id ?? null;
    if (!before || open || (document.activeElement && document.activeElement !== document.body)) return;
    document.querySelector<HTMLElement>(`#${CSS.escape(cardId(before))} button`)?.focus({ preventScroll: true });
  }, [open]);

  /** Opens a note: over the whole screen, so that Back closes it, or in the side sheet. */
  function show(path: string) {
    address.show(path, wide ? "replace" : "push");
  }

  function newNote() {
    const { guestRoom } = brought;
    if (guestRoom !== null && notes.length - brought.notes.length >= guestRoom) return openGuestSignup("notes");
    const project = projects.some(({ id }) => id === projectFilter) ? projectFilter : null;
    // At once, during the tap: that's what brings up an iPhone's keyboard.
    flushSync(() => show(newNotePath(project)));
  }

  function restored(id: string) {
    setTrashed((current) => current.filter((other) => other !== id));
    // In case the list came again without it.
    router.refresh();
  }

  /** Someone took every word out of a note and left it. With files it keeps a name; empty, it goes to the Trash. */
  async function onEmptied(id: string) {
    const note = notes.find((item) => item.id === id);
    if (!note) return;
    const files = [...recordingsOf([], recordedHere.filter(({ noteId }) => noteId === id).map(({ attachment }) => attachment)), ...(note.attachments ?? [])];
    if (files.length) {
      const named = await nameNote(id, titleFromFile(files.find(isRecording) ?? files[0]));
      if (named) setNotes((current) => current.map((item) => (item.id === id ? { ...named, attachments: item.attachments } : item)));
      return;
    }
    setTrashed((current) => [...current, id]);
    if (!(await moveNoteToTrash(note, () => restored(id)))) setTrashed((current) => current.filter((other) => other !== id));
  }

  const host: OpenNoteHost = {
    close: () => address.close(!wide),
    open: (id) => show(openNotePath(id, wide ? { focus: "content" } : {})),
    onSaved(saved, shown, made) {
      setNotes((current) => {
        const before = current.find((note) => note.id === saved.id);
        // What's in the editor by now, in case someone typed on during the request.
        const project = projects.find(({ id }) => id === shown.projectId) ?? (saved.project?.id === shown.projectId ? saved.project : null);
        const note: Note = { ...saved, title: shown.title, content: shown.content, projectId: shown.projectId || null, project, attachments: before?.attachments ?? [] };
        return before ? current.map((item) => (item === before ? note : item)) : [note, ...current];
      });
      // The server has it now, so the address needn't say that it's new.
      const here = noteInAddress(window.location.search);
      if (made && here?.id === saved.id && here.isNew) address.show(openNotePath(saved.id), "replace");
    },
    onEmptied: (id) => void onEmptied(id),
    onMade(note) {
      setNotes((current) => [{ ...note, attachments: [] }, ...current]);
      show(openNotePath(note.id, { focus: "content" }));
    },
    onDeleted(id) {
      setTrashed((current) => [...current, id]);
      address.close(!wide);
    },
    onRestored: restored,
    onAttachments: (id, change) => setNotes((current) => current.map((note) => (note.id === id ? { ...note, attachments: change(note.attachments ?? []) } : note))),
  };

  return (
    <div className="mx-auto grid w-full grid-cols-1 max-w-5xl gap-4 px-4 py-5 max-lg:gap-3 max-lg:pt-1.5 sm:px-6 lg:px-8 lg:py-6">
      <header className="flex items-center justify-between gap-2.5 lg:flex-wrap lg:items-end lg:gap-3">
        <div>
          <h1 className="text-title max-lg:font-[650]">Notes</h1>
          <p className="mt-0.5 text-sm text-muted">{hydrated ? `${listed.length} note${listed.length === 1 ? "" : "s"}` : "Loading..."}</p>
        </div>
        {/* Drawn 36 px tall, and 44 to a finger. */}
        <button
          type="button"
          onClick={newNote}
          disabled={!hydrated}
          aria-label="New note"
          className="relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-[0.84375rem] font-semibold text-ink outline-none transition-colors after:absolute after:-inset-y-1 after:inset-x-0 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent lg:hidden"
        >
          <Plus aria-hidden="true" className="h-4 w-4" strokeWidth={2.25} />
          Note
        </button>
      </header>

      <QuickAdd
        label="New note title"
        placeholder={hydrated && !wide ? "Name a new note" : "Name a new note and press Enter"}
        endpoint="/api/notes"
        field="title"
        quiet
        card
        onAdded={(id, title) => {
          // Open the new note for writing right away; quick add then refreshes the page.
          const now = new Date().toISOString();
          host.onMade({ id, title, content: "", createdAt: now, updatedAt: now, projectId: null, project: null });
        }}
      />

      <div className="flex flex-wrap items-center gap-2" role="search" aria-label="Filter notes">
        <label className="relative flex min-w-48 flex-1 items-center">
          <span className="sr-only">Search notes</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted" />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search notes"
            className={cn(controlClass, "w-full pl-8")}
          />
        </label>
        <select aria-label="Project" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} className={controlClass}>
          <option value="">All projects</option>
          <option value="none">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
      </div>

      {!hydrated ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading notes">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="h-36 animate-pulse rounded-xl border border-line bg-surface max-lg:rounded-2xl" />
          ))}
        </div>
      ) : visibleNotes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-surface px-6 py-10 text-center">
          <h2 className="text-base font-semibold">{listed.length === 0 ? "No notes yet." : "No notes match these filters."}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted">
            {listed.length === 0
              ? "Capture meeting takeaways, research and ideas. Link a note to a project to share it with the team."
              : "Clear the search or switch back to all projects."}
          </p>
          {listed.length > 0 ? null : wide ? (
            <label htmlFor={QUICK_ADD_INPUT_ID} className={cn(uiButtonClass, "mt-4 cursor-pointer px-3 py-1.5")}>
              Write your first note
            </label>
          ) : (
            <button type="button" onClick={newNote} className={cn(uiButtonClass, "mt-4 min-h-11 px-3 py-1.5")}>
              Write your first note
            </button>
          )}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleNotes.map((note) => (
            <li key={note.id} id={cardId(note.id)}>
              <NoteCard
                note={note}
                open={note.id === open?.id}
                wide={wide}
                // A tap on a phone opens it to read; in the side sheet the text is ready to write in.
                onOpen={() => show(openNotePath(note.id, wide ? { focus: "content" } : { isNew: !note.updatedAt }))}
              />
            </li>
          ))}
        </ul>
      )}

      {open && (openNote || isNew) ? (
        <OpenNote
          id={open.id}
          note={openNote}
          projectId={open.project}
          projects={allProjects}
          notes={allNotes}
          isGuest={brought.guestRoom !== null}
          focus={open.focus}
          overList
          host={host}
        />
      ) : unknown ? (
        <NoteMissing looking={!hydrated || lookedFor !== unknown} onBack={host.close} onList={() => address.close(false)} />
      ) : null}
    </div>
  );
}
