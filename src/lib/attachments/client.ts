// Everything a page does with attached files (#743), whatever they're attached to: attach one, get one from another
// device, show it, remove it here or delete it everywhere. Picking, dropping and pasting all end in `attachFile()`,
// and every place that shows attachments gets them from here, through <Attachments>
// (src/components/attachments/attachments.tsx). The README's "Attachments" has the whole picture.
import { useEffect, useSyncExternalStore } from "react";
import { fileChecksum } from "@/lib/attachments/checksum";
import { cleanAttachmentName, HELD_MAX, type AttachmentParent, type AttachmentView, type HeldAnswer } from "@/lib/attachments/core";
import { filesInFolder, finishFile, openFile, removeAllFiles, removeFile, writeFileFrom } from "@/lib/attachments/device-files";
import { deviceIndex, forgetDeviceIndex, saveDeviceIndex, useDeviceIndex } from "@/lib/attachments/device-index";
import { shownType } from "@/lib/attachments/display";
import { answerDevices, connectToHolder } from "@/lib/attachments/peers";
import { FileProblem, fileProblem, type FileProblemReason } from "@/lib/attachments/problems";
import { receiveFile } from "@/lib/attachments/transfer";
import { needLiveUpdates } from "@/lib/live-updates";
import { getPageUserId } from "@/lib/page-user";

const DAY_MS = 24 * 60 * 60_000;
/** Half a file left this long isn't coming any more. */
const ABANDONED_MS = 7 * DAY_MS;
const REQUEST_WITHIN_MS = 20_000;
/** How often a file on its way redraws its progress. */
const PROGRESS_EVERY_MS = 200;

/** A request AI Multi refused, or that never got there, in words for the person. */
export class RequestProblem extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = "RequestProblem";
  }
}

/** Asks AI Multi something about attachments. Asking twice does no harm, so one that gets lost on the way is asked again. */
async function ask<T>(method: "POST" | "DELETE", address: string, body?: unknown): Promise<T> {
  const send = () =>
    fetch(address, {
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_WITHIN_MS),
    });
  let response: Response;
  try {
    response = await send().catch(send);
  } catch {
    throw new RequestProblem("Couldn't reach AI Multi. Check your connection, then try again.");
  }
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new RequestProblem(answer?.error ?? "Something went wrong. Try again.", response.status);
  return answer;
}

/** One tab at a time changes what this browser holds and tells AI Multi, so what it's told is never out of date. */
async function oneTabAtATime<T>(change: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(`ai-multi-files:${getPageUserId()}`, change);
}

export function isHere(id: string) {
  return deviceIndex().ids.includes(id);
}

// These three change what this browser holds, so they run in `oneTabAtATime()`.

/** Keeps a whole file. From then on this browser gives it to the person's other devices. */
async function hold(id: string) {
  await finishFile(id);
  if (!isHere(id)) saveDeviceIndex({ ids: [...deviceIndex().ids, id] });
  needLiveUpdates("files", { whileHidden: true });
}

/** Lets a file go, whole or not. One that another tab is still writing is left for `sayWhatIsHeld()` to tidy. */
async function letGo(id: string) {
  if (isHere(id)) saveDeviceIndex({ ids: deviceIndex().ids.filter((held) => held !== id) });
  closeUrl(id);
  await removeFile(id).catch(() => undefined);
}

/**
 * Tells AI Multi which files this browser holds, and drops the ones deleted from another device. Answers which of them
 * no other device has. `tidy` first makes the list again from the storage, and clears out halves of files.
 */
async function sayWhatIsHeld({ tidy = false } = {}) {
  if (tidy) {
    const { whole, unfinished } = await filesInFolder();
    for (const [id, writtenAt] of unfinished) if (Date.now() - writtenAt > ABANDONED_MS) await letGo(id);
    saveDeviceIndex({ ids: [...whole] });
  }
  const { deviceId, ids } = deviceIndex();
  const { gone, onlyHere } = await ask<HeldAnswer>("POST", "/api/attachments/copies", { deviceId, held: ids.slice(0, HELD_MAX) });
  for (const id of gone) await letGo(id);
  saveDeviceIndex({ checkedAt: Date.now() });
  return onlyHere;
}

// ---------------------------------------------------------------------------
// Files on their way

/** A file being got from another device, with how much of it is here from 0 to 1, or why it didn't come. */
export type FileActivity = { progress: number | null; problem: null } | { progress: null; problem: FileProblemReason };

