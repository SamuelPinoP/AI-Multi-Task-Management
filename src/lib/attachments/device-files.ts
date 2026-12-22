// The attached files themselves, in this browser's private storage (OPFS): a folder per account that only this site can
// read (#743). Browsers keep it until the site's data is cleared.
import { FileProblem } from "@/lib/attachments/problems";
import { getPageUserId } from "@/lib/page-user";

const FOLDER = "attachments";

/** Whether this browser can keep files, and check them: Safari can from version 26, and Firefox not in private windows. */
export function canKeepFiles() {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof FileSystemFileHandle !== "undefined" &&
    "createWritable" in FileSystemFileHandle.prototype &&
    Boolean(navigator.locks && globalThis.crypto?.subtle)
  );
}

const isNotFound = (error: unknown) => (error as { name?: unknown } | null)?.name === "NotFoundError";

/** The page's account's folder, or null when there isn't one yet. */
async function folder(create: true): Promise<FileSystemDirectoryHandle>;
async function folder(create: false): Promise<FileSystemDirectoryHandle | null>;
async function folder(create: boolean) {
  const userId = getPageUserId();
  if (!userId || !canKeepFiles()) {
    if (create) throw new FileProblem("unsupported");
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await (await root.getDirectoryHandle(FOLDER, { create })).getDirectoryHandle(userId, { create });
  } catch (error) {
    if (!create && isNotFound(error)) return null;
    // A private window that has the API and refuses to use it.
    if ((error as { name?: unknown } | null)?.name === "SecurityError") throw new FileProblem("unsupported");
    throw error;
  }
}

/** The file stored under `id`, whole or not, or null. It's read from the disk as it's used, whatever its size. */
export async function openFile(id: string): Promise<File | null> {
  try {
    return (await (await (await folder(false))?.getFileHandle(id))?.getFile()) ?? null;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Opens the file `id` for writing after its first `from` bytes. What's written is there once it's closed. */
export async function writeFileFrom(id: string, from: number) {
  const handle = await (await folder(true)).getFileHandle(id, { create: true });
  const file = await handle.createWritable({ keepExistingData: from > 0 });
  if (from > 0) {
    await file.truncate(from);
    await file.seek(from);
  }
  return { write: (bytes: Blob) => file.write(bytes), close: () => file.close() };
}

export async function removeFile(id: string) {
  try {
    await (await folder(false))?.removeEntry(id);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** Every file in the account's folder, whole or not, with when it was last written. */
export async function filesInFolder() {
  const found = new Map<string, number>();
  const entries = (await folder(false)) as (FileSystemDirectoryHandle & AsyncIterable<[string, FileSystemHandle]>) | null;
  if (!entries) return found;
  for await (const [name, handle] of entries) {
    if (handle.kind === "file") found.set(name, (await (handle as FileSystemFileHandle).getFile()).lastModified);
  }
  return found;
}

/** Deletes the account's folder with everything in it. */
export async function removeAllFiles() {
  const userId = getPageUserId();
  if (!userId || !canKeepFiles()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await (await root.getDirectoryHandle(FOLDER)).removeEntry(userId, { recursive: true });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}
