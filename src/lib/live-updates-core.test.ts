import assert from "node:assert/strict";
import test from "node:test";
import {
  createHintGatherer,
  createLiveConnection,
  GIVE_UP_FAILURES,
  GIVE_UP_WINDOW_MS,
  HELLO_WITHIN_MS,
  HINT_GATHER_MS,
  pageShowsChats,
  PING_EVERY_MS,
  PONG_WITHIN_MS,
  RECONNECT_MAX_MS,
  reconnectDelay,
  STABLE_AFTER_MS,
  type LiveSocketHandlers,
  type LiveStatus,
  type LiveTicket,
} from "./live-updates-core";
import { helloMessage, hintMessage, ICE_SERVERS, PING, PONG, signalMessage, type LiveHint, type LiveSignal } from "./realtime-protocol";

/** Timers on a clock that moves only when a test moves it. */
function fakeClock(start = Date.parse("2026-12-15T12:00:00.000Z")) {
  let now = start;
  let nextId = 1;
  const due = new Map<number, { at: number; callback: () => void }>();
  const clock = {
    now: () => now,
    setTimeout(callback: () => void, ms: number) {
      const id = nextId++;
      due.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle: unknown) {
      due.delete(handle as number);
    },
    /** Moves the clock, running each timer at its time, and the promises it starts. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await settle();
        const [id, next] = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (id === undefined || !next || next.at > end) break;
        due.delete(id);
        now = next.at;
        next.callback();
      }
      now = end;
      await settle();
    },
  };
  return clock;
}

async function settle() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

type Behavior = "refuse" | "accept" | "silent";

/** A Worker stand-in: each attempt is refused, accepted with a hello, or left without an answer. */
function setUp({ behavior = "accept" as Behavior, random = 0, ticket = true, hello = helloMessage() } = {}) {
  const clock = fakeClock();
  const attempts: number[] = [];
  const statuses: LiveStatus[] = [];
  const hints: LiveHint[] = [];
  const signals: LiveSignal[] = [];
  const sent: string[] = [];
  let resyncs = 0;
  let tickets = 0;
  let sockets: { handlers: LiveSocketHandlers; closed: boolean }[] = [];
  const stand = { behavior };
  const connection = createLiveConnection({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    random: () => random,
    async getTicket(): Promise<LiveTicket | null> {
      tickets += 1;
      return ticket ? { url: "ws://realtime.test/connect", token: `token-${tickets}`, expiresAt: clock.now() + 60 * 60_000 } : null;
    },
    open(url, handlers) {
      assert.match(url, /^ws:\/\/realtime\.test\/connect\?token=token-\d+$/);
      attempts.push(clock.now());
      const socket = { handlers, closed: false };
      sockets.push(socket);
      if (stand.behavior === "refuse") clock.setTimeout(() => !socket.closed && handlers.close(), 5);
      if (stand.behavior === "accept") clock.setTimeout(() => !socket.closed && handlers.message(hello), 5);
      return {
        send: (text) => sent.push(text),
        close: () => {
          socket.closed = true;
        },
      };
    },
    onStatus: (status) => statuses.push(status),
    onHint: (hint) => hints.push(hint),
    onSignal: (signal) => signals.push(signal),
    onResync: () => {
      resyncs += 1;
    },
  });
  return {
    clock,
    connection,
    stand,
    attempts,
    statuses,
    hints,
    signals,
    sent,
    resyncs: () => resyncs,
    tickets: () => tickets,
    /** The open socket, from the Worker's side. */
    socket: () => sockets.at(-1)!,
    dropAll() {
      for (const socket of sockets) if (!socket.closed) socket.handlers.close();
      sockets = sockets.filter((socket) => !socket.closed);
    },
  };
}

test("each failure in a row doubles the wait, from 1 second up to 5 minutes, with up to 25% more at random", () => {
  assert.deepEqual(
    Array.from({ length: 11 }, (_, index) => reconnectDelay(index + 1, () => 0)),
    [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, RECONNECT_MAX_MS, RECONNECT_MAX_MS],
  );
  assert.deepEqual(
    [1, 2, 3, 9, 50].map((failures) => reconnectDelay(failures, () => 1)),
    [1_250, 2_500, 5_000, RECONNECT_MAX_MS, RECONNECT_MAX_MS],
  );
  for (const odd of [0, -3, Number.NaN, 1.7]) assert.equal(reconnectDelay(odd, () => 0), 1_000);
  assert.equal(reconnectDelay(1, () => 7), 1_250, "jitter stays within 25%");
});

test("with the Worker down, a tab makes at most 6 attempts in its first minute", async () => {
  for (const random of [0, 0.5, 1]) {
    const live = setUp({ behavior: "refuse", random });
    live.connection.start();
    await live.clock.advance(60_000);
    assert.ok(live.attempts.length <= 6, `${live.attempts.length} attempts with jitter ${random}`);
    assert.ok(live.attempts.length >= 5, "it does keep trying");
    assert.equal(live.connection.status(), "waiting");
  }
});

test(`after ${GIVE_UP_FAILURES} failures within an hour a tab stops, until it's shown again`, async () => {
  const live = setUp({ behavior: "refuse" });
  live.connection.start();
  await live.clock.advance(30 * 60_000);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES);
  assert.equal(live.connection.status(), "gave-up");
  await live.clock.advance(5 * 60 * 60_000);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES, "no more attempts on its own");

  // Shown again: one attempt. Hours on, the old failures have aged out, so it keeps trying, at its longest wait.
  live.connection.wake();
  await live.clock.advance(100);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES + 1);
  assert.equal(live.connection.status(), "waiting");
  await live.clock.advance(RECONNECT_MAX_MS - 1_000);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES + 1);
  await live.clock.advance(1_000);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES + 2);
});

