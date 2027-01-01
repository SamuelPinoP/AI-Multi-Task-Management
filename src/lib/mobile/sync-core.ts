// Sync with the Android app (#688), without the database: the request's shape, the cursor, how the answer's
// pages are put together, what each kind of item looks like to the phone, and the rules a change from the
// phone has to meet. src/lib/mobile/sync-server.ts does the reading and writing. The app's half is described
// in its ARCHITECTURE.md, "The API" (SamuelPinoP/Multi), and the comments on #688.
import { createHash } from "node:crypto";
import type { RecordingWords } from "@/lib/attachments/recordings";
import { LABEL_COLORS, LABEL_NAME_MAX, LABELS_PER_TASK_MAX, cleanLabelName, isLabelColor } from "@/lib/labels";
import { madeAt, parseInstant } from "@/lib/made-at";
import { isPriority, type Priority } from "@/lib/priority";
import { isValidRecurrence, type RecurrenceValue } from "@/lib/recurrence";
import { TASK_STATUSES, TITLE_TOO_LONG } from "@/lib/schemas/task";
import { formatTaskDueDateInput, parseTaskDueDateForStorage } from "@/lib/task-date-buckets";
import { TASK_TITLE_MAX } from "@/lib/task-history";

/** The kinds of item that sync, in the order an answer lists them, so a task never comes before its project and labels. */
export const SYNC_KINDS = ["project", "label", "task", "note", "event"] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

/** At most this many changes in one request, as the app sends them. */
export const SYNC_MAX_CHANGES = 100;
/** A request is about 1 MB at most; one change can be nearly that big, so this leaves room. */
export const SYNC_MAX_BODY_BYTES = 2_000_000;
/** An answer's page: this many items, and about this many bytes, whichever comes first. */
export const SYNC_PAGE_ITEMS = 500;
export const SYNC_PAGE_BYTES = 1_000_000;
/**
 * A change becomes visible when its transaction commits, which can be a few seconds after the time it carries
 * (its updatedAt, or a record's time). A cursor stays this far behind the newest change, so it never passes
 * one that is still on its way; the phone gets those items twice at most.
 */
export const SYNC_LAG_MS = 30_000;
/** How long a cursor works: records of deletes are kept this long (and a day more, src/lib/daily-cleanup.ts). */
export const SYNC_RECORD_DAYS = 90;

const DAY_MS = 86_400_000;

/**
 * What only newer versions of the app know. An app names what it knows in every request (`knows`), and gets it:
 * "subtasks" (#742), as tasks with a `parentId`; "assignees" (#742), a task's `assigneeId` and the `members` of a
 * project; "attachments" (#748), the files on a task or a note, and when the phone has something to do about them
 * (`files` in the answer); "recordings" (#783), which of those files are a note's recordings, and what became of their
 * words; and "taskDetails" (#787), the rest of a task: its number, repeat and section, what blocks it, its goal and the
 * note it was made from. The answer names what AI Multi knows of that (`knowsToo`). An app that names nothing gets exactly
 * the answers from before these existed, so installed versions keep working: a new field would change the version of every
 * item it has.
 */
export const SYNC_FEATURES = ["subtasks", "assignees", "attachments", "recordings", "taskDetails"] as const;
export type SyncFeature = (typeof SYNC_FEATURES)[number];
export type Knows = Readonly<Record<SyncFeature, boolean>>;
export const KNOWS_NOTHING: Knows = { subtasks: false, assignees: false, attachments: false, recordings: false, taskDetails: false };

const namesOf = (knows: Knows) => SYNC_FEATURES.filter((name) => knows[name]);

/**
 * The part of the answer that says what AI Multi knows of what the app named. The app sends nothing of what isn't in it
 * (#754): an AI Multi from before subtasks would take one for a task of its own.
 */
export function knowsToo(knows: Knows): { knows?: SyncFeature[] } {
  const names = namesOf(knows);
  return names.length ? { knows: names } : {};
}

/** Someone a project's tasks can be assigned to, as the phone gets them: never with an email address. */
export type SyncMember = { id: string; name: string };
/**
 * A file on a task or a note, as the phone gets it: what it is, and a small picture in base64 to show until the phone has
 * the file. That comes when the phone checks in (src/lib/attachments/mailbox.ts). Only an app that knows recordings gets
 * the last three, which say what they do in an `AttachmentView` (src/lib/attachments/core.ts).
 */
export type SyncAttachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  checksum: string;
  previewType: string | null;
  preview: string | null;
  createdAt?: string;
  recordingSeconds?: number | null;
  recordingWords?: RecordingWords | null;
};
export type FieldValue = string | number | string[] | SyncMember[] | SyncAttachment[] | null;
export type Fields = Record<string, FieldValue>;

/** An item as the phone reads it. `fields` (and `version`) are null when it's gone for good, or the person can't see it any more. */
export type SyncItem = {
  kind: SyncKind;
  id: string;
  version: string | null;
  updatedAt: string;
  deletedAt: string | null;
  fields: Fields | null;
};

export type SyncStatus = "saved" | "conflict" | "gone" | "refused";

/** What became of one change. */
export type SyncResult = {
  kind: string;
  id: string;
  status: SyncStatus;
  version?: string;
  /** With `saved`: what was saved differently from what was sent, and for an app that `knows` more, what else changed with it. */
  fields?: Fields;
  /** With `conflict`, and with `refused` when another label has the name. */
  item?: SyncItem;
  /** With `refused`: why, for the person to read. */
  reason?: string;
};

