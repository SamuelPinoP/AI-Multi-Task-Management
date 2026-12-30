import assert from "node:assert/strict";
import test from "node:test";
import type { NoteSent } from "../open-notes";
import type { KeptRecording } from "./kept-recordings";
import { KEPT_FOR_MS, sendRecording } from "./send-recording";

const madeAt = "2026-12-30T10:00:00.000Z";
const soon = Date.parse(madeAt) + 60_000;

/** AI Multi, which answers each time something is attached with the next of `attached`: "yes", or the status it refuses with. */
function aiMulti({ note = "saved", made = "saved", attached = ["yes"] }: { note?: NoteSent; made?: NoteSent; attached?: ("yes" | number)[] }) {
  const asked: string[] = [];
  const answers = [...attached];
  const send = (newIn: string | null = null, now = soon) =>
    sendRecording(
      { id: "sound", noteId: "note", newIn, name: "Voice note.webm", sound: new Blob(), seconds: 5, madeAt, words: "WRITTEN", refusal: null } satisfies KeptRecording,
      {
        sendNote: async (id) => {
          asked.push(`send ${id}`);
          return note;
        },
        makeNote: async (recording) => {
          asked.push(`make in ${JSON.stringify(recording.newIn)}`);
          return made;
        },
        noteIsMade: async (id) => asked.push(`${id}'s note is made`),
        attach: async ({ id }) => {
          asked.push(`attach ${id}`);
          const answer = answers.shift()!;
          if (answer === "yes") return "attached";
          throw Object.assign(new Error(answer ? `Refused with ${answer}` : "Failed to fetch"), answer ? { status: answer } : {});
        },
      },
      now,
    );
  return { send, asked };
}

test("the note's text goes first, then its recording", async () => {
  const known = aiMulti({ note: "nothing" });
  assert.deepEqual(await known.send(), { is: "attached", answer: "attached" });
  assert.deepEqual(known.asked, ["send note", "attach sound"]);

  const fresh = aiMulti({});
  assert.deepEqual(await fresh.send(""), { is: "attached", answer: "attached" });
  assert.deepEqual(fresh.asked, ["send note", "sound's note is made", "attach sound"]);
});

test("a new note that nobody wrote in is made with the recording, in its project", async () => {
  const { send, asked } = aiMulti({ note: "nothing", attached: [404, "yes"] });
  assert.deepEqual(await send("lisbon"), { is: "attached", answer: "attached" });
  assert.deepEqual(asked, ["send note", "attach sound", 'make in "lisbon"', "sound's note is made", "attach sound"]);

  // Another tab, or a request whose answer got lost, made it already: it's never made again, which would empty it.
  const already = aiMulti({ note: "nothing", attached: ["yes"] });
  assert.deepEqual(await already.send("lisbon"), { is: "attached", answer: "attached" });
  assert.deepEqual(already.asked, ["send note", "attach sound"]);
});

test("without a connection it's sent again soon", async () => {
  const later = { is: "later", soon: true };
  const offline = aiMulti({ note: "offline" });
  assert.deepEqual(await offline.send(""), later);
  assert.deepEqual(offline.asked, ["send note"]);
  assert.deepEqual(await aiMulti({ attached: [0] }).send(), later);
  assert.deepEqual(await aiMulti({ attached: [429] }).send(), later);
  assert.deepEqual(await aiMulti({ attached: [503] }).send(), later);
  assert.deepEqual(await aiMulti({ note: "nothing", made: "offline", attached: [404] }).send(""), later);
});

test("what the person has to do something about waits for that", async () => {
  const later = { is: "later", soon: false };
  // The note says why it isn't saved.
  assert.deepEqual(await aiMulti({ note: "waits" }).send(), later);
  assert.deepEqual(await aiMulti({ note: "nothing", made: "waits", attached: [404] }).send(""), later);
  // They have to log in again.
  assert.deepEqual(await aiMulti({ attached: [401] }).send(), later);
});

test("AI Multi's own words say why it doesn't take a recording", async () => {
  for (const status of [400, 403, 409]) assert.deepEqual(await aiMulti({ attached: [status] }).send(), { is: "refused", why: `Refused with ${status}` });
});

test("a recording waits a month for a note that's in the Trash", async () => {
  const inTrash = aiMulti({ attached: [404] });
  assert.deepEqual(await inTrash.send(null, Date.parse(madeAt) + KEPT_FOR_MS), { is: "later", soon: false });
  assert.deepEqual(inTrash.asked, ["send note", "attach sound"], "a note that's gone isn't made again");
  assert.deepEqual(await aiMulti({ attached: [404] }).send(null, Date.parse(madeAt) + KEPT_FOR_MS + 1), { is: "over" });
});
