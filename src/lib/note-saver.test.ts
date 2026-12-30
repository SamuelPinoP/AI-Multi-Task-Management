import assert from "node:assert/strict";
import test from "node:test";
import { FIRST_SAVE_PAUSE_MS, NoteSaver, SAVE_PAUSE_MS, SaveFailure, type NoteFields, type SavedNote } from "./note-saver";

type Sent = { id: string; stored: boolean; fields: NoteFields; leaving: boolean; answer: (at?: string) => Promise<void>; fail: (error?: unknown) => Promise<void> };

/** What the saver asks of the browser: requests a test answers itself, storage, and a clock it moves. A page `hears` it, or does from `attach` on. */
function setUp(note: SavedNote | { id: string; projectId: string | null; isNew: true }, { hears = true } = {}) {
  const sent: Sent[] = [];
  const kept = new Map<string, NoteFields & { isNew: boolean }>();
  const heard: string[] = [];
  let now = 0;
  let waiting: { at: number; then: () => void }[] = [];
  // Every promise that's ready runs before the test goes on.
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  const saver = new NoteSaver<SavedNote>(
    {
      send: ({ id, stored, fields, leaving }) =>
        new Promise((resolve, reject) => {
          sent.push({
            id,
            stored,
            fields,
            leaving,
            answer: (at = `2026-12-28T10:00:${String(sent.length).padStart(2, "0")}.000Z`) => {
              resolve({ id, title: fields.title.trim(), content: fields.content.trim() || null, projectId: fields.projectId || null, updatedAt: at });
              return settled();
            },
            fail: (error = new TypeError("Failed to fetch")) => {
              reject(error);
              return settled();
            },
          });
        }),
      keep: (id, stored, fields) => {
        if (fields) kept.set(id, { ...fields, isNew: !stored });
        else kept.delete(id);
      },
      after: (ms, then) => {
        const entry = { at: now + ms, then };
        waiting.push(entry);
        return () => {
          waiting = waiting.filter((other) => other !== entry);
        };
      },
    },
    note,
  );
  const attach = () =>
    saver.attach({
      onSaved: (saved, shown, made) => heard.push(`${made ? "made" : "saved"} ${saved.title}|${saved.content ?? ""}, shown ${shown.title}|${shown.content}`),
      onEmptied: (id) => heard.push(`emptied ${id}`),
    });
  if (hears) attach();
  return {
    saver,
    attach,
    sent,
    kept,
    heard,
    settled,
    /** Lets `ms` pass, and what waited for it run. */
    pass(ms: number) {
      now += ms;
      const due = waiting.filter((entry) => entry.at <= now);
      waiting = waiting.filter((entry) => entry.at > now);
      due.forEach((entry) => entry.then());
    },
    texts: () => sent.map(({ fields }) => fields.content),
  };
}

const trip: SavedNote = { id: "note-1", title: "Trip", content: "Ask Leo.", projectId: "lisbon", updatedAt: "2026-12-28T09:00:00.000Z" };
const blank = { id: "note-2", projectId: null, isNew: true } as const;

test("a note is saved once the typing pauses, and not again until it changes", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter(null);
  assert.equal(saver.getView().status, "saved");
  saver.change({ content: "Ask Leo a" });
  pass(SAVE_PAUSE_MS - 1);
  saver.change({ content: "Ask Leo about" });
  pass(SAVE_PAUSE_MS - 1);
  assert.equal(sent.length, 0);
  pass(1);
  assert.deepEqual([sent.length, sent[0].stored, sent[0].fields], [1, true, { title: "Trip", content: "Ask Leo about", projectId: "lisbon" }]);
  assert.equal(saver.getView().status, "saving");
  await sent[0].answer();
  assert.equal(saver.getView().status, "saved");
  saver.flush();
  saver.leave();
  assert.equal(sent.length, 1);
});

