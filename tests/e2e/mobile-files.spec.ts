import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { AttachAnswer } from "../../src/lib/attachments/core";
import { addTask, attachments, file, inCloud, kept, letAWeekPass, listen, openTask, pick } from "./attached-files";
import { addEditor, endSession, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, messagesFor } from "./phone";
import { bytesOf, json, KNOWS, phoneWithFiles, sha256, SOON, tinyFile, type Answer, type Item, type Parent } from "./phone-with-files";

// Files on tasks and notes, on phones with the Android app (#748): the requests a version of the app that keeps them
// sends, against the local server. The folder the app serves in place of the R2 bucket takes links signed for one file,
// like the bucket, and the phone has no cookie, so the links it gets have to be enough. A note's recordings are in
// recordings.spec.ts.

/** The smallest picture there is, as a phone's preview of a photo. */
const PREVIEW = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const idIn = (address: string) => address.split("/").pop()!;

async function addProject(owner: Page) {
  return (await json(await owner.request.post("/api/projects", { data: { name: uniqueName("E2E phone files") } }))).id;
}

/** A shared project with a task in it, and one of its members. */
async function sharedTask(browser: Parameters<typeof addEditor>[0], owner: Page) {
  await signUpAndLogIn(owner, "Files owner");
  const projectId = await addProject(owner);
  const member = await addEditor(browser, owner, projectId, "Files member");
  const address = await addTask(owner, { projectId });
  return { projectId, member, address, task: { kind: "task", id: idIn(address) } as Parent };
}

test("a photo on a shared task is on a member's phone before they open it, and the cloud keeps it until then", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { member, address, task } = await sharedTask(browser, page);
  try {
    const phone = await phoneWithFiles(member, request);
    // There's nothing yet, but the phone checks in once: from then on it's a device that keeps files.
    await phone.catchUp();
    expect(phone.on(task)).toEqual([]);
    await listen(member, "/goals");

    await openTask(page, address);
    await pick(page, "sample-photo.png");
    await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
    const files = await kept(page);
    const [id] = Object.keys(files);
    await expect.poll(() => kept(member), "the member's computer").toEqual(files);
    expect(await inCloud(id), "their phone still needs it").toBe(true);

    await expect.poll(() => messagesFor(request, phone.address), "a push message wakes it").toHaveLength(1);
    await phone.catchUp();
    const photo = bytesOf("sample-photo.png");
    expect(phone.files.get(id)).toEqual(photo);
    expect(phone.items.get(`task:${task.id}`)?.fields?.attachments).toEqual([
      { id, name: "sample-photo.png", type: "image/png", size: photo.length, checksum: sha256(photo), previewType: expect.stringMatching(/^image\//), preview: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/) },
    ]);
    expect(await inCloud(id), "every device has it now").toBe(false);
    expect(await phone.checkIn()).toMatchObject({ get: [], send: [], drop: [], again: null });
  } finally {
    await member.context().close();
  }
});

test("a photo attached on the phone shows on a teammate's open page within seconds, and what they do there reaches the phone", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { projectId, member, address, task } = await sharedTask(browser, page);
  try {
    const phone = await phoneWithFiles(member, request);
    await phone.catchUp();
    await listen(page, address);

    const photo = await phone.attach(task, "sample-photo.png", PREVIEW);
    await expect(file(page, "Open", "sample-photo.png")).toBeEnabled(SOON);
    expect(await kept(page)).toEqual({ [photo]: bytesOf("sample-photo.png").length });
    expect(await messagesFor(request, phone.address), "the phone that attached it knows").toEqual([]);
    const preview = await page.request.get(`/api/attachments/${photo}/preview`);
    expect([preview.headers()["content-type"], (await preview.body()).toString("base64")]).toEqual(["image/png", PREVIEW]);

    // The other way round. The page's file waits for the phone, which hears of it.
    await pick(page, "sample-tasks.csv");
    await expect.poll(() => messagesFor(request, phone.address)).toHaveLength(1);
    await phone.catchUp();
    const [table] = [...phone.files.keys()].filter((id) => id !== photo);
    expect(phone.files.get(table)).toEqual(bytesOf("sample-tasks.csv"));
    expect(phone.on(task)).toEqual(["sample-photo.png", "sample-tasks.csv"]);

    // Deleted on the website, it leaves the phone. Deleted on the phone, it leaves the page.
    await json(await page.request.delete(`/api/attachments/${photo}`));
    await phone.catchUp();
    expect([...phone.files.keys()]).toEqual([table]);
    expect(phone.on(task)).toEqual(["sample-tasks.csv"]);
    expect(await json(await phone.call("DELETE", `attachments/${table}`))).toEqual({ id: table });
    await expect(attachments(page).getByText("sample-tasks.csv")).toHaveCount(0, SOON);
    expect((await phone.call("DELETE", `attachments/${table}`)).status(), "it's gone already").toBe(404);

    // The same on a shared note that's open there.
    const shared = await json(await page.request.post("/api/notes", { data: { title: "What to bring", content: "", projectId } }));
    const note: Parent = { kind: "note", id: shared.id };
    await phone.attach(note, "sample-brief.pdf");
    await listen(page, `/notes?openNote=${note.id}`);
    await expect(file(page, "Open", "sample-brief.pdf")).toBeEnabled(SOON);
    await pick(page, "sample-tasks.csv");
    await expect(file(page, "Open", "sample-tasks.csv")).toBeEnabled();
    await expect.poll(async () => (await phone.catchUp(), phone.on(note)), SOON).toEqual(["sample-brief.pdf", "sample-tasks.csv"]);
    const added = phone.items.get(`note:${note.id}`)!.fields!.attachments![1].id;
    await json(await phone.call("DELETE", `attachments/${added}`));
    await expect(attachments(page).getByText("sample-tasks.csv")).toHaveCount(0, SOON);
    await expect(file(page, "Open", "sample-brief.pdf")).toBeEnabled();

    // One the phone has just made has to sync first. Nobody else sees it, but its person's own open page shows the file as soon (#744).
    const mine: Parent = { kind: "note", id: randomUUID() };
    expect((await phone.call("POST", "attachments", tinyFile(mine))).status()).toBe(404);
    expect(await phone.sync([{ ...mine, version: null, deletedAt: null, fields: { title: "Written on the bus", content: "" } }])).toMatchObject([{ status: "saved" }]);
    await listen(member, `/notes?openNote=${mine.id}`);
    await phone.attach(mine, "sample-notes.docx");
    await expect(file(member, "Open", "sample-notes.docx")).toBeEnabled(SOON);
    await phone.sync();
    expect(phone.on(mine)).toEqual(["sample-notes.docx"]);
  } finally {
    await member.context().close();
  }
});

