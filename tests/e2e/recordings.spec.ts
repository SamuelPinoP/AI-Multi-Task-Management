import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { AttachmentView } from "../../src/lib/attachments/core";
import { attachments, kept, listen } from "./attached-files";
import { addEditor, openNote, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { messagesFor } from "./phone";
import { bytesOf, json, KNOWS_RECORDINGS, phoneWithFiles, sha256, SOON, tinyFile, type Parent } from "./phone-with-files";

// Recordings on notes (#783): a file on a note that says how long it is and what became of its words. The website records
// them in voice-notes.spec.ts (#784); here a phone of the tests' own attaches one, as the app will (SamuelPinoP/Multi#907).

/** A second of sound, as Chromium's own recorder wrote it. */
const SOUND = "sample-recording.webm";
const MIDDAY = "2026-12-20T12:00:00.000Z";
const HALF_PAST = "2026-12-20T12:30:00.000Z";
const recording = (createdAt: string, recordingWords = "PENDING") => ({ recordingSeconds: 1, recordingWords, createdAt });

/** A note the phone made, which is on AI Multi before anything is attached to it. */
async function noteFrom(phone: Awaited<ReturnType<typeof phoneWithFiles>>, title: string, content = ""): Promise<Parent> {
  const note: Parent = { kind: "note", id: randomUUID() };
  expect(await phone.sync([{ ...note, version: null, deletedAt: null, fields: { title, content } }])).toMatchObject([{ status: "saved" }]);
  return note;
}

/** The button of a recording's player on the open note. It works once this browser has the sound. */
const play = (page: Page) => openNote(page).getByRole("button", { name: "Play the recording" });

/** The files on a note, as the website's own list of notes has them. */
async function onWebsite(page: Page, { id }: Parent) {
  const notes = await json<{ id: string; content: string | null; attachments: AttachmentView[] }[]>(await page.request.get("/api/notes"));
  return notes.find((note) => note.id === id)!;
}

test("a recording made on a phone plays on a teammate's page, and what became of its words goes both ways", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Recording owner");
  const projectId = (await json(await page.request.post("/api/projects", { data: { name: uniqueName("E2E recordings") } }))).id;
  const member = await addEditor(browser, page, projectId, "Recording member");
  try {
    const note: Parent = { kind: "note", id: (await json(await page.request.post("/api/notes", { data: { title: "What the client said", content: "", projectId } }))).id };
    const phone = await phoneWithFiles(member, request, { knows: KNOWS_RECORDINGS });
    await phone.catchUp();
    expect(phone.on(note)).toEqual([]);
    await listen(page, `/notes?openNote=${note.id}`);

    const id = await phone.attach(note, SOUND, null, recording(MIDDAY));
    await expect(play(page)).toBeEnabled(SOON);
    expect(await kept(page)).toEqual({ [id]: bytesOf(SOUND).length });
    await expect(attachments(page).getByRole("button", { name: SOUND }), "its player is its place, not the note's other files").toHaveCount(0);
    await play(page).click();
    const sound = openNote(page).locator("audio");
    await expect.poll(() => sound.evaluate((audio: HTMLAudioElement) => audio.currentTime), "it plays").toBeGreaterThan(0);

    // The website and the app both say all of it: how long, which words, and when it was made rather than attached.
    const asMade = { id, name: SOUND, type: "audio/webm", createdAt: MIDDAY, recordingSeconds: 1, recordingWords: "PENDING" };
    expect((await onWebsite(page, note)).attachments).toEqual([expect.objectContaining(asMade)]);
    await phone.sync();
    const onPhone = () => phone.items.get(`note:${note.id}`)!.fields!.attachments;
    expect(onPhone()).toEqual([{ ...asMade, size: bytesOf(SOUND).length, checksum: sha256(bytesOf(SOUND)), previewType: null, preview: null }]);

    // The phone hears no words in it. Then someone's computer does, and the note counts as changed for the pages that show it.
    const changedAt = async () => (await queryDatabase<{ updatedAt: Date }>(`SELECT "updatedAt" FROM "Note" WHERE id = $1`, [note.id])).rows[0].updatedAt.getTime();
    const atFirst = await changedAt();
    const heard = async (recordingWords: string) => (await json<{ attachment: AttachmentView }>(await phone.call("PATCH", `attachments/${id}`, { recordingWords }))).attachment;
    expect(await heard("NONE_HEARD")).toEqual(expect.objectContaining({ ...asMade, recordingWords: "NONE_HEARD" }));
    expect((await onWebsite(page, note)).attachments[0].recordingWords).toBe("NONE_HEARD");
    expect(await messagesFor(request, phone.address), "the phone knows what it said").toEqual([]);
    const written = await json<{ attachment: AttachmentView }>(await page.request.patch(`/api/attachments/${id}`, { data: { recordingWords: "WRITTEN" } }));
    expect(written.attachment).toEqual(expect.objectContaining({ ...asMade, recordingWords: "WRITTEN" }));
    await expect.poll(() => messagesFor(request, phone.address), "a push message wakes it").toHaveLength(1);
    await phone.sync();
    expect(onPhone()![0].recordingWords).toBe("WRITTEN");
    const afterwards = await changedAt();
    expect(afterwards).toBeGreaterThan(atFirst);

    // Said late, or twice, it changes nothing.
    for (const words of ["NONE_HEARD", "PENDING", "WRITTEN"]) expect((await heard(words)).recordingWords, words).toBe("WRITTEN");
    expect(await changedAt()).toBe(afterwards);
  } finally {
    await member.context().close();
  }
});

