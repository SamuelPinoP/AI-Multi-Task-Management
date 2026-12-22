import assert from "node:assert/strict";
import test from "node:test";
import { forgottenGuests, readDeviceIndex } from "./device-index";
import { pastedFiles } from "./incoming-files";
import { lostOnLogOutText } from "./on-every-page";

const DEVICE = "6f9619ff-8b86-4011-b42d-00c04fc964ff";
const FILE = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-22T10:00:00Z");

test("a browser's list of files is read back only when it's whole", () => {
  const saved = { deviceId: DEVICE, ids: [FILE], checkedAt: 5, guest: true };
  assert.deepEqual(readDeviceIndex(JSON.stringify(saved)), saved);
  assert.deepEqual(readDeviceIndex(JSON.stringify({ deviceId: DEVICE, ids: [] })), { deviceId: DEVICE, ids: [], checkedAt: 0, guest: false });
  for (const odd of [null, "", "{", "[]", JSON.stringify({ deviceId: "x", ids: [] }), JSON.stringify({ deviceId: DEVICE, ids: ["../x"] }), JSON.stringify({ deviceId: DEVICE })]) {
    assert.equal(readDeviceIndex(odd), null, String(odd));
  }
});

test("only a guest nobody can come back to any more loses its files to the next account", () => {
  const index = (guest: boolean, days: number) => JSON.stringify({ deviceId: DEVICE, ids: [FILE], checkedAt: NOW - days * DAY, guest });
  const saved = [
    ["ai-multi-files:old-guest", index(true, 31)],
    ["ai-multi-files:new-guest", index(true, 29)],
    ["ai-multi-files:account", index(false, 400)],
    ["ai-multi-files:me", index(true, 400)],
    ["ai-multi-files:odd", "{"],
    ["ai-multi-draft:old-guest:x", index(true, 400)],
  ] as const;
  assert.deepEqual(forgottenGuests(saved, "me", NOW), ["old-guest"]);
});

test("logging out names the files it would delete for good", () => {
  const files = (...names: string[]) => names.map((name) => ({ name }));
  assert.equal(lostOnLogOutText([]), null);
  assert.match(lostOnLogOutText(files("a.jpg")) ?? "", /has “a\.jpg”, so it's gone for good\.$/);
  assert.match(lostOnLogOutText(files("a.jpg", "b.mp4")) ?? "", /has “a\.jpg” and “b\.mp4”, so they're gone for good\.$/);
  assert.match(lostOnLogOutText(files("a", "b", "c", "d", "e")) ?? "", /has “a”, “b”, “c”, and 2 more, so they're gone for good\.$/);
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
