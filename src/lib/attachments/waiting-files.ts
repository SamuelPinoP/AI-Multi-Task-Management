import "server-only";

// Where attached files wait for the devices that need them (#743): in the R2 bucket, which devices reach with links
// signed for one file and a few minutes, so the bytes never pass through the app. Which files wait, and for whom, is
// in mailbox.ts.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkS3Upload, deleteS3File, projectChatS3Target, signS3Download, signS3Upload, type S3Target } from "@/lib/project-chat-storage";

/** The bucket's folder for them. Its lifecycle rule deletes whatever is a week old (docs/aws-s3-storage.md). */
const WAITING_FILES_PREFIX = "waiting-files/";
/** Every waiting file is stored as plain bytes, so nothing but the devices needs to know what it is. */
const WAITING_FILE_TYPE = "application/octet-stream";
/** How long the local folder's links work, as the bucket's do. */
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

/** What a link to the local folder is for: sending one file of so many bytes, or getting one, until `until`. */
type LocalLink = { method: "PUT" | "GET"; attachmentId: string; size: number; until: number };

// The key that signs them, for as long as the server runs: every route has the same one, also when development loads this
// file again.
const globalForLinks = globalThis as unknown as { waitingFilesKey?: Buffer };

function signLocalLink({ method, attachmentId, size, until }: LocalLink) {
  const key = (globalForLinks.waitingFilesKey ??= randomBytes(32));
  return createHmac("sha256", key).update(JSON.stringify([method, attachmentId, size, until])).digest("base64url");
}

function localLink(method: LocalLink["method"], attachmentId: string, size = 0) {
  const link = { method, attachmentId, size, until: Date.now() + LOCAL_LINK_SECONDS * 1000 };
  return `/api/attachments/${attachmentId}/file?${new URLSearchParams({ size: String(size), until: String(link.until), signature: signLocalLink(link) })}`;
}

/** The link a request came with, or null when AI Multi didn't sign it for this, or it's too late. */
export function readLocalLink(method: LocalLink["method"], attachmentId: string, address: string): LocalLink | null {
  const asked = new URL(address).searchParams;
  const link = { method, attachmentId, size: Number(asked.get("size")), until: Number(asked.get("until")) };
  const [signature, expected] = [asked.get("signature") ?? "", signLocalLink(link)].map((text) => Buffer.from(text));
  return signature.length === expected.length && timingSafeEqual(signature, expected) && link.until > Date.now() ? link : null;
}

/**
 * The same through the app itself (`/api/attachments/<id>/file`), so development and the e2e tests need no bucket. Its
 * links are signed too: whoever has one needs nothing else, as a phone does.
 */
const folderStore: WaitingFileStore = {
  linkSeconds: LOCAL_LINK_SECONDS,
  uploadLink: async ({ attachmentId, size }) => ({ url: localLink("PUT", attachmentId, size), headers: { "Content-Type": WAITING_FILE_TYPE } }),
  downloadLink: async ({ attachmentId }) => localLink("GET", attachmentId),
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
