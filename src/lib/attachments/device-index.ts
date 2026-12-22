// Which attached files this browser has, for the page's account (#743). The files are in private storage
// (device-files.ts), which answers only later; this list, in localStorage, tells every tab at once. A file is on it
// only once it's whole and checked, so whatever else is in the storage is half a file.
import { useSyncExternalStore } from "react";
import { isAttachmentId } from "@/lib/attachments/core";
import { getPageUserId } from "@/lib/page-user";

/** `deviceId` names this browser to AI Multi, for this account; `checkedAt` is when it last said what it holds. */
export type DeviceIndex = { deviceId: string; ids: readonly string[]; checkedAt: number };

const KEY_PREFIX = "ai-multi-files:";
const NOTHING: DeviceIndex = { deviceId: "", ids: [], checkedAt: 0 };

/** The list as it was saved, or null for anything else: storage can hold what an older version wrote. */
export function readDeviceIndex(raw: string | null): DeviceIndex | null {
  try {
    const { deviceId, ids, checkedAt } = JSON.parse(raw ?? "null") as Record<string, unknown>;
    if (!isAttachmentId(deviceId) || !Array.isArray(ids) || !ids.every(isAttachmentId)) return null;
    return { deviceId, ids, checkedAt: typeof checkedAt === "number" ? checkedAt : 0 };
  } catch {
    return null;
  }
}

function key() {
  const userId = getPageUserId();
  return userId ? `${KEY_PREFIX}${userId}` : null;
}

let seen: { key: string; raw: string | null; index: DeviceIndex } | null = null;

/** What this browser holds for the page's account. The same object until it changes. */
export function deviceIndex(): DeviceIndex {
  const own = key();
  if (!own) return NOTHING;
  try {
    const raw = window.localStorage.getItem(own);
    if (seen?.key !== own || seen.raw !== raw) seen = { key: own, raw, index: readDeviceIndex(raw) ?? NOTHING };
    return seen.index;
  } catch {
    // Storage is blocked, as in some private windows: nothing is kept here.
    return NOTHING;
  }
}

const listeners = new Set<() => void>();

/** Saves a change to the list. Tabs change it one at a time: call it holding the lock in client.ts. */
export function saveDeviceIndex(change: Partial<Omit<DeviceIndex, "deviceId">>) {
  const own = key();
  if (!own) return;
  const now = deviceIndex();
  window.localStorage.setItem(own, JSON.stringify({ ...now, ...change, deviceId: now.deviceId || crypto.randomUUID() }));
  for (const listener of [...listeners]) listener();
}

/** Forgets this browser's list, and with it the name it had for AI Multi. */
export function forgetDeviceIndex() {
  const own = key();
  if (own) window.localStorage.removeItem(own);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  // Another tab's change.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === key()) listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** What this browser holds, kept current. Nothing while the server draws the page. */
export function useDeviceIndex() {
  return useSyncExternalStore(subscribe, deviceIndex, () => NOTHING);
}
