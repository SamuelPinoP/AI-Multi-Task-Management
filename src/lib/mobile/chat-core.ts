// Project chats in the Android app (#746), without the database: how a message looks to the phone, the cursors that say
// what it has, what it may ask for, and the links that stand in for the bucket's. chat-server.ts reads the chats,
// chat-files.ts gives the links, and src/lib/project-chat-writes.ts makes the changes, for the website too. Every request
// and answer is in #746, which the app is built against (SamuelPinoP/Multi#858): change one, and update both.
import { createHmac, timingSafeEqual } from "node:crypto";
import { messagePreview, messageWasEdited } from "@/lib/chats";
import { displayName } from "@/lib/direct-chats-core";
import { isPhoneId } from "@/lib/mobile/sync-core";
import { attachmentsRefusal } from "@/lib/project-chat-attachment-validation";

/** The newest messages, and each page of older ones. */
export const CHAT_PAGE_MESSAGES = 50;
/** With more changes than this since its cursor, the phone starts again from the newest messages. */
export const CHAT_MAX_CHANGES = 200;
/** How long a cursor works: the records of changes are kept this long (and a day more, src/lib/daily-cleanup.ts). */
export const CHAT_CHANGE_DAYS = 90;
/** Files the phone may ask links for at once. */
export const CHAT_MAX_FILE_LINKS = 50;
/** A message comes this long after asking for its uploads at the latest: 100 MB takes a while on a phone. */
export const CHAT_UPLOAD_KEEP_SECONDS = 60 * 60;

const DAY_MS = 86_400_000;

export const UNREADABLE_CHAT_REQUEST = "AI Multi couldn't read this. Updating the app may help.";
export const EMPTY_MESSAGE = "Write a message or attach a file.";
export const EMPTY_EDIT = "A message without files needs some text.";
export const MESSAGE_GONE = "This message was deleted.";
export const MESSAGE_ID_TAKEN = "This message couldn't be sent. Send it again as a new message.";
export const UPLOADS_GONE = "A file of this message didn't arrive in full. Send it again.";
export const NO_FILES_HERE = "This AI Multi can't take files from the app.";
export const CHAT_GONE = "You're not in this project any more.";
export const CHAT_FAILED = "AI Multi couldn't do that. Try again later.";

// ---------------------------------------------------------------------------------------------------------
// Messages as the phone gets them

type Person = { id: string; name: string | null; email: string };

export type MessageRow = {
  id: string;
  message: string;
  pinned: boolean;
  createdAt: Date;
  updatedAt: Date;
  user: Person;
  attachments: { id: string; fileName: string; originalName: string; fileType: string; fileSize: number }[];
};

/** Someone's name as chats show it, never with their email address. */
const author = (person: Person) => ({ id: person.id, name: displayName(person) });

export function phoneMessage(row: MessageRow, userId: string) {
  return {
    id: row.id,
    author: author(row.user),
    mine: row.user.id === userId,
    text: row.message,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
    editedAt: messageWasEdited(row) ? row.updatedAt.toISOString() : null,
    files: row.attachments.map((file) => ({ id: file.id, name: file.originalName || file.fileName, type: file.fileType, size: file.fileSize })),
  };
}

export type PhoneMessage = ReturnType<typeof phoneMessage>;

export type LastMessageRow = { id: string; message: string; createdAt: Date; user: Person; files: number };

