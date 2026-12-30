import assert from "node:assert/strict";
import test from "node:test";
import { editedWords, eventDayWords, heardFrom, listedAs, newNotePath, noteInAddress, notePath, openNotePath, titleFromFile, wentTo, withNewerNotes, wordsIn } from "./note-page";

test("a note's addresses", () => {
  assert.equal(notePath("cm1"), "/notes/cm1");
  assert.equal(openNotePath("cm1"), "/notes?openNote=cm1");
  assert.equal(openNotePath("cm1", { focus: "content" }), "/notes?openNote=cm1&focus=content");
  assert.equal(openNotePath("7f1c", { isNew: true, project: "p1" }), "/notes?openNote=7f1c&new=1&project=p1");
  assert.equal(openNotePath("cm1", { project: null }), "/notes?openNote=cm1");
  assert.match(newNotePath(), /^\/notes\?openNote=[0-9a-f-]{36}&new=1$/);
  assert.match(newNotePath("p1"), /&new=1&project=p1$/);
  assert.notEqual(newNotePath(), newNotePath());
});

test("the note an address opens", () => {
  assert.equal(noteInAddress(""), null);
  assert.equal(noteInAddress("?project=p1"), null);
  assert.deepEqual(noteInAddress("?openNote=cm1&focus=title"), { id: "cm1", isNew: false, focus: "title", project: null });
  assert.equal(noteInAddress(newNotePath("p1").split("?")[1])?.project, "p1");
  assert.deepEqual(noteInAddress("openNote=a&new=1&focus=elsewhere"), { id: "a", isNew: true, focus: null, project: null });
});

test("a page that changes its own address isn't taken back by what the router says late", () => {
  const start = { address: "", heard: "", ahead: [] };
  // A note opens, and the router says so.
  const opened = wentTo(start, "openNote=a");
  assert.equal(opened.address, "openNote=a");
  assert.deepEqual(heardFrom(opened, "openNote=a"), { address: "openNote=a", heard: "openNote=a", ahead: [] });

  // It closes and another one opens before the router said the first.
  const quick = wentTo(wentTo(heardFrom(opened, "openNote=a"), ""), "openNote=b");
  const late = heardFrom(quick, "");
  assert.equal(late.address, "openNote=b");
  assert.deepEqual(heardFrom(late, "openNote=b"), { address: "openNote=b", heard: "openNote=b", ahead: [] });
  // Or it only says the last one.
  assert.deepEqual(heardFrom(quick, "openNote=b").ahead, []);

  // A link that someone follows is where they go, whatever the page was waiting for.
  assert.deepEqual(heardFrom(quick, "openNote=c"), { address: "openNote=c", heard: "openNote=c", ahead: [] });
});

test("a list that comes again keeps what's newer here", () => {
  const loadedAt = "2026-12-28T10:00:00.000Z";
  const note = (id: string, updatedAt: string, title: string, createdAt = "2026-12-01T10:00:00.000Z") => ({ id, title, createdAt, updatedAt, attachments: [title] });
  const brought = [note("a", "2026-12-28T09:59:00.000Z", "A as the server read it"), note("b", "2026-12-28T09:58:00.000Z", "B, changed by a teammate")];
  const shown = [
    note("new", "2026-12-28T10:00:01.000Z", "Made since", "2026-12-28T10:00:01.000Z"),
    note("a", "2026-12-28T10:00:02.000Z", "A, saved since"),
    note("b", "2026-12-27T10:00:00.000Z", "B before"),
    note("gone", "2026-12-28T09:00:00.000Z", "Deleted by a teammate"),
  ];
  assert.deepEqual(
    withNewerNotes(brought, shown, loadedAt).map(({ id, title, attachments }) => [id, title, attachments[0]]),
    [
      ["new", "Made since", "Made since"],
      ["a", "A, saved since", "A as the server read it"],
      ["b", "B, changed by a teammate", "B, changed by a teammate"],
    ],
  );
});

