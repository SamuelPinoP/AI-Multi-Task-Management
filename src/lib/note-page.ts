import { attachmentKind, fileExtension } from "@/lib/attachments/display";
import { dayKeyInZone, formatInstant } from "@/lib/user-time";
import { isRecording, VOICE_NOTE } from "@/lib/voice-notes/core";

// The small rules of a note's page (#782): its addresses, and what the Android app has too (SamuelPinoP/Multi#906), when it
// was edited, how many words it has and a name for a note that only has files.

/** A note's own address, to share or to open it as a page of its own on any screen. */
export function notePath(id: string) {
  return `/notes/${encodeURIComponent(id)}`;
}

/**
 * The Notes page with a note open: over the whole screen on a phone, in the side sheet on a computer. A new note is in there
 * with an ID of its own from the start (`newNotePath`), and `isNew` until the server has it, so a reload knows that it isn't
 * one that's gone.
 */
export function openNotePath(id: string, { isNew = false, focus, project }: { isNew?: boolean; focus?: "title" | "content"; project?: string | null } = {}) {
  const query = new URLSearchParams({ openNote: id });
  if (isNew) query.set("new", "1");
  if (focus) query.set("focus", focus);
  if (project) query.set("project", project);
  return `/notes?${query}`;
}

/** Where a new, empty note opens, in `project` if there's one. Each call is another note. */
export function newNotePath(project?: string | null) {
  return openNotePath(crypto.randomUUID(), { isNew: true, project });
}

/** The note that an address of the Notes page opens (`openNotePath`), from what's after its "?". Null without one. */
export function noteInAddress(search: string) {
  const query = new URLSearchParams(search);
  const id = query.get("openNote");
  if (!id) return null;
  const focus = query.get("focus");
  return { id, isNew: query.get("new") === "1", focus: focus === "title" || focus === "content" ? focus : null, project: query.get("project") } as const;
}

/**
 * Where a page is that changes its own address, with `history.pushState`. It shows the change at once. The router says it
 * too, a moment later, and by then can still be saying an earlier one.
 */
export type Place = {
  /** What the page shows. */
  address: string;
  /** What the router said last. */
  heard: string;
  /** Where the page went that the router hasn't said yet. */
  ahead: readonly string[];
};

export function wentTo(place: Place, address: string): Place {
  return { ...place, address, ahead: [...place.ahead, address] };
}

/** The router says `address`: one the page went to itself, or a link that someone followed, which the page then shows. */
export function heardFrom(place: Place, address: string): Place {
  const at = place.ahead.lastIndexOf(address);
  return at < 0 ? { address, heard: address, ahead: [] } : { ...place, heard: address, ahead: place.ahead.slice(at + 1) };
}

/**
 * The notes a page brings again, say after a teammate's change, with what's newer here: a save whose answer came after the
 * server read the list (at `loadedAt`), and a note made since. The files are always the ones the page brought.
 */
export function withNewerNotes<Item extends { id: string; createdAt: string; updatedAt: string; attachments?: unknown }>(brought: Item[], shown: Item[], loadedAt: string) {
  const here = new Map(shown.map((note) => [note.id, note]));
  const known = new Set(brought.map(({ id }) => id));
  return [
    ...shown.filter((note) => !known.has(note.id) && note.createdAt > loadedAt),
    ...brought.map((note) => {
      const newer = here.get(note.id);
      return newer && newer.updatedAt > note.updatedAt ? { ...newer, attachments: note.attachments } : note;
    }),
  ];
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How many days `day` is after `today`, both as "2026-12-28". */
function daysAfter(day: string, today: string) {
  return Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);
}

/** "Dec 5", with the year when it isn't today's: "Dec 5, 2025". */
function dateWords(day: string, today: string) {
  return formatInstant(day, "UTC", { month: "short", day: "numeric", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
}

/**
 * When a note was edited, after the word "Edited": "just now" within a minute, then "today", "yesterday", the day of the
 * week, and from a week on its date.
 */
export function editedWords(edited: string | Date, now: Date, timeZone: string | null) {
  const at = new Date(edited);
  if (now.getTime() - at.getTime() < MINUTE_MS) return "just now";
  const [day, today] = [dayKeyInZone(timeZone, at), dayKeyInZone(timeZone, now)];
  const days = daysAfter(day, today);
  if (days >= 0) return "today";
  if (days === -1) return "yesterday";
  return days > -7 ? formatInstant(day, "UTC", { weekday: "long" }) : dateWords(day, today);
}

/** The day of a note's event, after its name: "today", "tomorrow", "yesterday", "Fri" within a week, or its date. `startTime` is a wall-clock time stored as UTC. */
export function eventDayWords(startTime: string | Date, today: string) {
  const day = new Date(startTime).toISOString().slice(0, 10);
  const days = daysAfter(day, today);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 1 && days < 7 ? formatInstant(day, "UTC", { weekday: "short" }) : dateWords(day, today);
}

/**
 * Addresses of websites and emails, with the character before them. Looking for one only where a word starts is what keeps a
 * long text without spaces, such as a pasted picture's data, from taking minutes.
 */
const ADDRESSES = /(^|[^a-z0-9+.-])(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|(^|\s)[^\s@]+@[^\s@]+\.[^\s@]+/gi;

/** How many words a text has, "1 word" or "72 words", as the app counts them (TextMetrics.kt): an address is one, and punctuation isn't one. */
export function wordsIn(text: string) {
  const addresses: string[] = [];
  const rest = text.replace(ADDRESSES, (address: string, before = "", beforeEmail = "") => {
    addresses.push(address);
    return `${before}${beforeEmail} `;
  });
  // It finds the words in languages that don't leave spaces between them. A few older browsers don't have it.
  const words = "Segmenter" in Intl ? Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(rest), ({ segment }) => segment) : rest.split(/\s+/);
  const count = [...addresses, ...words].filter((word) => /[\p{L}\p{Nd}]/u.test(word)).length;
  return count === 1 ? "1 word" : `${count} words`;
}

export const UNTITLED_NOTE = "Untitled note";

/**
 * What the list calls a note, and what it shows of its text under that. Without a title it goes by its first line, as in the
 * app (`noteTitle` in NoteItem.kt), and with neither by what it is.
 */
export function listedAs({ title, content }: { title: string; content: string | null }, hasRecording: boolean) {
  const text = (content ?? "").trim();
  if (title.trim()) return { name: title.trim(), text };
  const [firstLine] = text.split("\n", 1);
  return { name: firstLine.trim() || (hasRecording ? VOICE_NOTE : UNTITLED_NOTE), text: text.slice(firstLine.length).trim() };
}

/** The title of a note that only has files: "Voice note", "Photo" or "Video", or the first file's name without its extension. */
export function titleFromFile({ name, type, recordingSeconds = null }: { name: string; type: string; recordingSeconds?: number | null }) {
  if (isRecording({ recordingSeconds })) return VOICE_NOTE;
  const kind = attachmentKind(type, name);
  if (kind === "image") return "Photo";
  if (kind === "video") return "Video";
  return name.slice(0, name.length - fileExtension(name).length).trim() || name;
}