export type SyncAnswer = {
  account: string;
  time: string;
  results: SyncResult[];
  items: SyncItem[];
  cursor: string;
  more: boolean;
  push: boolean;
  /** What AI Multi knows of what the app named, for an app that named something: `knowsToo`. */
  knows?: SyncFeature[];
  /** For an app that knows attachments: the phone checks in when this isn't the version its last check-in answered. */
  files?: string;
};

// ---------------------------------------------------------------------------------------------------------
// The request

/** One change from the phone: to the item at `version`, or a new item when that is null. */
export type SyncChange = {
  kind: SyncKind;
  id: string;
  version: string | null;
  /** When the phone deleted it, or null while it's in use. */
  deletedAt: Date | null;
  /** What changed, or everything for a new item. */
  fields: Record<string, unknown>;
};

/** A change that can be applied, or one that is refused before AI Multi looks it up. */
export type ParsedChange = { ok: true; change: SyncChange } | { ok: false; kind: string; id: string; reason: string };

/** `push` is the phone's address for push messages (#689), or null when it has none. */
export type SyncRequest = { account: string | null; cursor: string | null; changes: ParsedChange[]; push: string | null; knows: Knows };

const ITEM_ID = /^[A-Za-z0-9_-]{1,100}$/;
/** The phone makes its new items' IDs: random UUIDs, which become the IDs of the rows here. */
const PHONE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The kinds with a trash. The app sends one deleted for good here back as a new item, under the ID it had (#750). */
const GOES_BACK: readonly string[] = ["task", "note", "event"] satisfies SyncKind[];

export const UNREADABLE = "AI Multi couldn't read this change. Updating the app may help.";

/** An ID the phone made, which nobody else can guess. The others are AI Multi's own, which more people may know. */
export const isPhoneId = (id: string) => PHONE_ID.test(id);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const optionalText = (value: unknown) => value === undefined || value === null || typeof value === "string";

/** Checks the request's shape. Each change is checked on its own, so one the app got wrong doesn't stop the others. */
export function parseSyncRequest(body: unknown): { ok: true; request: SyncRequest } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: "The request isn't a JSON object." };
  if (!optionalText(body.account) || !optionalText(body.cursor) || !optionalText(body.push)) {
    return { ok: false, error: "account, cursor and push are text or null." };
  }
  const knows = parseKnows(body.knows);
  if (!knows) return { ok: false, error: "knows is a list of text." };
  const changes = body.changes ?? [];
  if (!Array.isArray(changes)) return { ok: false, error: "changes is a list." };
  if (changes.length > SYNC_MAX_CHANGES) return { ok: false, error: `A request has at most ${SYNC_MAX_CHANGES} changes.` };
  const parsed: ParsedChange[] = [];
  for (const change of changes) {
    if (!isRecord(change) || typeof change.kind !== "string" || typeof change.id !== "string") {
      return { ok: false, error: "Each change has a kind and an id." };
    }
    parsed.push(parseChange(change, change.kind, change.id));
  }
  return {
    ok: true,
    request: {
      account: (body.account as string | null | undefined) ?? null,
      cursor: (body.cursor as string | null | undefined) ?? null,
      changes: parsed,
      push: (body.push as string | null | undefined) ?? null,
      knows,
    },
  };
}

/** What the app says it knows. A name AI Multi doesn't have is one of a newer app, and nothing it can use. */
function parseKnows(value: unknown): Knows | null {
  if (value === undefined || value === null) return KNOWS_NOTHING;
  if (!Array.isArray(value) || value.some((name) => typeof name !== "string")) return null;
  return {
    subtasks: value.includes("subtasks"),
    assignees: value.includes("assignees"),
    attachments: value.includes("attachments"),
    recordings: value.includes("recordings"),
    taskDetails: value.includes("taskDetails"),
  };
}

function parseChange(change: Record<string, unknown>, kind: string, id: string): ParsedChange {
  if (!(SYNC_KINDS as readonly string[]).includes(kind)) return { ok: false, kind, id, reason: "AI Multi doesn't sync this kind of item." };
  if (!ITEM_ID.test(id)) return { ok: false, kind, id, reason: UNREADABLE };
  const version = change.version ?? null;
  const deletedAt = change.deletedAt ?? null;
  const fields = change.fields ?? {};
  if ((version !== null && typeof version !== "string") || !isRecord(fields)) return { ok: false, kind, id, reason: UNREADABLE };
  if (version === null && !isPhoneId(id) && !GOES_BACK.includes(kind)) return { ok: false, kind, id, reason: UNREADABLE };
  let deleted: Date | null = null;
  if (deletedAt !== null) {
    deleted = typeof deletedAt === "string" ? parseInstant(deletedAt) : null;
    if (!deleted) return { ok: false, kind, id, reason: UNREADABLE };
  }
  return { ok: true, change: { kind: kind as SyncKind, id, version, deletedAt: deleted, fields } };
}

/** What the database recorded of an item (SyncRecord): whose it was, and the project it was in. */
export type ItemRecord = { itemId: string; userId: string | null; projectId: string | null };

