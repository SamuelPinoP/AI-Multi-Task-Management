// What the app does about attached files on every page (#743): answer the person's other devices while this browser
// holds files, and let nothing be lost unasked when they log out. The code that does it loads only when it's needed.
import { useEffect } from "react";
import { deviceIndex, forgottenGuests, saveDeviceIndex, useDeviceIndex } from "@/lib/attachments/device-index";
import { getPageUserId } from "@/lib/page-user";

/** Logging out waits no longer than this for a stuck storage or a slow connection. */
const LOG_OUT_WAITS_MS = 5_000;

const load = () => import("@/lib/attachments/client");
const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** Mounted by the app shell. `isGuest` is whether the page is a guest workspace's. */
export function useFilesOnEveryPage(isGuest: boolean) {
  const { deviceId, ids } = useDeviceIndex();
  const keepsFiles = deviceId !== "";
  const holdsSome = ids.length > 0;

  useEffect(() => {
    if (!keepsFiles) return;
    let stop: (() => void) | null = null;
    let over = false;
    void load().then(({ shareFiles }) => {
      if (over) return;
      stop = shareFiles();
      // Signing up turns a guest into an account, whose files this browser never deletes by itself.
      if (deviceIndex().guest !== isGuest) saveDeviceIndex({ guest: isGuest });
    });
    return () => {
      over = true;
      stop?.();
    };
  }, [keepsFiles, holdsSome, isGuest]);

  useEffect(() => {
    const userId = getPageUserId();
    if (!userId) return;
    try {
      const saved = Object.keys(window.localStorage).map((key) => [key, window.localStorage.getItem(key)] as const);
      for (const guest of forgottenGuests(saved, userId, Date.now())) void load().then(({ removeFilesOf }) => removeFilesOf(guest));
    } catch {
      // Storage is blocked, so nothing was left in it.
    }
  }, []);
}

/**
 * What to ask before logging out, or null when nothing would be lost: logging out takes the account's files out of this
 * browser, and some may be nowhere else.
 */
export async function lostOnLogOut(): Promise<string | null> {
  if (deviceIndex().ids.length === 0) return null;
  const onlyHere = load()
    .then(({ filesOnlyHere }) => filesOnlyHere())
    .catch(() => null);
  return lostOnLogOutText(await Promise.race([onlyHere, after(LOG_OUT_WAITS_MS, null)]));
}

/** `onlyHere` are the files no other device has, or null when AI Multi couldn't say. */
export function lostOnLogOutText(onlyHere: readonly { name: string }[] | null) {
  if (!onlyHere) return "Logging out deletes the attached files kept in this browser, and AI Multi couldn't check which of them your other devices have.";
  if (onlyHere.length === 0) return null;
  const names = onlyHere.slice(0, 3).map(({ name }) => `“${name}”`);
  if (onlyHere.length > 3) names.push(`${onlyHere.length - 3} more`);
  const listed = new Intl.ListFormat("en").format(names);
  return `Logging out deletes the attached files kept in this browser. No other device you've used this month has ${listed}, so ${onlyHere.length === 1 ? "it's" : "they're"} gone for good.`;
}

/** Takes the account's files out of this browser, before its session ends. */
export async function dropAccountFiles() {
  const dropped = load()
    .then(({ removeAllFromDevice }) => removeAllFromDevice())
    .catch(() => undefined);
  await Promise.race([dropped, after(LOG_OUT_WAITS_MS, undefined)]);
}
