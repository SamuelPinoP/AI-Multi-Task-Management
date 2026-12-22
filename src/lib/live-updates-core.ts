// A browser's side of live updates (#496): when it (re)connects to the Worker, when it gives up, and how it
// gathers the hints it gets. Kept free of browser globals, with the clock, the socket and the ticket passed in,
// so the guards that protect the Worker's free daily requests are unit tested with plain Node. The browser
// glue (one socket per browser, visibility) is in src/lib/live-updates.ts.
import { PING, PONG, readLiveMessage, signalMessage, type IceServer, type LiveHint, type LiveSignal } from "@/lib/realtime-protocol";

/** The header each request to the API carries with its tab's ID, which the server puts in its hint as `from`. */
export const LIVE_TAB_HEADER = "x-live-tab";
/** The first wait before trying again; each failure in a row doubles it. */
export const RECONNECT_FIRST_MS = 1_000;
/** The longest wait between attempts. */
export const RECONNECT_MAX_MS = 5 * 60_000;
/** Each wait is longer by up to this share, at random, so a browser's tabs and different browsers don't retry together. */
export const RECONNECT_JITTER = 0.25;
/** After this many failed attempts within GIVE_UP_WINDOW_MS, a tab stops trying until it's shown again or reloaded. */
export const GIVE_UP_FAILURES = 10;
export const GIVE_UP_WINDOW_MS = 60 * 60_000;
/** A socket that drops sooner than this after its hello counts as a failure, so a Worker that accepts and drops at once still backs off. */
export const STABLE_AFTER_MS = 60_000;
/** An attempt with no hello this long after it started fails. */
export const HELLO_WITHIN_MS = 10_000;
/** How often an open socket checks it still works, and how long the answer may take before it's given up for dead. */
export const PING_EVERY_MS = 60_000;
export const PONG_WITHIN_MS = 10_000;
/** Hints arriving this close together make one refresh. */
export const HINT_GATHER_MS = 1_000;
/** A hidden tab keeps its socket this long, then closes it; it reconnects when it's shown again. */
export const HIDDEN_GRACE_MS = 60_000;
/** A ticket this close to expiring is renewed before connecting with it. */
export const TICKET_MARGIN_MS = 60_000;

/** What the app's token route gives a tab to connect with (src/app/api/realtime/token/route.ts). */
export type LiveTicket = { url: string; token: string; expiresAt: number };

/**
 * Where a browser's connection stands. "live": connected, so its pages wait for hints instead of checking on a
 * timer. "off": the app says live updates aren't set up; nothing more until a reload. Anything else: not
 * connected, so pages behave as they did before live updates.
 */
export type LiveStatus = "stopped" | "connecting" | "live" | "waiting" | "gave-up" | "off";

/** The wait before attempt `failures + 1`, after that many failures in a row: 1, 2, 4, 8 seconds… up to 5 minutes, with jitter. */
export function reconnectDelay(failures: number, random: () => number = Math.random) {
  const step = Number.isFinite(failures) ? Math.min(Math.max(Math.floor(failures), 1), 30) : 1;
  const base = Math.min(RECONNECT_FIRST_MS * 2 ** (step - 1), RECONNECT_MAX_MS);
  const jitter = Math.min(Math.max(random(), 0), 1) * RECONNECT_JITTER;
  return Math.min(Math.round(base * (1 + jitter)), RECONNECT_MAX_MS);
}

/** The failed attempts of the last GIVE_UP_WINDOW_MS. `record()` returns how many there are, counting the new one. */
export function createFailureLog(now: () => number) {
  let times: number[] = [];
  const recent = () => {
    const at = now();
    times = times.filter((time) => at - time < GIVE_UP_WINDOW_MS);
    return times;
  };
  return {
    record() {
      recent().push(now());
      return times.length;
    },
    count() {
      return recent().length;
    },
  };
}

