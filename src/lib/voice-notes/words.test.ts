import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LAST_WORDS_MS, type DictationProblem, type Recognizer } from "../dictation-core";
import { listenOn, type WordsSoFar } from "./words";

/** One recognizer result: words that are sure (`final`), or that may still change. */
const result = (transcript: string, final = false) => Object.assign([{ transcript }], { isFinal: final });

/** A browser's recognizer that hears what the test says. */
class FakeRecognizer implements Recognizer {
  lang = "";
  continuous = false;
  interimResults = false;
  unspokenPunctuation = false;
  onaudiostart: Recognizer["onaudiostart"] = null;
  onresult: Recognizer["onresult"] = null;
  onerror: Recognizer["onerror"] = null;
  onend: Recognizer["onend"] = null;
  calls: string[] = [];
  constructor(private readonly refuses = false) {}
  start() {
    if (this.refuses) throw new DOMException("already started", "InvalidStateError");
    this.calls.push("start");
  }
  stop() {
    this.calls.push("stop");
  }
  abort() {
    this.calls.push("abort");
  }
  hear(...results: ReturnType<typeof result>[]) {
    this.onresult?.({ results });
  }
}

function start(t: TestContext, { online = true, make = () => new FakeRecognizer() as FakeRecognizer | null } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const recognizers: FakeRecognizer[] = [];
  const shown: WordsSoFar[] = [];
  const stopped: DictationProblem[] = [];
  let started = 0;
  const words = listenOn({
    createRecognizer() {
      const recognizer = make();
      if (recognizer) recognizers.push(recognizer);
      return recognizer;
    },
    lang: "pt-PT",
    isOnline: () => online,
    onStart: () => (started += 1),
    onWords: (soFar) => shown.push(soFar),
    onStopped: (problem) => stopped.push(problem),
  });
  return {
    words,
    recognizers,
    stopped,
    started: () => started,
    /** The one that listens now, or the last one. */
    now: () => recognizers[recognizers.length - 1],
    shown: () => shown[shown.length - 1],
    tick: (ms: number) => t.mock.timers.tick(ms),
  };
}

/** What a promise resolved with, or "waits". */
const answerOf = (promise: Promise<string>) => Promise.race([promise, new Promise<string>((resolve) => setImmediate(() => resolve("waits")))]);

test("it shows the words as they come, with what may still change apart", (t) => {
  const { now, shown, started } = start(t);
  assert.deepEqual([now().calls, now().lang, now().interimResults, now().unspokenPunctuation], [["start"], "pt-PT", true, true]);
  assert.equal(started(), 0);
  now().onaudiostart?.();
  assert.equal(started(), 1);
  now().hear(result("we take"));
  assert.deepEqual(shown(), { said: "", changing: "we take" });
  // What the next guess says again is settled, and so is what the recognizer is sure of.
  now().hear(result("we take the"));
  assert.deepEqual(shown(), { said: "we take", changing: "the" });
  now().hear(result("We take the train.", true), result("then"));
  assert.deepEqual(shown(), { said: "We take the train.", changing: "then" });
});

test("a recognizer that ends at a pause is followed by another one, and the words go on", (t) => {
  const { now, shown, tick, recognizers, stopped } = start(t);
  now().hear(result("We take the train.", true));
  now().onend?.();
  assert.equal(recognizers.length, 2);
  assert.deepEqual(shown(), { said: "We take the train.", changing: "" });
  now().hear(result("and have"));
  assert.deepEqual(shown(), { said: "We take the train.", changing: "and have" });
  // Nothing said for a while, which some call an error.
  now().onerror?.({ error: "no-speech" });
  assert.deepEqual(shown(), { said: "We take the train. and have", changing: "" });
  tick(20_000);
  now().onend?.();
  assert.equal(recognizers.length, 4);
  assert.deepEqual(now().calls, ["start"]);
  assert.deepEqual(stopped, []);
});

test("one that keeps ending at once is no use", (t) => {
  const { now, tick, recognizers, stopped, words } = start(t);
  now().onend?.();
  assert.equal(recognizers.length, 1, "it's left alone for a moment");
  tick(300);
  assert.equal(recognizers.length, 2);
  now().onend?.();
  tick(300);
  assert.deepEqual(stopped, []);
  now().onend?.();
  tick(10_000);
  assert.deepEqual([recognizers.length, stopped], [3, ["other"]]);
  // It doesn't start again after a pause either.
  words.pause();
  words.resume();
  tick(10_000);
  assert.equal(recognizers.length, 3);
});

