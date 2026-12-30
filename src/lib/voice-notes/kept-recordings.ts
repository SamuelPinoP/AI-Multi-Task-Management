// The recordings made in this browser that AI Multi doesn't have yet (#784), in a database of their own per account: a
// recording is kept here before anything else happens to it, and goes once it's attached to its note, as a file like any
// other (device-files.ts). So a lost connection or a closed page loses none.
import { saveLastCheckIn } from "@/lib/attachments/last-check-in";
import type { RecordingWords } from "@/lib/attachments/recordings";
import { getPageUserId } from "@/lib/page-user";

export type KeptRecording = {
  id: string;
  noteId: string;
  /** For a note that AI Multi doesn't have yet either, the project it starts in ("" is none). */
  newIn: string | null;
  /** The file's name. */
  name: string;
  sound: Blob;
  seconds: number;
  madeAt: string;
  words: RecordingWords;
  /** Why AI Multi doesn't take it, in words for the person. It stays here then. */
  refusal: string | null;
};

const DATABASE_PREFIX = "ai-multi-recordings:";
const RECORDINGS = "recordings";

const request = <T>(asked: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
  });

/** Does some work with the recordings in one go, then lets go of the database: it's used seldom, and logging out deletes it. */
async function inOneGo<T>(work: (recordings: IDBObjectStore) => Promise<T>): Promise<T> {
  const opening = indexedDB.open(DATABASE_PREFIX + getPageUserId(), 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(RECORDINGS, { keyPath: "id" });
  const database = await request(opening);
  try {
    const transaction = database.transaction(RECORDINGS, "readwrite");
    const recordings = transaction.objectStore(RECORDINGS);
    const [[answer, count]] = await Promise.all([
      work(recordings).then(async (answer) => [answer, await request(recordings.count())] as const),
      new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        // A full disk says so here.
        transaction.onabort = () => reject(transaction.error);
      }),
    ]);
    // Every page knows at once whether there's something to send.
    saveLastCheckIn({ recordings: count });
    return answer;
  } finally {
    database.close();
  }
}

/** All of them, the oldest first. */
export async function keptRecordings() {
  const all = await inOneGo((recordings) => request(recordings.getAll() as IDBRequest<KeptRecording[]>));
  return all.sort((a, b) => a.madeAt.localeCompare(b.madeAt));
}

export async function keepRecording(recording: KeptRecording) {
  await inOneGo((recordings) => request(recordings.put(recording)));
}

/** Changes one that's still here. Answers with it as it is now, or null when it's gone. */
export function changeKept(id: string, change: Partial<KeptRecording> = {}) {
  return inOneGo(async (recordings) => {
    const kept = await request(recordings.get(id) as IDBRequest<KeptRecording | undefined>);
    if (!kept) return null;
    const next = { ...kept, ...change };
    await request(recordings.put(next));
    return next;
  });
}

export async function dropKept(id: string) {
  await inOneGo((recordings) => request(recordings.delete(id)));
}

/** Deletes all of this account's, as when logging out. */
export async function deleteKeptRecordings() {
  await request(indexedDB.deleteDatabase(DATABASE_PREFIX + getPageUserId()));
}