/**
 * Which items deleted for good here this person may send back under the IDs AI Multi gave them (#750), by their records,
 * oldest first: their own, and those of the projects they can open. Nobody else may: the answer would tell them whether
 * the item is still there, and with its ID taken, its owner's phone can't send it back. Only an item's last record
 * counts, the one of its deletion, since an earlier one can name a project the item had left by then. Not everything
 * that goes with a deleted account is recorded, so its items stay gone: `owners` are the people who still have one.
 */
export function mayGoBack(
  records: readonly ItemRecord[],
  owners: ReadonlySet<string>,
  { userId, projects }: { userId: string; projects: ReadonlySet<string> },
): Set<string> {
  const last = new Map(records.map((record) => [record.itemId, record]));
  const mayHave = (record: ItemRecord) =>
    record.userId === userId || (record.userId !== null && owners.has(record.userId) && record.projectId !== null && projects.has(record.projectId));
  return new Set([...last.values()].filter(mayHave).map((record) => record.itemId));
}

/** A day as `yyyy-MM-dd`, at midnight UTC, or null when it isn't one. */
export function parseDay(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

// ---------------------------------------------------------------------------------------------------------
// The stream of changes and the cursor
//
// Everything that changed is one stream, in the order of (time, kind, id): the rows of the five kinds by their
// updatedAt, and the records the database's triggers write (SyncRecord, prisma/schema.prisma) by their time.
// A page is the next stretch of it; the cursor says where it ended.

/** Where an entry is in the stream. `k` is its kind's place in SYNC_KINDS, or RECORDS for a record. */
export type StreamKey = { t: number; k: number; i: string };
export const RECORDS = SYNC_KINDS.length;
/** Before everything: a cursor that reads it all. */
export const STREAM_START: StreamKey = { t: 0, k: -1, i: "" };

/**
 * `p`: the last entry the phone has. `b`: when the phone's view started being complete; records from before it
 * aren't needed, and a change of access after it means reading everything again. `a`: how many of those
 * access changes the phone has seen. `r`: the earliest time an entry may still turn up behind `p`, or null.
 */
export type SyncCursor = { p: StreamKey; b: number; a: number; r: number | null };

const CURSOR_PREFIX = "1.";
/** For an app that names what it knows, since the answer says what AI Multi knows too (#754): see `gotAssigneesUntold`. */
const TOLD_PREFIX = "2.";
const prefixFor = (knows: Knows) => (namesOf(knows).length ? TOLD_PREFIX : CURSOR_PREFIX);

/** What a cursor ends with: the list of what the app knows, and nothing at all for one that names nothing. */
function knownPart(knows: Knows) {
  const names = namesOf(knows);
  return names.length ? [names] : [];
}

/** The cursor for an app that `knows` this much, which only it can go on from. */
export function encodeCursor(cursor: SyncCursor, knows: Knows = KNOWS_NOTHING): string {
  const parts = [cursor.p.t, cursor.p.k, cursor.p.i, cursor.b, cursor.a, cursor.r, ...knownPart(knows)];
  return prefixFor(knows) + Buffer.from(JSON.stringify(parts)).toString("base64url");
}

/** The list a cursor with this prefix holds, or null when `value` isn't one. */
function cursorParts(value: string, prefix: string): unknown[] | null {
  if (!value.startsWith(prefix) || value.length > 500) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value.slice(prefix.length), "base64url").toString("utf8"));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The cursor in `value`, or null when it isn't one of AI Multi's, or was for an app that knew something else: a phone
 * whose app was updated since has everything to read again, with what the old version didn't know.
 */
export function decodeCursor(value: string, knows: Knows = KNOWS_NOTHING): SyncCursor | null {
  const parts = cursorParts(value, prefixFor(knows));
  if (!parts || parts.length < 6 || JSON.stringify(parts.slice(6)) !== JSON.stringify(knownPart(knows))) return null;
  const [t, k, i, b, a, r] = parts;
  const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!isTime(t) || !Number.isInteger(k) || (k as number) < -1 || (k as number) > RECORDS || typeof i !== "string" || i.length > 100) return null;
  if (!isTime(b) || !isTime(a) || (r !== null && !isTime(r))) return null;
  if (k === RECORDS && !/^\d{1,20}$/.test(i)) return null;
  return { p: { t, k: k as number, i }, b, a, r: r as number | null };
}

/**
 * Whether the cursor is from the hours in which AI Multi sent assignees and its answers didn't say so yet (#742, #754).
 * The app then has a task's assignee in its copy of what AI Multi has, but not on the task if that was on the phone
 * already. Once the answer says that AI Multi knows assignees, the app takes the difference for something the person
 * did, and un-assigns the task here with its next change to it. So such a phone gets `withoutAssignee` first. Only
 * phones that synced between the two changes, from Dec 22, 2026 on, have such a cursor. Once they've synced again, this
 * can go, with `withoutAssignee` and `tasksWithoutAssignees`.
 */
export function gotAssigneesUntold(value: string): boolean {
  const names = cursorParts(value, CURSOR_PREFIX)?.[6];
  return Array.isArray(names) && names.includes("assignees" satisfies SyncFeature);
}

/** The cursor of a read from the start: `accessChanges` is how many access changes since `now - SYNC_LAG_MS` exist now. */
export function startCursor(now: number, accessChanges: number): SyncCursor {
  return { p: STREAM_START, b: now - SYNC_LAG_MS, a: accessChanges, r: null };
}

