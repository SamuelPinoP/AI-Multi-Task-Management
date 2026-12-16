import assert from "node:assert/strict";
import test from "node:test";
import {
  CHAT_CHECK_WAITS_MS,
  chatCheckWait,
  chatVersion,
  chatVersionOf,
  createChatChecks,
  sameChatMessages,
  type ChatCheckResult,
} from "./chat-checks-core";

/** A clock whose timers fire only when the test moves it, letting each check finish before the next timer. */
function fakeTimers() {
  let time = 0;
  let nextHandle = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    now: () => time,
    timers: {
      now: () => time,
      setTimeout: (callback: () => void, ms: number) => {
        const handle = nextHandle++;
        pending.set(handle, { at: time + ms, callback });
        return handle;
      },
      clearTimeout: (handle: unknown) => {
        pending.delete(handle as number);
      },
    },
    /** Moves the clock forward, firing each timer when its time comes and letting the check it starts finish. */
    async advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const [due] = [...pending.entries()].filter(([, entry]) => entry.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!due) break;
        pending.delete(due[0]);
        time = due[1].at;
        due[1].callback();
        await settle();
      }
      time = end;
      await settle();
    },
    settle,
  };
}

/** A chat whose checks answer from `results` in turn ("quiet" once they run out), recording when each ran. */
function chatWith(clock: ReturnType<typeof fakeTimers>, results: ChatCheckResult[] = []) {
  const ranAt: number[] = [];
  const checks = createChatChecks(async () => {
    ranAt.push(clock.now());
    return results.shift() ?? "quiet";
  }, clock.timers);
  return { checks, ranAt };
}

/** The waits between checks, in seconds, starting from the moment the checks started. */
function waits(ranAt: number[], startedAt = 0) {
  return ranAt.map((at, index) => (at - (index === 0 ? startedAt : ranAt[index - 1])) / 1000);
}

test("the wait grows after each check that finds nothing new: 7, 7, 15, 15, then 30 seconds", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 50].map((quietChecks) => chatCheckWait(quietChecks)),
    [7_000, 7_000, 15_000, 15_000, 30_000, 30_000, 30_000],
  );
  assert.equal(chatCheckWait(-1), 7_000);
  assert.equal(chatCheckWait(Number.NaN), 7_000);
  assert.equal(CHAT_CHECK_WAITS_MS.at(-1), 30_000);
});

test("a quiet chat checks 7, 7, 15, 15, then every 30 seconds", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  await clock.advance(5 * 60_000);
  assert.deepEqual(waits(ranAt).slice(0, 7), [7, 7, 15, 15, 30, 30, 30]);
  // 44 seconds for the first four checks, then one every 30: 4 + 8 in five minutes, where every 7 seconds made 42.
  assert.equal(ranAt.length, 12);
});

test("an hour of a quiet open chat is about 120 checks instead of 514", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  await clock.advance(60 * 60_000);
  assert.equal(ranAt.length, 122);
  assert.equal(Math.floor((60 * 60_000) / 7_000), 514);
});

test("a check that finds something new brings the wait back to 7 seconds, then it grows again", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock, ["quiet", "quiet", "quiet", "quiet", "new"]);
  checks.start();
  await clock.advance(3 * 60_000);
  assert.deepEqual(waits(ranAt).slice(0, 9), [7, 7, 15, 15, 30, 7, 7, 15, 15]);
});

test("typing or sending brings a 30-second wait down to 7 seconds", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  await clock.advance(50_000); // checks at 7, 14, 29 and 44 s; the next waits 30 s, until 74 s
  assert.equal(ranAt.length, 4);
  checks.activity();
  await clock.advance(7_000);
  assert.deepEqual(ranAt.slice(4), [57_000]);
  // And the waits grow again from the start.
  await clock.advance(60_000);
  assert.deepEqual(waits(ranAt.slice(4), 50_000).slice(0, 4), [7, 7, 15, 15]);
});

test("typing never puts off a check that's due sooner", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  // A keystroke every second: the first check still comes at 7 seconds, and the next 7 seconds after it.
  for (let second = 0; second < 15; second += 1) {
    checks.activity();
    await clock.advance(1_000);
  }
  assert.deepEqual(ranAt, [7_000, 14_000]);
});

test("coming back to the page checks at once, and the waits carry on from there", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  await clock.advance(50_000); // four quiet checks; the next is due at 74 s
  checks.checkNow();
  await clock.settle();
  assert.equal(ranAt.at(-1), 50_000);
  await clock.advance(30_000);
  assert.deepEqual(ranAt.slice(4), [50_000, 80_000]);
});

test("checks that don't look (a hidden or idle page) leave the wait as it was", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock, ["quiet", "quiet", "skipped", "skipped", "skipped", "quiet"]);
  checks.start();
  await clock.advance(2 * 60_000);
  assert.deepEqual(waits(ranAt).slice(0, 7), [7, 7, 15, 15, 15, 15, 15]);
});