test("a note's recordings are in the order they were made, whenever each was attached", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Recording order");
  const phone = await phoneWithFiles(page, request, { knows: KNOWS_RECORDINGS });
  const note = await noteFrom(phone, "On the bus");
  // Both waited for a connection, and the second one got away first. Its answer got lost, so the phone sent it again.
  const second = await phone.attach(note, SOUND, null, recording(HALF_PAST));
  const again = { id: second, parent: note, name: SOUND, size: bytesOf(SOUND).length, checksum: sha256(bytesOf(SOUND)), preview: null, ...recording(HALF_PAST) };
  expect((await json<{ attachment: AttachmentView }>(await phone.call("POST", "attachments", again))).attachment).toMatchObject({ id: second, createdAt: HALF_PAST });
  const first = await phone.attach(note, SOUND, null, recording(MIDDAY));
  // A clock that's ahead can't put one after everything that's still to come: it was made now.
  const started = Date.now();
  const third = await phone.attach(note, SOUND, null, recording("2036-01-01T00:00:00.000Z"));

  const files = (await onWebsite(page, note)).attachments;
  expect(files.map(({ id }) => id)).toEqual([first, second, third]);
  expect(files.slice(0, 2).map(({ createdAt }) => createdAt)).toEqual([MIDDAY, HALF_PAST]);
  expect(Math.abs(Date.parse(files[2].createdAt) - started)).toBeLessThan(60_000);
  await phone.sync();
  expect(phone.items.get(`note:${note.id}`)!.fields!.attachments!.map(({ id }) => id)).toEqual([first, second, third]);
});

test("an app from before recordings gets one as a file like any other, and its words don't disturb it", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Recording older app");
  const [phone, older] = [await phoneWithFiles(page, request, { knows: KNOWS_RECORDINGS }), await phoneWithFiles(page, request)];
  const note = await noteFrom(phone, "On the bus");
  await older.catchUp();
  const id = await phone.attach(note, SOUND, null, recording(MIDDAY));
  await older.catchUp();
  const bytes = bytesOf(SOUND);
  expect(older.files.get(id)).toEqual(bytes);
  const { version, fields } = older.items.get(`note:${note.id}`)!;
  expect(fields!.attachments).toEqual([{ id, name: SOUND, type: "audio/webm", size: bytes.length, checksum: sha256(bytes), previewType: null, preview: null }]);

  // Its copy of the note is still right once the words are written, so what it changes there isn't a conflict.
  await json(await page.request.patch(`/api/attachments/${id}`, { data: { recordingWords: "WRITTEN" } }));
  expect(await older.sync([{ ...note, version, deletedAt: null, fields: { title: "On the train" } }])).toMatchObject([{ status: "saved" }]);
  expect(older.items.get(`note:${note.id}`)!.fields!.attachments).toEqual(fields!.attachments);
});

