// The attached files themselves, in this browser's private storage (OPFS): a folder per account that only this site can
// read (#743). Browsers keep it until the site's data is cleared. A file that isn't whole yet has an empty file beside
// it that says so, so what counts as kept is always known from the folder alone.
import { FileProblem } from "@/lib/attachments/problems";
import { getPageUserId } from "@/lib/page-user";

const FOLDER = "attachments";
const UNFINISHED = ".part";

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

/** An account's folder, the page's unless another is given, or null when there isn't one yet. */
async function folder(create: true): Promise<FileSystemDirectoryHandle>;
async function folder(create: false, userId?: string): Promise<FileSystemDirectoryHandle | null>;
async function folder(create: boolean, userId = getPageUserId()) {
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

/** Opens the file `id` for writing after its first `from` bytes. What's written is there once it's closed, unfinished until `finishFile()`. */
export async function writeFileFrom(id: string, from: number) {
  const own = await folder(true);
  await own.getFileHandle(id + UNFINISHED, { create: true });
  const file = await (await own.getFileHandle(id, { create: true })).createWritable({ keepExistingData: from > 0 });
  if (from > 0) {
    await file.truncate(from);
    await file.seek(from);
  }
  return { write: (bytes: Blob) => file.write(bytes), close: () => file.close() };
}

async function removeEntry(name: string, userId?: string) {
  try {
    await (await folder(false, userId))?.removeEntry(name);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** The file `id` is whole and checked: from now on it counts as kept. */
export async function finishFile(id: string) {
  await removeEntry(id + UNFINISHED);
}

/** Deletes a file, whole or not. One that's being written, in another tab, can't be. */
export async function removeFile(id: string, userId?: string) {
  await removeEntry(id, userId);
  await removeEntry(id + UNFINISHED, userId);
}

/** The files in an account's folder: the whole ones, and the unfinished with when each was last written. */
export async function filesInFolder(userId?: string) {
  const written = new Map<string, number>();
  const entries = (await folder(false, userId)) as (FileSystemDirectoryHandle & AsyncIterable<[string, FileSystemHandle]>) | null;
  for await (const [name, handle] of entries ?? []) {
    if (handle.kind === "file") written.set(name, (await (handle as FileSystemFileHandle).getFile()).lastModified);
  }
  const whole = new Set<string>();
  const unfinished = new Map<string, number>();
  for (const [name, at] of written) {
    const id = name.endsWith(UNFINISHED) ? name.slice(0, -UNFINISHED.length) : name;
    if (written.has(id + UNFINISHED)) unfinished.set(id, Math.max(at, unfinished.get(id) ?? 0));
    else whole.add(id);
  }
  return { whole, unfinished };
}

/** Deletes every file in an account's folder, but one that another tab is writing. */
export async function removeAllFiles(userId?: string) {
  const { whole, unfinished } = await filesInFolder(userId);
  for (const id of [...whole, ...unfinished.keys()]) await removeFile(id, userId).catch(() => undefined);
}
