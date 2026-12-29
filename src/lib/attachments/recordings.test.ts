import assert from "node:assert/strict";
import test from "node:test";
import { STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import { readRecording, readRecordingWords, RECORDING_SECONDS_MAX, RECORDING_WORDS, recordingProblem, recordingType, wordsBefore } from "./recordings";

test("what the main browsers and the Android app record is sound, whatever its extension means otherwise", () => {
  // Chrome and Edge record WebM or MP4, Firefox Ogg or WebM, Safari MP4 or (since 18.4) WebM, and the app M4A.
  for (const [name, type] of Object.entries({
    "Recording 1.webm": "audio/webm",
    "Recording.ogg": "audio/ogg",
    "Recording.mp4": "audio/mp4",
    "Voice note.M4A": "audio/mp4",
  })) {
    assert.equal(recordingType(name), type, name);
  }
  for (const name of ["Recording", "clip.mov", "song.mp3", "Recording.webm.exe", "photo.png", "x.constructor"]) assert.equal(recordingType(name), null, name);
});

test("a recording has a file's room, however long it is", () => {
  assert.equal(recordingProblem({ name: "a.webm", size: STANDARD_FILE_SIZE_LIMIT }), null);
  assert.equal(recordingProblem({ name: "a.webm", size: STANDARD_FILE_SIZE_LIMIT + 1 }), "too-large", "a video could be ten times that");
  assert.equal(recordingProblem({ name: "a.mp3", size: STANDARD_FILE_SIZE_LIMIT + 1 }), "invalid-type");
});

test("a device says how long a recording is, what became of its words and when it was made", () => {
  const made = "2026-12-28T15:15:00.000Z";
  assert.deepEqual(readRecording({ recordingSeconds: 36, recordingWords: "PENDING", createdAt: made }), { seconds: 36, words: "PENDING", madeAt: made });
  for (const words of RECORDING_WORDS) assert.deepEqual(readRecording({ recordingSeconds: 0, recordingWords: words }), { seconds: 0, words, madeAt: null });
  assert.equal(readRecording({ recordingSeconds: RECORDING_SECONDS_MAX, recordingWords: "WRITTEN", createdAt: 7 })?.madeAt, null);
  for (const [why, body] of Object.entries({
    "no length": { recordingWords: "PENDING" },
    "no words": { recordingSeconds: 36 },
    "a length that isn't whole": { recordingSeconds: 36.4, recordingWords: "PENDING" },
    "a length below zero": { recordingSeconds: -1, recordingWords: "PENDING" },
    "a length in text": { recordingSeconds: "36", recordingWords: "PENDING" },
    "longer than a day": { recordingSeconds: RECORDING_SECONDS_MAX + 1, recordingWords: "PENDING" },
    "words of another state": { recordingSeconds: 36, recordingWords: "LATER" },
    "a state in small letters": { recordingSeconds: 36, recordingWords: "pending" },
  })) {
    assert.equal(readRecording(body), null, why);
  }
});

test("the state of a recording's words only moves on", () => {
  assert.deepEqual(wordsBefore("PENDING"), []);
  assert.deepEqual(wordsBefore("NONE_HEARD"), ["PENDING"]);
  assert.deepEqual(wordsBefore("WRITTEN"), ["PENDING", "NONE_HEARD"], "another device can hear what one didn't");

  for (const words of RECORDING_WORDS) assert.equal(readRecordingWords({ recordingWords: words }), words);
  for (const odd of [null, undefined, "WRITTEN", {}, { recordingWords: null }, { recordingWords: "written" }, { recordingWords: ["WRITTEN"] }]) {
    assert.equal(readRecordingWords(odd), null, JSON.stringify(odd));
  }
});