test("a check that fails counts as finding nothing new", async () => {
  const clock = fakeTimers();
  const ranAt: number[] = [];
  const checks = createChatChecks(async () => {
    ranAt.push(clock.now());
    throw new Error("offline");
  }, clock.timers);
  checks.start();
  await clock.advance(60_000);
  assert.deepEqual(waits(ranAt), [7, 7, 15, 15]);
});

test("only one check runs at a time, and none after stopping", async () => {
  const clock = fakeTimers();
  let finish: (result: ChatCheckResult) => void = () => undefined;
  let started = 0;
  const checks = createChatChecks(
    () =>
      new Promise<ChatCheckResult>((resolve) => {
        started += 1;
        finish = resolve;
      }),
    clock.timers,
  );
  checks.start();
  await clock.advance(7_000);
  assert.equal(started, 1);
  // Coming back or typing while it runs starts no second one.
  checks.checkNow();
  checks.activity();
  await clock.advance(60_000);
  assert.equal(started, 1);
  // Once it ends, the next waits 7 seconds (typing reset the count).
  finish("quiet");
  await clock.settle();
  await clock.advance(7_000);
  assert.equal(started, 2);
  // Stopped while a check runs: it schedules nothing more.
  checks.stop();
  finish("new");
  await clock.advance(5 * 60_000);
  checks.checkNow();
  checks.activity();
  await clock.advance(60_000);
  assert.equal(started, 2);
});

test("while the live-updates socket is connected, the chat checks once, then only when told", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  await clock.advance(3_000);
  checks.setLive(true);
  await clock.settle();
  assert.deepEqual(ranAt, [3_000], "one check as the socket connects");
  await clock.advance(60 * 60_000);
  checks.activity();
  await clock.advance(60_000);
  assert.deepEqual(ranAt, [3_000], "no timed checks, and typing brings none");
  // A hint, or coming back to the page.
  checks.checkNow();
  await clock.settle();
  assert.equal(ranAt.length, 2);
  checks.setLive(true);
  await clock.settle();
  assert.equal(ranAt.length, 2, "already live: nothing new");
});

test("when the socket drops, the chat goes back to checking every 7 seconds", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  checks.setLive(true);
  await clock.advance(10 * 60_000);
  const before = ranAt.length;
  checks.setLive(false);
  await clock.advance(CHAT_CHECK_WAITS_MS[0]);
  assert.equal(ranAt.length, before + 1);
  assert.equal(ranAt.at(-1), 10 * 60_000 + CHAT_CHECK_WAITS_MS[0]);
});

test("a chat stopped while live stays stopped", async () => {
  const clock = fakeTimers();
  const { checks, ranAt } = chatWith(clock);
  checks.start();
  checks.setLive(true);
  await clock.settle();
  checks.stop();
  checks.setLive(false);
  checks.setLive(true);
  await clock.advance(60_000);
  assert.equal(ranAt.length, 1);
});

test("a chat's version counts its messages, its latest change and its pins, as the API does", () => {
  assert.equal(chatVersion(3, 1_700_000_000_123, 1), "3:1700000000123:1");
  assert.equal(
    chatVersionOf([
      { id: "a", updatedAt: "2026-12-01T10:00:00.000Z", pinned: false },
      { id: "b", updatedAt: "2026-12-03T08:30:00.250Z", pinned: true },
      { id: "c", updatedAt: "2026-12-02T09:00:00.000Z", pinned: false },
    ]),
    chatVersion(3, Date.parse("2026-12-03T08:30:00.250Z"), 1),
  );
  // An empty chat, and a direct chat that doesn't exist yet, are "0:0:0" on both sides.
  assert.equal(chatVersionOf([]), "0:0:0");
  assert.equal(chatVersion(0, 0, 0), "0:0:0");
});

test("the same messages in another order are the same; an edit, a pin, a new or a deleted message isn't", () => {
  const shown = [
    { id: "a", updatedAt: "2026-12-01T10:00:00.000Z", pinned: false },
    { id: "b", updatedAt: "2026-12-02T10:00:00.000Z", pinned: true },
  ];
  assert.equal(sameChatMessages(shown, [shown[1], shown[0]]), true);
  assert.equal(sameChatMessages(shown, [shown[0], { ...shown[1], updatedAt: "2026-12-04T10:00:00.000Z" }]), false);
  assert.equal(sameChatMessages(shown, [shown[0], { ...shown[1], pinned: false }]), false);
  assert.equal(sameChatMessages(shown, [...shown, { id: "c", updatedAt: "2026-12-04T10:00:00.000Z", pinned: false }]), false);
  assert.equal(sameChatMessages(shown, [shown[0]]), false);
  assert.equal(sameChatMessages(shown, [shown[0], { ...shown[1], id: "d" }]), false);
});
