// The browser's side of live updates (#496): one socket per browser and person, held by a visible tab and
// shared with the others through a BroadcastChannel, so ten open tabs cost one connection. Hints reach a tab
// while it's visible and in use; a hidden tab notes that it missed some, and an idle one leaves them to the
// refresh that coming back runs anyway. The same socket carries signals between a person's devices (#743), which
// connect to each other directly with them; a browser that holds files the others may ask for keeps it while its
// last tab is hidden, and has one even when its person works alone. The rules that protect the Worker's free daily requests (back-off,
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
import { readHint, readSignal, type IceServer, type LiveHint, type LiveSignal } from "@/lib/realtime-protocol";
import { isPageIdle } from "@/lib/use-page-activity";

/** Hints for this tab, gathered for a second, and when the newest arrived (`Date.now()`). */
export type LiveBatch = { hints: LiveHint[]; newestAt: number };

/**
 * What the tabs of a browser tell each other. The one with the socket shares its status, its hints and the signals for
 * the others ("signal"); the others ask it for its status, and to send theirs ("send").
 */
type TabMessage =
  | { type: "hint"; hint: unknown }
  | { type: "status"; status: LiveStatus; ice: IceServer[] | null }
  | { type: "ask"; visible: boolean }
  | { type: "resync" }
  | { type: "signal"; signal: unknown }
  | { type: "send"; signal: unknown }
  | { type: "wake" };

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
/** How this person's devices connect to each other, while connected; null when the Worker can't pass their signals on. */
let ice: IceServer[] | null = null;
/** This browser's socket, in this tab or the one that has it; null while live updates are stopped. */
let socketOfBrowser: { send(signal: LiveSignal): void; wake(): void } | null = null;
const statusListeners = new Set<() => void>();
const batchListeners = new Set<(batch: LiveBatch) => void>();
const signalListeners = new Set<(signal: LiveSignal) => void>();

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

/** The server says live updates aren't set up here, so nothing waits for a connection that won't come. */
export function markLiveUpdatesOff() {
  setStatus("off");
}

/** What needs this browser's socket besides teammates' changes, and whether it's needed while no tab is visible too. */
const needs = new Map<string, { whileHidden: boolean }>();
const needListeners = new Set<() => void>();

/** Says this tab's browser needs its socket for `reason`, or with null that it no longer does. */
export function needLiveUpdates(reason: string, need: { whileHidden: boolean } | null) {
  if (need) needs.set(reason, need);
  else needs.delete(reason);
  for (const listener of [...needListeners]) listener();
}

const neededWhileHidden = () => [...needs.values()].some((need) => need.whileHidden);

function subscribeNeeds(listener: () => void) {
  needListeners.add(listener);
  return () => {
    needListeners.delete(listener);
  };
}

/** True while something besides teammates' changes needs the socket: the app shell then starts it for anyone. */
export function useLiveUpdatesNeeded() {
  return useSyncExternalStore(
    subscribeNeeds,
    () => needs.size > 0,
    () => false,
  );
}

/**
 * Waits up to `ms` for this browser's socket, and answers with how the person's devices connect to each other, or null
 * when they can't: live updates are off or can't connect, or the Worker is too old to pass signals on.
 */
export function whenDevicesCanConnect(ms: number): Promise<IceServer[] | null> {
  return new Promise((resolve) => {
    const finish = (answer: IceServer[] | null) => {
      window.clearTimeout(timer);
      stopListening();
      resolve(answer);
    };
    const check = () => {
      if (status === "live") finish(ice);
      else if (status === "off" || status === "gave-up") finish(null);
    };
    const timer = window.setTimeout(() => finish(null), ms);
    // Someone waits for it now: after giving up, that's worth one more attempt, as when the tab is shown again.
    if (status === "gave-up") socketOfBrowser?.wake();
    const stopListening = subscribeStatus(check);
    check();
  });
}

/** Sends a message to the person's other devices, or to one tab of theirs. */
export function sendLiveSignal(data: Record<string, unknown>, to?: string) {
  socketOfBrowser?.send({ from: liveTabId(), ...(to ? { to } : {}), data });
}

/**
 * Calls `listener` with each message from another of the person's devices that's for this tab: one sent to it, or, in
 * the tab that has the socket, one for the whole browser. Returns the unsubscribe.
 */
export function onLiveSignal(listener: (signal: LiveSignal) => void) {
  signalListeners.add(listener);
  return () => {
    signalListeners.delete(listener);
  };
}

