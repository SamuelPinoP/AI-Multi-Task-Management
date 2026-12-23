import assert from "node:assert/strict";
import test from "node:test";
import {
  STANDARD_FILE_SIZE_LIMIT,
  VIDEO_FILE_SIZE_LIMIT,
  attachmentContentType,
  attachmentsRefusal,
  isVideoAttachment,
  validateProjectChatAttachment,
} from "./project-chat-attachment-validation";

test("enforces ordinary and video size limits", () => {
  assert.equal(validateProjectChatAttachment({ name: "report.pdf", type: "application/pdf", size: STANDARD_FILE_SIZE_LIMIT + 1 }), "too-large");
  assert.equal(validateProjectChatAttachment({ name: "clip.mp4", type: "video/mp4", size: VIDEO_FILE_SIZE_LIMIT + 1 }), "too-large");
});

test("derives routing and content type from the validated extension, not client MIME", () => {
  assert.equal(isVideoAttachment({ name: "notes.txt", type: "video/mp4" }), false);
  assert.equal(isVideoAttachment({ name: "clip.mp4", type: "text/plain" }), true);
  assert.equal(attachmentContentType({ name: "clip.mp4" }), "video/mp4");
  assert.equal(attachmentContentType({ name: "meeting-minutes.docx" }), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
});

test("rejects invalid types and unsafe filenames", () => {
  assert.equal(validateProjectChatAttachment({ name: "payload.exe", type: "application/octet-stream", size: 1 }), "invalid-type");
  assert.equal(validateProjectChatAttachment({ name: "../report.pdf", type: "application/pdf", size: 1 }), "unsafe-name");
  assert.equal(validateProjectChatAttachment({ name: "report\u0000.pdf", type: "application/pdf", size: 1 }), "unsafe-name");
});

test("says in words why files can't go in one message", () => {
  const file = (name: string, size = 1) => ({ name, type: "", size });
  assert.equal(attachmentsRefusal([]), null);
  assert.equal(attachmentsRefusal([file("report.pdf"), file("clip.mp4", VIDEO_FILE_SIZE_LIMIT)]), null);
  assert.equal(attachmentsRefusal([file("a.png")], 5), null);
  assert.equal(attachmentsRefusal([file("a.png")], 6), "Please attach 5 files or fewer per message.", "with the ones sent before");
  assert.equal(attachmentsRefusal([file("payload.exe"), file("report.pdf", 2 * STANDARD_FILE_SIZE_LIMIT)]), "report.pdf is 20 MB and exceeds the 10 MB limit for this file type.");
  assert.equal(attachmentsRefusal([file("report.pdf"), file("payload.exe")]), "payload.exe is not an allowed attachment type.");
});