/** Whether AI Multi may have deleted records the cursor still needs: then the phone reads everything again. */
export function isCursorExpired(cursor: SyncCursor, now: number) {
  return cursor.b < now - SYNC_RECORD_DAYS * DAY_MS || cursor.p.t > now + DAY_MS;
}

/**
 * The cursor after a page. With more to read, it goes on after the page's `last` entry, and remembers from when
 * entries may still turn up behind it. Read to the end, it goes back to the earliest time something may still
 * turn up: `SYNC_LAG_MS` before now, or earlier when a page went past that. `accessTimes` are the times of the
 * access changes after the cursor's `b` that exist now (the caller checked they're all seen).
 */
export function nextCursor(cursor: SyncCursor, last: StreamKey | null, more: boolean, now: number, accessTimes: readonly number[]): SyncCursor {
  const safe = now - SYNC_LAG_MS;
  let recheck = cursor.r;
  if (last && last.t > safe) {
    const from = Math.max(safe, cursor.p.t);
    recheck = recheck === null ? from : Math.min(recheck, from);
  }
  if (more && last) return { p: last, b: cursor.b, a: cursor.a, r: recheck };
  const from = Math.max(cursor.b, recheck === null ? safe : Math.min(safe, recheck));
  return { p: { t: from, k: -1, i: "" }, b: from, a: accessTimes.filter((time) => time > from).length, r: null };
}

export type StreamEntry<T> = { key: StreamKey; value: T };

/**
 * The next `limit` entries of several sources, each already in stream order (as the database sorted it) and
 * each holding at most `limit + 1`. Sources never share a kind, so entries of the same time go by kind; within
 * a source, its own order holds, so ids compare as the database compares them.
 */
export function mergeStreams<T>(sources: readonly (readonly StreamEntry<T>[])[], limit: number): { entries: StreamEntry<T>[]; more: boolean } {
  const next = sources.map(() => 0);
  const entries: StreamEntry<T>[] = [];
  while (entries.length < limit) {
    let pick = -1;
    for (let source = 0; source < sources.length; source += 1) {
      const head = sources[source][next[source]];
      if (!head) continue;
      const best = pick < 0 ? null : sources[pick][next[pick]];
      if (!best || head.key.t < best.key.t || (head.key.t === best.key.t && head.key.k < best.key.k)) pick = source;
    }
    if (pick < 0) break;
    entries.push(sources[pick][next[pick]]);
    next[pick] += 1;
  }
  return { entries, more: sources.some((source, index) => next[index] < source.length) };
}

// ---------------------------------------------------------------------------------------------------------
// Items as the phone sees them

const text = (value: string | null | undefined) => (value ? value : null);
const instant = (value: Date | null | undefined) => (value ? value.toISOString() : null);

/**
 * A member's name as the phone gets it. AI Multi shows the email address of a member who joined without a name; the
 * phone gets what is before its @, as chats show such a person (src/lib/direct-chats-core.ts).
 */
export function memberName(name: string) {
  const withoutAddress = (word: string) => (word.indexOf("@") > 0 ? word.slice(0, word.indexOf("@")) : word);
  return name.split(" ").map(withoutAddress).join(" ");
}

/** A project's fields, with its people for an app that knows assignees: read-only, in the order AI Multi lists them. */
export function projectFields(
  row: { name: string; description: string | null; color: string | null; status: string; priority: string; createdAt: Date },
  members?: readonly SyncMember[],
): Fields {
  return {
    name: text(row.name),
    description: text(row.description),
    color: text(row.color),
    status: row.status,
    priority: row.priority,
    createdAt: instant(row.createdAt),
    ...(members ? { members: members.map((member) => ({ id: member.id, name: memberName(member.name) })) } : {}),
  };
}

type AttachmentRow = Omit<Required<SyncAttachment>, "preview" | "createdAt"> & { preview: Uint8Array | null; createdAt: Date };

/** An item's files for an app that knows them, read-only, in the order they were added or recorded; no such field for one that doesn't. */
function filesOf(row: { attachments?: readonly AttachmentRow[] }, knows: Knows): { attachments?: SyncAttachment[] } {
  if (!knows.attachments) return {};
  return {
    attachments: (row.attachments ?? []).map(({ id, name, type, size, checksum, previewType, preview, createdAt, recordingSeconds, recordingWords }) => {
      const file = { id, name, type, size, checksum, previewType, preview: preview && Buffer.from(preview).toString("base64") };
      return knows.recordings ? { ...file, createdAt: createdAt.toISOString(), recordingSeconds, recordingWords } : file;
    }),
  };
}

export function labelFields(row: { name: string; color: string; projectId: string | null; createdAt: Date }): Fields {
  return { name: text(row.name), color: text(row.color), projectId: row.projectId, createdAt: instant(row.createdAt) };
}

/** The rest of a task (#787), as the person sees it: `blockedBy` has the tasks that block it that they see, and `goalId` is their own goal. */
type TaskDetails = { number?: number; recurrence?: string; sectionId?: string | null; blockedBy?: readonly string[]; goalId?: string | null; noteId?: string | null };

/** That rest for an app that knows it; no such fields for one that doesn't. */
function detailsOf(row: TaskDetails, knows: Knows): Fields {
  if (!knows.taskDetails) return {};
  return {
    number: row.number ?? null,
    recurrence: row.recurrence ?? "NONE",
    sectionId: row.sectionId ?? null,
    blockedBy: [...(row.blockedBy ?? [])].sort(),
    goalId: row.goalId ?? null,
    noteId: row.noteId ?? null,
  };
}

