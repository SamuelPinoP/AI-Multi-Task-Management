// The browser's side of live updates (#496): one socket per browser and person, held by a visible tab and
// shared with the others through a BroadcastChannel, so ten open tabs cost one connection. Hints reach a tab
// while it's visible and in use; a hidden tab notes that it missed some, and an idle one leaves them to the
// refresh that coming back runs anyway. The rules that protect the Worker's free daily requests (back-off,
// giving up, gathering hints) are in live-updates-core.ts, the Worker in realtime/, and the design in the
// README's "Live updates".
import { useSyncExternalStore } from "react";
import {
  createHintGatherer,
  createLiveConnection,
  HIDDEN_GRACE_MS,
  type LiveSocketHandle,
  type LiveSocketHandlers,
  type LiveStatus,
  type LiveTicket,
} from "@/lib/live-updates-core";
import { readHint, type LiveHint } from "@/lib/realtime-protocol";
import { isPageIdle } from "@/lib/use-page-activity";
import { WORKSPACE_STAMP_HEADER } from "@/lib/workspace-stamp-core";

/** Hints for this tab, gathered for a second, and when the newest arrived (`Date.now()`). */
export type LiveBatch = { hints: LiveHint[]; newestAt: number };

/** What the tabs of a browser tell each other. The answer to "ask" also says when the newest hint came. */
type TabMessage =
  | { type: "hint"; hint: unknown }
  | { type: "status"; status: LiveStatus; newestAt?: number }
  | { type: "ask" }
  | { type: "resync" };

const STATUSES: readonly LiveStatus[] = ["stopped", "connecting", "live", "waiting", "gave-up", "off"];

let tabId: string | null = null;

/** This tab's ID. Its requests to the API carry it, so the hint its own change causes isn't refreshed here again. */
export function liveTabId() {
  tabId ??=
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return tabId;
}

let status: LiveStatus = "stopped";
const statusListeners = new Set<() => void>();
const batchListeners = new Set<(batch: LiveBatch) => void>();

function setStatus(next: LiveStatus) {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener();
}

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

/** True while this browser's socket is connected: a page can wait for hints instead of checking on a timer. */
export function useLiveConnected() {
  return useSyncExternalStore(
    subscribeStatus,
    () => status === "live",
    () => false,
  );
}

/** Calls `listener` with each batch of hints for this tab, while it's visible and in use. Returns the unsubscribe. */
export function onLiveHints(listener: (batch: LiveBatch) => void) {
  batchListeners.add(listener);
  return () => {
    batchListeners.delete(listener);
  };
}

/** A ticket, or null when live updates are off, and whether anything changed since the workspace had `stamp`. */
async function askForTicket(stamp: string | null) {
  const response = await fetch("/api/realtime/token", { cache: "no-store", headers: stamp ? { [WORKSPACE_STAMP_HEADER]: stamp } : {} });
  if (!response.ok) throw new Error(`The token route answered ${response.status}.`);
  const { ticket, changed } = (await response.json()) as { ticket?: LiveTicket; changed?: boolean };
  return { ticket: ticket ?? null, changed: Boolean(changed) };
}

function openSocket(url: string, handlers: LiveSocketHandlers): LiveSocketHandle {
  const socket = new WebSocket(url);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    handlers.close();
  };
  socket.addEventListener("message", (event) => {
    if (!done && typeof event.data === "string") handlers.message(event.data);
  });
  socket.addEventListener("close", finish);
  socket.addEventListener("error", finish);
  return {
    send(text) {
      if (socket.readyState === WebSocket.OPEN) socket.send(text);
    },
    close() {
      done = true;
      socket.close(1000);
    },
  };
}

/**
 * Starts live updates for `userId` in this tab: it shares its browser's socket, or holds it while it's the
 * visible tab that asked first. `shownStamp` gives the workspace stamp of what's on screen, or null when that
 * can't tell whether the page is up to date. Returns the stop. Without Web Locks, BroadcastChannel or WebSocket it
 * does nothing, and pages refresh when people come back to them, as before.
 *
 * What changed while the page was loading (#777), before this tab could hear of it, comes too: the tab that holds
 * the socket says when the newest hint came, and with no such tab the app says whether the stamp still holds.
 */
