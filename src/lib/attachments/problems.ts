// Why a file didn't get from one device to another, and what the person can do about it (#743).
import type { AttachmentView } from "@/lib/attachments/core";

export type FileProblemReason =
  /** This browser can't keep files or connect to another device. */
  | "unsupported"
  /** This device can't reach AI Multi, or the devices can't find each other through it. */
  | "not-connected"
  /** No device with the file answered. */
  | "nobody"
  /** A device with the file answered, but no direct connection between the two worked. */
  | "unreachable"
  /** The connection ended before the whole file arrived. */
  | "lost"
  /** What arrived isn't the file that was attached. */
  | "damaged"
  /** No room on this device. */
  | "full"
  /** The file someone picked can't be read, as a folder dropped on the page can't. */
  | "unreadable"
  /** The person stopped it. */
  | "cancelled"
  | "unknown";

export class FileProblem extends Error {
  constructor(readonly reason: FileProblemReason) {
    super(reason);
    this.name = "FileProblem";
  }
}

/** Any error as a file's problem. Storage says it's full in a way of its own. */
export function fileProblem(error: unknown): FileProblem {
  if (error instanceof FileProblem) return error;
  const name = (error as { name?: unknown } | null)?.name;
  return new FileProblem(name === "QuotaExceededError" ? "full" : name === "AbortError" ? "cancelled" : "unknown");
}

/** The devices that have a file besides this one, as words: "Chrome on Windows and Safari on iPhone". Null when none does. */
export function otherDevices(attachment: Pick<AttachmentView, "copies">, deviceId: string | null, joinedWith: "and" | "or" = "and") {
  const names = new Set(attachment.copies.filter((copy) => copy.deviceId !== deviceId).map((copy) => copy.deviceName));
  if (names.size === 0) return null;
  return new Intl.ListFormat("en", { type: joinedWith === "and" ? "conjunction" : "disjunction" }).format(names);
}

/** What to tell the person about it, or null when they stopped it themselves. */
export function problemText(reason: FileProblemReason, attachment: Pick<AttachmentView, "name" | "copies">, deviceId: string | null) {
  const { name } = attachment;
  const others = otherDevices(attachment, deviceId, "or");
  switch (reason) {
    case "unsupported":
      return `This browser can't keep files, so it can't open “${name}”. Update it, or use another browser.`;
    case "not-connected":
      return `This device couldn't reach your other devices to get “${name}”. Check its connection, then try again.`;
    case "nobody":
      return others ? `“${name}” is on ${others}, which can't be reached now. Open AI Multi there, then try again.` : `None of your devices has “${name}” any more.`;
    case "unreachable":
      return `Your devices found each other but couldn't connect to pass “${name}”. Put both on the same Wi-Fi, then try again.`;
    case "lost":
      return `The connection was lost while getting “${name}”. Try again, and it continues from there.`;
    case "damaged":
      return `“${name}” arrived damaged, so it wasn't kept. Try again.`;
    case "full":
      return `There's no room for “${name}” in this browser. Free some space on this device, then try again.`;
    case "unreadable":
      return `“${name}” couldn't be read. To attach what's in a folder, pick the files themselves.`;
    case "cancelled":
      return null;
    default:
      return `Something went wrong with “${name}”. Try again.`;
  }
}
