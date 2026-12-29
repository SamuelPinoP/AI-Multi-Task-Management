import assert from "node:assert/strict";
import test from "node:test";
import { STANDARD_FILE_SIZE_LIMIT, VIDEO_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import {
  ATTACHMENT_NAME_MAX,
  ATTACHMENTS_PER_ITEM,
  attachmentRefusal,
  cleanAttachmentName,
  HELD_MAX,
  isAttachmentId,
  NEWS_MAX,
  PREVIEW_MAX_BYTES,
  readCheckIn,
  readNewAttachment,
} from "./core";

const ID = "0f9b2c1e-5d3a-4c7b-8e21-9a4d6f0b1c2d";
const OTHER = "7c1d9e40-2b6f-4a85-9c3e-5f8a0d7b6e14";
const NEW = {
  id: ID,
  parent: { kind: "note", id: "cmnote1" },
  name: "sunset.jpg",
  size: 1234,
  checksum: "a".repeat(64),
  preview: "UklGRg==",
};
/** A note's recording (#783), as the device that made it sends it. */
const RECORDING = { ...NEW, name: "Recording.webm", preview: null, recordingSeconds: 36, recordingWords: "PENDING", createdAt: "2026-12-28T15:15:00.000Z" };

test("a new attachment is read with the item it's on", () => {
  assert.deepEqual(readNewAttachment(NEW), { ...NEW, recording: null });
  assert.deepEqual(readNewAttachment({ ...NEW, parent: { kind: "task", id: "cmtask1" }, name: "C:\\Files\\plan.pdf", preview: null }), {
    ...NEW,
    parent: { kind: "task", id: "cmtask1" },
    name: "plan.pdf",
    preview: null,
    recording: null,
  });
  assert.equal(readNewAttachment({ ...NEW, type: "text/html" })?.name, "sunset.jpg", "the type comes from the name, not from what's said");
  assert.deepEqual(readNewAttachment({ ...NEW, recordingSeconds: null, recordingWords: null, createdAt: RECORDING.createdAt }), { ...NEW, recording: null }, "only a recording says when it was made");
});

test("a note's recording is read with its length, the state of its words and when it was made (#783)", () => {
  const { recordingSeconds: seconds, recordingWords: words, createdAt: madeAt, ...file } = RECORDING;
  assert.deepEqual(readNewAttachment(RECORDING), { ...file, recording: { seconds, words, madeAt } });
  for (const [why, body] of Object.entries({
    "a length alone": { ...RECORDING, recordingWords: undefined },
    "words alone": { ...RECORDING, recordingSeconds: null },
    "a state nobody knows": { ...RECORDING, recordingWords: "LATER" },
    "on a task": { ...RECORDING, parent: { kind: "task", id: "cmtask1" } },
  })) {
    assert.equal(readNewAttachment(body), null, why);
  }
});

test("anything that isn't a new attachment is refused", () => {
  for (const [why, body] of Object.entries({
    "not an object": "file",
    "no ID": { ...NEW, id: undefined },
    "an ID that isn't a UUID": { ...NEW, id: "../../etc" },
    "no item": { ...NEW, parent: undefined },
    "an item of an unknown kind": { ...NEW, parent: { kind: "project", id: "p1" } },
    "an inherited property as the kind": { ...NEW, parent: { kind: "constructor", id: "p1" } },
    "an item with no ID": { ...NEW, parent: { kind: "note", id: "" } },
    "no name": { ...NEW, name: 7 },
    "a size that isn't whole": { ...NEW, size: 1.5 },
    "a size below zero": { ...NEW, size: -1 },
    "a checksum of another kind": { ...NEW, checksum: "abc" },
  })) {
    assert.equal(readNewAttachment(body), null, why);
  }
});

test("a preview that's too big, or no picture's bytes, is left out", () => {
  const preview = (bytes: number) => Buffer.alloc(bytes, 7).toString("base64");
  assert.equal(readNewAttachment({ ...NEW, preview: preview(PREVIEW_MAX_BYTES) })?.preview, preview(PREVIEW_MAX_BYTES));
  for (const odd of [preview(PREVIEW_MAX_BYTES + 3), "<svg onload=alert(1)>", "", 7, undefined]) {
    assert.equal(readNewAttachment({ ...NEW, preview: odd })?.preview, null, String(odd).slice(0, 30));
  }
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

test("a file that can't be attached says why, by name, with the project chat's types and sizes", () => {
  assert.equal(attachmentRefusal({ name: "a.png", size: STANDARD_FILE_SIZE_LIMIT }, ATTACHMENTS_PER_ITEM - 1), null);
  assert.equal(attachmentRefusal({ name: "film.mov", size: VIDEO_FILE_SIZE_LIMIT }, 0), null);
  assert.match(attachmentRefusal({ name: "a.png", size: 10 }, ATTACHMENTS_PER_ITEM) ?? "", /room for 20 files here, so “a\.png” wasn't attached/);
  assert.match(attachmentRefusal({ name: "blank.txt", size: 0 }, 0) ?? "", /“blank\.txt” is empty/);
  assert.match(attachmentRefusal({ name: "scan.pdf", size: 12 * 1024 * 1024 }, 0) ?? "", /“scan\.pdf” is 12\.0 MB\. It can be up to 10 MB\./);
  assert.match(attachmentRefusal({ name: "film.mp4", size: VIDEO_FILE_SIZE_LIMIT + 1024 * 1024 }, 0) ?? "", /It can be up to 100 MB\./);
  for (const name of ["page.html", "picture.svg", "setup.exe", "noextension"]) {
    assert.match(attachmentRefusal({ name, size: 10 }, 0) ?? "", /can't be attached\. Photos, videos, PDFs/, name);
  }
});

test("a recording can be what browsers and phones record, up to the size of a file that isn't a video (#783)", () => {
  const { recording } = readNewAttachment(RECORDING)!;
  for (const name of ["a.webm", "a.ogg", "a.m4a", "a.mp4"]) assert.equal(attachmentRefusal({ name, size: STANDARD_FILE_SIZE_LIMIT, recording }, 0), null, name);
  const long = { name: "a.webm", size: 12 * 1024 * 1024 };
  assert.match(attachmentRefusal({ ...long, recording }, 0) ?? "", /“a\.webm” is 12\.0 MB\. It can be up to 10 MB\./);
  assert.equal(attachmentRefusal({ ...long, recording: null }, 0), null, "a video that long is fine");
  assert.match(attachmentRefusal({ name: "a.mp3", size: 10, recording }, 0) ?? "", /“a\.mp3” can't be attached as a recording\. WebM, Ogg, M4A and MP4 files can\./);
  assert.match(attachmentRefusal({ name: "a.webm", size: 0, recording }, 0) ?? "", /“a\.webm” is empty/);
  assert.match(attachmentRefusal({ name: "a.webm", size: 10, recording }, ATTACHMENTS_PER_ITEM) ?? "", /room for 20 files here/);
  assert.match(attachmentRefusal({ name: "a.m4a", size: 10 }, 0) ?? "", /can't be attached\. Photos, videos, PDFs/, "a sound that isn't a recording");
});

test("a device says what it keeps and what it did, each file once", () => {
  const nothing = { sent: [], wanted: [], removed: [], damaged: [] };
  assert.deepEqual(readCheckIn({ held: [] }), { held: [], ...nothing });
  assert.deepEqual(readCheckIn({ held: [ID, ID], sent: [ID], wanted: [OTHER], removed: [], damaged: [OTHER, OTHER] }), {
    held: [ID],
    sent: [ID],
    wanted: [OTHER],
    removed: [],
    damaged: [OTHER],
  });
  for (const [why, body] of Object.entries({
    "nothing about what it keeps": { sent: [ID] },
    "not a list": { held: ID },
    "an ID that isn't one": { held: ["nope"] },
    "a list that's odd elsewhere": { held: [ID], wanted: "all" },
    "more files than a device keeps": { held: Array.from({ length: HELD_MAX + 1 }, () => ID) },
    "more news than fits": { held: [], wanted: Array.from({ length: NEWS_MAX + 1 }, () => ID) },
    nothing: null,
  })) {
    assert.equal(readCheckIn(body), null, why);
  }
});

test("only a UUID is an attachment's ID", () => {
  assert.ok(isAttachmentId(crypto.randomUUID()));
  for (const odd of ["", "cmnote1", `${ID}/..`, ID.toUpperCase(), 7, null]) assert.equal(isAttachmentId(odd), false, String(odd));
});
