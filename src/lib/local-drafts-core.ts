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

export function draftKey(userId: string, box: string) {
  return `${DRAFT_KEY_PREFIX}${userId}:${box}`;
}

export function encodeDraft(value: unknown, now: number) {
  return JSON.stringify({ savedAt: now, value });
}

/** What's kept under a key: null when there's nothing, it can't be read, or it's older than DRAFT_MAX_AGE_MS. */
export function decodeDraft(raw: string | null, now: number): unknown {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { savedAt, value } = parsed as { savedAt?: unknown; value?: unknown };
    if (typeof savedAt !== "number" || !Number.isFinite(savedAt) || now - savedAt > DRAFT_MAX_AGE_MS) return null;
    return value ?? null;
  } catch {
    return null;
  }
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

export type KeptNote = { title: string; content: string; projectId: string };

export function keptNote(value: unknown): KeptNote | null {
  if (!value || typeof value !== "object") return null;
  const { title, content, projectId } = value as Record<string, unknown>;
  return typeof title === "string" && typeof content === "string" && typeof projectId === "string" ? { title, content, projectId } : null;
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