test("a file that only a phone has left is asked of that phone, which sends it", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { member, address, task } = await sharedTask(browser, page);
  try {
    const phone = await phoneWithFiles(member, request);
    await phone.catchUp();
    await endSession(member.context());
    await page.goto("about:blank");

    // The owner's computer is off for a week.
    const id = await phone.attach(task, "sample-photo.png", PREVIEW);
    expect(await inCloud(id)).toBe(true);
    await letAWeekPass(page, id);
    expect(await inCloud(id)).toBe(false);

    await listen(page, address);
    await expect(attachments(page).getByText("Waiting for a device that has this file")).toBeVisible();
    await expect.poll(() => messagesFor(request, phone.address), "someone needs it").toHaveLength(1);
    await phone.catchUp();
    await expect(file(page, "Open", "sample-photo.png")).toBeEnabled(SOON);
    expect(await kept(page)).toEqual({ [id]: bytesOf("sample-photo.png").length });
    expect(await inCloud(id)).toBe(false);
  } finally {
    await member.context().close();
  }
});

test("someone removed from a project is told to delete its files on their phone, and gets no more of them", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { projectId, member, address, task } = await sharedTask(browser, page);
  try {
    const phone = await phoneWithFiles(member, request);
    await phone.catchUp();
    // One on the owner's task and one on a note of the member's own, both in the project.
    const note = await json(await member.request.post("/api/notes", { data: { title: "Mine", content: "", projectId } }));
    const theirs: Parent = { kind: "note", id: note.id };
    await phone.attach(theirs, "sample-tasks.csv");
    await openTask(page, address);
    await pick(page, "sample-photo.png");
    await expect.poll(async () => (await phone.catchUp(), phone.files.size), SOON).toBe(2);
    const had = [...phone.files.keys()];

    const { members } = await json<{ members: { id: string; userId: string | null }[] }>(await page.request.get(`/api/projects/${projectId}`));
    await json(await page.request.delete(`/api/projects/${projectId}/members/${members.find((each) => each.userId === phone.userId)!.id}`));
    await expect(phone.sync(), "it can open other projects than before").rejects.toThrow("cursor_expired");
    phone.startOver();
    await phone.catchUp();
    expect([...phone.files.keys()]).toEqual([]);
    expect(phone.on(task), "the project's task").toBeNull();
    expect(phone.on(theirs), "what they made is still theirs, without its files").toEqual([]);

    // Nor does it get them by name.
    expect(await phone.checkIn({ held: had, wanted: had })).toMatchObject({ get: [], send: [], gone: [], drop: had });
    for (const id of had) expect((await phone.call("DELETE", `attachments/${id}`)).status()).toBe(404);
    expect((await phone.call("POST", "attachments", tinyFile(task))).status()).toBe(404);
  } finally {
    await member.context().close();
  }
});