export function startLiveUpdates(userId: string, shownStamp: () => string | null) {
  if (typeof window === "undefined" || !navigator.locks || typeof BroadcastChannel === "undefined" || typeof WebSocket === "undefined") {
    return () => {};
  }
  const name = `ai-multi-live:${userId}`;
  const channel = new BroadcastChannel(name);
  const timers = {
    setTimeout: (callback: () => void, ms: number) => window.setTimeout(callback, ms),
    clearTimeout: (handle: unknown) => window.clearTimeout(handle as number),
  };
  let stopped = false;
  /** The app said live updates are off: no tab tries again until a reload. */
  let off = false;
  let leader: { connection: ReturnType<typeof createLiveConnection>; release: () => void } | null = null;
  let inLine: AbortController | null = null;
  let hiddenTimer: number | undefined;
  /** When the newest hint missed while hidden arrived, or 0. */
  let missedAt = 0;
  /** When the newest hint for this browser arrived, as far as this tab knows, or 0. */
  let newestAt = 0;

  const gatherer = createHintGatherer((batch) => {
    for (const listener of batchListeners) listener(batch);
  }, timers);

  const post = (message: TabMessage) => channel.postMessage(message);

  function receive(hint: LiveHint) {
    newestAt = Date.now();
    if (hint.from === liveTabId()) return;
    if (document.visibilityState !== "visible") {
      missedAt = newestAt;
      return;
    }
    // Ten minutes without anyone here: coming back refreshes the page anyway.
    if (isPageIdle()) return;
    gatherer.add(hint, newestAt);
  }

  /** A hint may have been missed, the newest at `at`, as after connecting again: refresh as if come back to. */
  function resync(at = Date.now()) {
    newestAt = at;
    if (document.visibilityState === "visible") gatherer.add({ kind: "change" }, at);
    else missedAt = at;
  }

  function showStatus(next: LiveStatus) {
    if (next === "off") off = true;
    setStatus(next);
  }

  function lead(release: () => void) {
    const connection = createLiveConnection({
      ...timers,
      now: () => Date.now(),
      random: Math.random,
      async getTicket() {
        const { ticket, changed } = await askForTicket(shownStamp());
        if (changed && !stopped) resync();
        return ticket;
      },
      open: openSocket,
      onStatus(next) {
        showStatus(next);
        post({ type: "status", status: next });
      },
      onHint(hint) {
        post({ type: "hint", hint });
        receive(hint);
      },
      onResync() {
        post({ type: "resync" });
        resync();
      },
    });
    leader = { connection, release };
    connection.start();
  }

  /** Waits in line for the browser's socket, while visible. */
  function seekLead() {
    if (stopped || off || leader || inLine || document.visibilityState !== "visible") return;
    const request = new AbortController();
    inLine = request;
    navigator.locks
      .request(name, { signal: request.signal }, () => {
        if (inLine === request) inLine = null;
        // Hidden or stopped meanwhile: returning at once lets the next tab in line have it.
        if (stopped || off || document.visibilityState !== "visible") return;
        return new Promise<void>((release) => lead(release));
      })
      .catch(() => {
        // Left the line: hidden or stopped.
        if (inLine === request) inLine = null;
      });
  }

  function stepDown() {
    inLine?.abort();
    inLine = null;
    if (!leader) return;
    const { connection, release } = leader;
    leader = null;
    connection.stop();
    release();
  }

  function onVisibility() {
    if (document.visibilityState === "visible") {
      window.clearTimeout(hiddenTimer);
      hiddenTimer = undefined;
      if (leader) leader.connection.wake();
      else seekLead();
      if (missedAt) gatherer.add({ kind: "change" }, missedAt);
      missedAt = 0;
      return;
    }
    // A hidden tab leaves the line to visible ones, and lets its socket go after a minute.
    inLine?.abort();
    inLine = null;
    if (leader && hiddenTimer === undefined) {
      hiddenTimer = window.setTimeout(() => {
        hiddenTimer = undefined;
        stepDown();
      }, HIDDEN_GRACE_MS);
    }
  }

  const onOnline = () => leader?.connection.wake();
  const onPageHide = () => stepDown();
  const onPageShow = () => seekLead();

  channel.onmessage = (event: MessageEvent<TabMessage>) => {
    const message = event.data;
    if (message?.type === "hint") {
      const hint = readHint(message.hint);
      if (hint) receive(hint);
    } else if (message?.type === "status" && STATUSES.includes(message.status)) {
      if (!leader) showStatus(message.status);
      // The newest hint came while this tab was loading, so its page may be from before that change.
      if (message.newestAt && message.newestAt > Math.max(newestAt, performance.timeOrigin)) resync(message.newestAt);
    } else if (message?.type === "ask") {
      if (leader) post({ type: "status", status: leader.connection.status(), newestAt });
    } else if (message?.type === "resync") {
      resync();
    }
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  post({ type: "ask" });
  seekLead();

  return () => {
    stopped = true;
    stepDown();
    window.clearTimeout(hiddenTimer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    gatherer.clear();
    channel.close();
    setStatus("stopped");
  };
}
