// Why something didn't work out with an attached file, in words for the person (#743).

export type FileProblemReason =
  /** This browser can't keep files. */
  | "unsupported"
  /** No room on this device. */
  | "full"
  /** The file someone picked can't be read, as a folder dropped on the page can't. */
  | "unreadable"
  /** What arrived isn't the file that was attached, or the cloud hasn't got it after all. */
  | "damaged"
  /** It didn't arrive, or only in part. */
  | "lost"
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
  return new FileProblem((error as { name?: unknown } | null)?.name === "QuotaExceededError" ? "full" : "unknown");
}

export function problemText(reason: FileProblemReason, name: string) {
  switch (reason) {
    case "unsupported":
      return `This browser can't keep “${name}”. Update it, or use another browser.`;
    case "full":
      return `There's no room for “${name}” in this browser. Free some space on this device, then try again.`;
    case "unreadable":
      return `“${name}” couldn't be read. To attach what's in a folder, pick the files themselves.`;
    default:
      return `Something went wrong with “${name}”. Try again.`;
  }
}