test("shown again within the hour, a tab that gave up tries exactly once", async () => {
  const live = setUp({ behavior: "refuse" });
  live.connection.start();
  await live.clock.advance(20 * 60_000);
  assert.equal(live.connection.status(), "gave-up");
  live.connection.wake();
  await live.clock.advance(GIVE_UP_WINDOW_MS / 4);
  assert.equal(live.attempts.length, GIVE_UP_FAILURES + 1);
  assert.equal(live.connection.status(), "gave-up");
  // That attempt asked for a new ticket, in case the old one was refused.
  assert.equal(live.tickets(), 2);
});

test("a socket that drops soon after its hello still backs off", async () => {
  const live = setUp();
  live.connection.start();
  // The Worker accepts each socket, then drops it after 10 seconds.
  for (let round = 0; round < 6; round += 1) {
    await live.clock.advance(10_000);
    live.dropAll();
  }
  const gaps = live.attempts.slice(1).map((at, index) => at - live.attempts[index]);
  assert.ok(gaps.every((gap, index) => index === 0 || gap >= gaps[index - 1]), `waits grow: ${gaps.join(", ")}`);
  assert.ok(live.attempts.length < 6, `${live.attempts.length} attempts in a minute`);
});

test("connected, a tab passes hints on and checks its socket every minute", async () => {
  const live = setUp();
  live.connection.start();
  await live.clock.advance(100);
  assert.equal(live.connection.status(), "live");
  assert.deepEqual(live.statuses, ["connecting", "live"]);
  assert.equal(live.resyncs(), 0, "the page has just loaded");

  live.socket().handlers.message(hintMessage({ kind: "change" }));
  live.socket().handlers.message("not a message");
  assert.deepEqual(live.hints, [{ kind: "change" }]);

  for (let minute = 0; minute < 3; minute += 1) {
    await live.clock.advance(PING_EVERY_MS);
    assert.equal(live.sent.at(-1), PING);
    live.socket().handlers.message(PONG);
  }
  assert.equal(live.connection.status(), "live");
  assert.equal(live.attempts.length, 1);
});

test("connected, a tab exchanges signals with the person's other devices (#743)", async () => {
  const live = setUp();
  const want = { from: "tab-1", data: { kind: "want", file: "f1" } };
  live.connection.signal(want);
  live.connection.start();
  live.connection.signal(want);
  await live.clock.advance(100);
  assert.deepEqual(live.sent, [], "nothing goes out before the hello");
  assert.deepEqual(live.connection.ice(), ICE_SERVERS);

  live.connection.signal(want);
  assert.deepEqual(live.sent, [signalMessage(want)]);
  const have = { from: "tab-2", to: "tab-1", data: { kind: "have", file: "f1" } };
  live.socket().handlers.message(signalMessage(have));
  assert.deepEqual(live.signals, [have]);
  assert.deepEqual(live.hints, []);

  live.connection.stop();
  live.connection.signal(want);
  assert.equal(live.sent.length, 1);
});

test("a Worker from before signals gets none, and the tab knows (#743)", async () => {
  const live = setUp({ hello: JSON.stringify({ type: "hello" }) });
  live.connection.start();
  await live.clock.advance(100);
  assert.equal(live.connection.status(), "live");
  assert.equal(live.connection.ice(), null);
  live.connection.signal({ from: "tab-1", data: { kind: "want" } });
  assert.deepEqual(live.sent, []);
});