test("a new note goes to the server once something is typed, and later changes are changes of it", async () => {
  const { saver, sent, heard, pass } = setUp(blank);
  saver.enter(null);
  assert.deepEqual([saver.getView().status, saver.getView().stored], ["new", false]);
  saver.change({ title: "  " });
  pass(FIRST_SAVE_PAUSE_MS);
  assert.equal(sent.length, 0, "spaces alone aren't a note");
  saver.change({ title: "Budget" });
  pass(FIRST_SAVE_PAUSE_MS - 1);
  assert.equal(sent.length, 0);
  pass(1);
  assert.deepEqual([sent[0].id, sent[0].stored], ["note-2", false]);
  await sent[0].answer();
  assert.deepEqual(heard, ["made Budget|, shown Budget|"]);
  saver.change({ content: "1,200" });
  pass(SAVE_PAUSE_MS);
  assert.deepEqual([sent[1].id, sent[1].stored, sent[1].fields.content], ["note-2", true, "1,200"]);
});

test("a note that's saved before a page shows it says so to the one that does", async () => {
  // A voice note (#784) is written before it opens.
  const { saver, attach, sent, heard, pass } = setUp(blank, { hears: false });
  saver.enter(null);
  saver.change({ content: "We take" });
  pass(FIRST_SAVE_PAUSE_MS);
  await sent[0].answer();
  saver.change({ content: "We take the train" });
  pass(SAVE_PAUSE_MS);
  await sent[1].answer();
  assert.deepEqual(heard, []);
  saver.change({ content: "We take the train then" });
  attach();
  assert.deepEqual(heard, ["made |We take the train, shown |We take the train then"], "once, as a note the page doesn't have yet");
  attach();
  assert.equal(heard.length, 1);
});

test("a new note typed on while it's being made is made once, and what came after follows", async () => {
  const { saver, sent, kept, heard, pass, settled } = setUp(blank);
  saver.enter(null);
  saver.change({ content: "First" });
  pass(FIRST_SAVE_PAUSE_MS);
  saver.change({ content: "First words" });
  pass(FIRST_SAVE_PAUSE_MS);
  await settled();
  assert.equal(sent.length, 1, "one request at a time");
  assert.deepEqual(kept.get("note-2"), { title: "", content: "First words", projectId: "", isNew: true });
  await sent[0].answer();
  assert.deepEqual([sent.length, sent[1].stored, sent[1].fields.content], [2, true, "First words"]);
  // Until it's there too, the browser keeps it, as text of a note the server has.
  assert.deepEqual(kept.get("note-2"), { title: "", content: "First words", projectId: "", isNew: false });
  assert.equal(saver.getView().status, "saving");
  await sent[1].answer();
  assert.equal(kept.size, 0);
  assert.equal(saver.getView().status, "saved");
  assert.deepEqual(heard, ["made |First, shown |First words", "saved |First words, shown |First words"]);
});

test("typing on during a save waits for its own pause", async () => {
  const { saver, sent, pass, texts } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "One" });
  pass(SAVE_PAUSE_MS);
  saver.change({ content: "One two" });
  await sent[0].answer();
  assert.deepEqual(texts(), ["One"]);
  pass(SAVE_PAUSE_MS);
  assert.deepEqual(texts(), ["One", "One two"]);
});

test("the browser keeps what the server doesn't have, and lets go of it once it does", async () => {
  const { saver, sent, kept, pass } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "Typed offline" });
  assert.equal(kept.get("note-1")?.content, "Typed offline");
  pass(SAVE_PAUSE_MS);
  await sent[0].fail();
  assert.deepEqual([saver.getView().status, saver.getView().problem], ["failed", { kind: "offline" }]);
  assert.equal(kept.get("note-1")?.content, "Typed offline");
  // The next key tries again.
  saver.change({ content: "Typed offline, then on" });
  pass(SAVE_PAUSE_MS);
  await sent[1].answer();
  assert.equal(kept.size, 0);
  assert.deepEqual([saver.getView().status, saver.getView().problem], ["saved", null]);
});

test("the server's own words say why a note isn't saved", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter(null);
  saver.change({ projectId: "gone" });
  pass(SAVE_PAUSE_MS);
  await sent[0].fail(new SaveFailure({ kind: "refused", message: "Invalid project" }));
  assert.deepEqual(saver.getView().problem, { kind: "refused", message: "Invalid project" });
  saver.change({ projectId: "lisbon" });
  assert.deepEqual([saver.getView().status, saver.getView().problem], ["saved", null], "back to what the server has");
});

