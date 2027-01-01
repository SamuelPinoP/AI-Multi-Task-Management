// What the app does about attached files on every page (#743): gets them here before anyone opens what they're attached
// to, and loses none unasked when their person logs out. The code that does it loads only when there's something to do.
import { useEffect } from "react";
import { onConnectionChange, videosMayComeNow } from "@/lib/attachments/connection";
import { checkInDueIn, lastCheckIn } from "@/lib/attachments/last-check-in";
import { readDrafts } from "@/lib/local-drafts";
import { keptWords, wordsBox } from "@/lib/local-drafts-core";

/** Logging out waits no longer than this for a stuck storage or a slow connection. */
const LOG_OUT_WAITS_MS = 5_000;

const load = () => import("@/lib/attachments/client");
const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/**
 * Mounted by the app shell, with the sidebar's counts: their `files` says when there may be something to do. Every answer is
 * looked at, also one that says the same as the last, as after a file was attached here and someone else deleted it.
 */
export function useFilesOnEveryPage(counts: { files: string } | null) {
  useEffect(() => {
    const version = counts?.files ?? "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      const due = checkInDueIn(version, lastCheckIn(), Date.now(), videosMayComeNow());
      if (due !== null) timer = setTimeout(() => void load().then(({ catchUp }) => catchUp(version)), due);
    };
    look();
    // A phone that finds Wi-Fi can get its videos.
    const unfollow = onConnectionChange(look);
    return () => {
      clearTimeout(timer);
      unfollow();
    };
  }, [counts]);
}

const loadKeptRecordings = () => import("@/lib/voice-notes/kept-recordings");

/**
 * Mounted by the app shell too: sends the recordings (#784) that an earlier page, or a lost connection, left in this browser,
 * and goes on writing the words of those that wait for theirs (#802).
 */
export function useRecordingsOnEveryPage() {
  useEffect(() => {
    const write = () => {
      if (readDrafts(wordsBox(""), keptWords).length) void import("@/lib/voice-notes/words-from-sound").then(({ writeWaitingWords }) => writeWaitingWords());
    };
    const goOn = () => {
      if (lastCheckIn().recordings > 0) void import("@/lib/voice-notes/recordings-here").then(({ sendRecordings }) => sendRecordings());
      write();
    };
    goOn();
    window.addEventListener("online", goOn);
    // Someone wanted the speech model once there's Wi-Fi.
    const unfollow = onConnectionChange(write);
    return () => {
      window.removeEventListener("online", goOn);
      unfollow();
    };
  }, []);
}

const nothingHere = () => lastCheckIn().files === 0 && lastCheckIn().recordings === 0;

/**
 * What to ask before logging out, or null when nothing would be lost: logging out takes the account's files out of this
 * browser, and some may be nowhere else yet.
 */
export async function lostOnLogOut(): Promise<string | null> {
  if (nothingHere()) return null;
  const onlyHere = Promise.all([load().then(({ filesOnlyHere }) => filesOnlyHere()), loadKeptRecordings().then(({ keptRecordings }) => keptRecordings())])
    .then((files) => files.flat())
    .catch(() => null);
  return lostOnLogOutText(await Promise.race([onlyHere, after(LOG_OUT_WAITS_MS, null)]));
}

/** `onlyHere` are the files no other device has, or null when AI Multi couldn't say. */
export function lostOnLogOutText(onlyHere: readonly { name: string }[] | null) {
  if (!onlyHere) return "Logging out deletes the attached files kept in this browser, and AI Multi couldn't check which of them another device has.";
  if (onlyHere.length === 0) return null;
  const names = onlyHere.slice(0, 3).map(({ name }) => `“${name}”`);
  if (onlyHere.length > 3) names.push(`${onlyHere.length - 3} more`);
  const listed = new Intl.ListFormat("en").format(names);
  return `Logging out deletes the attached files kept in this browser. No other device has ${listed} yet, so ${onlyHere.length === 1 ? "it's" : "they're"} gone for good, for everyone.`;
}

/** Takes the account's files out of this browser, before its session ends. */
export async function dropAccountFiles() {
  if (nothingHere()) return;
  const dropped = Promise.allSettled([load().then(({ removeAllFromDevice }) => removeAllFromDevice()), loadKeptRecordings().then(({ deleteKeptRecordings }) => deleteKeptRecordings())]);
  await Promise.race([dropped, after(LOG_OUT_WAITS_MS, undefined)]);
}
