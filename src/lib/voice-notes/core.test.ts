import assert from "node:assert/strict";
import test from "node:test";
import type { AttachmentView } from "../attachments/core";
import {
  aboutWay,
  asText,
  isRecording,
  joinWords,
  nextRecordingNumber,
  recordingFileName,
  recordingHeading,
  recordingNumbers,
  recordingsOf,
  soundFileName,
  spokenDuration,
  stopwatch,
  waysToRecord,
  withLastWords,
  withWords,
  wordsStoppedText,
} from "./core";

test("the sound and its words where the browser can do both, at once or one after the other, and a choice where it can't", () => {
  const ways = (records: boolean, writes: boolean, atOnce: boolean, later: boolean) => waysToRecord({ records, writes, atOnce, later });
  assert.deepEqual(ways(true, true, true, true), ["both"], "Chrome and Edge on a computer");
  assert.deepEqual(ways(true, true, false, true), ["later"], "phones, Safari, and Firefox on a computer");
  assert.deepEqual(ways(true, false, false, true), ["later"], "Firefox on Android");
  // The device can't write them from the sound, or its person said not now.
  assert.deepEqual(ways(true, true, true, false), ["both"]);
  assert.deepEqual(ways(true, true, false, false), ["sound", "words"]);
  assert.deepEqual(ways(true, false, false, false), ["sound"]);
  // Without a recorder there's no sound to write them from.
  assert.deepEqual(ways(false, true, false, true), ["words"]);
  assert.deepEqual(ways(false, false, false, true), []);
});

test("the page says what a voice note is before it records", () => {
  assert.equal(aboutWay("sound", false), "Play it again any time.\nThe words aren’t written.");
  assert.equal(aboutWay("sound", true), "Play it again any time.\nThis browser can’t write the words.");
  assert.match(aboutWay("words", false), /The sound isn’t kept\.$/);
  assert.match(aboutWay("both", true), /Its words are the note’s text\.$/);
  assert.equal(aboutWay("later", true), aboutWay("both", true));
});

test("words that stop say so, and that the recording goes on", () => {
  assert.match(wordsStoppedText("offline"), /need a connection.* The recording goes on\.$/);
  assert.match(wordsStoppedText("language"), /can’t type your language.* The recording goes on\.$/);
  assert.equal(wordsStoppedText("no-answer"), "The words stopped, but the recording goes on.");
});

test("a pause doesn't count", () => {
  let now = 1_000;
  const clock = stopwatch(() => now);
  assert.equal(clock.elapsed(), 0);
  clock.run(true);
  now += 700;
  assert.equal(clock.elapsed(), 700);
  clock.run(false);
  now += 5_000;
  assert.equal(clock.elapsed(), 700);
  clock.run(true);
  now += 300;
  // Again, as when a call ends while it's going on.
  clock.run(true);
  now += 100;
  assert.equal(clock.elapsed(), 1_100);
});

test("what was said becomes a text with capitals where sentences start", () => {
  assert.equal(asText("we take the train. then lunch! where? ask ana"), "We take the train. Then lunch! Where? Ask ana");
  assert.equal(asText("  ¿dónde está la casa? \"élégant\" said ana"), "¿Dónde está la casa? \"Élégant\" said ana");
  assert.equal(asText("it's 3.5 km to example.com; really"), "It's 3.5 km to example.com; Really");
  assert.equal(asText("first line\nsecond line"), "First line\nSecond line");
  assert.equal(asText(" "), "");
  assert.equal(joinWords(" remember to ", "", "call the hotel "), "remember to call the hotel");
});

test("a recording's words go at the end of the text, under its name from the second one on", () => {
  assert.equal(withWords("", "We take the train."), "We take the train.");
  assert.equal(withWords("  \n", "We take the train."), "We take the train.");
  assert.equal(withWords("My list\n\n", "We take the train."), "My list\n\nWe take the train.");
  assert.equal(withWords("My list", "We take the train.", "Recording 2, 3:15 PM"), "My list\n\nRecording 2, 3:15 PM\nWe take the train.");
  assert.equal(withWords("", "We take the train.", "Recording 2, 3:15 PM"), "Recording 2, 3:15 PM\nWe take the train.");
  assert.equal(withWords("My list ", "", "Recording 2, 3:15 PM"), "My list ", "without words it stays as it is");
});

test("the last words take the place of what was there when the recording was saved", () => {
  const soFar = "We take the train";
  const all = "We take the train and have lunch by the lake.";
  assert.equal(withLastWords(withWords("My list", soFar), soFar, all), `My list\n\n${all}`);
  // The same words were in the note before: only the recording's change.
  assert.equal(withLastWords(`${soFar}\n\n${soFar}`, soFar, all), `${soFar}\n\n${all}`);
  // Corrected words change too, and what someone wrote after them stays.
  assert.equal(withLastWords("Me take the train\n\nPacking list", "Me take the train", all), `${all}\n\nPacking list`);

  // Nothing to change.
  assert.equal(withLastWords("My list", soFar, soFar), "My list");
  assert.equal(withLastWords("My list", soFar, ""), "My list");
  // There were none yet.
  assert.equal(withLastWords("My list", "", all, "Recording 2, 3:15 PM"), `My list\n\nRecording 2, 3:15 PM\n${all}`);
});