const NO_ACTIVITY: ReadonlyMap<string, FileActivity> = new Map();
const NO_URLS: ReadonlyMap<string, string> = new Map();
let activity = NO_ACTIVITY;
let urls = NO_URLS;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function withEntry<T>(map: ReadonlyMap<string, T>, id: string, value: T | null): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value === null) next.delete(id);
  else next.set(id, value);
  return next;
}

function show(id: string, now: FileActivity | null) {
  activity = withEntry(activity, id, now);
  for (const listener of [...listeners]) listener();
}

const coming = new Map<string, { stop: AbortController; done: Promise<boolean> }>();

async function receive({ id, size, checksum }: AttachmentView, signal: AbortSignal) {
  // One tab gets a given file; another that wants it meanwhile waits, and finds it here.
  await navigator.locks.request(`ai-multi-file:${id}`, { signal }, async () => {
    if (isHere(id)) return;
    // From here on this browser has something to tidy, should the file never be finished.
    await oneTabAtATime(async () => saveDeviceIndex({}));
    let from = (await openFile(id))?.size ?? 0;
    if (from > size) from = 0;
    if (from < size) {
      needLiveUpdates(`getting ${id}`, { whileHidden: true });
      const channel = await connectToHolder(id, signal);
      const file = await writeFileFrom(id, from);
      let shownAt = 0;
      const onProgress = (stored: number) => {
        if (Date.now() - shownAt < PROGRESS_EVERY_MS) return;
        shownAt = Date.now();
        show(id, { progress: stored / size, problem: null });
      };
      show(id, { progress: from / size, problem: null });
      try {
        await receiveFile(channel, { id, size, from }, file.write, { onProgress, signal });
      } finally {
        channel.close();
        // What arrived before a broken connection stays, and the next try continues after it.
        await file.close();
      }
    }
    show(id, { progress: 1, problem: null });
    const file = await openFile(id);
    if (!file || file.size !== size || (await fileChecksum(file)) !== checksum) {
      await removeFile(id);
      throw new FileProblem("damaged");
    }
    await oneTabAtATime(async () => {
      await hold(id);
      // The file is here either way; the record is put right the next time it's told.
      await sayWhatIsHeld().catch(() => undefined);
    });
  });
}

/**
 * Gets a file from another of the person's devices, unless it's here already. It carries on when the note or task is
 * closed. Resolves with whether it's here; `useFileActivity()` says how it's going, and why it isn't.
 */
export function getFile(attachment: AttachmentView): Promise<boolean> {
  const { id } = attachment;
  const already = coming.get(id);
  if (already) return already.done;
  const stop = new AbortController();
  show(id, { progress: null, problem: null });
  const done = receive(attachment, stop.signal).then(
    () => {
      show(id, null);
      return true;
    },
    async (error: unknown) => {
      const { reason } = stop.signal.aborted ? new FileProblem("cancelled") : fileProblem(error);
      if (reason === "unknown") console.error("Getting an attached file failed:", error);
      // Half a file only takes up the room there isn't.
      if (reason === "full") await oneTabAtATime(() => letGo(id));
      show(id, reason === "cancelled" ? null : { progress: null, problem: reason });
      return false;
    },
  );
  coming.set(id, { stop, done });
  void done.finally(() => {
    coming.delete(id);
    needLiveUpdates(`getting ${id}`, null);
  });
  void navigator.storage?.persist?.();
  return done;
}

/** Stops getting a file. What has arrived stays for the next try. */
export function stopGettingFile(id: string) {
  coming.get(id)?.stop.abort();
}

/** Files on their way to this device and the ones that didn't make it, by attachment. */
export function useFileActivity() {
  return useSyncExternalStore(
    subscribe,
    () => activity,
    () => NO_ACTIVITY,
  );
}

// ---------------------------------------------------------------------------
// Showing files

const opening = new Set<string>();

function closeUrl(id: string) {
  const url = urls.get(id);
  if (!url) return;
  urls = withEntry(urls, id, null);
  for (const listener of [...listeners]) listener();
  URL.revokeObjectURL(url);
}

async function openUrl({ id, type, name }: AttachmentView) {
  if (urls.has(id) || opening.has(id)) return;
  opening.add(id);
  try {
    const file = await openFile(id);
    if (!file) {
      // The browser cleared it: the list and AI Multi hear so.
      await oneTabAtATime(() => sayWhatIsHeld({ tidy: true }));
      return;
    }
    // The type decides what the browser does with it, so it's one that can't run a script.
    urls = withEntry(urls, id, URL.createObjectURL(file.slice(0, file.size, shownType(type, name))));
    for (const listener of [...listeners]) listener();
  } catch {
    // It shows as a file that isn't here, and opening it tries again.
  } finally {
    opening.delete(id);
  }
}

