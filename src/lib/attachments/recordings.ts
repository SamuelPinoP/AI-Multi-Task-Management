// Recordings on notes (#783). The sound of a voice note is a file on the note, which travels, waits and goes as any other
// does (core.ts). What makes it a recording is how long it is and what became of its words, which are the note's own text.
// The server, the browser and the tests share these rules, so this file has no Node or browser-only APIs.
import { fileExtension } from "@/lib/attachments/display";
import { STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";

/**
 * What became of a recording's words: they're not written yet, none were heard, or they're in the note's text. It only
 * moves on, in this order, so a device that says it late, or hears nothing in what another one wrote, undoes nothing.
 */
export const RECORDING_WORDS = ["PENDING", "NONE_HEARD", "WRITTEN"] as const;
export type RecordingWords = (typeof RECORDING_WORDS)[number];

/** What a device says of a recording it attaches. */
export type NewRecording = {
  seconds: number;
  words: RecordingWords;
  /** By the device's clock, or null when it doesn't say. */
  madeAt: string | null;
};

/** The longest recording, in seconds: a day. */
export const RECORDING_SECONDS_MAX = 24 * 60 * 60;

/**
 * What sound a recording's file has, by its extension. Chrome and Edge record WebM or MP4, Firefox Ogg or WebM, Safari MP4
 * or WebM, and the Android app M4A, which is MP4. Without the mark of a recording, .webm and .mp4 files are videos.
 */
const TYPES: Record<string, string> = { ".webm": "audio/webm", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".mp4": "audio/mp4" };

/** The type of a recording with this name, or null when no recording has such a file. */
export function recordingType(name: string): string | null {
  return TYPES[fileExtension(name)] ?? null;
}

/** Why a file can't be a recording, as `validateProjectChatAttachment` says it of the others. It never has a video's room. */
export function recordingProblem(file: { name: string; size: number }): "invalid-type" | "too-large" | null {
  if (!recordingType(file.name)) return "invalid-type";
  return file.size > STANDARD_FILE_SIZE_LIMIT ? "too-large" : null;
}

const isRecordingWords = (value: unknown): value is RecordingWords => RECORDING_WORDS.includes(value as RecordingWords);

/** What a request says of the recording it attaches, or null when it isn't what one has. */
export function readRecording({ recordingSeconds: seconds, recordingWords: words, createdAt }: Record<string, unknown>): NewRecording | null {
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0 || seconds > RECORDING_SECONDS_MAX) return null;
  if (!isRecordingWords(words)) return null;
  return { seconds, words, madeAt: typeof createdAt === "string" ? createdAt : null };
}

/** What a request says became of a recording's words, or null when it's nothing they can be. */
export function readRecordingWords(body: unknown): RecordingWords | null {
  const words = body && typeof body === "object" ? (body as Record<string, unknown>).recordingWords : null;
  return isRecordingWords(words) ? words : null;
}

/** What can have been said of a recording's words before this. */
export function wordsBefore(words: RecordingWords): RecordingWords[] {
  return RECORDING_WORDS.slice(0, RECORDING_WORDS.indexOf(words));
}
