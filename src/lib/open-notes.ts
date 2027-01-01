import { useSyncExternalStore } from "react";
import type { AttachmentView } from "@/lib/attachments/core";
import { dropDraft, keepDraft, readDraft } from "@/lib/local-drafts";
import { keptNote, noteBox } from "@/lib/local-drafts-core";
import { isBlank, NoteSaver, SaveFailure, type NoteFields, type NoteIo, type SavedNote } from "@/lib/note-saver";
import { openGuestSignupFor, refreshPage } from "@/lib/workspace-events";

/**
 * The notes that this tab is writing (#782, #784): the open one, and those that aren't open with a save on its way or a
 * recording's last words still to come. Each has one saver, however many write in it: a second one could send its text
 * before the first one's, and the older text would win.
 */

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

export type Saver = NoteSaver<Note>;

const NONE: readonly Saver[] = [];
let open = NONE;
let held = NONE;
/** How many things hold each of them, and what stops following it. */
const holds = new Map<Saver, { count: number; stop: () => void }>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Resolves once `test` is true, looking again whenever what's subscribed to changes. */
export function until(test: () => boolean, subscribeTo: (listener: () => void) => () => void) {
  return new Promise<void>((resolve) => {
    if (test()) return resolve();
    const stop = subscribeTo(() => {
      if (!test()) return;
      stop();
      resolve();
    });
  });
}

/** The saver of a note that's being written here, if it is. */
export function saverOf(id: string): Saver | null {
  return [...open, ...held].find((saver) => saver.id === id) ?? null;
}

/**
 * The saver to write in a note that needn't be open. AI Multi may have a newer copy of one that isn't than this page, so it's
 * asked. "not-wanted" when it's in the Trash or `isWanted` says so of that copy, and null when it can't be written now: there's
 * no connection, or this browser has text of it that isn't saved, which whoever opens it here sees and decides about.
 */
export async function saverToWrite(id: string, isWanted: (note: Note) => boolean): Promise<Saver | "not-wanted" | null> {
  const saver = saverOf(id);
  if (saver) return saver;
  if (readDraft(noteBox(id), keptNote)) return null;
  try {
    const response = await fetch(`/api/notes/${id}`);
    if (response.status === 404) return "not-wanted";
    if (!response.ok) return null;
    const note = (await response.json()) as Note;
    return isWanted(note) ? saverFor(id, note, null) : "not-wanted";
  } catch {
    return null;
  }
}

/** The saver to write a note with: the one it has, or a new one. `note` is the server's copy, or null for a new note in `projectId`. */
export function saverFor(id: string, note: Note | null, projectId: string | null): Saver {
  return saverOf(id) ?? new NoteSaver<Note>(io, note ?? { id, projectId, isNew: true });
}

/** Keeps the saver of a note that may not be open, until what this returns is called and nothing more is on its way. */
export function hold(saver: Saver) {
  const holding = holds.get(saver);
  if (holding) {
    holding.count += 1;
  } else {
    held = [...held, saver];
    // A new list for each change in it, so the page draws the note again.
    const stop = saver.subscribe(() => {
      held = [...held];
      changed();
    });
    holds.set(saver, { count: 1, stop });
    changed();
  }
  return async () => {
    await saver.rested();
    const { count, stop } = holds.get(saver)!;
    if (count > 1) {
      holds.set(saver, { count: count - 1, stop });
      return;
    }
    stop();
    holds.delete(saver);
    held = held.filter((other) => other !== saver);
    changed();
  };
}

/** A note opens on the page, until what this returns is called. It's saved on the way out. */
export function openOnPage(saver: Saver) {
  open = [...open, saver];
  changed();
  return () => {
    open = open.filter((other) => other !== saver);
    saver.leave();
    if (saver.busy) void hold(saver)();
    else changed();
  };
}

export const isOpen = (id: string) => open.some((saver) => saver.id === id);

/** Resolves once a note is open on the page. */
export const whenOpen = (id: string) => until(() => isOpen(id), subscribe);

/** The notes that aren't open, or not yet, and are still being written or saved: a new list whenever one of them changes. */
export function useHeldNotes() {
  return useSyncExternalStore(subscribe, () => held, () => NONE);
}

/**
 * How sending what this browser has of a note went: AI Multi has it all, there was nothing to send (which doesn't say
 * whether AI Multi has the note), there's no connection, or it waits until the note is open here again.
 */
export type NoteSent = "saved" | "nothing" | "offline" | "waits";

/** Sends what this browser has of a note that isn't saved yet, so that something can be attached to it. */
export async function sendNote(id: string): Promise<NoteSent> {
  const saver = saverOf(id);
  if (saver) {
    if (isBlank(saver.getView().fields)) return saver.getView().stored ? "saved" : "nothing";
    if (await saver.save()) return "saved";
    return saver.getView().problem?.kind === "offline" ? "offline" : "waits";
  }
  const kept = readDraft(noteBox(id), keptNote);
  if (!kept || isBlank(kept)) return "nothing";
  const { isNew, ...fields } = kept;
  // A note that AI Multi has may have changed on another device since: whoever opens it here sees that and decides.
  return isNew ? putNote(id, fields) : "waits";
}

/** Makes a note that only has a recording, with `title`: AI Multi keeps none without a title or text. */
export async function makeNote(id: string, title: string, projectId: string): Promise<NoteSent> {
  const saver = saverOf(id);
  if (!saver) return putNote(id, { title, content: "", projectId });
  saver.change({ title });
  return sendNote(id);
}

/** Sends a new note that isn't being written here. */
async function putNote(id: string, fields: NoteFields): Promise<NoteSent> {
  try {
    await io.send({ id, stored: false, fields, leaving: false });
  } catch (error) {
    return error instanceof SaveFailure ? "waits" : "offline";
  }
  io.keep(id, true, null);
  // No editor hears of it, so the page on the screen gets it from AI Multi.
  refreshPage();
  return "saved";
}
