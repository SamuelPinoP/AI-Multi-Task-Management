// What this browser remembers of its last check-in (#743), for the page's account. It's in localStorage, so every page
// knows at once, without opening the files' own storage, whether there's anything to do.
import { getPageUserId } from "@/lib/page-user";

export type LastCheckIn = {
  /** The files' version it answered (`CheckInAnswer.version`). */
  version: string;
  /** When to check in again though nothing changes, in milliseconds since 1970, or 0. */
  againAt: number;
  /** Whether a video waits for Wi-Fi. */
  forWifi: boolean;
  /** How many files are here. */
  files: number;
  /** How many recordings made here (#784) AI Multi doesn't have yet. */
  recordings: number;
};

const NEVER: LastCheckIn = { version: "", againAt: 0, forWifi: false, files: 0, recordings: 0 };

/** The record as it was saved, or an empty one for anything else: storage can hold what an older version wrote. */
export function readLastCheckIn(raw: string | null): LastCheckIn {
  try {
    const { version, againAt, forWifi, files, recordings } = JSON.parse(raw ?? "null") as Record<string, unknown>;
    if (typeof version !== "string" || typeof againAt !== "number" || typeof files !== "number") return NEVER;
    return { version, againAt, forWifi: forWifi === true, files, recordings: typeof recordings === "number" ? recordings : 0 };
  } catch {
    return NEVER;
  }
}

/** In how many milliseconds this browser has something to check in for, or null when it hasn't. `version` is the pages'. */
export function checkInDueIn(version: string, last: LastCheckIn, now: number, onWifi: boolean) {
  if (version !== last.version || (last.forWifi && onWifi)) return 0;
  return last.againAt ? Math.max(0, last.againAt - now) : null;
}

function storageKey() {
  return `ai-multi-files:${getPageUserId()}`;
}

export function lastCheckIn() {
  try {
    return readLastCheckIn(window.localStorage.getItem(storageKey()));
  } catch {
    // Storage is blocked, as in some private windows: nothing is kept here.
    return NEVER;
  }
}

export function saveLastCheckIn(change: Partial<LastCheckIn>) {
  try {
    window.localStorage.setItem(storageKey(), JSON.stringify({ ...lastCheckIn(), ...change }));
  } catch {
    // The next page checks in again.
  }
}

export function forgetLastCheckIn() {
  try {
    window.localStorage.removeItem(storageKey());
  } catch {
    // Nothing was saved.
  }
}