test("one that lasted or heard something in between starts the count again", (t) => {
  const { now, tick, recognizers, stopped } = start(t);
  const endsAtOnce = () => {
    now().onend?.();
    tick(300);
  };
  endsAtOnce();
  endsAtOnce();
  now().hear(result("hello", true));
  now().onend?.();
  endsAtOnce();
  endsAtOnce();
  assert.deepEqual([recognizers.length, stopped], [6, []]);
});

test("what it can't go on after stops it, and the words stay", async (t) => {
  const { now, shown, stopped, words, recognizers } = start(t, { online: false });
  now().hear(result("We take the train.", true));
  now().onerror?.({ error: "network" });
  assert.deepEqual(stopped, ["offline"]);
  assert.deepEqual(shown(), { said: "We take the train.", changing: "" });
  assert.equal(recognizers.length, 1);
  assert.equal(await answerOf(words.finish()), "We take the train.");
});

test("a browser without a recognizer, or whose recognizer doesn't start, says so", async (t) => {
  assert.deepEqual(start(t, { make: () => null }).stopped, ["no-answer"]);
  t.mock.timers.reset();
  const { stopped, tick, recognizers } = start(t, { make: () => new FakeRecognizer(true) });
  assert.deepEqual(stopped, [], "after it has returned");
  for (let index = 0; index < 3; index += 1) {
    await Promise.resolve();
    tick(300);
  }
  assert.deepEqual([stopped, recognizers.length], [["other"], 3]);
});

test("at the end it waits for the last words", async (t) => {
  const { now, words } = start(t);
  now().hear(result("we take the"));
  const all = words.finish();
  assert.deepEqual(now().calls, ["start", "stop"]);
  assert.equal(await answerOf(all), "waits");
  now().hear(result("We take the train.", true));
  now().onend?.();
  assert.equal(await answerOf(all), "We take the train.");
});

test("a recognizer that says nothing at the end doesn't hold the words back", async (t) => {
  const { now, words, tick } = start(t);
  now().hear(result("we take the"));
  const { calls } = now();
  const all = words.finish();
  tick(LAST_WORDS_MS - 1);
  assert.equal(await answerOf(all), "waits");
  tick(1);
  assert.equal(await answerOf(all), "we take the");
  assert.deepEqual(calls, ["start", "stop", "abort"]);
});

test("nothing is heard while it's paused, and the last words before it stay", async (t) => {
  const { now, words, tick, recognizers, shown } = start(t);
  now().hear(result("we take the"));
  words.pause();
  assert.deepEqual(now().calls, ["start", "stop"]);
  now().hear(result("We take the train.", true));
  now().onend?.();
  tick(60_000);
  assert.equal(recognizers.length, 1);
  assert.deepEqual(shown(), { said: "We take the train.", changing: "" });
  words.resume();
  assert.equal(recognizers.length, 2);
  now().hear(result("Then lunch.", true));

  // Resumed while the one before is still at its last words: it goes first.
  words.pause();
  words.resume();
  assert.equal(recognizers.length, 2);
  now().onend?.();
  assert.equal(recognizers.length, 3);

  // Ended during a pause, there's nothing to wait for.
  words.pause();
  now().onend?.();
  assert.equal(await answerOf(words.finish()), "We take the train. Then lunch.");
  tick(60_000);
  assert.equal(recognizers.length, 3);
});

test("cancelled, it hears nothing more", (t) => {
  const { now, words, tick, recognizers, stopped, shown } = start(t);
  now().hear(result("we take the"));
  const { onend, onresult } = now();
  words.cancel();
  assert.deepEqual(now().calls, ["start", "abort"]);
  assert.deepEqual([now().onend, now().onresult], [null, null]);
  assert.ok(onend && onresult);
  words.resume();
  tick(60_000);
  assert.deepEqual([recognizers.length, stopped, shown()], [1, [], { said: "", changing: "we take the" }]);
});
