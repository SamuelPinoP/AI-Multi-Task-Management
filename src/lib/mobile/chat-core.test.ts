import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { MAX_FILES_PER_MESSAGE, STANDARD_FILE_SIZE_LIMIT, VIDEO_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import {
  CHAT_CHANGE_DAYS,
  CHAT_MAX_FILE_LINKS,
  EMPTY_MESSAGE,
  encodeChatCursor,
  encodePageEnd,
  parseEdit,
  parseFileIds,
  parseNewFiles,
  parseNewMessage,
  phoneLastMessage,
  phoneMessage,
  readChatCursor,
  readFileTicket,
  readPageEnd,
  signFileTicket,
  UNREADABLE_CHAT_REQUEST,
  type FileTicket,
  type MessageRow,
} from "./chat-core";

const NOW = Date.UTC(2026, 11, 22, 21, 5, 11, 123);
const DAY = 86_400_000;
const ID = "4f0c0a52-6f0e-4c55-9d5e-0f5b1f1f7a11";

const row = (fields: Partial<MessageRow> = {}): MessageRow => ({
  id: ID,
  message: "Homepage copy\nis ready",
  pinned: false,
  createdAt: new Date(NOW),
  updatedAt: new Date(NOW),
  user: { id: "u-ana", name: "Ana Silva", email: "ana.silva@example.test" },
  attachments: [],
  ...fields,
});

test("a message is, to the letter, what the app reads (#746)", () => {
  // SamuelPinoP/Multi#858 is built against these fields: a new one is fine, a missing or renamed one isn't.
  assert.equal(
    JSON.stringify(
      phoneMessage(row({ attachments: [{ id: "f1", fileName: "project-chat/9b-plan.pdf", originalName: "plan.pdf", fileType: "application/pdf", fileSize: 48_213 }] }), "u-me"),
    ),
    `{"id":"${ID}","author":{"id":"u-ana","name":"Ana Silva"},"mine":false,"text":"Homepage copy\\nis ready","pinned":false,` +
      `"createdAt":"2026-12-22T21:05:11.123Z","editedAt":null,"files":[{"id":"f1","name":"plan.pdf","type":"application/pdf","size":48213}]}`,
  );
});

test("a message says whose it is and when its text was edited, never anyone's email address", () => {
  assert.equal(phoneMessage(row(), "u-ana").mine, true);
  assert.equal(phoneMessage(row({ pinned: true, updatedAt: new Date(NOW + 900) }), "u-me").editedAt, null, "saving takes a moment");
  assert.equal(phoneMessage(row({ updatedAt: new Date(NOW + 60_000) }), "u-me").editedAt, "2026-12-22T21:06:11.123Z");
  const nameless = row({ user: { id: "u-ana", name: " ", email: "ana.silva@example.test" } });
  assert.deepEqual(phoneMessage(nameless, "u-me").author, { id: "u-ana", name: "ana.silva" });
  assert.ok(!JSON.stringify([phoneMessage(nameless, "u-me"), phoneLastMessage({ ...nameless, files: 0 }, "u-me")]).includes("@"));
});

test("the last message in the list of chats is one short line", () => {
  assert.equal(
    JSON.stringify(phoneLastMessage({ ...row(), files: 2 }, "u-me")),
    `{"id":"${ID}","author":{"id":"u-ana","name":"Ana Silva"},"mine":false,"text":"Homepage copy is ready","files":2,"createdAt":"2026-12-22T21:05:11.123Z"}`,
  );
  assert.equal(phoneLastMessage({ ...row({ message: "word ".repeat(100) }), files: 0 }, "u-me").text.length, 160);
});

test("a cursor says what the phone has of one chat, for as long as the changes are kept", () => {
  const cursor = { projectId: "p1", change: BigInt("9007199254740993"), at: NOW };
  const value = encodeChatCursor(cursor);
  assert.match(value, /^[\w.-]+$/, "fits in an address as it is");
  assert.deepEqual(readChatCursor(value, "p1", NOW), cursor);
  assert.equal(readChatCursor(value, "p2", NOW), null, "another chat's");
  assert.deepEqual(readChatCursor(value, "p1", NOW + CHAT_CHANGE_DAYS * DAY), cursor);
  assert.equal(readChatCursor(value, "p1", NOW + CHAT_CHANGE_DAYS * DAY + 1), null, "older than the changes");
  assert.equal(readChatCursor(value, "p1", NOW - 2 * DAY), null, "from the future");

  const forged = (parts: unknown) => `1.${Buffer.from(JSON.stringify(parts)).toString("base64url")}`;
  assert.deepEqual(readChatCursor(forged(["p1", "7", NOW]), "p1", NOW), { projectId: "p1", change: BigInt(7), at: NOW });
  for (const bad of ["", "1.", "1.x", "2" + value.slice(1), value.slice(2), `1.${"A".repeat(301)}`]) assert.equal(readChatCursor(bad, "p1", NOW), null, bad.slice(0, 20));
  for (const parts of [["p1", 7, NOW], ["p1", "-7", NOW], ["p1", "7.5", NOW], ["p1", "9".repeat(19), NOW], ["p1", "7", "now"], ["p1", "7"], { projectId: "p1" }, null]) {
    assert.equal(readChatCursor(forged(parts), "p1", NOW), null, JSON.stringify(parts));
  }
});

test("the end of a page names its oldest message, to the millisecond", () => {
  const end = { createdAt: new Date(NOW), id: ID };
  assert.deepEqual(readPageEnd(encodePageEnd(end)), end);
  const forged = (parts: unknown) => Buffer.from(JSON.stringify(parts)).toString("base64url");
  for (const bad of ["", "x", forged([NOW]), forged([NOW, 7]), forged(["yesterday", ID]), forged([9e15, ID]), forged({ id: ID })]) {
    assert.equal(readPageEnd(bad), null, bad);
  }
});

test("a message to send has the phone's ID, and text or files", () => {
  assert.deepEqual(parseNewMessage({ id: ID, text: "  Hello\nteam  " }), { ok: true, value: { id: ID, text: "Hello\nteam", uploads: [], read: true } });
  assert.deepEqual(parseNewMessage({ id: ID, uploads: ["up1", "up2"], read: false }), { ok: true, value: { id: ID, text: "", uploads: ["up1", "up2"], read: false } });
  // PostgreSQL can't store this character, so the message could never be sent.
  assert.deepEqual(parseNewMessage({ id: ID, text: "Hel\u0000lo" }), { ok: true, value: { id: ID, text: "Hello", uploads: [], read: true } });

  for (const bad of [
    null,
    [],
    "hello",
    {},
    { id: "m1", text: "Hello" },
    { id: 7, text: "Hello" },
    { id: ID, text: 7 },
    { id: ID, text: "Hello", read: "no" },
    { id: ID, text: "Hello", uploads: "up1" },
    { id: ID, text: "Hello", uploads: [7] },
    { id: ID, text: "Hello", uploads: ["up 1"] },
    { id: ID, text: "Hello", uploads: ["up1", "up1"] },
  ]) {
    assert.deepEqual(parseNewMessage(bad), { ok: false, error: UNREADABLE_CHAT_REQUEST }, JSON.stringify(bad));
  }
  for (const empty of [{ id: ID }, { id: ID, text: " \n " }, { id: ID, text: "\u0000", uploads: [] }]) {
    assert.deepEqual(parseNewMessage(empty), { ok: false, error: EMPTY_MESSAGE }, JSON.stringify(empty));
  }
  const tooMany = Array.from({ length: MAX_FILES_PER_MESSAGE + 1 }, (_, index) => `up${index}`);
  assert.deepEqual(parseNewMessage({ id: ID, uploads: tooMany }), { ok: false, error: "Please attach 5 files or fewer per message." });
  assert.equal(parseNewMessage({ id: ID, uploads: tooMany.slice(1) }).ok, true);
});

test("an edit is the new text, which can be empty for a message with files", () => {
  assert.deepEqual(parseEdit({ text: " Fixed " }), { ok: true, value: "Fixed" });
  assert.deepEqual(parseEdit({ text: "" }), { ok: true, value: "" });
  for (const bad of [null, {}, { text: 7 }, { message: "Fixed" }]) assert.deepEqual(parseEdit(bad), { ok: false, error: UNREADABLE_CHAT_REQUEST });
});

test("files follow the website's rules: how many, how big and which types", () => {
  assert.deepEqual(parseNewFiles({ files: [{ name: "plan.pdf", size: 48_213, type: "text/html" }, { name: "clip.MP4", size: VIDEO_FILE_SIZE_LIMIT }] }), {
    ok: true,
    value: [{ name: "plan.pdf", size: 48_213 }, { name: "clip.MP4", size: VIDEO_FILE_SIZE_LIMIT }],
  });
  const refused = (files: unknown) => {
    const parsed = parseNewFiles({ files });
    return parsed.ok ? null : parsed.error;
  };
  assert.equal(refused(Array.from({ length: 6 }, () => ({ name: "a.png", size: 1 }))), "Please attach 5 files or fewer per message.");
  assert.equal(refused([{ name: "photo.heic", size: 1 }]), "photo.heic is not an allowed attachment type.");
  assert.equal(refused([{ name: "../plan.pdf", size: 1 }]), "../plan.pdf is not an allowed attachment type.");
  assert.equal(refused([{ name: "plan.pdf", size: 2 * STANDARD_FILE_SIZE_LIMIT }]), "plan.pdf is 20.0 MB and exceeds the 10.0 MB limit for this file type.");
  assert.equal(refused([{ name: "clip.mp4", size: 2 * VIDEO_FILE_SIZE_LIMIT }]), "clip.mp4 is 200.0 MB and exceeds the 100.0 MB limit for this file type.");
  for (const bad of [undefined, [], "plan.pdf", [null], [{ name: "plan.pdf" }], [{ size: 1 }], [{ name: "plan.pdf", size: -1 }], [{ name: "plan.pdf", size: 1.5 }], [{ name: "plan.pdf", size: "1" }]]) {
    assert.equal(refused(bad), UNREADABLE_CHAT_REQUEST, JSON.stringify(bad));
  }
});

test("links to files come for up to 50 at once", () => {
  assert.deepEqual(parseFileIds("a,b,a,"), { ok: true, value: ["a", "b"] });
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `f${index}`).join(",");
  assert.equal(parseFileIds(ids(CHAT_MAX_FILE_LINKS)).ok, true);
  assert.deepEqual(parseFileIds(ids(CHAT_MAX_FILE_LINKS + 1)), { ok: false, error: "Ask for at most 50 files at once." });
  for (const bad of [null, "", ",", "a b", "../a"]) assert.deepEqual(parseFileIds(bad), { ok: false, error: UNREADABLE_CHAT_REQUEST });
});