export function taskFields(
  row: {
    title: string;
    description: string | null;
    status: string;
    completedAt: Date | null;
    priority: string;
    dueDate: Date | null;
    projectId: string | null;
    createdAt: Date;
    parentId?: string | null;
    assigneeId?: string | null;
    attachments?: readonly AttachmentRow[];
  } & TaskDetails,
  labelIds: readonly string[],
  knows: Knows = KNOWS_NOTHING,
): Fields {
  return {
    title: text(row.title),
    description: text(row.description),
    status: row.status,
    completedAt: instant(row.completedAt),
    priority: row.priority,
    dueDate: row.dueDate ? formatTaskDueDateInput(row.dueDate) : null,
    projectId: row.projectId,
    labelIds: [...labelIds].sort(),
    createdAt: instant(row.createdAt),
    ...(knows.subtasks ? { parentId: row.parentId ?? null } : {}),
    ...(knows.assignees ? { assigneeId: row.assigneeId ?? null } : {}),
    ...detailsOf(row, knows),
    ...filesOf(row, knows),
  };
}

export function noteFields(
  row: { title: string; content: string | null; createdAt: Date; attachments?: readonly AttachmentRow[] },
  knows: Knows = KNOWS_NOTHING,
): Fields {
  return { title: text(row.title), content: text(row.content), createdAt: instant(row.createdAt), ...filesOf(row, knows) };
}

/**
 * Event times are wall-clock values stored as UTC (src/lib/event-time.ts), so the day and time are read in UTC.
 * `startTime`, `endDate` and `repeats` are only for the phone to read.
 */
export function eventFields(row: {
  title: string;
  description: string | null;
  location: string | null;
  startTime: Date;
  endTime: Date | null;
  hasStartTime: boolean;
  recurrence: string;
}): Fields {
  const date = row.startTime.toISOString().slice(0, 10);
  const endDate = row.endTime ? row.endTime.toISOString().slice(0, 10) : null;
  return {
    title: text(row.title),
    description: text(row.description),
    location: text(row.location),
    date,
    startTime: row.hasStartTime ? row.startTime.toISOString().slice(11, 16) : null,
    endDate: endDate && endDate !== date ? endDate : null,
    repeats: row.recurrence,
  };
}

/**
 * An item's version: a hash of what the phone sees of it, so it changes with every change the phone could see,
 * whichever way it was made (cascades too), and with nothing else.
 */
export function versionOf(fields: Fields, deletedAt: Date | null): string {
  const keys = Object.keys(fields).sort();
  const shown = keys.map((key) => [key, fields[key]]);
  return createHash("sha256").update(JSON.stringify([instant(deletedAt), shown])).digest("base64url").slice(0, 22);
}

export function syncItem(kind: SyncKind, id: string, fields: Fields | null, updatedAt: Date, deletedAt: Date | null): SyncItem {
  if (!fields) return { kind, id, version: null, updatedAt: updatedAt.toISOString(), deletedAt: null, fields: null };
  return { kind, id, version: versionOf(fields, deletedAt), updatedAt: updatedAt.toISOString(), deletedAt: instant(deletedAt), fields };
}

/** No task has this version: theirs are hashes (`versionOf`). */
const NO_VERSION = "unassigned";

/**
 * A task as if nobody had it, for a phone that has its assignee only in its copy (`gotAssigneesUntold`). With that,
 * copy and task are the same again, and since the task's own version is another one, the phone takes the task once more
 * when it reads everything: its assignee, or the one the person picked on the phone, which then goes up. It leaves out
 * the description, which the phone keeps, so that thousands of tasks fit in one answer.
 */
export function withoutAssignee(item: SyncItem): SyncItem {
  const fields = Object.entries(item.fields ?? {}).filter(([field]) => field !== "description");
  return { ...item, version: NO_VERSION, fields: { ...Object.fromEntries(fields), assigneeId: null } };
}

/** The bytes an item takes in the answer, to keep pages near SYNC_PAGE_BYTES. */
export function itemSize(item: SyncItem) {
  return Buffer.byteLength(JSON.stringify(item));
}

/**
 * The same item, its version too, without the pictures of its files (#748), for an answer that would get too big with
 * them: twenty to an item, they can take 200 KB.
 */
export function withoutPreviews(item: SyncItem): SyncItem {
  const files = item.fields?.attachments as SyncAttachment[] | undefined;
  return files ? { ...item, fields: { ...item.fields, attachments: files.map((file) => ({ ...file, preview: null })) } } : item;
}

/**
 * A field's value as the phone holds it: text, null, or a set (compared in order): of members too, and of files, of which
 * only what became of a recording's words changes.
 */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return [...new Set(value.map((entry) => (isRecord(entry) ? JSON.stringify([entry.id, entry.name, entry.recordingWords]) : String(entry))))].sort();
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : String(value);
}

/**
 * The sent fields that were saved differently, with what was saved: a `saved` result's `fields`. The phone keeps
 * what it sent with these on top as its copy of the item, so even a trimmed space counts.
 */
export function savedDifferently(sent: Record<string, unknown>, saved: Fields): Fields {
  const different: Fields = {};
  for (const [field, value] of Object.entries(sent)) {
    if (!Object.hasOwn(saved, field)) continue;
    if (JSON.stringify(comparable(value)) !== JSON.stringify(comparable(saved[field]))) different[field] = saved[field];
  }
  return different;
}