/** Addresses to show the attachments that are on this device from, once each is opened. They're this page's alone. */
export function useFileUrls(attachments: readonly AttachmentView[]) {
  const { ids } = useDeviceIndex();
  useEffect(() => {
    // Another tab removed these.
    for (const id of [...urls.keys()]) if (!ids.includes(id)) closeUrl(id);
    for (const attachment of attachments) if (ids.includes(attachment.id)) void openUrl(attachment);
  }, [attachments, ids]);
  return useSyncExternalStore(
    subscribe,
    () => urls,
    () => NO_URLS,
  );
}

// ---------------------------------------------------------------------------
// Attaching, removing and deleting

/** Keeps a file in this browser and attaches it to a note or a task, as the attachment `id`. Every way of adding a file ends here. */
export async function attachFile(id: string, parent: AttachmentParent, file: File): Promise<AttachmentView> {
  try {
    await file
      .slice(0, 1)
      .arrayBuffer()
      .catch(() => {
        throw new FileProblem("unreadable");
      });
    const kept = await writeFileFrom(id, 0);
    try {
      await kept.write(file);
    } finally {
      await kept.close();
    }
    const checksum = await fileChecksum(file);
    // Asks the browser not to clear this site's files by itself when the disk fills up.
    void navigator.storage.persist?.();
    const attachment = await oneTabAtATime(async () => {
      // Kept first: a page that closes now leaves a file AI Multi will say it doesn't know, never one it lost.
      await hold(id);
      const name = cleanAttachmentName(file.name);
      return ask<AttachmentView>("POST", "/api/attachments", { id, parent, name, type: file.type, size: file.size, checksum, deviceId: deviceIndex().deviceId });
    });
    // Ready to be shown at once.
    await openUrl(attachment);
    return attachment;
  } catch (error) {
    await oneTabAtATime(() => letGo(id));
    throw error;
  }
}

/** Removes a file from this device only: the person's others keep theirs, and it can be got from them again. */
export function removeFromDevice(id: string) {
  return oneTabAtATime(async () => {
    await letGo(id);
    await sayWhatIsHeld().catch(() => undefined);
  });
}

/** Deletes an attachment everywhere: here now, and on the person's other devices when each next says what it holds. */
export async function deleteAttachment(id: string) {
  try {
    await ask("DELETE", `/api/attachments/${id}`);
  } catch (error) {
    // Deleted from another device already.
    if (!(error instanceof RequestProblem && error.status === 404)) throw error;
  }
  stopGettingFile(id);
  await coming.get(id)?.done;
  await oneTabAtATime(() => letGo(id));
}

/**
 * Runs on every page of a browser that keeps files for the account (on-every-page.ts starts it): answers the person's
 * other devices when they open one that's here, and once a day tells AI Multi what is. Returns the stop.
 */
export function shareFiles() {
  if (deviceIndex().ids.length > 0) needLiveUpdates("files", { whileHidden: true });
  const stop = answerDevices({ has: isHere, open: openFile });
  const isDue = () => Date.now() - deviceIndex().checkedAt > DAY_MS;
  const checkIfDue = () => {
    if (!isDue()) return;
    void oneTabAtATime(async () => {
      if (isDue()) await sayWhatIsHeld({ tidy: true });
    }).catch(() => undefined);
  };
  checkIfDue();
  // A page left open for days checks when it's come back to.
  document.addEventListener("visibilitychange", checkIfDue);
  return () => {
    document.removeEventListener("visibilitychange", checkIfDue);
    stop();
    needLiveUpdates("files", null);
  };
}

/** The files no other device has, to warn about before they leave this one. */
export function filesOnlyHere() {
  return oneTabAtATime(() => sayWhatIsHeld());
}

/** Deletes all of this account's files from this browser, as when logging out, and tells AI Multi it has none any more. */
export async function removeAllFromDevice() {
  // A file that's being written can't be deleted.
  await Promise.all(
    [...coming.values()].map(({ stop, done }) => {
      stop.abort();
      return done;
    }),
  );
  await oneTabAtATime(async () => {
    const { deviceId } = deviceIndex();
    for (const id of [...urls.keys()]) closeUrl(id);
    await Promise.all([deviceId ? ask("POST", "/api/attachments/copies", { deviceId, held: [] }).catch(() => undefined) : null, removeAllFiles()]);
    forgetDeviceIndex();
  });
}

/** Deletes what a guest left in this browser (`forgottenGuests()`). */
export async function removeFilesOf(userId: string) {
  await removeAllFiles(userId);
  forgetDeviceIndex(userId);
}
