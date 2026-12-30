// Files attached to notes and tasks (#743): what can be attached, and what a device and AI Multi say to each other about
// them. Every device of everyone who can see an item keeps its files; the cloud only passes them on. The server, the
// browser and the tests share these rules, so this file has no Node or browser-only APIs. The README's "Attachments"
// describes the whole system.
import { fileExtension, formatFileSize } from "@/lib/attachments/display";
import { type NewRecording, readRecording, recordingProblem, type RecordingWords } from "@/lib/attachments/recordings";
import { attachmentSizeLimit, STANDARD_FILE_SIZE_LIMIT, validateProjectChatAttachment } from "@/lib/project-chat-attachment-validation";

/** The most files on one note or task. */
export const ATTACHMENTS_PER_ITEM = 20;
/** The longest file name kept, its extension included. */
export const ATTACHMENT_NAME_MAX = 180;
/** The biggest preview, in bytes. */
export const PREVIEW_MAX_BYTES = 8 * 1024;
/** The most files one device keeps. */
export const HELD_MAX = 20_000;
/** The most files a check-in says anything else about. */
export const NEWS_MAX = 100;

/** The kinds of item files can be attached to. src/lib/attachments/items.ts says what another one needs. */
export const ATTACHMENT_PARENTS = ["note", "task"] as const;
export type AttachmentParentKind = (typeof ATTACHMENT_PARENTS)[number];
export type AttachmentParent = { kind: AttachmentParentKind; id: string };

/** An attachment as pages get it, with the note or task it's on. */
export type AttachmentView = {
  id: string;
  name: string;
  type: string;
  size: number;
  checksum: string;
  /** Null when there's no preview to show while the file isn't here. */
  previewType: string | null;
  /** When it was attached, or a recording made. An item's files are in this order. */
  createdAt: string;
  /** For a note's recording (#783), how long it is and what became of its words. Null for any other file. */
  recordingSeconds: number | null;
  recordingWords: RecordingWords | null;
  user: { id: string; name: string | null };
};

/** A new attachment, as `readNewAttachment` reads it from what the device that has the file sends. */
export type NewAttachment = {
  id: string;
  parent: AttachmentParent;
  name: string;
  size: number;
  checksum: string;
  /** In base64. */
  preview: string | null;
  /** Null when it isn't a note's recording. It's sent as `recordingSeconds`, `recordingWords` and `createdAt`, the names it has in an `AttachmentView`. */
  recording: NewRecording | null;
};

/** Where a device sends a file it has, for the others: the bytes go straight there. It first makes sure they add up to `checksum`. */
export type SendLink = { id: string; checksum: string; url: string; headers: Record<string, string> };

/** What attaching a file answers. */
export type AttachAnswer = {
  attachment: AttachmentView;
  /** Null when no other device needs the file, or there's no room for it in the cloud yet (`noRoom`). */
  send: SendLink | null;
  noRoom: boolean;
};

/** What a device tells AI Multi when it checks in: every file it keeps, and what it did since the last time. */
export type CheckIn = {
  held: string[];
  /** Files it finished sending. */
  sent: string[];
  /** Files someone wants here: they're on the screen, or were asked for after being removed from this device. */
  wanted: string[];
  /** Files someone removed from this device. */
  removed: string[];
  /** Files it couldn't get from the cloud as they were attached: their checksum is another, or they aren't there. */
  damaged: string[];
};

/** What AI Multi answers: everything the device has to do. */
export type CheckInAnswer = {
  /** Changes when there's something new to do; the pages' `files` says it too (src/lib/workspace-nav.ts). */
  version: string;
  /** Files to download, the ones wanted here and the smallest first. */
  get: { id: string; type: string; size: number; checksum: string; url: string }[];
  /** Files to send, for the devices that need them. */
  send: SendLink[];
  /** Files to send once there's room in the cloud. */
  noRoom: string[];
  /** Files to delete here: the attachment is gone, or its person can't see it any more. */
  drop: string[];
  /** Wanted files no device has any more. */
  gone: string[];
  /** Files that weren't removed from this device, because no other device has them. */
  last: string[];
  /** In how many seconds to ask again though nothing changes, or null. */
  again: number | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** An attachment's ID: a UUID, as `crypto.randomUUID()` makes them. */
export function isAttachmentId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Where an attachment's preview is. It never changes, so a browser asks for it once. */
export function attachmentPreviewUrl(id: string) {
  return `/api/attachments/${encodeURIComponent(id)}/preview`;
}

/**
 * A file's name as it's kept: without folders, or characters that can't be seen, such as those that reverse the text
 * after them and make "exe.jpg" of "gpj.exe". A name that's too long is cut before its extension.
 */
export function cleanAttachmentName(name: string) {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, "").trim();
  if (!base) return "attachment";
  if (base.length <= ATTACHMENT_NAME_MAX) return base;
  const extension = fileExtension(base).slice(0, 20);
  return base.slice(0, ATTACHMENT_NAME_MAX - extension.length).trimEnd() + extension;
}