/**
 * The same for an app that knows more than the first versions: every field its copy would have wrong once it puts what
 * it sent on top of what it `had` (null for a new item). So it hears of what a change brings along too, such as the
 * assignee and the labels a task leaves behind in its old project.
 */
export function changedWithIt(had: Fields | null, sent: Record<string, unknown>, saved: Fields): Fields {
  const nothing = Object.fromEntries(Object.keys(saved).map((field) => [field, null]));
  return savedDifferently({ ...nothing, ...had, ...sent }, saved);
}

/** When a new item was made: the phone's time for it, unless that can't be right (`madeAt`). */
export function createdAtFrom(fields: Record<string, unknown>, now: Date): Date {
  return madeAt(fields.createdAt, now);
}

/** When a change put the item in the trash: the phone's time, but never later than now. */
export function trashedAt(deletedAt: Date, now: Date): Date {
  return deletedAt.getTime() > now.getTime() ? now : deletedAt;
}

// ---------------------------------------------------------------------------------------------------------
// The rules a change has to meet: each returns the row's new values, or why AI Multi can't have it.
// A value AI Multi can't use is left as it was (or as a new item starts), and `saved` then says so.

export type Refusal = { refused: string };
export const isRefusal = (value: object): value is Refusal => "refused" in value;

const sentText = (fields: Record<string, unknown>, field: string) => (typeof fields[field] === "string" ? (fields[field] as string).trim() : null);
const has = (fields: Record<string, unknown>, field: string) => field in fields;
const PROJECT_STATUSES = ["ACTIVE", "COMPLETED", "ARCHIVED"] as const;
type ProjectStatus = (typeof PROJECT_STATUSES)[number];
type TaskStatus = (typeof TASK_STATUSES)[number];
const PROJECT_COLOR = /^#[0-9a-fA-F]{6}$/;
export const DEFAULT_LABEL_COLOR = LABEL_COLORS[0].value;

export type ProjectValues = { name: string; description: string | null; color: string | null; status: ProjectStatus; priority: Priority };

/** A project's values after a change. Only its owner may change more than its priority: see `changesOwnerFields`. */
export function projectValues(fields: Record<string, unknown>, current: ProjectValues | null): ProjectValues | Refusal {
  const base: ProjectValues = current ?? { name: "", description: null, color: null, status: "ACTIVE", priority: "NONE" };
  const priority = has(fields, "priority") && isPriority(fields.priority) ? fields.priority : base.priority;
  const name = has(fields, "name") ? sentText(fields, "name") ?? "" : base.name;
  if (!name) return { refused: "A project needs a name." };
  const color = has(fields, "color") ? sentText(fields, "color") || null : base.color;
  const status = has(fields, "status") && (PROJECT_STATUSES as readonly unknown[]).includes(fields.status) ? (fields.status as ProjectStatus) : base.status;
  return {
    name,
    description: has(fields, "description") ? sentText(fields, "description") || null : base.description,
    color: color && PROJECT_COLOR.test(color) ? color.toLowerCase() : base.color,
    status,
    priority,
  };
}

/** Whether a change makes what only a project's owner may change (on the Projects page too) different. */
export function changesOwnerFields(values: ProjectValues, current: ProjectValues) {
  return values.name !== current.name || values.description !== current.description || values.color !== current.color || values.status !== current.status;
}

export type LabelValues = { name: string; color: string };

/**
 * A label's name and color after a change. Its project (or none) is set when it's made and never changes. A new
 * label without a color AI Multi has gets `color`.
 */
export function labelValues(fields: Record<string, unknown>, current: LabelValues | null, color: string = DEFAULT_LABEL_COLOR): LabelValues | Refusal {
  let name = current?.name ?? "";
  if (has(fields, "name")) {
    const sent = sentText(fields, "name");
    if (!sent) return { refused: "A label needs a name." };
    const clean = cleanLabelName(sent);
    if (!clean) return { refused: `A label's name can have ${LABEL_NAME_MAX} characters.` };
    name = clean;
  }
  if (!name) return { refused: "A label needs a name." };
  const sentColor = has(fields, "color") && isLabelColor(fields.color) ? (fields.color as string).toLowerCase() : null;
  return { name, color: sentColor ?? current?.color ?? color };
}

export type TaskValues = {
  title: string;
  description: string | null;
  status: TaskStatus;
  completedAt: Date | null;
  priority: Priority;
  dueDate: Date | null;
  projectId: string | null;
};

/**
 * A task's values after a change. `projects` are the projects the person can put it in; a project they can't
 * leaves it where it was (or without one, for a new task). Labels are checked against the task's project
 * by `taskLabelIds`.
 */
