import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { decodeDraft, draftKey, draftKeysToDrop, draftsUnder, encodeDraft } from "@/lib/local-drafts-core";
import { getPageUserId } from "@/lib/page-user";

// Text typed and not yet saved or sent, kept in this browser for the page's account (#619). The rules and
// the boxes are in @/lib/local-drafts-core.

/** The browser's storage, or null where it's blocked: some private windows throw on access. */
function storage() {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function removeKeys(store: Storage, keys: string[]) {
  for (const key of keys) store.removeItem(key);
}

let pruned = false;

/** The page's account's key for `box`. The first use on a page clears kept text past its age, every account's. */
function keyFor(store: Storage, box: string) {
  const userId = getPageUserId();
  if (!userId) return null;
  if (!pruned) {
    pruned = true;
    removeKeys(store, draftKeysToDrop(Object.keys(store), (key) => store.getItem(key), Date.now()));
  }
  return draftKey(userId, box);
}

/** What this account kept in `box`, as `check` reads it, or null. */
export function readDraft<T>(box: string, check: (value: unknown) => T | null): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const key = keyFor(store, box);
    return key ? check(decodeDraft(store.getItem(key), Date.now())) : null;
  } catch {
    return null;
  }
}

/** What this account kept in the boxes whose names start with `start`, as `check` reads it, the newest first, by the rest of the name. */
export function readDrafts<T>(start: string, check: (value: unknown) => T | null): { name: string; value: T }[] {
  const store = storage();
  const userId = getPageUserId();
  if (!store || !userId) return [];
  try {
    return draftsUnder(Object.keys(store), (key) => store.getItem(key), Date.now(), userId, start).flatMap(({ name, value }) => {
      const kept = check(value);
      return kept === null ? [] : [{ name, value: kept }];
    });
  } catch {
    return [];
  }
}

/** Keeps `value` in `box` for this account. Full or blocked storage keeps nothing, and the box still shows it. */
export function keepDraft(box: string, value: unknown) {
  const store = storage();
  if (!store) return;
  try {
    const key = keyFor(store, box);
    if (key) store.setItem(key, encodeDraft(value, Date.now()));
  } catch {
    // Nothing more to do: the text is still on screen.
  }
}

export function dropDraft(box: string) {
  const store = storage();
  if (!store) return;
  try {
    const key = keyFor(store, box);
    if (key) store.removeItem(key);
  } catch {
    // Blocked storage held nothing.
  }
}

/** Logging out: what this account kept goes before the session does. Other accounts' text stays. */
export function dropAccountDrafts() {
  const store = storage();
  const userId = getPageUserId();
  if (!store || !userId) return;
  try {
    removeKeys(store, draftKeysToDrop(Object.keys(store), (key) => store.getItem(key), Date.now(), userId));
  } catch {
    // Blocked storage held nothing.
  }
}

/**
 * Claims `box` for this tab, for a box only one tab may keep at a time (the New task pop-up): resolves with the
 * release, or with null while another tab of this browser holds it. Closing the tab releases it. A browser
 * without Web Locks lets every tab keep it.
 */
export function claimDraft(box: string): Promise<(() => void) | null> {
  const userId = getPageUserId();
  if (!userId) return Promise.resolve(null);
  if (typeof navigator === "undefined" || !navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks
      .request(draftKey(userId, box), { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        // Held until the release is called.
        return new Promise<void>((release) => resolve(() => release()));
      })
      .catch(() => resolve(null));
  });
}

/**
 * This tab's claim on `box` (claimDraft), for a component: `claim` resolves true while the tab holds it, and
 * `release` lets another tab have it, as unmounting does. A release while the claim is on its way lets go
 * as soon as it arrives.
 */
export function useDraftClaim(box: string) {
  const state = useRef<{ wanted: boolean; pending: Promise<boolean> | null; release: (() => void) | null }>({
    wanted: false,
    pending: null,
    release: null,
  });
  const claim = useCallback(() => {
    const current = state.current;
    current.wanted = true;
    if (current.release) return Promise.resolve(true);
    current.pending ??= claimDraft(box).then((release) => {
      current.pending = null;
      if (release && !current.wanted) {
        release();
        return false;
      }
      current.release = release;
      return release !== null;
    });
    return current.pending;
  }, [box]);
  const release = useCallback(() => {
    const current = state.current;
    current.wanted = false;
    current.release?.();
    current.release = null;
  }, []);
  useEffect(() => release, [release]);
  return { claim, release };
}

const subscribeToNothing = () => () => {};

/**
 * Hands what this account kept in `box` to `restore`, once per box, if anything was kept. It happens in the
 * first render in the browser, after the page has hydrated, so the first render still matches the server's
 * HTML. A null box waits.
 */
export function useRestoreDraft<T>(box: string | null, check: (value: unknown) => T | null, restore: (kept: T) => void) {
  const inBrowser = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const [restored, setRestored] = useState<string | null>(null);
  if (inBrowser && box && restored !== box) {
    setRestored(box);
    const kept = readDraft(box, check);
    if (kept !== null) restore(kept);
  }
}

/**
 * Keeps `text` in `box` while it's a string and drops it while it's null, as either changes. Not on the
 * first run for a box: what was kept before it mounted waits for whatever puts it back (useRestoreDraft).
 */
export function useKeepDraft(box: string | null, text: string | null) {
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (!box) return;
    if (started.current !== box) {
      started.current = box;
      return;
    }
    if (text === null) dropDraft(box);
    else keepDraft(box, text);
  }, [box, text]);
}
