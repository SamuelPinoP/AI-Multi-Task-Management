import assert from "node:assert/strict";
import test from "node:test";
import { mayGetVideos } from "./connection";
import { pastedFiles } from "./incoming-files";
import { checkInDueIn, readLastCheckIn } from "./last-check-in";
import { lostOnLogOutText } from "./on-every-page";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const NEVER = { version: "", againAt: 0, forWifi: false, files: 0, recordings: 0 };

test("what the last check-in left is read back only when it's whole", () => {
  const saved = { version: "device.files", againAt: NOW, forWifi: true, files: 3, recordings: 2 };
  assert.deepEqual(readLastCheckIn(JSON.stringify(saved)), saved);
  assert.deepEqual(readLastCheckIn(JSON.stringify({ ...saved, recordings: undefined })), { ...saved, recordings: 0 }, "as it was before voice notes");
  for (const odd of [null, "", "{", "[]", "7", JSON.stringify({ version: 7 }), JSON.stringify({ version: "x", againAt: "soon", files: 1 })]) {
    assert.deepEqual(readLastCheckIn(odd), NEVER, String(odd));
  }
});

test("a browser checks in only when there may be something to do", () => {
  const last = { ...NEVER, version: "device.files" };
  assert.equal(checkInDueIn("", NEVER, NOW, true), null, "no files at all: nothing is ever asked");
  assert.equal(checkInDueIn("device.files", last, NOW, true), null);
  assert.equal(checkInDueIn("device.changed", last, NOW, true), 0);
  assert.equal(checkInDueIn(".files", NEVER, NOW, true), 0, "a new sign-in has told nothing yet");
  assert.equal(checkInDueIn("device.files", { ...last, againAt: NOW + 5_000 }, NOW, true), 5_000);
  assert.equal(checkInDueIn("device.files", { ...last, againAt: NOW - 5_000 }, NOW, true), 0, "a page closed in the middle of it");
  assert.equal(checkInDueIn("device.files", { ...last, forWifi: true }, NOW, false), null);
  assert.equal(checkInDueIn("device.files", { ...last, forWifi: true }, NOW, true), 0, "Wi-Fi is here");
});

test("a phone gets videos ahead of time only on Wi-Fi", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
  const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  const tablet = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  assert.equal(mayGetVideos(android, { type: "wifi" }), true);
  assert.equal(mayGetVideos(android, { type: "wifi", saveData: true }), false);
  assert.equal(mayGetVideos(android, { type: "cellular" }), false);
  assert.equal(mayGetVideos(android, undefined), false);
  assert.equal(mayGetVideos(iphone, undefined), false, "an iPhone never says how it's connected");
  assert.equal(mayGetVideos(tablet, undefined), true);
  assert.equal(mayGetVideos(mac, undefined), true);
});

test("logging out names the files it would delete for good", () => {
  const files = (...names: string[]) => names.map((name) => ({ name }));
  assert.equal(lostOnLogOutText([]), null);
  assert.match(lostOnLogOutText(files("a.jpg")) ?? "", /has “a\.jpg” yet, so it's gone for good, for everyone\.$/);
  assert.match(lostOnLogOutText(files("a.jpg", "b.mp4")) ?? "", /has “a\.jpg” and “b\.mp4” yet, so they're gone for good, for everyone\.$/);
  assert.match(lostOnLogOutText(files("a", "b", "c", "d", "e")) ?? "", /has “a”, “b”, “c”, and 2 more yet, so they're gone for good, for everyone\.$/);
  assert.match(lostOnLogOutText(null) ?? "", /couldn't check/);
});

test("a paste brings its files, unless it's text with a picture of itself", () => {
  const now = new Date(2026, 11, 22, 9, 5, 7);
  const png = new File(["x"], "image.png", { type: "image/png" });
  const pdf = new File(["x"], "Contract.pdf", { type: "application/pdf" });
  const names = (files: File[]) => files.map((file) => file.name);

  assert.deepEqual(names(pastedFiles([png], "", now)), ["Pasted image 2026-12-22 09.05.07.png"], "a screenshot says when it was pasted");
  assert.equal(pastedFiles([png], "", now)[0].type, "image/png");
  assert.deepEqual(names(pastedFiles([png, png], "", now)), ["Pasted image 2026-12-22 09.05.07.png", "Pasted image 2026-12-22 09.05.07 (2).png"]);
  assert.deepEqual(names(pastedFiles([pdf], "", now)), ["Contract.pdf"]);
  assert.deepEqual(names(pastedFiles([pdf], "Contract.pdf\n", now)), ["Contract.pdf"], "a file copied in Finder comes with its name as text");
  assert.deepEqual(pastedFiles([png], "Name\tHours\nSam\t4", now), [], "cells copied from a spreadsheet are text");
  assert.deepEqual(pastedFiles([], "words", now), []);
});
