// Kept free of browser globals so it can be unit tested with plain Node.

/**
 * Voice notes (#784): what a browser can record, what a recording is called, where its words go in the note, and what the
 * page says. The words and rules are the Android app's (SamuelPinoP/Multi, `AudioNoteRecorder.kt` and `ui/notes`), so both
 * say and do the same.
 */
import type { AttachmentView } from "@/lib/attachments/core";
import { fileExtension } from "@/lib/attachments/display";
import type { DictationProblem } from "@/lib/dictation-core";
import { formatInstant } from "@/lib/user-time";

/** What a voice note is called without a title or words, and its first recording's file. */
export const VOICE_NOTE = "Voice note";

/** Whether a note has nothing to be called by but that, or would get it. */
export function hasOnlyThatName({ title, content }: { title: string; content: string }) {
  return (!title.trim() || title === VOICE_NOTE) && !content.trim();
}

/** A voice note is the sound with its words, or one of the two. `later` is both too: the words are written once it stops. */
export type Way = "both" | "later" | "sound" | "words";

/**
 * The ways this browser can make one: both, where it can record and listen to the words `atOnce`, or write them `later`,
 * from the sound (#802). Where it can do neither, the person chooses. None without a microphone it can use.
 */
export function waysToRecord({ records, writes, atOnce, later }: { records: boolean; writes: boolean; atOnce: boolean; later: boolean }): Way[] {
  if (records && writes && atOnce) return ["both"];
  if (records && later) return ["later"];
  return [...(records ? (["sound"] as const) : []), ...(writes ? (["words"] as const) : [])];
}

/** What a way gives, before it records. */
export function aboutWay(way: Way, isOnly: boolean) {
  if (way === "both" || way === "later") return "Play it again any time.\nIts words are the note’s text.";
  if (way === "words") return "Read and correct them any time.\nThe sound isn’t kept.";
  return `Play it again any time.\n${isOnly ? "This browser can’t write the words." : "The words aren’t written."}`;
}

/** Why the words stopped while the recording goes on. */
export function wordsStoppedText(problem: DictationProblem) {
  if (problem === "offline") return "The words stopped: they need a connection in this browser. The recording goes on.";
  if (problem === "language") return "The words stopped: this browser can’t type your language. The recording goes on.";
  return "The words stopped, but the recording goes on.";
}

/** A recording this long isn't discarded without asking. */
export const ASKS_FROM_MS = 5_000;

/** Counts how long something goes on, in milliseconds, without its pauses. */
export function stopwatch(now = () => performance.now()) {
  let counted = 0;
  let since: number | null = null;
  const elapsed = () => counted + (since === null ? 0 : now() - since);
  return {
    elapsed,
    run(goes: boolean) {
      counted = elapsed();
      since = goes ? now() : null;
    },
  };
}

// ---------------------------------------------------------------------------
// The words

export function joinWords(...parts: readonly string[]) {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");
}

/** What was said, as a note's text: many recognizers leave out the capitals that sentences start with. */
export function asText(words: string) {
  return words.trim().replace(/(?:^|[.!?;]\s|\n)[^\p{L}\p{N}]*\p{Ll}/gu, (start) => start.toLocaleUpperCase());
}

/** `text` with `words` in a paragraph of their own at the end, under a recording's `heading` if it has one. */
export function withWords(text: string, words: string, heading: string | null = null) {
  if (!words) return text;
  const paragraph = heading ? `${heading}\n${words}` : words;
  return text.trim() ? `${text.trimEnd()}\n\n${paragraph}` : paragraph;
}

/**
 * `text` with all of a recording's words, `to`, once it has those that were there when it was saved, `from`. If someone
 * changed those meanwhile, theirs stay, and only what came after goes at the end.
 */
export function withLastWords(text: string, from: string, to: string, heading: string | null = null) {
  if (!to || to === from) return text;
  if (!from) return withWords(text, to, heading);
  const at = text.lastIndexOf(from);
  if (at < 0) return withWords(text, (to.startsWith(from) ? to.slice(from.length) : to).trim());
  return text.slice(0, at) + to + text.slice(at + from.length);
}

// ---------------------------------------------------------------------------
// A note's recordings

export const isRecording = ({ recordingSeconds }: Pick<AttachmentView, "recordingSeconds">) => recordingSeconds !== null;

/** A note's recordings, the oldest first: the ones its page has, and those made `here` that it doesn't have yet. */
export function recordingsOf(attachments: readonly AttachmentView[], here: readonly AttachmentView[]) {
  const known = new Set(attachments.map(({ id }) => id));
  return [...attachments.filter(isRecording), ...here.filter(({ id }) => !known.has(id))].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The lines over the recordings' words in a note's text. */
const HEADINGS = /^Recording (\d{1,3}), /gm;

const inName = (name: string) => Number(/^Recording (\d{1,3})\b/.exec(name)?.[1] ?? 0);

/**
 * The numbers of a note's recordings, the oldest first. A file has its number in its name, so the others keep theirs when
 * one is deleted. Those without one, such as the first, count on from the one before.
 */
export function recordingNumbers(recordings: readonly { name: string }[]) {
  let last = 0;
  return recordings.map(({ name }) => (last = Math.max(last + 1, inName(name))));
}

/** The next recording's number: never one that the note's text has already, though its sound may be gone. */
export function nextRecordingNumber(recordings: readonly { name: string }[], text: string) {
  const named = Array.from(text.matchAll(HEADINGS), ([, number]) => Number(number));
  return Math.max(0, ...recordingNumbers(recordings), ...named) + 1;
}

export function recordingFileName(number: number, extension: string) {
  return `${number > 1 ? `Recording ${number}` : VOICE_NOTE}${extension}`;
}

/** When a recording was made, for that line: "3:15 PM". Intl puts a narrow space before "PM", which no one types. */
export function recordingTime(madeAt: Date | string, timeZone: string | null) {
  return formatInstant(madeAt, timeZone, { hour: "numeric", minute: "2-digit" }).replace("\u202f", " ");
}

/** The line over a recording's words, from the second one on. The first one's have it only when they come after another's in `text`. */
export function recordingHeading(number: number, time: string, text: string) {
  return number > 1 || text.match(HEADINGS) ? `Recording ${number}, ${time}` : null;
}

// ---------------------------------------------------------------------------
// The player

const counted = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** A length of time as it's read out: "1 minute 5 seconds". */
export function spokenDuration(totalSeconds: number) {
  const total = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return [hours && counted(hours, "hour"), minutes && counted(minutes, "minute"), (seconds || !total) && counted(seconds, "second")].filter(Boolean).join(" ");
}

/** What a recording is saved or shared as: the note's title, without what a file's name can't have. */
export function soundFileName(title: string, fileName: string) {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 60)
    .replace(/[ .]+$/, "");
  return (name || VOICE_NOTE) + fileExtension(fileName);
}
