import "server-only";

// Where attached files wait for the devices that need them (#743): in the R2 bucket, which devices reach with links
// signed for one file and a few minutes, so the bytes never pass through the app. Which files wait, and for whom, is
// in mailbox.ts.
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkS3Upload, deleteS3File, projectChatS3Target, signS3Download, signS3Upload, type S3Target } from "@/lib/project-chat-storage";

/** The bucket's folder for them. Its lifecycle rule deletes whatever is a week old (docs/aws-s3-storage.md). */
const WAITING_FILES_PREFIX = "waiting-files/";
/** Every waiting file is stored as plain bytes, so nothing but the devices needs to know what it is. */
const WAITING_FILE_TYPE = "application/octet-stream";
/** How long the local folder's links count as working, like the bucket's. */
const LOCAL_LINK_SECONDS = 600;

type WaitingFileBytes = { key: string; attachmentId: string; size: number };

export type WaitingFileStore = {
  /** For how many seconds a link works. */
  linkSeconds: number;
  /** Where to PUT a file's bytes, with the headers to send along. */
  uploadLink(file: WaitingFileBytes): Promise<{ url: string; headers: Record<string, string> }>;
  downloadLink(file: Pick<WaitingFileBytes, "key" | "attachmentId">): Promise<string>;
  /** Whether all of a file is there. */
  hasArrived(file: WaitingFileBytes): Promise<boolean>;
  remove(key: string): Promise<void>;
};

/** Where an attachment waits in the bucket. */
export function waitingFileKey(attachmentId: string) {
  return `${WAITING_FILES_PREFIX}${attachmentId}`;
}

function bucketStore(target: S3Target): WaitingFileStore {
  return {
    linkSeconds: target.expiresIn,
    async uploadLink({ key, size }) {
      return { url: await signS3Upload(target, { key, type: WAITING_FILE_TYPE, size }), headers: { "Content-Type": WAITING_FILE_TYPE } };
    },
    downloadLink: ({ key }) => signS3Download(target, key),
    async hasArrived({ key, size }) {
      try {
        await checkS3Upload(target, { key, type: WAITING_FILE_TYPE, size });
        return true;
      } catch (error) {
        console.error("waiting_file_not_there", { error: error instanceof Error ? error.name : "UnknownError" });
        return false;
      }
    },
    remove: (key) => deleteS3File(target, key),
  };
}

function localPath(key: string) {
  return path.join(os.tmpdir(), "ai-multi-waiting-files", path.basename(key));
}

/** The same through the app itself (`/api/attachments/<id>/file`), so development and the e2e tests need no bucket. */
const folderStore: WaitingFileStore = {
  linkSeconds: LOCAL_LINK_SECONDS,
  uploadLink: async ({ attachmentId }) => ({ url: `/api/attachments/${attachmentId}/file`, headers: { "Content-Type": WAITING_FILE_TYPE } }),
  downloadLink: async ({ attachmentId }) => `/api/attachments/${attachmentId}/file`,
  hasArrived: async ({ key, size }) => (await stat(localPath(key)).catch(() => null))?.size === size,
  remove: (key) => rm(localPath(key), { force: true }),
};

/** The local folder's bytes, for the route that stands in for the bucket. */
export const localWaitingFiles = {
  async write(key: string, bytes: Uint8Array) {
    const file = localPath(key);
    await mkdir(path.dirname(file), { recursive: true });
    // Written, then renamed, so nobody reads half a file.
    await writeFile(`${file}.partial`, bytes);
    await rename(`${file}.partial`, file);
  },
  read: (key: string) => readFile(localPath(key)).catch(() => null),
};

/**
 * The bucket when it's configured, as in production; nowhere on a Vercel deployment without one, or on a preview with a
 * database of its own, which must not write to production's bucket; a temporary folder anywhere else. With nowhere to
 * wait, a file stays on the device it was added on, as when there's no room.
 */
export function findWaitingFileStore(): WaitingFileStore | null {
  const previewDatabase = process.env.VERCEL_ENV === "preview" && Boolean(process.env.PREVIEW_DATABASE_URL?.trim());
  const target = previewDatabase ? null : projectChatS3Target();
  if (target) return bucketStore(target);
  return process.env.VERCEL ? null : folderStore;
}

let foundStore: WaitingFileStore | null | undefined;

/** Where files wait, found once: it doesn't change while the server runs. */
export function waitingFileStore() {
  if (foundStore === undefined) foundStore = findWaitingFileStore();
  return foundStore;
}

/** Whether files wait in the local folder, so the app serves them itself. */
export function waitsInFolder() {
  return waitingFileStore() === folderStore;
}