/** Pages that show chats, where a chat's hint refreshes the page; elsewhere it updates only the counts. */
export function pageShowsChats(pathname: string) {
  return pathname === "/chats" || /^\/projects\/[^/]+\/chat\/?$/.test(pathname);
}

export type LiveSocketHandlers = { message(text: string): void; close(): void };
export type LiveSocketHandle = { send(text: string): void; close(): void };

export type LiveConnectionDeps = {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
  /** A ticket from the app; null when live updates are off. Throws when it can't tell, offline say. */
  getTicket(): Promise<LiveTicket | null>;
  /** Opens a socket. `close` runs once, when it closes or fails, unless the connection closed it itself. */
  open(url: string, handlers: LiveSocketHandlers): LiveSocketHandle;
  onStatus(status: LiveStatus): void;
  onHint(hint: LiveHint): void;
  /** A message from another of the person's devices (#743). */
  onSignal(signal: LiveSignal): void;
  /** Connected again after hints may have been missed: refresh as if each page was come back to. */
  onResync(): void;
};

/**
 * One browser's connection to the Worker, with the guards on the daily limit: an attempt waits
 * `reconnectDelay()` after each failure in a row; after GIVE_UP_FAILURES failures in GIVE_UP_WINDOW_MS it stops
 * until `wake()` (the tab shown again, or back online), which tries once more; a socket that drops within
 * STABLE_AFTER_MS of its hello is a failure too. A socket that worked longer reconnects after about a second.
 */
