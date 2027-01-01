// Keeps this browser's copies of the files attached to everything its person can see (#743), whatever they're attached
// to. It checks in with AI Multi when there may be something to do, and does what it's told: downloads files that wait
// in the cloud, sends the ones other devices need, and deletes those that are gone. Every place that shows attachments
// uses it through <Attachments> (src/components/attachments/attachments.tsx), and the app shell starts it on any page
// (on-every-page.ts). The README's "Attachments" has the whole picture.
import { useEffect, useSyncExternalStore } from "react";
import { fileChecksum } from "@/lib/attachments/checksum";
import { videosMayComeNow } from "@/lib/attachments/connection";
import { type AttachAnswer, type AttachmentParent, type AttachmentView, type CheckInAnswer, cleanAttachmentName, type SendLink } from "@/lib/attachments/core";
import { canKeepFiles, deleteEverything, dropFiles, filesHere, keepFile, readFile, wantBack } from "@/lib/attachments/device-files";
import { attachmentKind, shownType } from "@/lib/attachments/display";
import { checkInDueIn, forgetLastCheckIn, lastCheckIn, saveLastCheckIn } from "@/lib/attachments/last-check-in";
import { makePreview } from "@/lib/attachments/preview";
import { FileProblem, fileProblem } from "@/lib/attachments/problems";
import { type NewRecording, recordingType, type RecordingWords } from "@/lib/attachments/recordings";
import { getPageUserId } from "@/lib/page-user";
import { STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import { sendWithProgress } from "@/lib/send-with-progress";
import { isPageIdle } from "@/lib/use-page-activity";

const SECOND = 1_000;
const REQUEST_WITHIN_MS = 30 * SECOND;
/** A download nothing arrives of for this long is started again. */
const STALLED_MS = 30 * SECOND;
/** Files that arrive or are sent one after another are told together, this far apart. */
const GATHER_MS = 5 * SECOND;
/** When a page that closed in the middle is made good by another. */
const RESUME_MS = 60 * SECOND;
/** After failures one after another, of the check-in or of one file. */
const RETRY_MS = [5 * SECOND, 20 * SECOND, 60 * SECOND, 5 * 60 * SECOND];
/** How long to wait before asking again for a file on the screen that no device has sent yet, each time. */
const LOOK_AGAIN_MS = [10 * SECOND, 20 * SECOND, 40 * SECOND, 80 * SECOND, 3 * 60 * SECOND];
const NO_ROOM_MS = 5 * 60 * SECOND;
/** How long a page leaves the files alone once its person logs out: long enough for the session to have ended. */
const LOGGING_OUT_MS = 15 * SECOND;
/** How often a file on its way redraws its progress. */
const PROGRESS_EVERY_MS = 200;
/** How many downloads and uploads go at once. A big download goes alone, since all of it is in memory until it's checked. */
const GETS_AT_ONCE = 3;
const SENDS_AT_ONCE = 2;

/** A request AI Multi refused, with its answer, or one that never got there (status 0), in words for the person. */
export class RequestProblem extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly answer: unknown = null,
  ) {
    super(message);
    this.name = "RequestProblem";
  }
}

/** Asks AI Multi something about attachments. Asking twice does no harm, so one that gets lost on the way is asked again. */
async function ask<T>(method: "GET" | "POST" | "PATCH" | "DELETE", address: string, body?: unknown): Promise<T> {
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
  if (!response.ok || !answer) throw new RequestProblem(answer?.error ?? "Something went wrong. Try again.", response.status, answer);
  return answer;
}

/** One tab at a time changes what's here and tells AI Multi, so what it's told is never out of date. */
async function oneTabAtATime<T>(change: () => Promise<T>): Promise<T> {
  return await navigator.locks.request(`ai-multi-files:${getPageUserId()}`, change);
}

