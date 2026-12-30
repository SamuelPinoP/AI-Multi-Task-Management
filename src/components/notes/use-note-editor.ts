"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { readDraft } from "@/lib/local-drafts";
import { keptNote, noteBox } from "@/lib/local-drafts-core";
import type { NoteFields, NoteHost, NoteSaver, NoteView } from "@/lib/note-saver";
import { openOnPage, saverFor, type Note } from "@/lib/open-notes";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";

export type { Note, NoteProject } from "@/lib/open-notes";

/** Marks a note as recently opened. */
function markNoteOpened(id: string) {
  void fetch("/api/recent-shortcuts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "note", id }),
  }).catch(() => {});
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
  const [saver, setSaver] = useState(() => saverFor(id, note, projectId));
  if (saver.id !== id) setSaver(saverFor(id, note, projectId));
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
    const close = openOnPage(saver);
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
      close();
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