test("a link to AI Multi itself is for one file and one use, until its time", () => {
  const secret = "a secret that is long enough to sign things with";
  const ticket: FileTicket = { use: "send", key: "9b1c.pdf", type: "application/pdf", size: 48_213, until: NOW + 600_000 };
  const signed = signFileTicket(secret, ticket);
  assert.match(signed, /^[\w-]+\.[\w-]+$/, "one step of an address");
  assert.deepEqual(readFileTicket(secret, signed, "send", NOW), ticket);
  assert.equal(readFileTicket(secret, signed, "get", NOW), null, "to send, not to get");
  assert.equal(readFileTicket(secret, signed, "send", ticket.until), null, "expired");
  assert.equal(readFileTicket("another secret that is long enough to sign", signed, "send", NOW), null);

  const [payload, signature] = signed.split(".");
  const bigger = Buffer.from(JSON.stringify(["send", "9b1c.pdf", "application/pdf", 99_999_999, ticket.until])).toString("base64url");
  // Signed with the same secret for something else, as the app's own tokens are.
  const elsewhere = createHmac("sha256", secret).update(payload).digest("base64url");
  for (const bad of ["", ".", payload, `${payload}.`, `${bigger}.${signature}`, `${payload}.${signature.slice(1)}`, `${signed}.x`, `${payload}.${elsewhere}`]) {
    assert.equal(readFileTicket(secret, bad, "send", NOW), null, bad);
  }
});