export function createLiveConnection(deps: LiveConnectionDeps) {
  const failures = createFailureLog(() => deps.now());
  let status: LiveStatus = "stopped";
  /** Failures in a row since the last socket that stayed up STABLE_AFTER_MS. */
  let inARow = 0;
  /** Each attempt's callbacks check this, so a stopped or replaced attempt's events change nothing. */
  let attempt = 0;
  let socket: LiveSocketHandle | null = null;
  let ticket: LiveTicket | null = null;
  /** How devices connect to each other, from the last hello; null when the Worker is too old to pass their signals on. */
  let ice: IceServer[] | null = null;
  /** Hints may have been missed since start(): the next hello resyncs. */
  let missed = false;
  const timers = { retry: null as unknown, hello: null as unknown, stable: null as unknown, ping: null as unknown, pong: null as unknown };

  function setStatus(next: LiveStatus) {
    if (status === next) return;
    status = next;
    deps.onStatus(next);
  }

  function clearTimer(name: keyof typeof timers) {
    if (timers[name] !== null) deps.clearTimeout(timers[name]);
    timers[name] = null;
  }

  function clearTimers() {
    for (const name of Object.keys(timers) as (keyof typeof timers)[]) clearTimer(name);
  }

  /** Closes the socket, if any; its late events then belong to no attempt. */
  function closeSocket() {
    attempt += 1;
    const open = socket;
    socket = null;
    open?.close();
  }

  async function connect() {
    clearTimers();
    closeSocket();
    const id = ++attempt;
    setStatus("connecting");
    if (!ticket || ticket.expiresAt - deps.now() < TICKET_MARGIN_MS) {
      let fresh: LiveTicket | null;
      try {
        fresh = await deps.getTicket();
      } catch {
        if (id === attempt) fail();
        return;
      }
      if (id !== attempt) return;
      if (!fresh) {
        setStatus("off");
        return;
      }
      ticket = fresh;
    }
    const url = `${ticket.url}?token=${encodeURIComponent(ticket.token)}`;
    socket = deps.open(url, {
      message: (text) => {
        if (id === attempt) receive(text);
      },
      close: () => {
        if (id !== attempt) return;
        socket = null;
        dropped();
      },
    });
    timers.hello = deps.setTimeout(() => {
      timers.hello = null;
      if (id === attempt) fail();
    }, HELLO_WITHIN_MS);
  }

  function receive(text: string) {
    const message = readLiveMessage(text);
    if (message === PONG) {
      clearTimer("pong");
      return;
    }
    if (!message) return;
    if (message.type === "hint") {
      if (status === "live") deps.onHint(message.hint);
      return;
    }
    if (message.type === "signal") {
      if (status === "live") deps.onSignal(message.signal);
      return;
    }
    if (status === "live") return;
    clearTimer("hello");
    ice = message.ice ?? null;
    setStatus("live");
    timers.stable = deps.setTimeout(() => {
      timers.stable = null;
      inARow = 0;
    }, STABLE_AFTER_MS);
    schedulePing();
    if (missed) {
      missed = false;
      deps.onResync();
    }
  }

  function schedulePing() {
    timers.ping = deps.setTimeout(() => {
      timers.ping = null;
      ping();
      schedulePing();
    }, PING_EVERY_MS);
  }

  function ping() {
    if (status !== "live" || !socket) return;
    socket.send(PING);
    if (timers.pong !== null) return;
    timers.pong = deps.setTimeout(() => {
      timers.pong = null;
      // No answer: the socket is dead without having said so, as after a laptop sleeps.
      closeSocket();
      dropped();
    }, PONG_WITHIN_MS);
  }

  /** The socket closed: a failure, unless it had stayed up long enough to count as working. */
  function dropped() {
    const worked = status === "live" && timers.stable === null;
    if (!worked) {
      fail();
      return;
    }
    clearTimers();
    missed = true;
    setStatus("waiting");
    timers.retry = deps.setTimeout(() => {
      timers.retry = null;
      void connect();
    }, reconnectDelay(1, deps.random));
  }

  function fail() {
    clearTimers();
    closeSocket();
    missed = true;
    inARow += 1;
    if (failures.record() >= GIVE_UP_FAILURES) {
      // The next attempt, after a wake, starts with a new ticket, in case the old one is what's refused.
      ticket = null;
      setStatus("gave-up");
      return;
    }
    setStatus("waiting");
    timers.retry = deps.setTimeout(() => {
      timers.retry = null;
      void connect();
    }, reconnectDelay(inARow, deps.random));
  }

  return {
    /** Connects, unless already connected or trying, or live updates are off. */
    start() {
      if (status !== "stopped") return;
      missed = false;
      void connect();
    },
    /** Closes the socket and stops trying; the failures stay counted, so stopping and starting can't skip a wait. */
    stop() {
      attempt += 1;
      clearTimers();
      closeSocket();
      if (status !== "off") setStatus("stopped");
    },
    /** The tab shown again, or back online: after giving up, one more attempt; while connected, a check that it still works. */
    wake() {
      if (status === "gave-up") void connect();
      else if (status === "live") ping();
    },
    /** Sends a signal to the person's other devices, when they can be reached: whoever waits for an answer stops waiting by itself. */
    signal(signal: LiveSignal) {
      if (status === "live" && ice) socket?.send(signalMessage(signal));
    },
    status: () => status,
    ice: () => ice,
  };
}

/** Gathers hints for HINT_GATHER_MS after the first, then delivers them once, each kind of change once, with when the newest arrived. */
export function createHintGatherer(
  deliver: (batch: { hints: LiveHint[]; newestAt: number }) => void,
  timers: { setTimeout(callback: () => void, ms: number): unknown; clearTimeout(handle: unknown): void },
) {
  let hints = new Map<string, LiveHint>();
  let newestAt = 0;
  let timer: unknown = null;

  function flush() {
    timer = null;
    const batch = { hints: [...hints.values()], newestAt };
    hints = new Map();
    newestAt = 0;
    if (batch.hints.length) deliver(batch);
  }

  return {
    add(hint: LiveHint, at: number) {
      // Which tab made a change doesn't matter to the tabs that didn't.
      const key = JSON.stringify([hint.kind, hint.projectId ?? null, hint.users ?? null]);
      if (!hints.has(key)) hints.set(key, hint);
      newestAt = Math.max(newestAt, at);
      timer ??= timers.setTimeout(flush, HINT_GATHER_MS);
    },
    clear() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      hints = new Map();
      newestAt = 0;
    },
  };
}