test("words that someone changed before the last ones came stay as they are", () => {
  const soFar = "We take the train";
  assert.equal(withLastWords("We take the bus", soFar, "We take the train and have lunch."), "We take the bus\n\nand have lunch.");
  // The recognizer changed its mind about the ones before, so all of them go in.
  assert.equal(withLastWords("We take the bus", soFar, "We'll take the train."), "We take the bus\n\nWe'll take the train.");
});

const file = (id: string, createdAt: string, recordingSeconds: number | null = 5, name = "Voice note.webm"): AttachmentView => ({
  ...{ id, name, type: "audio/webm", size: 10, checksum: "", previewType: null, createdAt },
  ...{ recordingSeconds, recordingWords: recordingSeconds === null ? null : "WRITTEN", user: { id: "ana", name: "Ana" } },
});

test("a note's recordings are the ones AI Multi has and the ones made here, in the order they were made", () => {
  const photo = file("photo", "2026-12-30T10:00:00.000Z", null, "Lake.jpg");
  const [first, second, third] = [file("a", "2026-12-30T11:00:00.000Z"), file("b", "2026-12-30T12:00:00.000Z"), file("c", "2026-12-30T13:00:00.000Z")];
  assert.equal(isRecording(photo), false);
  assert.deepEqual(recordingsOf([photo, first, third], [second]), [first, second, third]);
  // Once AI Multi has one, it's in both.
  assert.deepEqual(recordingsOf([first, second], [{ ...second, checksum: "of the copy here" }]), [first, second]);
  assert.deepEqual(recordingsOf([photo], []), []);
});

test("recordings keep their numbers when one is deleted", () => {
  const names = (...given: string[]) => given.map((name) => ({ name }));
  assert.deepEqual(recordingNumbers(names("Voice note.webm", "Recording 2.webm", "Recording 3.m4a")), [1, 2, 3]);
  assert.deepEqual(recordingNumbers(names("Recording 2.webm", "Recording 4.webm")), [2, 4]);
  // The app's from before several were in one note, and one attached as a file.
  assert.deepEqual(recordingNumbers(names("Voice note.webm", "Voice note.webm", "20261230 081500.m4a")), [1, 2, 3]);
  assert.deepEqual(recordingNumbers([]), []);
});

test("a new recording's number isn't one that the note had before", () => {
  const next = (text: string, ...given: string[]) => nextRecordingNumber(given.map((name) => ({ name })), text);
  assert.equal(next(""), 1);
  assert.equal(next("My list"), 1);
  assert.equal(next("We take the train.", "Voice note.webm"), 2);
  assert.equal(next("", "Voice note.webm", "Recording 5.webm"), 6);
  // The sound of the third one was deleted, and its words stayed.
  assert.equal(next("One\n\nRecording 2, 3:15 PM\nTwo\n\nRecording 3, 3:20 PM\nThree", "Voice note.webm", "Recording 2.webm"), 4);
  assert.equal(next("See Recording 9, please", "Voice note.webm"), 2, "only a line of its own is a heading");
});

test("what a recording is called", () => {
  assert.deepEqual([recordingFileName(1, ".webm"), recordingFileName(2, ".m4a")], ["Voice note.webm", "Recording 2.m4a"]);
  assert.deepEqual([recordingHeading(1, "3:15 PM", "Buy milk."), recordingHeading(2, "3:15 PM", "")], [null, "Recording 2, 3:15 PM"]);
  // The first one's words were written after the second one's. It says so however often it's asked.
  const text = "Buy milk.\n\nRecording 2, 3:15 PM\nAnd bread.";
  assert.deepEqual([recordingHeading(1, "9:41 AM", text), recordingHeading(1, "9:41 AM", text)], ["Recording 1, 9:41 AM", "Recording 1, 9:41 AM"]);
});

test("a length of time is read out in words", () => {
  assert.deepEqual([0, 1, 36.9, 60, 65, 3_600, 7_322].map(spokenDuration), [
    "0 seconds",
    "1 second",
    "36 seconds",
    "1 minute",
    "1 minute 5 seconds",
    "1 hour",
    "2 hours 2 minutes 2 seconds",
  ]);
});

test("a sound is saved and shared under its note's title", () => {
  assert.equal(soundFileName("Ideas for the trip", "Voice note.webm"), "Ideas for the trip.webm");
  assert.equal(soundFileName(" What next?: a/b\\c\n ", "Recording 2.m4a"), "What next a b c.m4a");
  assert.equal(soundFileName("", "Voice note.webm"), "Voice note.webm");
  assert.equal(soundFileName("...", "Voice note.webm"), "Voice note.webm");
  assert.equal(soundFileName(`${"word ".repeat(11)}ends. here`, "a.webm"), `${"word ".repeat(11)}ends.webm`);
});
