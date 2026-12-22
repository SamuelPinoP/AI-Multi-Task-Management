// The attached files themselves, in this browser's private storage (#743): a database per account that only this site
// can read, in IndexedDB, which keeps a file on the disk and hands it back without loading it whole. A file is in it
// entirely or not at all, so whatever is there can be shown. It also remembers which files were removed here on purpose.
import { getPageUserId } from "@/lib/page-user";

const DATABASE_PREFIX = "ai-multi-files:";
const FILES = "files";
const REMOVED = "removed";

/** Whether this browser can keep files, check them, and take turns between its tabs. */
export function canKeepFiles() {
  return typeof indexedDB !== "undefined" && typeof navigator !== "undefined" && Boolean(navigator.locks && globalThis.crypto?.subtle);
}

let opened: { name: string; database: Promise<IDBDatabase> } | null = null;

function openDatabase() {
  const name = DATABASE_PREFIX + getPageUserId();
  if (opened?.name === name) return opened.database;
  const database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(REMOVED);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      // Another tab is logging out and deletes it.
      request.result.onversionchange = () => {
        request.result.close();
        opened = null;
      };
      request.result.onclose = () => {
        opened = null;
      };
      resolve(request.result);
    };
  });
  opened = { name, database };
  // Asked for again, it's tried again.
  database.catch(() => {
    opened = null;
  });
  return database;
}

/** Does some work in one go: all of it is saved, or none. `read` picks what to answer once it is. */
async function inOneGo<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore, removed: IDBObjectStore) => () => T): Promise<T> {
  const transaction = (await openDatabase()).transaction([FILES, REMOVED], mode);
  return new Promise<T>((resolve, reject) => {
    const read = work(transaction.objectStore(FILES), transaction.objectStore(REMOVED));
    transaction.oncomplete = () => resolve(read());
    // A full disk says so here.
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Which files are here, and which were removed from here. */
export function filesHere() {
  return inOneGo("readonly", (files, removed) => {
    const held = files.getAllKeys();
    const gone = removed.getAllKeys();
    return () => ({ held: held.result as string[], removed: gone.result as string[] });
  });
}

/** A file kept here, or null. It's read from the disk as it's used. */
export function readFile(id: string) {
  return inOneGo("readonly", (files) => {
    const file = files.get(id);
    return () => (file.result as Blob | undefined) ?? null;
  });
}

export function keepFile(id: string, file: Blob) {
  return inOneGo("readwrite", (files, removed) => {
    files.put(file, id);
    removed.delete(id);
    return () => undefined;
  });
}

/** Deletes files from here. `onPurpose` remembers that someone removed them, so they aren't brought back by themselves. */
export function dropFiles(ids: readonly string[], { onPurpose = false } = {}) {
  return inOneGo("readwrite", (files, removed) => {
    for (const id of ids) {
      files.delete(id);
      if (onPurpose) removed.put(true, id);
    }
    return () => undefined;
  });
}

/** Forgets that a file was removed from here: someone wants it back. */
export function wantBack(id: string) {
  return inOneGo("readwrite", (_files, removed) => {
    removed.delete(id);
    return () => undefined;
  });
}

/** Deletes everything this account keeps here. */
export async function deleteEverything() {
  const name = DATABASE_PREFIX + getPageUserId();
  (await opened?.database.catch(() => null))?.close();
  opened = null;
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