test("text the browser kept comes back, is saved, and Discard goes back to the server's", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter({ title: "Trip", content: "Ask Leo about the flat.", projectId: "lisbon" });
  assert.deepEqual([saver.getView().fields.content, saver.getView().restored], ["Ask Leo about the flat.", true]);
  pass(SAVE_PAUSE_MS);
  await sent[0].answer();
  assert.equal(saver.getView().restored, true);
  saver.discardRestored();
  assert.deepEqual([saver.getView().fields.content, saver.getView().restored], ["Ask Leo.", false]);
  pass(SAVE_PAUSE_MS);
  assert.equal(sent[1].fields.content, "Ask Leo.");
  // Entering again, as after a turn of the screen, brings nothing back.
  saver.leave();
  saver.enter({ title: "Trip", content: "Something old", projectId: "lisbon" });
  assert.equal(saver.getView().fields.content, "Ask Leo.");
});

test("a page that's going away sends what's typed at once, and beside a save that may end with it", async () => {
  const { saver, sent, kept, pass, settled, texts } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "One" });
  saver.goingAway();
  saver.goingAway();
  assert.deepEqual([sent.length, sent[0].leaving], [1, true], "without waiting for a pause, and once");
  saver.change({ content: "One two" });
  saver.goingAway();
  assert.deepEqual([texts(), sent[1].leaving], [["One", "One two"], true]);
  await sent[1].answer();
  await sent[0].answer();
  // They can arrive in either order, so the note goes once more, alone, and only then does the browser let go of it.
  assert.deepEqual(texts(), ["One", "One two", "One two"]);
  assert.equal(kept.get("note-1")?.content, "One two");
  await sent[2].answer();
  await settled();
  assert.equal(sent.length, 3);
  assert.equal(kept.size, 0);
  assert.equal(saver.getView().status, "saved");
  pass(SAVE_PAUSE_MS);
  saver.goingAway();
  assert.equal(sent.length, 3, "nothing left to send");
  // A save on its way that wasn't meant to outlive the page is sent again.
  saver.change({ content: "One two three" });
  saver.flush();
  saver.goingAway();
  saver.goingAway();
  assert.deepEqual(sent.slice(3).map(({ fields, leaving }) => [fields.content, leaving]), [["One two three", false], ["One two three", true]]);
});

test("a new note is sent as new again when its first request may be lost", async () => {
  const { saver, sent } = setUp(blank);
  saver.enter(null);
  saver.change({ content: "First" });
  saver.goingAway();
  saver.change({ content: "First words" });
  saver.goingAway();
  assert.deepEqual(sent.map(({ id, stored }) => [id, stored]), [["note-2", false], ["note-2", false]]);
  // The first one ended with the page, but the second got through.
  await sent[1].answer();
  await sent[0].fail();
  assert.deepEqual([sent.length, sent[2].stored, sent[2].fields.content], [3, true, "First words"]);
  await sent[2].answer();
  assert.equal(saver.getView().status, "saved");
});

test("closing a note saves it, a save on its way included", async () => {
  const { saver, sent, heard, texts, settled } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "One" });
  saver.flush();
  saver.change({ content: "One two" });
  saver.leave();
  let rested = false;
  void saver.rested().then(() => (rested = true));
  assert.deepEqual([texts(), saver.busy], [["One"], true]);
  await sent[0].answer();
  assert.deepEqual([texts(), sent[1].leaving, rested], [["One", "One two"], true, false]);
  await sent[1].answer();
  await settled();
  assert.equal(heard.at(-1), "saved Trip|One two, shown Trip|One two");
  assert.deepEqual([saver.busy, rested], [false, true]);
});

