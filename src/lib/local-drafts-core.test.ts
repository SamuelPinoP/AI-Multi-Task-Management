import assert from "node:assert/strict";
import test from "node:test";
import { decodeDraft, DRAFT_MAX_AGE_MS, draftKey, draftKeysToDrop, draftsUnder, encodeDraft, keptNewTask, keptNote, keptText, keptWords, noteBox, wordsBox } from "./local-drafts-core";

const now = Date.UTC(2026, 10, 30, 12);

test("a key names the account and the box, so one account never reads another's (#619)", () => {
  assert.equal(draftKey("user-1", "note:abc"), "ai-multi:draft:user-1:note:abc");
  assert.notEqual(draftKey("user-1", "ai-message"), draftKey("user-2", "ai-message"));
});

test("what's kept comes back as it was written, until it's a week old", () => {
  const raw = encodeDraft({ title: "Plan", content: "Draft" }, now);
  assert.deepEqual(decodeDraft(raw, now), { title: "Plan", content: "Draft" });
  assert.deepEqual(decodeDraft(raw, now + DRAFT_MAX_AGE_MS), { title: "Plan", content: "Draft" });
  assert.equal(decodeDraft(raw, now + DRAFT_MAX_AGE_MS + 1), null);
});

test("nothing, or something unreadable, reads as nothing", () => {
  assert.equal(decodeDraft(null, now), null);
  assert.equal(decodeDraft("", now), null);
  assert.equal(decodeDraft("{not json", now), null);
  assert.equal(decodeDraft(JSON.stringify("text"), now), null);
  assert.equal(decodeDraft(JSON.stringify({ value: "no date" }), now), null);
  assert.equal(decodeDraft(JSON.stringify({ savedAt: "yesterday", value: "x" }), now), null);
});

test("expired and unreadable text goes, and logging out takes only that account's", () => {
  const store: Record<string, string> = {
    [draftKey("a", "ai-message")]: encodeDraft("Ask later", now),
    [draftKey("a", "note:1")]: encodeDraft({ title: "", content: "x", projectId: "" }, now - DRAFT_MAX_AGE_MS - 1),
    [draftKey("b", "ai-message")]: encodeDraft("Someone else's", now),
    [draftKey("b", "task-comment:9")]: "broken",
    "ai-multi:chat-size": "{}",
    "theme": "dark",
  };
  const read = (key: string) => store[key] ?? null;
  const keys = Object.keys(store);
  assert.deepEqual(draftKeysToDrop(keys, read, now), [draftKey("a", "note:1"), draftKey("b", "task-comment:9")]);
  assert.deepEqual(draftKeysToDrop(keys, read, now, "a"), [draftKey("a", "ai-message"), draftKey("a", "note:1"), draftKey("b", "task-comment:9")]);
  // An id that starts another's doesn't take that one's text.
  assert.deepEqual(draftKeysToDrop([draftKey("ab", "ai-message")], () => encodeDraft("x", now), now, "a"), []);
});

test("an account's kept notes are found by their box, the newest first (#782)", () => {
  const store: Record<string, string> = {
    [draftKey("a", noteBox("1"))]: encodeDraft("Older", now - 1000),
    [draftKey("a", noteBox("2"))]: encodeDraft("Newer", now),
    [draftKey("a", noteBox("3"))]: encodeDraft("Expired", now - DRAFT_MAX_AGE_MS - 1),
    [draftKey("a", noteBox("4"))]: "broken",
    [draftKey("a", "task-title:1")]: encodeDraft("Another box", now),
    [draftKey("b", noteBox("5"))]: encodeDraft("Someone else's", now),
  };
  assert.deepEqual(draftsUnder(Object.keys(store), (key) => store[key], now, "a", noteBox("")), [
    { name: "2", value: "Newer" },
    { name: "1", value: "Older" },
  ]);
});

test("text is kept only when it's more than spaces", () => {
  assert.equal(keptText("Plan my week"), "Plan my week");
  assert.equal(keptText("  \n "), null);
  assert.equal(keptText(42), null);
});

test("a note's fields come back only whole", () => {
  assert.deepEqual(keptNote({ title: "T", content: "C", projectId: "" }), { title: "T", content: "C", projectId: "" });
  // A new note says so until the server has it (#782).
  assert.deepEqual(keptNote({ title: "T", content: "C", projectId: "", isNew: true }), { title: "T", content: "C", projectId: "", isNew: true });
  assert.deepEqual(keptNote({ title: "T", content: "C", projectId: "", isNew: "yes" }), { title: "T", content: "C", projectId: "" });
  assert.equal(keptNote({ title: "T", content: null, projectId: "" }), null);
  assert.equal(keptNote("T"), null);
});

test("a recording's words come back only whole, with how far they are (#802)", () => {
  const words = { noteId: "n1", number: 2, time: "3:15 PM", language: "en-US", before: "", partly: "", isNamed: false, written: "We could take", upTo: 28.5, stage: "writing" };
  assert.deepEqual(keptWords(words), words);
  assert.deepEqual(keptWords({ ...words, stage: "in-note" }), { ...words, stage: "in-note" });
  for (const broken of [{ stage: "sent" }, { upTo: "28" }, { number: null }, { isNamed: undefined }, { written: undefined }, { noteId: 1 }]) assert.equal(keptWords({ ...words, ...broken }), null);
  assert.equal(keptWords(null), null);
  assert.equal(wordsBox("r1"), "words:r1");
});

test("the New task pop-up comes back only with its fields whole and something written", () => {
  const fields = {
    title: "Call the venue",
    description: "",
    status: "TODO",
    priority: "NONE",
    projectId: "",
    assigneeId: "",
    labelIds: ["l1"],
    dueDate: "",
    recurrence: "NONE",
    open: true,
  };
  assert.deepEqual(keptNewTask(fields), fields);
  assert.deepEqual(keptNewTask({ ...fields, title: " ", description: "Details" }), { ...fields, title: " ", description: "Details" });
  assert.equal(keptNewTask({ ...fields, title: " " }), null);
  assert.equal(keptNewTask({ ...fields, labelIds: [1] }), null);
  assert.equal(keptNewTask({ ...fields, open: "yes" }), null);
  assert.equal(keptNewTask({ ...fields, dueDate: undefined }), null);
  // Its section (#652), which what was kept before sections doesn't have.
  assert.deepEqual(keptNewTask({ ...fields, projectId: "p1", sectionId: "s1" }), { ...fields, projectId: "p1", sectionId: "s1" });
  assert.equal(keptNewTask({ ...fields, sectionId: 3 }), null);
});
