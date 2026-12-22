// Files attached to notes and tasks (#743): what can be attached, and to what. The file stays on the devices of the
// person who attached it and goes from one to another directly; AI Multi knows only what's here. The server, the
// browser and the tests share these rules, so this file has no Node or browser-only APIs. The README's "Attachments"
// describes the whole system.
import { fileExtension } from "@/lib/attachments/display";

/** The biggest file, in bytes: 1 GB, a few minutes of a phone's best video. */
export const ATTACHMENT_MAX_BYTES = 1024 ** 3;
/** The most files on one note or task. */
export const ATTACHMENTS_PER_ITEM = 20;
/** The longest file name kept, its extension included. */
export const ATTACHMENT_NAME_MAX = 180;
/** The most files one device says it holds at a time. */
export const HELD_MAX = 5_000;
/** A device that hasn't said what it holds for this long doesn't count when the last copy of a file is about to go. */
export const COPY_COUNTS_DAYS = 30;

/**
 * The kinds of item a file can be attached to. A new kind, such as an event or a comment, needs its name here, its
 * column in the schema and its entry in `PARENTS` (src/lib/attachments/server.ts); everything else is the same.
 */
export const ATTACHMENT_PARENTS = ["note", "task"] as const;
export type AttachmentParentKind = (typeof ATTACHMENT_PARENTS)[number];
export type AttachmentParent = { kind: AttachmentParentKind; id: string };

/**
 * An attachment as pages get it. `copies` are the devices that have the file, the last seen first, which only the person
 * who attached it sees.
 */
export type AttachmentView = {
  id: string;
  name: string;
  type: string;
  size: number;
  checksum: string;
  user: { id: string; name: string | null };
  copies: { deviceId: string; deviceName: string; seenAt: string | Date }[];
};

/** A new attachment, as the device that has the file sends it. */
export type NewAttachment = {
  id: string;
  parent: AttachmentParent;
  name: string;
  type: string;
  size: number;
  checksum: string;
  deviceId: string;
};

/**
 * What a device hears back about the files it holds: which no longer exist, so it drops them, and which no other device
 * has, of those seen in the last COPY_COUNTS_DAYS.
 */
export type HeldAnswer = { gone: string[]; onlyHere: { id: string; name: string }[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const MIME_TYPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;

/** An attachment's or a device's ID: a UUID, as `crypto.randomUUID()` makes them. */
export function isAttachmentId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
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

/** Why a file can't be attached, in words for the person, or null when it can. `attached` is how many the item has already. */
export function attachmentRefusal(file: { name: string; size: number }, attached: number) {
  if (attached >= ATTACHMENTS_PER_ITEM) return `There's room for ${ATTACHMENTS_PER_ITEM} files here, so “${file.name}” wasn't attached.`;
  if (file.size === 0) return `“${file.name}” is empty, so it wasn't attached.`;
  if (file.size > ATTACHMENT_MAX_BYTES) return `“${file.name}” is over 1 GB, the biggest file that can be attached.`;
  return null;
}

/** A new attachment from a request's body, cleaned, or null when it isn't one. */
export function readNewAttachment(body: unknown): NewAttachment | null {
  if (!body || typeof body !== "object") return null;
  const { id, parent, name, type, size, checksum, deviceId } = body as Record<string, unknown>;
  const { kind, id: parentId } = (parent && typeof parent === "object" ? parent : {}) as Record<string, unknown>;
  if (!isAttachmentId(id) || !isAttachmentId(deviceId)) return null;
  if (!ATTACHMENT_PARENTS.includes(kind as AttachmentParentKind) || typeof parentId !== "string" || !parentId) return null;
  if (typeof name !== "string" || typeof checksum !== "string" || !CHECKSUM.test(checksum)) return null;
  if (!Number.isSafeInteger(size) || (size as number) < 1 || (size as number) > ATTACHMENT_MAX_BYTES) return null;
  const mimeType = typeof type === "string" ? type.toLowerCase().split(";")[0].trim() : "";
  return {
    id,
    parent: { kind: kind as AttachmentParentKind, id: parentId },
    name: cleanAttachmentName(name),
    type: mimeType.length <= 100 && MIME_TYPE.test(mimeType) ? mimeType : "application/octet-stream",
    size: size as number,
    checksum,
    deviceId,
  };
}

/** What a device says it holds, each file once, or null when the body isn't that. */
export function readHeld(body: unknown): { deviceId: string; held: string[] } | null {
  if (!body || typeof body !== "object") return null;
  const { deviceId, held } = body as Record<string, unknown>;
  if (!isAttachmentId(deviceId) || !Array.isArray(held) || held.length > HELD_MAX || !held.every(isAttachmentId)) return null;
  return { deviceId, held: [...new Set(held)] };
}