/** Runs what it's given in order, `most` at a time. */
function inTurns(most: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= most) await new Promise<void>((go) => waiting.push(go));
    running += 1;
    try {
      return await job();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

// ---------------------------------------------------------------------------
// What the page shows

/** Why a file on the screen isn't here, or isn't coming by itself. */
export type AwayReason = "waiting" | "gone" | "wifi" | "full" | "unreached" | "unsupported";

export type Files = {
  /** The files kept here. Null until this browser's storage has said. */
  held: ReadonlySet<string> | null;
  /** The files someone removed from here. */
  removed: ReadonlySet<string>;
  /** Files on their way here, with how much of each has arrived from 0 to 1, or null before anything has. */
  coming: ReadonlyMap<string, number | null>;
  /** Files on their way from here to the others. */
  going: ReadonlyMap<string, number>;
  away: ReadonlyMap<string, AwayReason>;
  /** Files here that others need and the cloud has no room for yet. */
  noRoom: ReadonlySet<string>;
  /** Addresses to show the files on the screen from. They're this page's alone. */
  urls: ReadonlyMap<string, string>;
};

const NOTHING: Files = { held: null, removed: new Set(), coming: new Map(), going: new Map(), away: new Map(), noRoom: new Set(), urls: new Map() };
let files = NOTHING;
const listeners = new Set<() => void>();

function show(change: Partial<Files>) {
  files = { ...files, ...change };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function withEntry<T>(map: ReadonlyMap<string, T>, id: string, value: T | undefined): ReadonlyMap<string, T> {
  const next = new Map(map);
  if (value === undefined) next.delete(id);
  else next.set(id, value);
  return next;
}

/** What each place that shows attachments has on the screen. */
const onScreen = new Map<object, readonly AttachmentView[]>();

function shownNow() {
  return [...new Map([...onScreen.values()].flat().map((attachment) => [attachment.id, attachment])).values()];
}

const opening = new Set<string>();

/** Opens the files on the screen that are here, and closes the ones that no longer are. */
async function openUrls() {
  const { held, urls } = files;
  for (const [id, url] of urls) {
    if (held?.has(id)) continue;
    show({ urls: withEntry(files.urls, id, undefined) });
    URL.revokeObjectURL(url);
  }
  await Promise.all(
    shownNow().map(async ({ id, type, name }) => {
      if (!held?.has(id) || files.urls.has(id) || opening.has(id)) return;
      opening.add(id);
      try {
        const file = await readFile(id);
        // The type decides what the browser does with it, so it's one that can't run a script.
        if (file) show({ urls: withEntry(files.urls, id, URL.createObjectURL(file.slice(0, file.size, shownType(type, name)))) });
      } finally {
        opening.delete(id);
      }
    }),
  );
}

/** How often this page's person has logged out, and when: what was under way before doesn't go on after. */
let logOuts = 0;
let loggedOutAt = -Infinity;

function loggingOut() {
  return Date.now() - loggedOutAt < LOGGING_OUT_MS;
}

/** Reads again what's here, after a change in this tab or another. */
async function readList() {
  if (loggingOut()) return;
  const before = logOuts;
  const { held, removed } = await filesHere();
  if (logOuts !== before) return;
  show({ held: new Set(held), removed: new Set(removed) });
  saveLastCheckIn({ files: held.length });
  await openUrls();
}

let channel: BroadcastChannel | null = null;

/** Hears of other tabs' changes. */
function tabs() {
  if (channel) return channel;
  channel = new BroadcastChannel("ai-multi-files");
  channel.onmessage = ({ data }: MessageEvent<{ userId: string | null; over: boolean }>) => {
    if (data.userId !== getPageUserId()) return;
    if (data.over) stopEverything();
    else if (files.held !== null) void readList().catch(() => undefined);
  };
  return channel;
}

/** What's here changed: this page shows it, and so do the browser's other tabs. */
async function changed() {
  tabs().postMessage({ userId: getPageUserId(), over: false });
  await readList();
}

// ---------------------------------------------------------------------------
// Checking in

/** What to tell AI Multi at the next check-in, besides what's here. */
const news = { sent: new Set<string>(), removed: new Set<string>(), damaged: new Set<string>() };
/** Whether files arrived since the last one. */
let unconfirmed = false;
/** Files someone asked for by hand: they come whatever the connection. */
const insisted = new Set<string>();
/** Files that didn't come out right, and how often: this page gives up on one after the second time. */
const wentWrong = new Map<string, number>();
/** Files that didn't make it here, or to the others: how often in a row, and when this page tries again. */
const setbacks = new Map<string, { times: number; until: number }>();
/** Files this page has attached, which it knows are whole. */
const attachedHere = new Set<string>();
/** The downloads and uploads under way. */
const gets = new Map<string, { stop: AbortController; done: Promise<void> }>();
const sends = new Map<string, AbortController>();
/** Why one of them is stopped for good: its attachment was deleted, or its person logged out. */
const NOT_NEEDED = "not needed";
let failures = 0;
let looks = 0;
let toldAt = 0;

function givenUp(id: string) {
  return (wentWrong.get(id) ?? 0) > 1 || files.away.get(id) === "full";
}

/** Tries a file again a while later, longer each time. */
function setBack(id: string) {
  const times = (setbacks.get(id)?.times ?? 0) + 1;
  const wait = RETRY_MS[Math.min(times, RETRY_MS.length) - 1];
  setbacks.set(id, { times, until: Date.now() + wait });
  soon(wait);
}

/** How many milliseconds a file still waits to be tried again. A second more or less doesn't matter, and timers can be early. */
function waitsFor(id: string) {
  const left = (setbacks.get(id)?.until ?? 0) - Date.now();
  return left < SECOND || insisted.has(id) ? 0 : left;
}

/** The files to ask for: the ones on the screen, and those asked for by hand, that aren't here or coming. */
function wantedNow() {
  const ids = new Set([...shownNow().map(({ id }) => id), ...insisted]);
  return [...ids].filter((id) => !files.held?.has(id) && !files.removed.has(id) && !gets.has(id) && (insisted.has(id) || !givenUp(id)));
}

let timer: ReturnType<typeof setTimeout> | undefined;
let dueAt = Infinity;
let missed = false;

/** Checks in within `ms`, unless it's due sooner already. */
function soon(ms: number) {
  if (loggingOut() || Date.now() + ms >= dueAt) return;
  dueAt = Date.now() + ms;
  clearTimeout(timer);
  timer = setTimeout(() => {
    dueAt = Infinity;
    // Nobody is looking, and there's nothing to tell: it waits for them.
    if ((document.hidden || isPageIdle()) && !unconfirmed && !news.sent.size && !news.damaged.size) missed = true;
    else void checkInNow();
  }, ms);
}

function catchUpOnMissed() {
  if (!missed || document.hidden || loggingOut()) return;
  missed = false;
  void checkInNow();
}

let started = false;

/** Listens for people coming back, and for the connection. */
function start() {
  if (started) return;
  started = true;
  tabs();
  for (const type of ["visibilitychange", "pointerdown", "keydown"]) document.addEventListener(type, catchUpOnMissed);
  window.addEventListener("online", () => {
    if (failures === 0 && setbacks.size === 0) return;
    setbacks.clear();
    void checkInNow();
  });
}

let current: Promise<unknown> | null = null;
let next: Promise<RequestProblem | null> | null = null;

/**
 * Checks in, once a check-in that's under way is over: that one may have started before what this one is for. Resolves
 * with what went wrong, if anything did. With the pages' `version`, it's left out when another tab has just done it.
 */
function checkInNow(version?: string): Promise<RequestProblem | null> {
  next ??= (async () => {
    await current;
    current = next;
    next = null;
    try {
      await checkIn(version);
      failures = 0;
      return null;
    } catch (error) {
      const problem = error instanceof RequestProblem ? error : new RequestProblem("Something went wrong. Try again.");
      if (problem !== error) console.error("Checking in attached files failed:", error);
      const away = new Map(files.away);
      for (const id of wantedNow()) if (!away.has(id)) away.set(id, "unreached");
      show({ away });
      // The session ended: the next page someone opens after logging in goes on.
      if (problem.status !== 401) soon(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
      failures += 1;
      return problem;
    }
  })();
  return next;
}

async function checkIn(version?: string) {
  if (loggingOut() || !canKeepFiles()) return;
  const before = logOuts;
  start();
  if (files.held === null) await readList();
  const said = { sent: [...news.sent], removed: [...news.removed], damaged: [...news.damaged], wanted: wantedNow() };
  const nothingNew = !unconfirmed && Object.values(said).every((ids) => ids.length === 0);

  const answer = await oneTabAtATime(async () => {
    // Another tab has done it meanwhile.
    if (version !== undefined && nothingNew && checkInDueIn(version, lastCheckIn(), Date.now(), videosMayComeNow()) !== 0) return null;
    unconfirmed = false;
    const { held } = await filesHere();
    const told = await ask<CheckInAnswer>("POST", "/api/attachments/device", { ...said, held }).catch((error: unknown) => {
      unconfirmed = true;
      throw error;
    });
    if (logOuts !== before) return null;
    if (told.drop.length) await dropFiles(told.drop);
    const removed = said.removed.filter((id) => !told.last.includes(id));
    if (removed.length) await dropFiles(removed, { onPurpose: true });
    if (told.drop.length || removed.length) await changed();
    return told;
  });
  if (!answer) return;

  if (said.sent.length) toldAt = Date.now();
  for (const id of said.sent) {
    news.sent.delete(id);
    // Asked for again, it wasn't all there.
    if (answer.send.some((link) => link.id === id)) setBack(id);
    else setbacks.delete(id);
  }
  for (const id of said.damaged) news.damaged.delete(id);
  const toGet = answer.get.filter(({ id }) => !gets.has(id) && (insisted.has(id) || !givenUp(id)));
  const later = videosMayComeNow() ? [] : toGet.filter(({ id, type }) => type.startsWith("video/") && !insisted.has(id));
  const now = toGet.filter((file) => !later.includes(file) && !waitsFor(file.id));
  const setBackStill = [...toGet.filter((file) => !later.includes(file)), ...answer.send].map(({ id }) => waitsFor(id)).filter((wait) => wait > 0);

  const away = new Map(files.away);
  for (const id of said.wanted) away.set(id, answer.gone.includes(id) ? "gone" : "waiting");
  for (const { id } of later) away.set(id, "wifi");
  for (const { id } of now) away.delete(id);
  show({ away, noRoom: new Set(answer.noRoom) });
  for (const file of now) void get(file);
  for (const link of answer.send) if (!waitsFor(link.id)) void send(link);

  const unfinished = gets.size > 0 || sends.size > 0 || setBackStill.length > 0;
  saveLastCheckIn({ version: answer.version, forWifi: later.length > 0, againAt: unfinished ? Date.now() + RESUME_MS : answer.again ? Date.now() + answer.again * SECOND : 0 });
  if (answer.again) soon(answer.again * SECOND);
  if (setBackStill.length) soon(Math.min(...setBackStill));
  const waiting = said.wanted.some((id) => away.get(id) === "waiting");
  if (waiting) soon(LOOK_AGAIN_MS[Math.min(looks, LOOK_AGAIN_MS.length - 1)]);
  looks = waiting ? looks + 1 : 0;
}

/** Checks in if the pages' `version` of the files (`WorkspaceNav.files`) says there may be something to do. */
export function catchUp(version: string) {
  void checkInNow(version);
}

// ---------------------------------------------------------------------------
// Files coming and going

/** Runs something with a file that one tab at a time does. False when another tab is at it. */
async function aloneWith(id: string, work: () => Promise<void>) {
  return await navigator.locks.request(`ai-multi-file:${id}`, { ifAvailable: true }, async (lock) => {
    if (lock) await work();
    return lock !== null;
  });
}

/** Something that reports how far along it is, at most a few times a second. */
function everySoOften(report: (fraction: number) => void) {
  let at = 0;
  return (fraction: number) => {
    if (Date.now() - at < PROGRESS_EVERY_MS) return;
    at = Date.now();
    report(fraction);
  };
}

/** A file's bytes from the cloud, as they were attached. The browser's own cache doesn't keep a second copy of them. */
async function download(
  { url, size, checksum }: CheckInAnswer["get"][number],
  stop: AbortController,
  onProgress: (fraction: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  let stalled: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(stalled);
    stalled = setTimeout(() => stop.abort(), STALLED_MS);
  };
  const bytes = new Uint8Array(size);
  let arrived = 0;
  try {
    alive();
    const response = await fetch(url, { signal: stop.signal, cache: "no-store" });
    // It isn't there after all: told so, AI Multi asks a device that has it to send it again.
    if (response.status === 404) throw new FileProblem("damaged");
    if (!response.ok || !response.body) throw new FileProblem("lost");
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      if (arrived + value.length > size) throw new FileProblem("damaged");
      bytes.set(value, arrived);
      arrived += value.length;
      onProgress(arrived / size);
    }
  } catch (error) {
    // The connection dropped, or nothing came for too long.
    throw error instanceof FileProblem ? error : new FileProblem("lost");
  } finally {
    clearTimeout(stalled);
  }
  if (arrived < size || (await fileChecksum(bytes)) !== checksum) throw new FileProblem("damaged");
  return bytes;
}

const getInTurn = inTurns(GETS_AT_ONCE);
const getBigInTurn = inTurns(1);
const sendInTurn = inTurns(SENDS_AT_ONCE);
/** A file's bytes are all in memory while they're added up. */
const addUpInTurn = inTurns(1);

function get(file: CheckInAnswer["get"][number]) {
  const { id, size, type } = file;
  const stop = new AbortController();
  show({ coming: withEntry(files.coming, id, null) });

  const arrive = () =>
    aloneWith(id, async () => {
      if (await readFile(id)) return;
      const room = await navigator.storage?.estimate?.().catch(() => null);
      if (room?.quota !== undefined && room.usage !== undefined && room.quota - room.usage < size) throw new FileProblem("full");
      const bytes = await download(file, stop, everySoOften((fraction) => show({ coming: withEntry(files.coming, id, fraction) })));
      if (stop.signal.aborted) return;
      await keepFile(id, new Blob([bytes], { type }));
      unconfirmed = true;
      wentWrong.delete(id);
      setbacks.delete(id);
    });

  const done = (size > STANDARD_FILE_SIZE_LIMIT ? getBigInTurn : getInTurn)(async () => {
    try {
      // Another tab that's getting it says when it's here.
      if (!stop.signal.aborted && !(await arrive())) soon(RESUME_MS);
    } catch (error) {
      if (stop.signal.reason === NOT_NEEDED) return;
      const { reason } = fileProblem(error);
      if (reason === "unknown") console.error("Getting an attached file failed:", error);
      if (reason === "damaged") {
        wentWrong.set(id, (wentWrong.get(id) ?? 0) + 1);
        news.damaged.add(id);
      }
      show({ away: withEntry(files.away, id, reason === "full" ? "full" : "waiting") });
      if (reason !== "full") setBack(id);
    } finally {
      gets.delete(id);
      insisted.delete(id);
      show({ coming: withEntry(files.coming, id, undefined) });
      if (unconfirmed) await changed().catch(() => undefined);
      // The last of several tells of them all.
      if (unconfirmed) soon(gets.size > 0 ? GATHER_MS : 0);
    }
  });
  gets.set(id, { stop, done });
}

async function send({ id, checksum, url, headers }: SendLink) {
  if (sends.has(id)) return;
  const stop = new AbortController();
  sends.set(id, stop);
  await sendInTurn(async () => {
    try {
      await aloneWith(id, async () => {
        const file = await readFile(id);
        if (!file) return;
        if (!attachedHere.has(id) && (await addUpInTurn(async () => fileChecksum(await file.arrayBuffer()))) !== checksum) {
          // This copy went bad on the disk. Without it here, another device's is asked for.
          await dropFiles([id]);
          unconfirmed = true;
          return;
        }
        show({ going: withEntry(files.going, id, 0) });
        const onProgress = everySoOften((fraction) => show({ going: withEntry(files.going, id, fraction) }));
        const response = await sendWithProgress(url, { method: "PUT", headers, body: file, signal: stop.signal }, onProgress).catch(() => null);
        if (!response?.ok) throw new FileProblem("lost");
        news.sent.add(id);
      });
    } catch (error) {
      if (stop.signal.aborted) return;
      if (fileProblem(error).reason === "unknown") console.error("Sending an attached file failed:", error);
      // The next check-in gives a new link.
      setBack(id);
    } finally {
      sends.delete(id);
      show({ going: withEntry(files.going, id, undefined) });
    }
  });
  if (unconfirmed) await changed().catch(() => undefined);
  if (news.sent.size || unconfirmed) soon(sends.size > 0 ? Math.max(0, toldAt + GATHER_MS - Date.now()) : 0);
}

// ---------------------------------------------------------------------------
// For the places that show attachments

/** The state of the files here, for a place that shows these attachments: the ones that aren't here are asked for. */
export function useFiles(attachments: readonly AttachmentView[]): Files {
  useEffect(() => {
    if (attachments.length === 0) return;
    const place = {};
    onScreen.set(place, attachments);
    void (async () => {
      if (!canKeepFiles()) return show({ held: new Set(), away: new Map(attachments.map(({ id }) => [id, "unsupported"])) });
      start();
      if (files.held === null) await readList();
      else await openUrls();
      looks = 0;
      if (wantedNow().length > 0) await checkInNow();
    })().catch((error: unknown) => {
      // A private window that has storage and refuses to use it.
      console.error("Reading attached files failed:", error);
      show({ held: new Set(), away: new Map(attachments.map(({ id }) => [id, "unsupported"])) });
    });
    return () => {
      onScreen.delete(place);
    };
  }, [attachments]);
  return useSyncExternalStore(
    subscribe,
    () => files,
    () => NOTHING,
  );
}

/** Gets a file that isn't here, whatever the reason it isn't. Resolves with whether it came at once. */
export async function getFile(id: string): Promise<boolean> {
  insisted.add(id);
  wentWrong.delete(id);
  setbacks.delete(id);
  try {
    if (files.removed.has(id)) {
      await wantBack(id);
      await changed();
    }
    const problem = await checkInNow();
    if (problem) throw problem;
    await gets.get(id)?.done;
    return files.held?.has(id) ?? false;
  } finally {
    insisted.delete(id);
  }
}

/**
 * Keeps a file in this browser, attaches it to a note or a task as `id`, and sends it to the others. Every way of adding a
 * file ends here. With `recording`, it's one of a note's recordings (#784).
 */
export async function attachFile(id: string, parent: AttachmentParent, file: File, recording: NewRecording | null = null): Promise<AttachAnswer> {
  if (!canKeepFiles()) throw new FileProblem("unsupported");
  start();
  const bytes = await file.arrayBuffer().catch(() => {
    throw new FileProblem("unreadable");
  });
  // A copy of its own, since the one on the disk can change.
  const kept = new Blob([bytes], { type: (recording && recordingType(file.name)) ?? shownType("", file.name) });
  const [checksum, preview] = await Promise.all([fileChecksum(bytes), makePreview(kept, attachmentKind(kept.type, file.name))]);
  // Asks the browser not to clear this site's files by itself when the disk fills up.
  void navigator.storage?.persist?.();

  try {
    const answer = await oneTabAtATime(async () => {
      // Kept first: a page that closes now leaves a file no attachment has, which the next check-in deletes.
      await keepFile(id, kept);
      return ask<AttachAnswer>("POST", "/api/attachments", {
        ...{ id, parent, name: cleanAttachmentName(file.name), size: kept.size, checksum, preview },
        ...(recording ? { recordingSeconds: recording.seconds, recordingWords: recording.words, createdAt: recording.madeAt } : {}),
      });
    });
    attachedHere.add(id);
    await changed();
    if (answer.send) void send(answer.send);
    if (answer.noRoom) {
      show({ noRoom: new Set([...files.noRoom, id]) });
      soon(NO_ROOM_MS);
    }
    if (answer.send || answer.noRoom) saveLastCheckIn({ againAt: Date.now() + RESUME_MS });
    return answer;
  } catch (error) {
    // Refused. When the answer didn't come, it may be attached all the same: the next check-in says.
    if (!(error instanceof RequestProblem) || error.status > 0) await dropFiles([id]).catch(() => undefined);
    else soon(RETRY_MS[0]);
    throw error;
  }
}

/** Removes a file from this device only. Resolves with false, and keeps it, when no other device has it. */
export async function removeFromDevice(id: string): Promise<boolean> {
  news.removed.add(id);
  const problem = await checkInNow();
  news.removed.delete(id);
  if (problem) throw problem;
  return !files.held?.has(id);
}

/** Deletes an attachment for everyone: here now, and on each other device when it next checks in. */
export async function deleteAttachment(id: string) {
  try {
    await ask("DELETE", `/api/attachments/${id}`);
  } catch (error) {
    // Someone deleted it already.
    if (!(error instanceof RequestProblem && error.status === 404)) throw error;
  }
  gets.get(id)?.stop.abort(NOT_NEEDED);
  sends.get(id)?.abort(NOT_NEEDED);
  if (!canKeepFiles()) return;
  await dropFiles([id]);
  await changed();
}

/** Says what became of a recording's words, after it was attached: they're in the note's text, or there are none. */
export async function sayRecordingWords(id: string, recordingWords: RecordingWords) {
  try {
    await ask("PATCH", `/api/attachments/${id}`, { recordingWords });
  } catch (error) {
    // Someone deleted it, or took this person out of its project.
    if (!(error instanceof RequestProblem && [403, 404].includes(error.status))) throw error;
  }
}

/** The files no other device has yet, to warn about before they leave this one. */
export async function filesOnlyHere() {
  return (await ask<{ files: { id: string; name: string }[] }>("GET", "/api/attachments/device")).files;
}

/** Lets go of everything here. Someone who logs in again as the same person goes on from the start on coming back to this page. */
function stopEverything() {
  logOuts += 1;
  loggedOutAt = Date.now();
  clearTimeout(timer);
  dueAt = Infinity;
  missed = true;
  for (const { stop } of gets.values()) stop.abort(NOT_NEEDED);
  for (const stop of sends.values()) stop.abort(NOT_NEEDED);
  for (const url of files.urls.values()) URL.revokeObjectURL(url);
  for (const told of [news.sent, news.removed, news.damaged]) told.clear();
  unconfirmed = false;
  show(NOTHING);
}

/** Deletes all of this account's files from this browser, as when logging out. */
export async function removeAllFromDevice() {
  stopEverything();
  tabs().postMessage({ userId: getPageUserId(), over: true });
  await deleteEverything();
  forgetLastCheckIn();
}