test("a socket that stops answering pings is replaced, and the pages catch up once it's back", async () => {
  const live = setUp();
  live.connection.start();
  await live.clock.advance(PING_EVERY_MS + 10);
  assert.equal(live.sent.at(-1), PING);
  assert.equal(live.connection.status(), "live");
  await live.clock.advance(PONG_WITHIN_MS);
  assert.equal(live.connection.status(), "waiting");
  await live.clock.advance(2_000);
  assert.equal(live.connection.status(), "live");
  assert.equal(live.attempts.length, 2);
  assert.equal(live.resyncs(), 1);
  assert.equal(live.tickets(), 1, "the ticket is used again while it's valid");
});

test("a socket that worked a while reconnects within about a second when it drops", async () => {
  const live = setUp({ random: 1 });
  live.connection.start();
  await live.clock.advance(STABLE_AFTER_MS + 1_000);
  live.dropAll();
  assert.equal(live.connection.status(), "waiting");
  await live.clock.advance(1_250 + 10);
  assert.equal(live.connection.status(), "live");
  assert.equal(live.resyncs(), 1);
});

test("an attempt with no hello fails after 10 seconds", async () => {
  const live = setUp({ behavior: "silent" });
  live.connection.start();
  await live.clock.advance(HELLO_WITHIN_MS - 1);
  assert.equal(live.connection.status(), "connecting");
  await live.clock.advance(1);
  assert.equal(live.connection.status(), "waiting");
  assert.equal(live.socket().closed, true);
});

test("when the app says live updates are off, nothing connects until a reload", async () => {
  const live = setUp({ ticket: false });
  live.connection.start();
  await live.clock.advance(60 * 60_000);
  live.connection.wake();
  live.connection.stop();
  live.connection.start();
  await live.clock.advance(60_000);
  assert.equal(live.attempts.length, 0);
  assert.equal(live.connection.status(), "off");
  assert.equal(live.tickets(), 1);
});

test("a ticket close to expiring is renewed before connecting", async () => {
  const live = setUp();
  live.connection.start();
  await live.clock.advance(STABLE_AFTER_MS + 1_000);
  live.connection.stop();
  await live.clock.advance(59 * 60_000);
  live.connection.start();
  await live.clock.advance(100);
  assert.equal(live.connection.status(), "live");
  assert.equal(live.tickets(), 2);
});

test("stopped, a tab closes its socket, ignores it and tries nothing more", async () => {
  const live = setUp();
  live.connection.start();
  await live.clock.advance(100);
  const socket = live.socket();
  live.connection.stop();
  assert.equal(socket.closed, true);
  assert.equal(live.connection.status(), "stopped");
  socket.handlers.message(hintMessage({ kind: "change" }));
  socket.handlers.close();
  await live.clock.advance(10 * 60_000);
  assert.deepEqual(live.hints, []);
  assert.equal(live.attempts.length, 1);
  // Started again (the tab shown after a while hidden), it connects at once; that start's page refreshes on its own.
  live.connection.start();
  await live.clock.advance(100);
  assert.equal(live.connection.status(), "live");
  assert.equal(live.resyncs(), 0);
});

test("hints arriving within a second make one delivery, each change once", async () => {
  const clock = fakeClock();
  const batches: { hints: LiveHint[]; newestAt: number }[] = [];
  const gatherer = createHintGatherer((batch) => batches.push(batch), clock);
  const start = clock.now();
  gatherer.add({ kind: "change", from: "tab-a" }, start);
  await clock.advance(300);
  gatherer.add({ kind: "change", from: "tab-b" }, clock.now());
  gatherer.add({ kind: "chat", projectId: "p1" }, clock.now());
  await clock.advance(HINT_GATHER_MS - 301);
  assert.equal(batches.length, 0);
  await clock.advance(1);
  assert.deepEqual(batches, [{ hints: [{ kind: "change", from: "tab-a" }, { kind: "chat", projectId: "p1" }], newestAt: start + 300 }]);

  gatherer.add({ kind: "direct", users: ["a", "b"] }, clock.now());
  gatherer.clear();
  await clock.advance(HINT_GATHER_MS * 2);
  assert.equal(batches.length, 1);
});

test("chat pages are the Chats page and a project's chat", () => {
  assert.equal(pageShowsChats("/chats"), true);
  assert.equal(pageShowsChats("/projects/cm1/chat"), true);
  assert.equal(pageShowsChats("/projects/cm1"), false);
  assert.equal(pageShowsChats("/projects/cm1/board"), false);
  assert.equal(pageShowsChats("/tasks"), false);
});