test("deleting a recording leaves the note's text, and one goes with its note and with its person's account", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Recording deleter");
  const phone = await phoneWithFiles(page, request, { knows: KNOWS_RECORDINGS });
  const note = await noteFrom(phone, "Shopping", "Milk and bread");
  await phone.catchUp();
  await listen(page, `/notes?openNote=${note.id}`);
  const recorded = () => queryDatabase(`SELECT id FROM "Attachment" WHERE "userId" = $1 AND "recordingWords" IS NOT NULL ORDER BY "createdAt"`, [phone.userId]).then(({ rows }) => rows.map(({ id }) => id));

  const deleted = await phone.attach(note, SOUND, null, recording(MIDDAY, "WRITTEN"));
  await expect(play(page)).toBeEnabled(SOON);
  await json(await page.request.delete(`/api/attachments/${deleted}`));
  expect(await onWebsite(page, note)).toMatchObject({ content: "Milk and bread", attachments: [] });
  await phone.catchUp();
  expect([phone.on(note), phone.items.get(`note:${note.id}`)!.fields!.content, phone.files.size]).toEqual([[], "Milk and bread", 0]);

  // In the Trash the note keeps it, and nobody changes it there. Deleted for good, the recording goes too, from the phone as well.
  const kept = await phone.attach(note, SOUND, null, recording(MIDDAY));
  await json(await page.request.delete(`/api/notes/${note.id}`));
  await phone.catchUp();
  expect([...phone.files.keys()]).toEqual([kept]);
  expect((await phone.call("PATCH", `attachments/${kept}`, { recordingWords: "WRITTEN" })).status()).toBe(404);
  await json(await page.request.delete("/api/trash"));
  await phone.catchUp();
  expect([await recorded(), phone.files.size]).toEqual([[], 0]);

  const last = await phone.attach(await noteFrom(phone, "Another"), SOUND, null, recording(MIDDAY));
  expect(await recorded()).toEqual([last]);
  await queryDatabase(`DELETE FROM "User" WHERE id = $1`, [phone.userId]);
  expect(await recorded()).toEqual([]);
});

test("only a note's recording is one, in a format that browsers and phones record, and only for who can change the note", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Recording rules");
  const phone = await phoneWithFiles(page, request, { knows: KNOWS_RECORDINGS });
  const note = await noteFrom(phone, "On the bus");
  const task: Parent = { kind: "task", id: (await json(await page.request.post("/api/tasks", { data: { title: "Call back" } }))).id };
  const says = async (body: Record<string, unknown>) => {
    const response = await phone.call("POST", "attachments", { ...tinyFile(note), ...recording(MIDDAY), name: SOUND, ...body });
    const answer = (await response.json()) as { attachment?: AttachmentView; error?: string };
    return [response.status(), answer.attachment?.type ?? answer.error];
  };

  const ten = 10 * 1024 * 1024;
  for (const [name, type] of [["a.webm", "audio/webm"], ["a.ogg", "audio/ogg"], ["a.m4a", "audio/mp4"], ["a.mp4", "audio/mp4"]]) {
    expect(await says({ name, size: ten }), name).toEqual([201, type]);
  }
  expect(await says({ name: "a.webm", size: ten + 1024 * 1024 }), "as a video it would fit").toEqual([400, "“a.webm” is 11.0 MB. It can be up to 10 MB."]);
  expect(await says({ name: "a.mp3" })).toEqual([400, "“a.mp3” can't be attached as a recording. WebM, Ogg, M4A and MP4 files can."]);
  for (const odd of [{ parent: task }, { recordingSeconds: null }, { recordingWords: undefined }, { recordingSeconds: 1.5 }, { recordingWords: "LATER" }]) {
    expect(await says(odd), JSON.stringify(odd)).toEqual([400, "That file can't be attached."]);
  }

  const id = await phone.attach(note, SOUND, null, recording(MIDDAY));
  const plain = await phone.attach(note, "sample-tasks.csv");
  const words = { recordingWords: "WRITTEN" };
  expect((await phone.call("PATCH", `attachments/${plain}`, words)).status(), "not a recording").toBe(400);
  expect((await phone.call("PATCH", `attachments/${id}`, { recordingWords: "LATER" })).status()).toBe(400);
  expect((await phone.call("PATCH", `attachments/${randomUUID()}`, words)).status()).toBe(404);
  const reader = await phoneWithFiles(page, request, { scopes: ["read"], knows: KNOWS_RECORDINGS });
  expect((await reader.call("PATCH", `attachments/${id}`, words)).status()).toBe(403);
  expect((await request.patch(`/api/mobile/attachments/${id}`, { data: words })).status()).toBe(401);
  expect((await request.patch(`/api/attachments/${id}`, { data: words })).status()).toBe(401);
  const stranger = await (await browser.newContext()).newPage();
  try {
    await signUpAndLogIn(stranger, "Recording stranger");
    expect((await stranger.request.patch(`/api/attachments/${id}`, { data: words })).status()).toBe(404);
  } finally {
    await stranger.context().close();
  }
  const file = (await onWebsite(page, note)).attachments.find((each) => each.id === id);
  expect(file).toMatchObject({ recordingWords: "PENDING" });
});