test("an empty note isn't kept", async () => {
  const nothing = setUp(blank);
  nothing.saver.enter(null);
  nothing.saver.change({ content: "x" });
  nothing.saver.change({ content: "" });
  nothing.saver.leave();
  await nothing.settled();
  assert.deepEqual([nothing.sent.length, nothing.heard, nothing.kept.size], [0, [], 0], "a new one makes no request at all");

  const emptied = setUp(trip);
  emptied.saver.enter(null);
  emptied.saver.change({ title: "", content: " \n" });
  assert.deepEqual([emptied.saver.getView().status, emptied.saver.getView().problem], ["failed", { kind: "empty" }]);
  emptied.pass(SAVE_PAUSE_MS);
  assert.equal(emptied.sent.length, 0);
  emptied.saver.leave();
  await emptied.settled();
  assert.deepEqual(emptied.heard, ["emptied note-1"]);

  const making = setUp(blank);
  making.saver.enter(null);
  making.saver.change({ content: "Oops" });
  making.saver.flush();
  making.saver.change({ content: "" });
  making.saver.leave();
  assert.deepEqual(making.heard, []);
  await making.sent[0].answer();
  assert.deepEqual(making.heard, ["made |Oops, shown |", "emptied note-2"], "also when it was still being made");
});

test("a deleted note isn't saved again, nor kept", async () => {
  const { saver, sent, kept, heard, pass, settled } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "Typed right before" });
  assert.equal(kept.size, 1);
  saver.forget();
  assert.equal(kept.size, 0);
  pass(SAVE_PAUSE_MS);
  saver.goingAway();
  saver.leave();
  await settled();
  assert.deepEqual([sent.length, heard], [0, []]);

  // A save that was on its way doesn't bring it back to the list.
  const late = setUp(trip);
  late.saver.enter(null);
  late.saver.change({ content: "Typed right before" });
  late.pass(SAVE_PAUSE_MS);
  late.saver.forget();
  await late.sent[0].answer();
  assert.deepEqual([late.heard, late.kept.size], [[], 0]);
});

test("a note emptied and written again is saved", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter(null);
  saver.change({ title: "", content: "" });
  saver.change({ content: "Anew" });
  pass(SAVE_PAUSE_MS);
  await sent[0].answer();
  assert.deepEqual([saver.getView().status, saver.getView().problem, sent[0].fields.content], ["saved", null, "Anew"]);
});

test("save() answers once the server has everything typed so far", async () => {
  const { saver, sent } = setUp(blank);
  saver.enter(null);
  assert.equal(await saver.save(), false, "there's nothing to save yet");
  saver.change({ content: "One" });
  const saved = saver.save();
  saver.change({ content: "One two" });
  await sent[0].answer();
  await sent[1].answer();
  assert.equal(await saved, true);
  saver.change({ content: "Three" });
  const failed = saver.save();
  await sent[2].fail();
  assert.equal(await failed, false);
});

test("a change made elsewhere shows, unless something typed here isn't saved yet", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter(null);
  const later = { ...trip, content: "From the computer", updatedAt: "2026-12-28T09:30:00.000Z" };
  saver.takeIn({ ...later, updatedAt: "2026-12-28T08:00:00.000Z" });
  assert.equal(saver.getView().fields.content, "Ask Leo.", "an older copy, say one the router kept, isn't news");
  saver.takeIn(later);
  assert.equal(saver.getView().fields.content, "From the computer");
  saver.change({ content: "From the computer and the phone" });
  saver.takeIn({ ...later, content: "Again", updatedAt: "2026-12-28T09:40:00.000Z" });
  assert.equal(saver.getView().fields.content, "From the computer and the phone");
  pass(SAVE_PAUSE_MS);
  await sent[0].answer("2026-12-28T09:50:00.000Z");
  saver.takeIn({ ...later, content: "Read before that save", updatedAt: "2026-12-28T09:40:00.000Z" });
  assert.equal(saver.getView().fields.content, "From the computer and the phone");
});

test("the line someone just started stays when only the server's trimming differs", async () => {
  const { saver, sent, pass } = setUp(trip);
  saver.enter(null);
  saver.change({ content: "Milk\n" });
  pass(SAVE_PAUSE_MS);
  await sent[0].answer("2026-12-28T10:00:00.000Z");
  // Linking the note to an event changes the note's time, not its text.
  saver.takeIn({ ...trip, content: "Milk", updatedAt: "2026-12-28T10:05:00.000Z" });
  assert.equal(saver.getView().fields.content, "Milk\n");
});