test("nothing waits for a phone once its app is disconnected", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { member, address, task } = await sharedTask(browser, page);
  try {
    const phone = await phoneWithFiles(member, request);
    await phone.catchUp();
    // Before it's disconnected, the app can ask what would be lost: a file it hasn't sent yet.
    const [id, bytes] = [randomUUID(), bytesOf("sample-tasks.csv")];
    const { send } = await json<AttachAnswer>(
      await phone.call("POST", "attachments", { id, parent: task, name: "sample-tasks.csv", size: bytes.length, checksum: sha256(bytes), preview: null }),
    );
    expect(await json(await phone.call("GET", "attachments/device"))).toEqual({ files: [{ id, name: "sample-tasks.csv" }] });
    // The link is for that file, all of it, and only to send it.
    expect((await request.put(send!.url, { headers: send!.headers, data: bytes.subarray(1) })).status()).toBe(403);
    expect((await request.get(send!.url)).status()).toBe(403);
    expect((await request.get(`/api/attachments/${id}/file`)).status()).toBe(403);
    phone.files.set(id, bytes);
    expect((await request.put(send!.url, { headers: send!.headers, data: bytes })).status()).toBe(200);
    await phone.catchUp({ sent: [id] });
    expect(await json(await phone.call("GET", "attachments/device"))).toEqual({ files: [] });

    await openTask(page, address);
    await pick(page, "sample-photo.png");
    await expect.poll(async () => Object.keys(await kept(page)).length).toBe(2);
    await member.goto("/");
    await expect.poll(async () => Object.keys(await kept(member)).length, { timeout: 40_000 }).toBe(2);
    const [photo] = Object.keys(await kept(page)).filter((each) => each !== id);
    expect(await inCloud(photo), "the phone still needs it").toBe(true);

    await json(await member.request.delete(`/api/connected-apps/${phone.grantId}`));
    expect((await page.request.get("/api/cron/cleanup")).ok()).toBe(true);
    expect(await inCloud(photo)).toBe(false);
    expect((await phone.call("POST", "attachments/device", { held: [id] })).status()).toBe(401);
  } finally {
    await member.context().close();
  }
});

test("an app that doesn't know files gets what it always got, and nothing waits for it", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const { member, address, task } = await sharedTask(browser, page);
  try {
    const phones = [await connectPhone(member, request), await connectPhone(member, request)];
    await endSession(member.context());
    await openTask(page, address);
    await pick(page, "sample-photo.png");
    await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
    const [id] = Object.keys(await kept(page));
    expect(await inCloud(id), "nobody else needs it").toBe(false);

    for (const [index, knows] of [undefined, ["subtasks", "assignees"]].entries()) {
      const { userId, token } = phones[index];
      const response = await request.post("/api/mobile/sync", { headers: { authorization: `Bearer ${token}` }, data: { account: userId, cursor: null, changes: [], knows } });
      const answer = await json<Answer>(response);
      expect(answer).not.toHaveProperty("files");
      const item = answer.items.find((each) => each.id === task.id)!;
      expect(item.fields).toMatchObject({ status: "TODO" });
      expect(item.fields).not.toHaveProperty("attachments");
    }
    expect((await queryDatabase(`SELECT 1 FROM "Device" WHERE "grantId" = ANY($1)`, [phones.map((phone) => phone.grantId)])).rows).toEqual([]);
  } finally {
    await member.context().close();
  }
});