test("when a note was edited, in the reader's own days", () => {
  // Monday, December 28, 2026, 9:41 in the morning in Lisbon.
  const now = new Date("2026-12-28T09:41:00Z");
  const words = (edited: string, timeZone = "Europe/Lisbon") => editedWords(edited, now, timeZone);
  assert.equal(words("2026-12-28T09:40:01Z"), "just now");
  // This device's clock can be a little behind the server's.
  assert.equal(words("2026-12-28T09:41:30Z"), "just now");
  assert.equal(words("2026-12-28T09:40:00Z"), "today");
  assert.equal(words("2026-12-28T00:05:00Z"), "today");
  assert.equal(words("2026-12-27T23:55:00Z"), "yesterday");
  assert.equal(words("2026-12-26T12:00:00Z"), "Saturday");
  assert.equal(words("2026-12-22T12:00:00Z"), "Tuesday");
  assert.equal(words("2026-12-21T12:00:00Z"), "Dec 21");
  assert.equal(words("2025-12-30T12:00:00Z"), "Dec 30, 2025");
  // In New York it's still December 28 at 4:41, and 00:05 in Lisbon was the evening before.
  assert.equal(words("2026-12-28T00:05:00Z", "America/New_York"), "yesterday");
});

// The app's own examples (TextMetricsTest.kt), so both say the same number.
test("how many words a note has", () => {
  assert.equal(wordsIn(""), "0 words");
  assert.equal(wordsIn("   \n\t "), "0 words");
  assert.equal(wordsIn("Socks"), "1 word");
  assert.equal(wordsIn("Hello   world\nthis is   a test"), "6 words");
  assert.equal(wordsIn("Visit https://example.com! 😊"), "2 words");
  assert.equal(wordsIn("Email me at sam@example.co.uk or visit www.example.com now"), "8 words");
  assert.equal(wordsIn("(see https://example.com/a@b?c=d, or sam@www.example.com)"), "4 words");
  assert.equal(wordsIn("!!! ... ??? -- ,,"), "0 words");
  assert.equal(wordsIn("你好，世界！"), "2 words");
});

test("a very long text without spaces, such as a pasted picture's data, is counted at once", () => {
  const start = performance.now();
  assert.equal(wordsIn("a".repeat(100_000)), "1 word");
  assert.equal(wordsIn(`a@${"a".repeat(100_000)}`), "2 words");
  assert.ok(performance.now() - start < 2_000);
});

test("the day of a note's event", () => {
  const words = (startTime: string) => eventDayWords(startTime, "2026-12-28");
  assert.equal(words("2026-12-28T00:00:00.000Z"), "today");
  assert.equal(words("2026-12-28T23:30:00.000Z"), "today");
  assert.equal(words("2026-12-29T09:00:00.000Z"), "tomorrow");
  assert.equal(words("2026-12-27T09:00:00.000Z"), "yesterday");
  assert.equal(words("2027-01-01T10:00:00.000Z"), "Fri");
  assert.equal(words("2027-01-04T10:00:00.000Z"), "Jan 4, 2027");
  assert.equal(words("2026-12-26T10:00:00.000Z"), "Dec 26");
});

test("the list calls a note by its title, its first line or what it is, and shows the text under that", () => {
  assert.deepEqual(listedAs({ title: " Trip ", content: "Ask Leo.\nPack." }, false), { name: "Trip", text: "Ask Leo.\nPack." });
  assert.deepEqual(listedAs({ title: " ", content: "\n Ask Leo. \n\nPack.\nGo." }, true), { name: "Ask Leo.", text: "Pack.\nGo." });
  assert.deepEqual(listedAs({ title: "", content: "Ask Leo." }, false), { name: "Ask Leo.", text: "" });
  assert.deepEqual(listedAs({ title: "", content: null }, true), { name: "Voice note", text: "" });
  assert.deepEqual(listedAs({ title: "", content: "  " }, false), { name: "Untitled note", text: "" });
});

test("a note with only files is named after the first one", () => {
  assert.equal(titleFromFile({ name: "Recording 2.webm", type: "audio/webm", recordingSeconds: 36 }), "Voice note");
  assert.equal(titleFromFile({ name: "Interview.mp3", type: "audio/mpeg", recordingSeconds: null }), "Interview");
  assert.equal(titleFromFile({ name: "IMG_2041.HEIC", type: "image/heic" }), "Photo");
  assert.equal(titleFromFile({ name: "clip.mov", type: "" }), "Video");
  assert.equal(titleFromFile({ name: "Tickets Lisbon.pdf", type: "application/pdf" }), "Tickets Lisbon");
  assert.equal(titleFromFile({ name: "budget.v2.xlsx", type: "" }), "budget.v2");
  assert.equal(titleFromFile({ name: ".env", type: "" }), ".env");
});
