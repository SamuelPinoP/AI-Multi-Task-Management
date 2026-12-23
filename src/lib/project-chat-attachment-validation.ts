// Which files can be attached, how big they can be and what they're called. The project chat, notes and tasks (#743) share
// these rules, and so do the browser and the server, so this file has no Node or browser-only APIs.
import { fileExtension, shownType } from "@/lib/attachments/display";

export const STANDARD_FILE_SIZE_LIMIT = 10 * 1024 * 1024;
export const VIDEO_FILE_SIZE_LIMIT = 100 * 1024 * 1024;
export const MAX_FILES_PER_MESSAGE = 5;

const ALLOWED_EXTENSIONS = new Set([
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt",
  ".csv", ".json", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4",
  ".mov", ".webm", ".m4v", ".zip",
]);

const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);

/** For a file picker's `accept`. With it, an iPhone turns its photos into JPEGs as they're picked. */
export const ACCEPTED_FILE_TYPES = [...ALLOWED_EXTENSIONS].join(",");

export function sanitizeAttachmentName(name: string) {
  return (
    (name.split("/").pop() ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[^\p{L}\p{N}._()\- ]/gu, "-")
      .trim()
      .slice(0, 180) || "attachment"
  );
}

export function isVideoAttachment(file: Pick<File, "name" | "type">) {
  return VIDEO_EXTENSIONS.has(fileExtension(file.name));
}

/** Derive a safe server-trusted content type from the validated extension. */
export function attachmentContentType(file: Pick<File, "name">) {
  return shownType("", file.name);
}

export function attachmentSizeLimit(file: Pick<File, "name" | "type">) {
  return isVideoAttachment(file) ? VIDEO_FILE_SIZE_LIMIT : STANDARD_FILE_SIZE_LIMIT;
}

export type AttachmentValidationError = "invalid-type" | "unsafe-name" | "too-large";

export function validateProjectChatAttachment(
  file: Pick<File, "name" | "type" | "size">,
): AttachmentValidationError | null {
  if (!file.name || file.name.includes("/") || /[\u0000-\u001f\u007f]/.test(file.name)) {
    return "unsafe-name";
  }

  const extension = fileExtension(file.name);
  if (!extension || !ALLOWED_EXTENSIONS.has(extension)) return "invalid-type";
  if (file.size > attachmentSizeLimit(file)) return "too-large";
  return null;
}

export function formatAttachmentSize(size: number) {
  return `${size / (1024 * 1024)} MB`;
}

/** Why these files can't go in one message, in words for the person, or null when they can. `total` also counts files that were sent before. */
export function attachmentsRefusal(files: Pick<File, "name" | "type" | "size">[], total = files.length) {
  if (total > MAX_FILES_PER_MESSAGE) return `Please attach ${MAX_FILES_PER_MESSAGE} files or fewer per message.`;
  const tooLarge = files.find((file) => validateProjectChatAttachment(file) === "too-large");
  if (tooLarge) {
    return `${tooLarge.name} is ${formatAttachmentSize(tooLarge.size)} and exceeds the ${formatAttachmentSize(attachmentSizeLimit(tooLarge))} limit for this file type.`;
  }
  const notAllowed = files.find((file) => validateProjectChatAttachment(file));
  return notAllowed ? `${notAllowed.name} is not an allowed attachment type.` : null;
}