async function getTicket(): Promise<LiveTicket | null> {
  const response = await fetch("/api/realtime/token", { cache: "no-store" });
  if (!response.ok) throw new Error(`The token route answered ${response.status}.`);
  const answer = (await response.json()) as { ticket?: LiveTicket };
  return answer.ticket ?? null;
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
 * visible tab that asked first. Returns the stop. Without Web Locks, BroadcastChannel or WebSocket it does
 * nothing, and pages refresh when people come back to them, as before.
 */
export function startLiveUpdates(userId: string) {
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
  /** This tab keeps the browser's socket though it's been hidden for a while, until another tab is looked at. */
  let inBackground = false;
  /** When the newest hint missed while hidden arrived, or 0. */
  let missedAt = 0;

  const gatherer = createHintGatherer((batch) => {
    for (const listener of batchListeners) listener(batch);
  }, timers);

  const post = (message: TabMessage) => channel.postMessage(message);

  function receive(hint: LiveHint) {
    if (hint.from === liveTabId()) return;
    if (document.visibilityState !== "visible") {
      missedAt = Date.now();
      return;
    }
    // Ten minutes without anyone here: coming back refreshes the page anyway.
    if (isPageIdle()) return;
    gatherer.add(hint, Date.now());
  }

  /** Connected again after a gap: refresh as if come back to. */
  function resync() {
    if (document.visibilityState === "visible") gatherer.add({ kind: "change" }, Date.now());
    else missedAt = Date.now();
  }

  function showStatus(next: LiveStatus, servers: IceServer[] | null) {
    if (next === "off") off = true;
    ice = servers;
    setStatus(next);
  }

  function receiveSignal(signal: LiveSignal) {
    for (const listener of [...signalListeners]) listener(signal);
  }

  function lead(release: () => void) {
    const connection = createLiveConnection({
      ...timers,
      now: () => Date.now(),
      random: Math.random,
      getTicket,
      open: openSocket,
      onStatus(next) {
        showStatus(next, connection.ice());
        post({ type: "status", status: next, ice: connection.ice() });
      },
      onHint(hint) {
        post({ type: "hint", hint });
        receive(hint);
      },
      onSignal(signal) {
        if (signal.to && signal.to !== liveTabId()) post({ type: "signal", signal });
        else receiveSignal(signal);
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
    inBackground = false;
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
      inBackground = false;
      if (leader) leader.connection.wake();
      else {
        post({ type: "ask", visible: true });
        seekLead();
      }
      if (missedAt) gatherer.add({ kind: "change" }, missedAt);
      missedAt = 0;
      return;
    }
    // A hidden tab leaves the line to visible ones, and lets its socket go after a minute, unless this browser is needed
    // in the background too: then it keeps the socket until another tab is looked at.
    inLine?.abort();
    inLine = null;
    if (leader && hiddenTimer === undefined) {
      hiddenTimer = window.setTimeout(() => {
        hiddenTimer = undefined;
        if (neededWhileHidden()) inBackground = true;
        else stepDown();
      }, HIDDEN_GRACE_MS);
    }
  }

  const stopWatchingNeeds = subscribeNeeds(() => {
    if (inBackground && !neededWhileHidden()) stepDown();
  });

  const onOnline = () => leader?.connection.wake();
  const onPageHide = () => stepDown();
  const onPageShow = () => seekLead();

  channel.onmessage = (event: MessageEvent<TabMessage>) => {
    const message = event.data;
    if (message?.type === "hint") {
      const hint = readHint(message.hint);
      if (hint) receive(hint);
    } else if (message?.type === "status" && STATUSES.includes(message.status)) {
      if (!leader) showStatus(message.status, message.ice ?? null);
    } else if (message?.type === "ask") {
      if (leader && inBackground && message.visible) stepDown();
      else if (leader) post({ type: "status", status: leader.connection.status(), ice: leader.connection.ice() });
    } else if (message?.type === "resync") {
      resync();
    } else if (message?.type === "wake") {
      leader?.connection.wake();
    } else if (message?.type === "signal" || message?.type === "send") {
      const signal = readSignal(message.signal);
      if (!signal) return;
      if (message.type === "send") leader?.connection.signal(signal);
      else if (signal.to === liveTabId()) receiveSignal(signal);
    }
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  socketOfBrowser = {
    send(signal) {
      if (leader) leader.connection.signal(signal);
      else post({ type: "send", signal });
    },
    wake() {
      if (leader) leader.connection.wake();
      else post({ type: "wake" });
    },
  };
  post({ type: "ask", visible: document.visibilityState === "visible" });
  seekLead();

  return () => {
    stopped = true;
    socketOfBrowser = null;
    stopWatchingNeeds();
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
