"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { AttachmentView } from "@/lib/attachments/core";
import { dropDraft, keepDraft, readDraft } from "@/lib/local-drafts";
import { keptNote, noteBox } from "@/lib/local-drafts-core";
import { NoteSaver, SaveFailure, type NoteFields, type NoteHost, type NoteIo, type NoteView, type SavedNote } from "@/lib/note-saver";
import { notifyWorkspaceChanged, openGuestSignupFor } from "@/lib/workspace-events";

export type NoteProject = { id: string; name: string; color: string | null };

/** A note as the API answers with it. */
export type Note = SavedNote & {
  createdAt: string;
  project: NoteProject | null;
  /** The list of notes brings them (#743); the answer to a change of the note's text doesn't. */
  attachments?: AttachmentView[];
};

/** A request with `keepalive` outlives its page, and may carry 64 KiB. A longer note goes without: this browser still has its text. */
const KEEPALIVE_MAX_BYTES = 60_000;

/** The notes whose text already opened the guest's sign-up pop-up: past the limit it opens once for each, not at every pause in the typing. */
const guestTold = new Set<string>();

/** Marks a note as recently opened. */
function markNoteOpened(id: string) {
  void fetch("/api/recent-shortcuts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "note", id }),
  }).catch(() => {});
}

const io: NoteIo<Note> = {
  async send({ id, stored, fields, leaving }) {
    const body = JSON.stringify(fields);
    const response = await fetch(`/api/notes/${id}`, {
      // PUT makes a new note under the ID it already has here, once however often it's sent.
      method: stored ? "PATCH" : "PUT",
      headers: { "Content-Type": "application/json" },
      keepalive: leaving && new Blob([body]).size < KEEPALIVE_MAX_BYTES,
      body,
    });
    if (response.ok) return (await response.json()) as Note;
    if (response.status === 401) throw new SaveFailure({ kind: "session" });
    const answer = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!guestTold.has(id) && openGuestSignupFor(answer)) guestTold.add(id);
    throw new SaveFailure({ kind: "refused", message: answer?.error || "Could not save the note." });
  },
  keep(id, stored, fields) {
    if (fields) keepDraft(noteBox(id), stored ? fields : { ...fields, isNew: true });
    else dropDraft(noteBox(id));
  },
  after(ms, then) {
    const timer = window.setTimeout(then, ms);
    return () => window.clearTimeout(timer);
  },
};

// Notes that closed with a save still on its way. One that opens again meanwhile goes on with the same saver: a second one
// could send its text before the first one's, and the older text would win.
const NONE: readonly NoteSaver<Note>[] = [];
let closing = NONE;
const closingListeners = new Set<() => void>();

function setClosing(next: readonly NoteSaver<Note>[]) {
  closing = next;
  for (const listener of closingListeners) listener();
}

function subscribeClosing(listener: () => void) {
  closingListeners.add(listener);
  return () => {
    closingListeners.delete(listener);
  };
}

function leave(saver: NoteSaver<Note>) {
  saver.leave();
  if (!saver.busy || closing.includes(saver)) return;
  setClosing([...closing, saver]);
  void saver.rested().then(() => setClosing(closing.filter((other) => other !== saver)));
}

/** The notes that closed and are still being saved. */
export function useClosingNotes() {
  return useSyncExternalStore(subscribeClosing, () => closing, () => NONE);
}

export type NoteEditor = NoteView &
  Pick<NoteSaver<Note>, "id" | "save"> & {
    /** Something was typed or picked. It's saved after a pause. */
    change: (part: Partial<NoteFields>) => void;
    /** Saves without waiting for a pause, as when a field loses the keyboard. */
    flush: () => void;
    /** Discard: back to the server's copy, after text this browser had kept came back (#619). */
    discardRestored: () => void;
    /** The note was deleted: nothing more of it is saved. */
    forget: () => void;
  };

/**
 * The text of an open note and its saving (#782), for its page and the side sheet: src/lib/note-saver.ts has the rules.
 * `note` is the server's copy as the page has it now, or null for a new note, which is made in `projectId` once something
 * is typed. With another `id`, that note opens in its place.
 */
export function useNoteEditor(id: string, note: Note | null, projectId: string | null, host: NoteHost<Note>): NoteEditor {
  const open = () => closing.find((other) => other.id === id) ?? new NoteSaver<Note>(io, note ?? { id, projectId, isNew: true });
  const [saver, setSaver] = useState(open);
  if (saver.id !== id) setSaver(open());
  const view = useSyncExternalStore(saver.subscribe, saver.getView, saver.getView);

  // A save's answer goes to the page as it is by then.
  useEffect(() => {
    saver.attach({
      onSaved(saved, shown, made) {
        if (made) {
          markNoteOpened(saved.id);
          notifyWorkspaceChanged();
        }
        host.onSaved(saved, shown, made);
      },
      onEmptied: host.onEmptied,
    });
  });

  useEffect(() => {
    if (saver.getView().stored) markNoteOpened(saver.id);
    saver.enter(readDraft(noteBox(saver.id), keptNote));
    // Offline nothing can go: this browser keeps it.
    const goingAway = () => {
      if (navigator.onLine) saver.goingAway();
    };
    // The connection is back: what couldn't be saved goes now, without waiting for another key.
    const reconnected = () => saver.flush();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") goingAway();
    };
    window.addEventListener("online", reconnected);
    window.addEventListener("beforeunload", goingAway);
    window.addEventListener("pagehide", goingAway);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", reconnected);
      window.removeEventListener("beforeunload", goingAway);
      window.removeEventListener("pagehide", goingAway);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      leave(saver);
    };
  }, [saver]);

  useEffect(() => {
    if (note && note.id === saver.id) saver.takeIn(note);
  }, [note, saver]);

  return useMemo(
    () => ({
      ...view,
      id: saver.id,
      save: () => saver.save(),
      change: (part) => saver.change(part),
      flush: () => saver.flush(),
      discardRestored: () => saver.discardRestored(),
      forget: () => saver.forget(),
    }),
    [saver, view],
  );
}