/**
 * Why a file can't be attached, in words for the person, or null when it can. `attached` is how many the item has already,
 * and a file with a `recording` is one of a note's recordings.
 */
export function attachmentRefusal(file: { name: string; size: number; recording?: NewRecording | null }, attached: number) {
  if (attached >= ATTACHMENTS_PER_ITEM) return `There's room for ${ATTACHMENTS_PER_ITEM} files here, so “${file.name}” wasn't attached.`;
  if (file.size === 0) return `“${file.name}” is empty, so it wasn't attached.`;
  const checked = { name: cleanAttachmentName(file.name), size: file.size, type: "" };
  const problem = file.recording ? recordingProblem(checked) : validateProjectChatAttachment(checked);
  const limit = file.recording ? STANDARD_FILE_SIZE_LIMIT : attachmentSizeLimit(checked);
  if (problem === "too-large") return `“${file.name}” is ${formatFileSize(file.size)}. It can be up to ${formatFileSize(limit).replace(".0", "")}.`;
  if (problem && file.recording) return `“${file.name}” can't be attached as a recording. WebM, Ogg, M4A and MP4 files can.`;
  if (problem) return `“${file.name}” can't be attached. Photos, videos, PDFs, Office files, text and ZIP files can.`;
  return null;
}

/** A new attachment from a request's body, cleaned, or null when it isn't one. `attachmentRefusal` says if it can be attached. */
export function readNewAttachment(body: unknown): NewAttachment | null {
  if (!body || typeof body !== "object") return null;
  const { id, parent, name, size, checksum, preview, recordingSeconds, recordingWords } = body as Record<string, unknown>;
  const { kind, id: parentId } = (parent && typeof parent === "object" ? parent : {}) as Record<string, unknown>;
  if (!isAttachmentId(id)) return null;
  if (!ATTACHMENT_PARENTS.includes(kind as AttachmentParentKind) || typeof parentId !== "string" || !parentId) return null;
  if (typeof name !== "string" || typeof checksum !== "string" || !CHECKSUM.test(checksum)) return null;
  if (!Number.isSafeInteger(size) || (size as number) < 0) return null;
  // Only a note has recordings, and one that says half of what it is can't be read.
  const recorded = recordingSeconds != null || recordingWords != null;
  const recording = recorded && kind === "note" ? readRecording(body as Record<string, unknown>) : null;
  if (recorded && !recording) return null;
  // One that's too big, or isn't base64, is left out: the file is what matters.
  const kept = typeof preview === "string" && preview.length <= Math.ceil(PREVIEW_MAX_BYTES / 3) * 4 && BASE64.test(preview);
  return {
    id,
    parent: { kind: kind as AttachmentParentKind, id: parentId },
    name: cleanAttachmentName(name),
    size: size as number,
    checksum,
    preview: kept ? preview : null,
    recording,
  };
}

function readIds(value: unknown, max: number) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max || !value.every(isAttachmentId)) return null;
  return [...new Set(value)];
}

/** What a device says when it checks in, each file once, or null when the body isn't that. */
export function readCheckIn(body: unknown): CheckIn | null {
  if (!body || typeof body !== "object" || !("held" in body)) return null;
  const said = body as Record<string, unknown>;
  const held = readIds(said.held, HELD_MAX);
  const [sent, wanted, removed, damaged] = ["sent", "wanted", "removed", "damaged"].map((news) => readIds(said[news], NEWS_MAX));
  return held && sent && wanted && removed && damaged ? { held, sent, wanted, removed, damaged } : null;
}
