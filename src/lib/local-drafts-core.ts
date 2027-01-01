// Kept free of browser globals so it can be unit tested with plain Node.

/**
 * Text typed and not yet saved or sent stays in the browser (localStorage) for the account it was typed for,
 * until the server has it (#619): a session that ended, a dropped connection or a closed tab loses nothing.
 * A key is this prefix, the account's id and the box's name.
 */
export const DRAFT_KEY_PREFIX = "ai-multi:draft:";

/** Kept text left this long without a change is dropped, so a shared computer doesn't hold it for long. */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The boxes that keep their text, by name. */
export const AI_MESSAGE_BOX = "ai-message";
export const NEW_TASK_BOX = "new-task";
export const noteBox = (noteId: string) => `note:${noteId}`;
export const taskTitleBox = (taskId: string) => `task-title:${taskId}`;
export const taskDescriptionBox = (taskId: string) => `task-description:${taskId}`;
export const taskCommentBox = (taskId: string) => `task-comment:${taskId}`;
/** A pull request's or an issue's address, before it's linked (#283). */
export const taskLinkBox = (taskId: string) => `task-link:${taskId}`;
/** The words that are being written from a recording's sound (#802). */
export const wordsBox = (recordingId: string) => `words:${recordingId}`;

export function draftKey(userId: string, box: string) {
  return `${DRAFT_KEY_PREFIX}${userId}:${box}`;
}

export function encodeDraft(value: unknown, now: number) {
  return JSON.stringify({ savedAt: now, value });
}

const NO_DRAFT = { savedAt: 0, value: null };

/** What's kept under a key and since when: the value is null when there's nothing, it can't be read, or it's older than DRAFT_MAX_AGE_MS. */
function openDraft(raw: string | null, now: number): { savedAt: number; value: unknown } {
  if (!raw) return NO_DRAFT;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return NO_DRAFT;
    const { savedAt, value } = parsed as { savedAt?: unknown; value?: unknown };
    if (typeof savedAt !== "number" || !Number.isFinite(savedAt) || now - savedAt > DRAFT_MAX_AGE_MS) return NO_DRAFT;
    return { savedAt, value: value ?? null };
  } catch {
    return NO_DRAFT;
  }
}

/** What's kept under a key: null when there's nothing, it can't be read, or it's older than DRAFT_MAX_AGE_MS. */
export function decodeDraft(raw: string | null, now: number): unknown {
  return openDraft(raw, now).value;
}

/** What an account kept in the boxes whose names start with `start`, the newest first, by the rest of the name. */
export function draftsUnder(keys: string[], read: (key: string) => string | null, now: number, userId: string, start: string) {
  const prefix = draftKey(userId, start);
  return keys
    .filter((key) => key.startsWith(prefix))
    .map((key) => ({ name: key.slice(prefix.length), ...openDraft(read(key), now) }))
    .filter((draft) => draft.value !== null)
    .sort((a, b) => b.savedAt - a.savedAt)
    .map(({ name, value }) => ({ name, value }));
}

/**
 * Which of `keys` to remove: this app's kept text that's too old or can't be read, and with `userId`, all of
 * that account's (logging out). Other sites' and features' keys stay.
 */
export function draftKeysToDrop(keys: string[], read: (key: string) => string | null, now: number, userId?: string) {
  const account = userId ? draftKey(userId, "") : null;
  return keys.filter((key) => key.startsWith(DRAFT_KEY_PREFIX) && ((account !== null && key.startsWith(account)) || decodeDraft(read(key), now) === null));
}

// What comes back is checked: storage can hold anything, such as an older version's shape.

/** Text worth keeping or putting back: not only spaces. */
export function keptText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

/** `isNew` when the note never reached the server, as far as this browser knows (#782). */
export type KeptNote = { title: string; content: string; projectId: string; isNew?: true };

export function keptNote(value: unknown): KeptNote | null {
  if (!value || typeof value !== "object") return null;
  const { title, content, projectId, isNew } = value as Record<string, unknown>;
  if (typeof title !== "string" || typeof content !== "string" || typeof projectId !== "string") return null;
  return { title, content, projectId, ...(isNew === true ? { isNew } : {}) };
}

/** The New task pop-up's fields, and whether it was open when the page went away. */
export type KeptNewTask = {
  title: string;
  description: string;
  status: string;
  priority: string;
  projectId: string;
  /** A section of the project (#652); what was kept before sections has none. */
  sectionId?: string;
  assigneeId: string;
  labelIds: string[];
  dueDate: string;
  recurrence: string;
  open: boolean;
};

export function keptNewTask(value: unknown): KeptNewTask | null {
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  const text = ["title", "description", "status", "priority", "projectId", "assigneeId", "dueDate", "recurrence"] as const;
  if (!text.every((name) => typeof fields[name] === "string")) return null;
  if (fields.sectionId !== undefined && typeof fields.sectionId !== "string") return null;
  if (!Array.isArray(fields.labelIds) || !fields.labelIds.every((id) => typeof id === "string")) return null;
  if (typeof fields.open !== "boolean") return null;
  const kept = fields as KeptNewTask;
  return kept.title.trim() || kept.description.trim() ? kept : null;
}

/** A recording's words while this browser writes them from its sound (#802, src/lib/voice-notes/words-from-sound.ts). */
export type KeptWords = {
  noteId: string;
  /** Which of the note's recordings it is, and when it was made ("3:15 PM"), for the line over its words. */
  number: number;
  time: string;
  /** The browser's language when it was asked to write them. */
  language: string;
  /** What was said before the recording, which its words follow. */
  before: string;
  /** What the note has of all that by now, which they take the place of. */
  partly: string;
  /** The note has nothing but the name that AI Multi needs of one without words, which goes once they're there. */
  isNamed: boolean;
  /** The words so far, up to this second of the sound. */
  written: string;
  upTo: number;
  /** Whether that's all of them; then whether they're in the note's text, and only AI Multi doesn't know yet. */
  stage: "writing" | "written" | "in-note";
};

const WORDS_STAGES: readonly unknown[] = ["writing", "written", "in-note"] satisfies KeptWords["stage"][];

export function keptWords(value: unknown): KeptWords | null {
  if (!value || typeof value !== "object") return null;
  const words = value as Record<string, unknown>;
  const text = ["noteId", "time", "language", "before", "partly", "written"] as const;
  if (!text.every((name) => typeof words[name] === "string")) return null;
  if (typeof words.number !== "number" || typeof words.upTo !== "number" || typeof words.isNamed !== "boolean") return null;
  return WORDS_STAGES.includes(words.stage) ? (words as KeptWords) : null;
}
