// Which attached files this browser has, for the page's account (#743). The files are in private storage
// (device-files.ts), which answers only later; this list of the whole ones, in localStorage, tells every tab at once.
// It's made again from the storage once a day, so nothing is lost if it's ever wrong.
import { useSyncExternalStore } from "react";
import { isAttachmentId } from "@/lib/attachments/core";
import { getPageUserId } from "@/lib/page-user";

/**
 * `deviceId` names this browser to AI Multi, for this account; `checkedAt` is when it last said what it holds. `guest`
 * is whether the account was a guest workspace then.
 */
export type DeviceIndex = { deviceId: string; ids: readonly string[]; checkedAt: number; guest: boolean };

const KEY_PREFIX = "ai-multi-files:";
const NOTHING: DeviceIndex = { deviceId: "", ids: [], checkedAt: 0, guest: false };
/** AI Multi deletes a guest workspace nobody can come back to after 30 days (INACTIVE_GUEST_DAYS in daily-cleanup.ts). */
const GUEST_KEPT_MS = 30 * 24 * 60 * 60_000;

/** The list as it was saved, or null for anything else: storage can hold what an older version wrote. */
export function readDeviceIndex(raw: string | null): DeviceIndex | null {
  try {
    const { deviceId, ids, checkedAt, guest } = JSON.parse(raw ?? "null") as Record<string, unknown>;
    if (!isAttachmentId(deviceId) || !Array.isArray(ids) || !ids.every(isAttachmentId)) return null;
    return { deviceId, ids, checkedAt: typeof checkedAt === "number" ? checkedAt : 0, guest: guest === true };
  } catch {
    return null;
  }
}

/**
 * The guests who left files in this browser that nothing can use any more: logging in from a guest workspace leaves it
 * behind, and it's deleted a month later. Any other account's files wait for it to log in again.
 */
export function forgottenGuests(saved: Iterable<readonly [key: string, raw: string | null]>, currentUserId: string, now: number) {
  const forgotten: string[] = [];
  for (const [key, raw] of saved) {
    const userId = key.startsWith(KEY_PREFIX) ? key.slice(KEY_PREFIX.length) : "";
    const index = userId && userId !== currentUserId ? readDeviceIndex(raw) : null;
    if (index?.guest && now - index.checkedAt > GUEST_KEPT_MS) forgotten.push(userId);
  }
  return forgotten;
}

function key(userId = getPageUserId()) {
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

/** Forgets an account's list, the page's unless another is given, and with it the name this browser had for AI Multi. */
export function forgetDeviceIndex(userId?: string) {
  const own = key(userId);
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
