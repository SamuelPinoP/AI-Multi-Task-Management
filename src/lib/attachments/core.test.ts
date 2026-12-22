import assert from "node:assert/strict";
import test from "node:test";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_NAME_MAX,
  ATTACHMENTS_PER_ITEM,
  attachmentRefusal,
  cleanAttachmentName,
  HELD_MAX,
  readHeld,
  readNewAttachment,
} from "./core";

const ID = "0f9b2c1e-5d3a-4c7b-8e21-9a4d6f0b1c2d";
const DEVICE = "7c1d9e40-2b6f-4a85-9c3e-5f8a0d7b6e14";
const NEW = {
  id: ID,
  parent: { kind: "note", id: "cmnote1" },
  name: "sunset.jpg",
  type: "image/jpeg",
  size: 1234,
  checksum: "a".repeat(64),
  deviceId: DEVICE,
};

test("a new attachment is read with its item, whatever kind of file it is", () => {
  assert.deepEqual(readNewAttachment(NEW), NEW);
  assert.deepEqual(readNewAttachment({ ...NEW, parent: { kind: "task", id: "cmtask1" }, name: "backup.tar.zst", type: "" }), {
    ...NEW,
    parent: { kind: "task", id: "cmtask1" },
    name: "backup.tar.zst",
    type: "application/octet-stream",
  });
  // Browsers add what's inside a recording to its type, which nothing here needs.
  assert.equal(readNewAttachment({ ...NEW, type: "Audio/WebM;codecs=opus" })?.type, "audio/webm");
  assert.equal(readNewAttachment({ ...NEW, type: "<script>" })?.type, "application/octet-stream");
});

test("anything that isn't a new attachment is refused", () => {
  for (const [why, body] of Object.entries({
    "not an object": "file",
    "no ID": { ...NEW, id: undefined },
    "an ID that isn't a UUID": { ...NEW, id: "../../etc" },
    "no device": { ...NEW, deviceId: "laptop" },
    "no item": { ...NEW, parent: undefined },
    "an item of an unknown kind": { ...NEW, parent: { kind: "project", id: "p1" } },
    "an inherited property as the kind": { ...NEW, parent: { kind: "constructor", id: "p1" } },
    "an item with no ID": { ...NEW, parent: { kind: "note", id: "" } },
    "no name": { ...NEW, name: 7 },
    "an empty file": { ...NEW, size: 0 },
    "a file that's too big": { ...NEW, size: ATTACHMENT_MAX_BYTES + 1 },
    "a size that isn't whole": { ...NEW, size: 1.5 },
    "a checksum of another kind": { ...NEW, checksum: "abc" },
  })) {
    assert.equal(readNewAttachment(body), null, why);
  }
  assert.ok(readNewAttachment({ ...NEW, size: ATTACHMENT_MAX_BYTES }), "exactly the biggest size is fine");
});

test("names keep their letters and lose folders and characters that mislead", () => {
  assert.equal(cleanAttachmentName("Señor's café – 100% (1).png"), "Señor's café – 100% (1).png");
  assert.equal(cleanAttachmentName("C:\\Users\\ana\\photo.png"), "photo.png");
  assert.equal(cleanAttachmentName("../../secret/plan.pdf"), "plan.pdf");
  // The reversed text would read "invoice-exe.pdf".
  assert.equal(cleanAttachmentName("invoice-\u202Efdp.exe"), "invoice-fdp.exe");
  assert.equal(cleanAttachmentName("a\u0000b\nc.txt"), "abc.txt");
  assert.equal(cleanAttachmentName("👨‍👩‍👧 family.jpg"), "👨‍👩‍👧 family.jpg");
  assert.equal(cleanAttachmentName("  "), "attachment");
  assert.equal(cleanAttachmentName("folder/"), "attachment");
});

test("a long name is cut before its extension", () => {
  const cut = cleanAttachmentName(`${"long ".repeat(80)}.docx`);
  assert.ok(cut.length <= ATTACHMENT_NAME_MAX);
  assert.ok(cut.endsWith("long.docx"), cut);
  assert.equal(cleanAttachmentName("x".repeat(500)).length, ATTACHMENT_NAME_MAX);
});

test("a file that can't be attached says why, by name", () => {
  assert.equal(attachmentRefusal({ name: "a.png", size: 10 }, 0), null);
  assert.equal(attachmentRefusal({ name: "a.png", size: ATTACHMENT_MAX_BYTES }, ATTACHMENTS_PER_ITEM - 1), null);
  assert.match(attachmentRefusal({ name: "a.png", size: 10 }, ATTACHMENTS_PER_ITEM) ?? "", /room for 20 files here, so “a\.png” wasn't attached/);
  assert.match(attachmentRefusal({ name: "blank.txt", size: 0 }, 0) ?? "", /“blank\.txt” is empty/);
  assert.match(attachmentRefusal({ name: "film.mov", size: ATTACHMENT_MAX_BYTES + 1 }, 0) ?? "", /“film\.mov” is over 1 GB/);
});

test("a device says which files it holds, each once", () => {
  assert.deepEqual(readHeld({ deviceId: DEVICE, held: [ID, ID] }), { deviceId: DEVICE, held: [ID] });
  assert.deepEqual(readHeld({ deviceId: DEVICE, held: [] }), { deviceId: DEVICE, held: [] });
  assert.equal(readHeld({ deviceId: DEVICE, held: ["nope"] }), null);
  assert.equal(readHeld({ deviceId: DEVICE }), null);
  assert.equal(readHeld({ held: [] }), null);
  assert.equal(readHeld({ deviceId: DEVICE, held: Array.from({ length: HELD_MAX + 1 }, () => ID) }), null);
  assert.equal(readHeld(null), null);
});