test("a phone that may only read gets files and can't change them, and without a token there's nothing", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Files reader");
  const address = await addTask(page);
  const task: Parent = { kind: "task", id: idIn(address) };
  const phone = await phoneWithFiles(page, request, { scopes: ["read"] });
  await phone.catchUp();
  await openTask(page, address);
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  await expect.poll(async () => (await phone.catchUp(), phone.files.size), SOON).toBe(1);
  const [id] = [...phone.files.keys()];

  for (const refused of [await phone.call("POST", "attachments", tinyFile(task)), await phone.call("DELETE", `attachments/${id}`)]) {
    expect(refused.status()).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain("only read");
  }
  await phone.sync();
  expect(phone.on(task)).toEqual(["sample-photo.png"]);

  for (const [method, path] of [["POST", "attachments"], ["DELETE", `attachments/${id}`], ["POST", "attachments/device"], ["GET", "attachments/device"]]) {
    expect((await request.fetch(`/api/mobile/${path}`, { method })).status(), `${method} ${path}`).toBe(401);
  }
  expect((await phone.call("POST", "attachments/device", { held: "all" })).status()).toBe(400);
});

test("files that go with the account that attached them leave the item on other people's phones too", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const { projectId, member, task } = await sharedTask(browser, page);
  const memberId = (await phoneWithFiles(member, request)).userId;
  await member.context().close();
  const note: Parent = { kind: "note", id: (await json(await page.request.post("/api/notes", { data: { title: "Shared", content: "", projectId } }))).id };
  const subtask: Parent = { kind: "task", id: (await json(await page.request.post("/api/tasks", { data: { title: "Part of it", parentId: task.id } }))).id };
  const parents = [task, note, subtask];
  for (const { kind, id } of parents) {
    await queryDatabase(
      `INSERT INTO "Attachment" (id, "userId", "${kind}Id", name, type, size, checksum) VALUES ($1, $2, $3, 'theirs.txt', 'text/plain', 4, repeat('0', 64))`,
      [randomUUID(), memberId, id],
    );
  }
  const phone = await phoneWithFiles(page, request);
  await phone.sync();
  expect(parents.map(phone.on)).toEqual([["theirs.txt"], ["theirs.txt"], ["theirs.txt"]]);

  await queryDatabase(`DELETE FROM "User" WHERE id = $1`, [memberId]);
  await phone.sync();
  expect(parents.map(phone.on)).toEqual([[], [], []]);
});

test("a sync that meets many tasks full of photos, all changed elsewhere, still has an answer that fits", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Files many");
  const phone = await phoneWithFiles(page, request);
  const changes = Array.from({ length: 100 }, (_, index) => ({ kind: "task", id: randomUUID(), version: null as string | null, deletedAt: null, fields: { title: `Trip ${index}` } }));
  const saved = await phone.sync(changes);
  // Twenty photos on each, with previews as big as they get: 22 MB of them in base64, where Vercel sends 4.5 MB at most.
  await queryDatabase(
    `INSERT INTO "Attachment" (id, "userId", "taskId", name, type, size, checksum, "previewType", preview)
     SELECT gen_random_uuid(), $1, task, 'photo-' || photo || '.png', 'image/png', 1000, repeat('0', 64), 'image/png', decode(repeat('89504e47', 2048), 'hex')
     FROM unnest($2::text[]) AS task, generate_series(1, 20) AS photo`,
    [phone.userId, changes.map((change) => change.id)],
  );
  const response = await phone.call("POST", "sync", { account: phone.userId, cursor: null, knows: KNOWS, changes: changes.map((change, index) => ({ ...change, version: saved[index].version })) });
  expect((await response.body()).length).toBeLessThan(4_000_000);
  const { results } = await json<{ results: { status: string; item: Item }[] }>(response);
  expect(new Set(results.map((result) => result.status))).toEqual(new Set(["conflict"]));
  const previews = results.map(({ item }) => item.fields!.attachments!.map((each) => each.preview !== null));
  expect(previews.map((each) => each.length)).toEqual(changes.map(() => 20));
  expect([previews[0].every(Boolean), previews[99].some(Boolean)], "the first ones have theirs").toEqual([true, false]);
});
