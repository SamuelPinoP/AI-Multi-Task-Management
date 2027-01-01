import assert from "node:assert/strict";
import test from "node:test";
import { isInvented, isSilent, joinHeard, loopIn, SAMPLE_RATE, speechLanguage, WINDOW, windowEnd, withoutLoops } from "./speech";

const seconds = (count: number) => count * SAMPLE_RATE;
/** A tone as loud as a voice, with silence in the places given in seconds. */
function tone(length: number, ...pauses: readonly [from: number, to: number][]) {
  const samples = Float32Array.from({ length: seconds(length) }, (_, index) => 0.2 * Math.sin(index / 5));
  for (const [from, to] of pauses) samples.fill(0, seconds(from), seconds(to));
  return samples;
}

test("a long recording is cut in a pause, not in a word", () => {
  assert.equal(windowEnd(tone(12)), seconds(12), "a short one is heard whole");
  assert.equal(windowEnd(tone(30)), WINDOW);
  const cut = (length: number, ...pauses: [number, number][]) => windowEnd(tone(length, ...pauses)) / SAMPLE_RATE;
  const between = (at: number, from: number, to: number) => assert.ok(at > from && at < to, `cut at ${at}, not between ${from} and ${to}`);
  between(cut(45, [24, 24.5]), 24.1, 24.4);
  // A pause before the last ten seconds is too early: the model would hear little at once, and take longer.
  between(cut(45, [5, 7], [21, 21.4]), 21, 21.4);
  // The longer one is between sentences.
  between(cut(45, [22, 22.1], [26, 26.6]), 26, 26.6);
  // Someone who never stops is cut all the same.
  between(cut(300), 20, 30);
});

test("a muted microphone has nothing to listen to, and a quiet voice does", () => {
  assert.equal(isSilent(new Float32Array(seconds(3))), true);
  assert.equal(isSilent(tone(3).map((sample) => sample / 1_000)), true);
  assert.equal(isSilent(tone(3).map((sample) => sample / 50)), false);
  assert.equal(isSilent(tone(20, [0, 19.5])), false, "half a second at the end");
  assert.equal(isSilent(new Float32Array(0)), true);
});

test("words that the model invents in silence and in noise go, and those said in noise stay", () => {
  // Measured with the model: what it wrote of each is in the comment.
  const invented = [
    { noSpeech: 0.946, confidence: -0.56 }, // silence: "you"
    { noSpeech: 0.867, confidence: -1.55 }, // hiss: "I'm going to use a little bit of water to make sure …"
    { noSpeech: 0.739, confidence: -1.72 }, // music: "you"
  ];
  const said = [
    { noSpeech: 0.006, confidence: -0.11 },
    { noSpeech: 0.134, confidence: -0.12 }, // a very quiet voice
    { noSpeech: 0.177, confidence: -1.26 }, // a voice in noise nearly as loud
    { noSpeech: 0.208, confidence: -0.93 }, // another language than the browser's
  ];
  assert.deepEqual(invented.map(isInvented), [true, true, true]);
  assert.deepEqual(said.map(isInvented), [false, false, false, false]);
});

test("a model that goes round in circles is noticed, and what it repeats is written once", () => {
  const round = (part: number[], times: number) => Array.from({ length: times }, () => part).flat();
  assert.equal(loopIn(round([7], 12)), 1);
  assert.equal(loopIn([1, 2, ...round([3, 4, 5, 6], 3)]), 4);
  assert.equal(loopIn(round([1, 2, 3, 4, 5, 6, 7, 8], 3)), 8);
  // Someone says "no, no, no, no", or the same sentence twice.
  assert.equal(loopIn([9, ...round([1, 2], 4)]), 0);
  assert.equal(loopIn(round([1, 2, 3, 4, 5, 6, 7, 8], 2)), 0);
  assert.equal(loopIn([]), 0);
  assert.deepEqual(withoutLoops([1, 2, ...round([3, 4, 5, 6], 3), 8]), [1, 2, 3, 4, 5, 6, 8]);
  assert.deepEqual(withoutLoops([9, ...round([1, 2], 4)]), [9, ...round([1, 2], 4)]);
});

test("the model gets the browser's language by its own name", () => {
  assert.deepEqual(["en-US", "pt-BR", "zh-Hant-TW", "nb-NO", "fil-PH", "iw", "es"].map(speechLanguage), ["en", "pt", "zh", "no", "tl", "he", "es"]);
  assert.deepEqual(["ga-IE", "eo", "", "not a language"].map(speechLanguage), [null, null, null, null]);
});

test("the parts of a long recording are joined as their language is written", () => {
  assert.equal(joinHeard("", " Buy milk.", "en"), "Buy milk.");
  assert.equal(joinHeard("Buy milk.", " And bread.", "en-US"), "Buy milk. And bread.");
  assert.equal(joinHeard("Buy milk.", "", "en"), "Buy milk.");
  assert.equal(joinHeard("牛乳を買う。", "パンも。", "ja-JP"), "牛乳を買う。パンも。");
});
