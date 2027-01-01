import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  dictate,
  dictationMessage,
  heardIn,
  LAST_WORDS_MS,
  latestWords,
  listen,
  loudness,
  PAUSE_MS,
  problemOf,
  settledIn,
  SILENCE_MS,
  STARTING,
  stillChanging,
  wordsOf,
  type Heard,
  type Listening,
  type Recognizer,
} from "./dictation-core";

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
  start() {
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

function listenTo(recognizer: FakeRecognizer, { online = true, lang = "en-US", asHeard = false } = {}) {
  const shown: Listening[] = [STARTING];
  const ends: Heard[] = [];
  const dictation = listen(recognizer, { lang, asHeard, isOnline: () => online, onChange: (now) => shown.push(now), onEnd: (heard) => ends.push(heard) });
  return { recognizer, dictation, ends, now: () => shown[shown.length - 1] };
}

function start(t: TestContext, { recognizer = new FakeRecognizer(), ...options }: { recognizer?: FakeRecognizer } & Parameters<typeof listenTo>[1] = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return { ...listenTo(recognizer, options), tick: (ms: number) => t.mock.timers.tick(ms) };
}

/** `text` once `words` are in it, where `|` is the cursor: one `|`, or two around what's marked. */
function dictated(text: string, words: string, lang = "en-US") {
  const start = text.indexOf("|");
  const end = text.lastIndexOf("|") - (text.lastIndexOf("|") > start ? 1 : 0);
  const plain = text.replaceAll("|", "");
  const { typed, cursor } = dictate(plain, start, end, words, lang);
  const after = plain.slice(0, start) + typed + plain.slice(end);
  return `${after.slice(0, cursor)}|${after.slice(cursor)}`;
}

test("the words go in one line, with a capital, whatever pieces they came in", () => {
  assert.equal(wordsOf([result("paint the fence", true), result(" on\nSaturday ")], "en-US"), "Paint the fence on Saturday");
  assert.equal(wordsOf([result("paint the fence", true), result(" on saturday")], "en-US", true), "Paint the fence");
  assert.equal(wordsOf([result("istanbul'a git")], "tr-TR"), "İstanbul'a git");
  assert.equal(wordsOf([result("  ")], "en-US"), "");
  assert.equal(wordsOf([], "en-US"), "");
  // A voice note (#784) puts them together itself, so there they stay as they were heard.
  assert.equal(heardIn([result("paint the fence", true), result(" on\nSaturday ")]), "paint the fence on Saturday");
  assert.equal(heardIn([result("paint the fence", true), result(" on saturday")], true), "paint the fence");
});

// The Android app's examples (SamuelPinoP/Multi, DictationTest.kt), so both apps write the same (#796).
test("words go in at the cursor, which follows them, with a space where one is needed", () => {
  assert.equal(dictated("|", "buy milk"), "Buy milk|");
  assert.equal(dictated("Buy|", "milk"), "Buy milk|");
  assert.equal(dictated("Buy |", "milk"), "Buy milk|");
  assert.equal(dictated("Buy| bread", "milk and"), "Buy milk and| bread");
  assert.equal(dictated("Buy |bread", "milk and"), "Buy milk and| bread");
  assert.equal(dictated("|bread", "buy"), "Buy| bread");
  assert.equal(dictated("Call| before noon", "the bank"), "Call the bank| before noon");
});

test("words before punctuation get no space after them", () => {
  assert.equal(dictated("I need milk|.", "and bread"), "I need milk and bread|.");
  assert.equal(dictated("(milk|)", "and bread"), "(milk and bread|)");
  assert.equal(dictated("Milk|\nEggs", "and bread"), "Milk and bread|\nEggs");
});

test("words take the place of what's marked", () => {
  assert.equal(dictated("Buy |bread| today", "milk"), "Buy milk| today");
});

test("words get a capital where a sentence starts, and otherwise stay as they were heard", () => {
  assert.equal(dictated("Done.|", "call mom"), "Done. Call mom|");
  assert.equal(dictated("Done\n|", "call mom"), "Done\nCall mom|");
  assert.equal(dictated("Done\n  |", "call mom"), "Done\n  Call mom|");
  assert.equal(dictated("Really? |", "yes"), "Really? Yes|");
  assert.equal(dictated("  |", "yes"), "  Yes|");
  assert.equal(dictated("buy|", "milk"), "buy milk|");
  assert.equal(dictated("Ask|", "Lisa"), "Ask Lisa|");
  assert.equal(dictated("|", "istanbul'a git", "tr-TR"), "İstanbul'a git|");
});

test("the panel shows a few words whole, and the latest of many", () => {
  assert.equal(latestWords("buy milk"), "buy milk");
  const many = Array.from({ length: 60 }, (_, index) => `word${index + 1}`).join(" ");
  const shown = latestWords(many, 40);
  assert.match(shown, /^…word\d+ .*word60$/);
  assert.ok(shown.length <= 41);
  assert.ok(many.endsWith(shown.slice(1)));
  assert.equal(latestWords("a".repeat(50), 40), `…${"a".repeat(40)}`);
});

test("the whole words that were there before are the settled ones", () => {
  assert.equal(settledIn("Create a", "Create a task"), "Create a".length);
  assert.equal(settledIn("Create a tax", "Create a task"), "Create a ".length);
  assert.equal(settledIn("Create a task", "Create a task"), "Create a task".length);
  assert.equal(settledIn("Create a task", "Create a"), "Create a".length);
  assert.equal(settledIn("", "Create"), 0);
  assert.equal(settledIn("Great", "Create a task"), 0);
});

test("words that may still change end in an ellipsis, which takes the place of a guessed period", () => {
  assert.equal(stillChanging(" and add it to"), " and add it to…");
  assert.equal(stillChanging(" on Saturday."), " on Saturday…");
});

test("the sound's level goes from a quiet room to a loud voice", () => {
  const sound = (strength: number) => Float32Array.from({ length: 64 }, (_, index) => (index % 2 ? strength : -strength));
  assert.equal(loudness(sound(0)), 0);
  assert.equal(loudness(sound(0.001)), 0);
  assert.ok(Math.abs(loudness(sound(10 ** (-32.5 / 20))) - 0.5) < 0.001);
  assert.equal(loudness(sound(0.5)), 1);
});

test("it listens in the browser's language and shows the words as they come", (t) => {
  const { recognizer, now, ends } = start(t, { lang: "es-ES" });
  assert.deepEqual([recognizer.lang, recognizer.interimResults, recognizer.unspokenPunctuation, recognizer.calls], ["es-ES", true, true, ["start"]]);
  assert.deepEqual(now(), STARTING);

  recognizer.onaudiostart?.();
  assert.deepEqual(now(), { on: true, words: "", settled: 0 });
  recognizer.hear(result("pintar la"));
  assert.deepEqual(now(), { on: true, words: "Pintar la", settled: 0 });
  recognizer.hear(result("pintar la valla"));
  assert.deepEqual(now(), { on: true, words: "Pintar la valla", settled: "Pintar la".length });
  recognizer.hear(result("pintar la valla", true));
  assert.deepEqual(now(), { on: true, words: "Pintar la valla", settled: "Pintar la valla".length });
  assert.deepEqual(ends, []);
});

test("for a note the words stay as they were heard", (t) => {
  const { recognizer, now, ends } = start(t, { asHeard: true });
  recognizer.onaudiostart?.();
  recognizer.hear(result("and bread", true));
  assert.deepEqual(now(), { on: true, words: "and bread", settled: "and bread".length });
  recognizer.onend?.();
  assert.deepEqual(ends, [{ words: "and bread" }]);
});

test("only one listens at a time: a new one ends the one before, which keeps its words", (t) => {
  const first = start(t);
  first.recognizer.onaudiostart?.();
  first.recognizer.hear(result("paint the fence"));
  const second = listenTo(new FakeRecognizer());
  assert.deepEqual(first.ends, [{ words: "Paint the fence" }]);
  assert.deepEqual(first.recognizer.calls, ["start", "abort"]);

  second.recognizer.onaudiostart?.();
  second.recognizer.hear(result("call mom", true));
  second.recognizer.onend?.();
  assert.deepEqual(second.ends, [{ words: "Call mom" }]);
  assert.equal(first.ends.length, 1);
});

test("a recognizer without punctuation of its own isn't asked for it", (t) => {
  const recognizer: Recognizer = new FakeRecognizer();
  delete recognizer.unspokenPunctuation;
  start(t, { recognizer: recognizer as FakeRecognizer });
  assert.equal("unspokenPunctuation" in recognizer, false);
});

test("Stop waits for the last words", (t) => {
  const { recognizer, dictation, ends, now } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint the fan"));
  dictation.stop();
  assert.deepEqual(recognizer.calls, ["start", "stop"]);
  assert.deepEqual(ends, []);
  recognizer.hear(result("paint the fence", true));
  assert.equal(now().words, "Paint the fence");
  recognizer.onend?.();
  assert.deepEqual(ends, [{ words: "Paint the fence" }]);
});

test("a recognizer that says nothing after Stop doesn't hold the words back", (t) => {
  const { recognizer, dictation, ends, tick } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint the fence"));
  dictation.stop();
  tick(LAST_WORDS_MS - 1);
  assert.deepEqual(ends, []);
  tick(1);
  assert.deepEqual(ends, [{ words: "Paint the fence" }]);
  assert.deepEqual(recognizer.calls, ["start", "stop", "abort"]);
});

test("Stop again doesn't wait", (t) => {
  const { recognizer, dictation, ends } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint the fence"));
  dictation.stop();
  dictation.stop();
  assert.deepEqual(ends, [{ words: "Paint the fence" }]);
});

test("a pause ends it, and new words start the pause again", (t) => {
  const { recognizer, ends, tick } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint"));
  tick(PAUSE_MS - 1);
  recognizer.hear(result("paint the fence"));
  tick(PAUSE_MS - 1);
  assert.deepEqual(recognizer.calls, ["start"]);
  // The same words, now sure, are part of the pause.
  recognizer.hear(result("paint the fence", true));
  tick(1);
  assert.deepEqual(recognizer.calls, ["start", "stop"]);
  recognizer.onend?.();
  assert.deepEqual(ends, [{ words: "Paint the fence" }]);
});

test("a recognizer that ends by itself after a pause gives its words", (t) => {
  const { recognizer, ends } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint the fence", true));
  recognizer.onend?.();
  assert.deepEqual(ends, [{ words: "Paint the fence" }]);
});

test("Cancel drops the words, and nothing that comes after counts", (t) => {
  const { recognizer, dictation, ends, tick } = start(t);
  recognizer.onaudiostart?.();
  recognizer.hear(result("paint the fence"));
  const { onresult, onend } = recognizer;
  dictation.cancel();
  assert.deepEqual(ends, [null]);
  assert.deepEqual(recognizer.calls, ["start", "abort"]);
  onresult?.({ results: [result("paint the fence on Saturday", true)] });
  onend?.();
  dictation.stop();
  dictation.leave();
  tick(SILENCE_MS + PAUSE_MS + LAST_WORDS_MS);
  assert.deepEqual(ends, [null]);
});

test("Stop before the microphone is on cancels", (t) => {
  const { recognizer, dictation, ends } = start(t);
  dictation.stop();
  assert.deepEqual(ends, [null]);
  assert.deepEqual(recognizer.calls, ["start", "abort"]);
});

test("the person can take their time to allow the microphone", (t) => {
  const { recognizer, ends, tick, now } = start(t);
  tick(10 * SILENCE_MS);
  assert.deepEqual(ends, []);
  recognizer.onaudiostart?.();
  assert.equal(now().on, true);
});

test("a page that goes away keeps the words so far at once, and says nothing when there are none", (t) => {
  const first = start(t);
  first.recognizer.onaudiostart?.();
  first.recognizer.hear(result("paint the fence"));
  first.dictation.leave();
  assert.deepEqual(first.ends, [{ words: "Paint the fence" }]);
  assert.deepEqual(first.recognizer.calls, ["start", "abort"]);
  t.mock.timers.reset();

  const second = start(t);
  second.recognizer.onaudiostart?.();
  second.dictation.leave();
  assert.deepEqual(second.ends, [null]);
});

test("nothing said: the recognizer says so, or it's been quiet too long", (t) => {
  const first = start(t);
  first.recognizer.onaudiostart?.();
  first.recognizer.onerror?.({ error: "no-speech" });
  assert.deepEqual(first.ends, [{ problem: "nothing-heard" }]);
  t.mock.timers.reset();

  const second = start(t);
  second.recognizer.onaudiostart?.();
  second.recognizer.hear(result(" "));
  second.tick(SILENCE_MS);
  assert.deepEqual(second.ends, [{ problem: "nothing-heard" }]);
});

test("an error keeps the words there were, and otherwise says what's wrong", (t) => {
  const first = start(t);
  first.recognizer.onaudiostart?.();
  first.recognizer.hear(result("paint the fence"));
  first.recognizer.onerror?.({ error: "network" });
  assert.deepEqual(first.ends, [{ words: "Paint the fence" }]);
  t.mock.timers.reset();

  const refused = start(t);
  refused.recognizer.onerror?.({ error: "not-allowed" });
  refused.recognizer.onend?.();
  assert.deepEqual(refused.ends, [{ problem: "not-allowed" }]);
  t.mock.timers.reset();

  const offline = start(t, { online: false });
  offline.recognizer.onerror?.({ error: "network" });
  assert.deepEqual(offline.ends, [{ problem: "offline" }]);
});

test("a recognizer that can't start, or ends before it hears anything, stopped", async (t) => {
  const broken = new FakeRecognizer();
  broken.start = () => {
    throw new Error("InvalidStateError");
  };
  const first = start(t, { recognizer: broken });
  // As with every other way it ends, only after listen() is back.
  assert.deepEqual(first.ends, []);
  await Promise.resolve();
  assert.deepEqual(first.ends, [{ problem: "other" }]);
  t.mock.timers.reset();

  const second = start(t);
  second.recognizer.onend?.();
  assert.deepEqual(second.ends, [{ problem: "other" }]);
});

test("every problem has words that say what to do", () => {
  const codes = { "no-speech": "nothing-heard", "not-allowed": "not-allowed", "service-not-allowed": "turned-off", network: "no-answer", "language-not-supported": "language", "audio-capture": "microphone", aborted: "other" };
  for (const [code, problem] of Object.entries(codes)) assert.equal(problemOf(code, true), problem);
  assert.equal(problemOf("network", false), "offline");

  const phone = { touch: true, installed: false };
  assert.equal(dictationMessage("nothing-heard", phone), "Didn't catch that. Tap the microphone and try again.");
  assert.equal(dictationMessage("nothing-heard", { touch: false, installed: false }), "Didn't catch that. Click the microphone and try again.");
  assert.match(dictationMessage("not-allowed", phone), /^AI Multi can't use the microphone\. Allow it from the icon beside the page's address/);
  assert.match(dictationMessage("not-allowed", { touch: true, installed: true }), /^AI Multi can't use the microphone\. Allow it in the app's settings/);
  for (const problem of [...Object.values(codes), "offline"] as Parameters<typeof dictationMessage>[0][]) assert.match(dictationMessage(problem, phone), /^[A-Z].+\.$/);
});