export function taskValues(fields: Record<string, unknown>, current: TaskValues | null, projects: ReadonlySet<string>, now: Date): TaskValues | Refusal {
  const base: TaskValues = current ?? { title: "", description: null, status: "TODO", completedAt: null, priority: "NONE", dueDate: null, projectId: null };
  const title = has(fields, "title") ? sentText(fields, "title") ?? "" : base.title;
  if (!title) return { refused: "A task needs a title." };
  if (title.length > TASK_TITLE_MAX) return { refused: TITLE_TOO_LONG };
  const status = has(fields, "status") && (TASK_STATUSES as readonly unknown[]).includes(fields.status) ? (fields.status as TaskStatus) : base.status;
  let completedAt: Date | null = null;
  if (status === "DONE") {
    const sent = has(fields, "completedAt") ? parseInstant(fields.completedAt) : null;
    completedAt = sent && sent <= now ? sent : base.status === "DONE" && base.completedAt ? base.completedAt : now;
  }
  let dueDate = base.dueDate;
  if (has(fields, "dueDate")) {
    if (fields.dueDate === null || fields.dueDate === "") dueDate = null;
    else if (parseDay(fields.dueDate)) dueDate = parseTaskDueDateForStorage(fields.dueDate as string);
  }
  let projectId = base.projectId;
  if (has(fields, "projectId")) {
    if (fields.projectId === null) projectId = null;
    else if (typeof fields.projectId === "string" && projects.has(fields.projectId)) projectId = fields.projectId;
  }
  return {
    title,
    description: has(fields, "description") ? sentText(fields, "description") || null : base.description,
    status,
    completedAt,
    priority: has(fields, "priority") && isPriority(fields.priority) ? fields.priority : base.priority,
    dueDate,
    projectId,
  };
}

/** The labels a task gets: the sent ones that are in its project (or the person's own, without one), at most LABELS_PER_TASK_MAX. */
export function taskLabelIds(sent: unknown, current: readonly string[], inScope: ReadonlySet<string>): string[] {
  const wanted = Array.isArray(sent) ? sent.filter((id): id is string => typeof id === "string") : current;
  return [...new Set(wanted)].filter((id) => inScope.has(id)).slice(0, LABELS_PER_TASK_MAX);
}

/** Why the person can't change a task they see only because they made it: they left its project, or it moved to one they aren't in. */
export const NOT_IN_PROJECT = "You aren't in this task's project, so you can't change it.";

/** The task a new one from the phone goes under, or null when it isn't a subtask. */
export const sentParent = (fields: Record<string, unknown>) => (typeof fields.parentId === "string" && fields.parentId ? fields.parentId : null);

/**
 * Whether a new subtask can go under `parent`, by the web's rules (createTask in src/lib/task-writes.ts): a task the
 * person sees, in a project they're in, that isn't a subtask itself. It can be in the trash, which takes a task without
 * its subtasks. The subtask gets its parent's project, whatever the phone says.
 */
export function checkParent(parent: { projectId: string | null; parentId: string | null } | undefined, projects: ReadonlySet<string>): Refusal | null {
  if (!parent) return { refused: "Its parent task isn't on AI Multi." };
  if (parent.projectId && !projects.has(parent.projectId)) return { refused: NOT_IN_PROJECT };
  return parent.parentId ? { refused: "Subtasks can't have their own subtasks." } : null;
}

/**
 * Who has the task after a change, by the web's rules too: a member of the project it's in by then, or nobody.
 * `members` has the project of each member the phone named. A task that moves loses its assignee unless the change
 * names one, and an assignee from a project the person can't put the task in goes the way of that project.
 */
export function taskAssignee(
  fields: Record<string, unknown>,
  current: { projectId: string | null; assigneeId: string | null } | null,
  projectId: string | null,
  members: ReadonlyMap<string, string>,
): { assigneeId: string | null } | Refusal {
  const kept = current && current.projectId === projectId ? current.assigneeId : null;
  if (!has(fields, "assigneeId") || (has(fields, "projectId") && (fields.projectId ?? null) !== projectId)) return { assigneeId: kept };
  const sent = fields.assigneeId;
  if (sent === null || sent === "") return { assigneeId: null };
  if (!projectId) return { refused: "Only a task in a project can be assigned to someone." };
  if (typeof sent !== "string" || members.get(sent) !== projectId) return { refused: "Only someone in the task's project can be assigned to it." };
  return { assigneeId: sent };
}

/** The ID a change gives a field, or null when it isn't one. */
export function sentId(fields: Record<string, unknown>, field: string): string | null {
  const value = fields[field];
  return typeof value === "string" && ITEM_ID.test(value) ? value : null;
}

const isNone = (value: unknown) => value === null || value === "";

export type TaskDetailValues = { recurrence: RecurrenceValue; sectionId: string | null; goalId: string | null };

/**
 * The rest of a task after a change (#787), by the web's rules: a repeat AI Multi has, a section of the project the task
 * is in by then (`projectId`), and a goal of the person's own. `sections` has the project of each section the phone named,
 * and `goals` those of its goals that are theirs. A task that moves leaves its section behind unless the change names one
 * in the new project. Someone else's goal for a task doesn't show on the phone, so nothing it sends takes that one off.
 */
export function taskDetailValues(
  fields: Record<string, unknown>,
  current: (TaskDetailValues & { projectId: string | null; isOwnGoal: boolean }) | null,
  projectId: string | null,
  { sections, goals }: { sections: ReadonlyMap<string, string>; goals: ReadonlySet<string> },
): TaskDetailValues {
  const values: TaskDetailValues = {
    recurrence: isValidRecurrence(fields.recurrence) ? fields.recurrence : (current?.recurrence ?? "NONE"),
    sectionId: current && current.projectId === projectId ? current.sectionId : null,
    goalId: current?.goalId ?? null,
  };
  const { sectionId, goalId } = fields;
  if (isNone(sectionId)) values.sectionId = null;
  else if (typeof sectionId === "string" && sections.get(sectionId) === projectId) values.sectionId = sectionId;
  if (isNone(goalId)) values.goalId = current?.isOwnGoal ? null : values.goalId;
  else if (typeof goalId === "string" && goals.has(goalId)) values.goalId = goalId;
  return values;
}