export function phoneLastMessage(row: LastMessageRow, userId: string) {
  return {
    id: row.id,
    author: author(row.user),
    mine: row.user.id === userId,
    text: messagePreview(row.message),
    files: row.files,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------------------
// What a phone has of a chat

/** The chat's last change the phone knows (ProjectChatChange), and when it asked. */
export type ChatCursor = { projectId: string; change: bigint; at: number };

const CURSOR_PREFIX = "1.";
const encode = (parts: readonly unknown[]) => Buffer.from(JSON.stringify(parts)).toString("base64url");

function decode(value: string): unknown[] | null {
  if (value.length > 300) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function encodeChatCursor({ projectId, change, at }: ChatCursor) {
  return CURSOR_PREFIX + encode([projectId, change.toString(), at]);
}

/**
 * The cursor in `value`, or null when it can't say what changed in this chat: it isn't one of AI Multi's or this
 * chat's, or it's older than the records of changes. The phone then gets the newest messages again.
 */
export function readChatCursor(value: string, projectId: string, now: number): ChatCursor | null {
  if (!value.startsWith(CURSOR_PREFIX)) return null;
  const [project, change, at] = decode(value.slice(CURSOR_PREFIX.length)) ?? [];
  if (project !== projectId || typeof change !== "string" || !/^\d{1,18}$/.test(change)) return null;
  if (!Number.isSafeInteger(at) || (at as number) < now - CHAT_CHANGE_DAYS * DAY_MS || (at as number) > now + DAY_MS) return null;
  return { projectId, change: BigInt(change), at: at as number };
}

/** The oldest message of a page, after which the page before it goes on. */
export type PageEnd = { createdAt: Date; id: string };

export function encodePageEnd({ createdAt, id }: PageEnd) {
  return encode([createdAt.getTime(), id]);
}

export function readPageEnd(value: string): PageEnd | null {
  const [time, id] = decode(value) ?? [];
  const createdAt = new Date(Number.isSafeInteger(time) ? (time as number) : NaN);
  return typeof id === "string" && !Number.isNaN(createdAt.getTime()) ? { createdAt, id } : null;
}

// ---------------------------------------------------------------------------------------------------------
// What the phone asks for

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const accept = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = (error: string): Parsed<never> => ({ ok: false, error });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
/** A message's text as it's kept: without spaces around it, as on the website, or the one character PostgreSQL can't store. */
const cleanText = (text: string) => text.replaceAll("\u0000", "").trim();

/** A message to send. `read` says whether the person has read the chat so far, as sending on the website means. */
export type NewMessage = { id: string; text: string; uploads: string[]; read: boolean };

export function parseNewMessage(body: unknown): Parsed<NewMessage> {
  if (!isRecord(body)) return refuse(UNREADABLE_CHAT_REQUEST);
  const { id, text: written = "", uploads = [], read = true } = body;
  if (typeof id !== "string" || !isPhoneId(id) || typeof written !== "string" || typeof read !== "boolean") return refuse(UNREADABLE_CHAT_REQUEST);
  if (!Array.isArray(uploads) || !uploads.every(isId) || new Set(uploads).size !== uploads.length) return refuse(UNREADABLE_CHAT_REQUEST);
  const tooMany = attachmentsRefusal([], uploads.length);
  if (tooMany) return refuse(tooMany);
  const text = cleanText(written);
  if (!text && uploads.length === 0) return refuse(EMPTY_MESSAGE);
  return accept({ id, text, uploads, read });
}

/** The new text of a message, which may be empty: whether it can be depends on the message's files. */
export function parseEdit(body: unknown): Parsed<string> {
  return isRecord(body) && typeof body.text === "string" ? accept(cleanText(body.text)) : refuse(UNREADABLE_CHAT_REQUEST);
}

export type NewFile = { name: string; size: number };

/** Files the phone wants to send, by the website's rules: how many, how big and which types. */
export function parseNewFiles(body: unknown): Parsed<NewFile[]> {
  const files = isRecord(body) ? body.files : null;
  if (!Array.isArray(files) || files.length === 0) return refuse(UNREADABLE_CHAT_REQUEST);
  const isFile = (file: unknown): file is NewFile =>
    isRecord(file) && typeof file.name === "string" && Number.isSafeInteger(file.size) && (file.size as number) >= 0;
  if (!files.every(isFile)) return refuse(UNREADABLE_CHAT_REQUEST);
  const wanted = files.map(({ name, size }) => ({ name, size }));
  const refusal = attachmentsRefusal(wanted.map((file) => ({ ...file, type: "" })));
  return refusal ? refuse(refusal) : accept(wanted);
}

/** The files in `ids`, such as `a,b`, each once. */
export function parseFileIds(value: string | null): Parsed<string[]> {
  const ids = [...new Set((value ?? "").split(",").filter(Boolean))];
  if (ids.length === 0 || !ids.every(isId)) return refuse(UNREADABLE_CHAT_REQUEST);
  if (ids.length > CHAT_MAX_FILE_LINKS) return refuse(`Ask for at most ${CHAT_MAX_FILE_LINKS} files at once.`);
  return accept(ids);
}

// ---------------------------------------------------------------------------------------------------------
// Links to AI Multi itself, where there's no bucket (chat-files.ts)

/** What a link lets its holder do, as a bucket's signed link does: send or get one file, until a time. */
export type FileTicket = { use: "send" | "get"; key: string; type: string; size: number; until: number };

/** Signed apart from the app's tokens, which have the same secret, so neither passes for the other. */
const signature = (secret: string, payload: string) => createHmac("sha256", secret).update(`chat-file.${payload}`).digest("base64url");

export function signFileTicket(secret: string, { use, key, type, size, until }: FileTicket) {
  const payload = encode([use, key, type, size, until]);
  return `${payload}.${signature(secret, payload)}`;
}

/** The ticket in a link, or null when it isn't one of AI Multi's, is for another use, or has expired. */
export function readFileTicket(secret: string, value: string, use: FileTicket["use"], now: number): FileTicket | null {
  const [payload = "", signed = "", ...rest] = value.split(".");
  const expected = Buffer.from(signature(secret, payload));
  const given = Buffer.from(signed);
  if (rest.length > 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [ticketUse, key, type, size, until] = decode(payload) as [FileTicket["use"], string, string, number, number];
  return ticketUse === use && until > now ? { use, key, type, size, until } : null;
}