/**
 * The note a new task was made from (#787), which never changes afterwards, and the project the task goes in: the one the
 * phone picked (`projectId`), or else the note's, where the web puts it (createTask in src/lib/task-writes.ts). `notes` has
 * the project of each note the phone named that the person sees.
 */
export function taskNote(
  fields: Record<string, unknown>,
  projectId: string | null,
  notes: ReadonlyMap<string, string | null>,
  projects: ReadonlySet<string>,
): { noteId: string | null; projectId: string | null } {
  const noteId = sentId(fields, "noteId");
  const noteProject = noteId ? notes.get(noteId) : undefined;
  if (noteProject === undefined) return { noteId: null, projectId };
  return { noteId, projectId: projectId ?? (noteProject && projects.has(noteProject) ? noteProject : null) };
}

/** The tasks the phone says block this one, or null when the change says nothing of them (#787). */
export function sentBlockers(fields: Record<string, unknown>): string[] | null {
  return Array.isArray(fields.blockedBy) ? [...new Set(fields.blockedBy.filter((id): id is string => typeof id === "string" && ITEM_ID.test(id)))] : null;
}

/** What one change makes of the tasks that block a task: those before it, and those after. */
export type BlockerChange = { id: string; before: readonly string[]; after: readonly string[] };

/**
 * The tasks whose changes would leave tasks waiting for each other in a circle, so none could ever start (the web's
 * createsDependencyCycle, for all of a request's changes at once). `edges` has what blocks each task in the database, as
 * far as it can be reached from the blockers the changes add. Blockers taken off count before any that are added, so one
 * request can turn round who waits for whom; a change that is refused takes none off, so the others are looked at again.
 */
export function circularBlockers(edges: ReadonlyMap<string, readonly string[]>, changes: readonly BlockerChange[]): Set<string> {
  const refused = new Set<string>();
  for (;;) {
    const accepted = changes.filter(({ id }) => !refused.has(id));
    const blockers = new Map(edges);
    for (const { id, before, after } of accepted) blockers.set(id, before.filter((blocker) => after.includes(blocker)));
    const circle = accepted.find(({ id, before, after }) => {
      blockers.set(id, after);
      return after.some((blocker) => !before.includes(blocker) && waitsFor(blockers, blocker, id));
    });
    if (!circle) return refused;
    refused.add(circle.id);
  }
}

/** Whether `task` is `other`, or waits for it, directly or through others. */
function waitsFor(blockers: ReadonlyMap<string, readonly string[]>, task: string, other: string): boolean {
  const seen = new Set([task]);
  for (const id of seen) {
    if (id === other) return true;
    for (const blocker of blockers.get(id) ?? []) seen.add(blocker);
  }
  return false;
}

export type NoteValues = { title: string; content: string | null };

export function noteValues(fields: Record<string, unknown>, current: NoteValues | null): NoteValues | Refusal {
  const title = has(fields, "title") ? sentText(fields, "title") ?? "" : current?.title ?? "";
  const content = has(fields, "content") ? sentText(fields, "content") || null : current?.content ?? null;
  if (!title && !content) return { refused: "A note needs a title or some text." };
  return { title, content };
}

export type EventValues = { title: string; description: string | null; location: string | null; startTime: Date; endTime: Date | null };
type EventNow = EventValues & { hasStartTime: boolean; recurrence: string; repeatUntil: Date | null };

/**
 * An event's values after a change. A new one lasts all of `date`. Changing `date` moves the event, and its
 * end, by as many days, at the same times on the wall; the phone can't change the rest of its times, or how it
 * repeats, so a repeating event can't start after its last day.
 */
export function eventValues(fields: Record<string, unknown>, current: EventNow | null): (EventValues & { hasStartTime: boolean }) | Refusal {
  const title = has(fields, "title") ? sentText(fields, "title") ?? "" : current?.title ?? "";
  if (!title) return { refused: "An event needs a title." };
  const description = has(fields, "description") ? sentText(fields, "description") || null : current?.description ?? null;
  const location = has(fields, "location") ? sentText(fields, "location") || null : current?.location ?? null;
  const day = has(fields, "date") ? parseDay(fields.date) : null;
  if (!current) {
    if (!day) return { refused: "An event needs a day." };
    return { title, description, location, startTime: day, endTime: null, hasStartTime: false };
  }
  let { startTime, endTime } = current;
  if (day) {
    const shift = day.getTime() - Date.UTC(startTime.getUTCFullYear(), startTime.getUTCMonth(), startTime.getUTCDate());
    if (shift !== 0) {
      if (current.recurrence !== "NONE" && current.repeatUntil && day.getTime() > current.repeatUntil.getTime()) {
        return { refused: `It repeats until ${current.repeatUntil.toISOString().slice(0, 10)}, so it can't start after that.` };
      }
      startTime = new Date(startTime.getTime() + shift);
      endTime = endTime ? new Date(endTime.getTime() + shift) : null;
    }
  }
  return { title, description, location, startTime, endTime, hasStartTime: current.hasStartTime };
}
