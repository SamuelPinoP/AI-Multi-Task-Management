import { randomUUID } from "node:crypto";
import { expect, test, type APIResponse } from "@playwright/test";
import { fcmStubUrl } from "./fcm-stub";
import { addEditor, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, messagesFor, newAddress, type Phone } from "./phone";

// Push messages to the Android app (#689): the address each phone sends with its sync (SamuelPinoP/Multi,
// SyncServer.kt), and the messages that reach Firebase's stand-in (./fcm-stub.ts). The stand-in keeps only a message
// that is exactly the app's "changed" one, with no notification and nothing about what changed, so every message
// counted here is that one. Changes on the web side go through the app's own API, as a person makes them.

type Answer = { push: boolean; results: { status: string }[] };

async function json<T = { id: string }>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.url()}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

function post(phone: Phone, body: { push?: unknown; changes?: unknown[]; knows?: string[] }) {
  return phone.request.post("/api/mobile/sync", {
    headers: { authorization: `Bearer ${phone.token}` },
    data: { account: phone.userId, cursor: null, changes: [], ...body },
  });
}

/** A sync from the start, as the phone sends it, with its address for push messages or without. */
async function sync(phone: Phone, body: { push?: string; changes?: unknown[]; knows?: string[] } = {}) {
  const response = await post(phone, body);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Answer;
}

/** What the server keeps for a connection: its address, and whether a message waits for the end of its half minute. */
async function kept(grantId: string) {
  const { rows } = await queryDatabase<{ address: string; sentAt: Date | null; pendingSince: Date | null }>(
    `SELECT address, "sentAt", "pendingSince" FROM "PhonePush" WHERE "grantId" = $1`,
    [grantId],
  );
  return rows[0] ?? null;
}

test("a phone that sends its address hears of a change on the web, and the answer says it will", async ({ page, request }) => {
  await signUpAndLogIn(page, "Push reader");
  const phone = await connectPhone(page, request);

  expect((await sync(phone)).push, "a phone that sent no address gets no messages").toBe(false);
  expect((await sync(phone, { push: "not an address!" })).push, "nor one that sent something else").toBe(false);
  expect((await post(phone, { push: 42 })).status(), "an address is text").toBe(400);
  const address = newAddress();
  expect((await sync(phone, { push: address })).push).toBe(true);
  expect((await sync(phone)).push, "a sync without the address keeps it").toBe(true);

  await json(await page.request.post("/api/tasks", { data: { title: "Call the plumber" } }));
  await expect.poll(() => messagesFor(request, address)).toHaveLength(1);
});

test("the phone that made a change hears nothing; the person's other phone does", async ({ page, request }) => {
  await signUpAndLogIn(page, "Two phones");
  const [maker, other] = [await connectPhone(page, request), await connectPhone(page, request)];
  const [makerAddress, otherAddress] = [newAddress(), newAddress()];
  expect((await sync(maker, { push: makerAddress })).push).toBe(true);
  expect((await sync(other, { push: otherAddress })).push).toBe(true);

  const note = { kind: "note", id: randomUUID(), version: null, deletedAt: null, fields: { title: "Written on the bus", content: "" } };
  expect((await sync(maker, { changes: [note] })).results.map((result) => result.status)).toEqual(["saved"]);
  await expect.poll(() => messagesFor(request, otherAddress)).toHaveLength(1);
  // The step that told the other phone passed this one by: the server never sent it anything.
  expect(await kept(maker.grantId)).toMatchObject({ address: makerAddress, sentAt: null });
  expect(await messagesFor(request, makerAddress)).toHaveLength(0);
});

test("a burst of changes sends one message at once and one more when the half minute ends, then none", async ({ page, request }) => {
  test.setTimeout(90_000);
  await signUpAndLogIn(page, "Busy writer");
  const phone = await connectPhone(page, request);
  const address = newAddress();
  expect((await sync(phone, { push: address })).push).toBe(true);

  const project = await json(await page.request.post("/api/projects", { data: { name: uniqueName("Move") } }));
  await json(await page.request.post("/api/labels", { data: { name: "Boxes", projectId: project.id } }));
  await json(await page.request.post("/api/notes", { data: { title: "New address", content: "" } }));
  await expect.poll(() => messagesFor(request, address)).toHaveLength(1);
  await expect.poll(() => messagesFor(request, address), { timeout: 45_000 }).toHaveLength(2);
  const [first, second] = await messagesFor(request, address);
  expect(second.at - first.at, "the second waits for the window's end").toBeGreaterThanOrEqual(29_000);
  // Nothing waits any more, so no third message comes.
  expect(await kept(phone.grantId)).toMatchObject({ pendingSince: null });
});

test("a phone hears when what blocks a task changes, and its goal (#787)", async ({ page, request }) => {
  await signUpAndLogIn(page, "Push waiter");
  const web = page.request;
  const [cake, flour] = [await json(await web.post("/api/tasks", { data: { title: "Bake a cake" } })), await json(await web.post("/api/tasks", { data: { title: "Buy flour" } }))];
  const goal = await json(await web.post("/api/goals", { data: { title: "The party", targetWeek: "2027-W02" } }));
  const phone = await connectPhone(page, request);
  const address = newAddress();
  expect((await sync(phone, { push: address })).push).toBe(true);
  const changes: (() => Promise<APIResponse>)[] = [
    () => web.post(`/api/tasks/${cake.id}/dependencies`, { data: { blockedById: flour.id } }),
    () => web.delete(`/api/tasks/${cake.id}/dependencies/${flour.id}`),
    () => web.post(`/api/goals/${goal.id}/tasks`, { data: { taskId: cake.id } }),
    () => web.delete(`/api/goals/${goal.id}/tasks/${cake.id}`),
    () => web.delete(`/api/goals/${goal.id}`),
  ];
  for (const [index, change] of changes.entries()) {
    await json(await change());
    await expect.poll(() => messagesFor(request, address), { message: String(change) }).toHaveLength(index + 1);
    // Ends its half minute, so the next change sends a message at once.
    await queryDatabase(`UPDATE "PhonePush" SET "sentAt" = NULL, "pendingSince" = NULL WHERE "grantId" = $1`, [phone.grantId]);
  }
});

test("an address belongs to the connection that sent it last, and one Firebase no longer knows is forgotten", async ({ page, request }) => {
  await signUpAndLogIn(page, "Phone swap");
  const [before, after] = [await connectPhone(page, request), await connectPhone(page, request)];
  const address = newAddress();
  expect((await sync(before, { push: address })).push).toBe(true);
  expect((await sync(after, { push: address })).push).toBe(true);
  expect((await sync(before)).push, "the address went to the connection that sent it last").toBe(false);
  expect(await kept(before.grantId)).toBeNull();

  // Firebase answers 404 UNREGISTERED for an app that was uninstalled: the server forgets the address.
  expect((await request.post(`${fcmStubUrl()}/test/gone?fid=${address}`)).ok()).toBe(true);
  await json(await page.request.post("/api/notes", { data: { title: "Into the void", content: "" } }));
  await expect.poll(() => kept(after.grantId)).toBeNull();
  expect((await sync(after)).push).toBe(false);
  expect(await messagesFor(request, address)).toHaveLength(0);
});

test("Disconnect forgets the phone's address", async ({ page, request }) => {
  await signUpAndLogIn(page, "Phone gone");
  const phone = await connectPhone(page, request);
  const address = newAddress();
  expect((await sync(phone, { push: address })).push).toBe(true);
  expect(await kept(phone.grantId)).toMatchObject({ address });

  await json(await page.request.delete(`/api/connected-apps/${phone.grantId}`));
  expect(await kept(phone.grantId)).toBeNull();
});

test("a teammate's change in a shared project reaches a member's phone", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Push owner");
  const memberContext = await browser.newContext();
  try {
    const member = await memberContext.newPage();
    await signUpAndLogIn(member, "Push member");
    const phone = await connectPhone(member, request);
    const address = newAddress();
    expect((await sync(phone, { push: address })).push).toBe(true);

    const project = await json(await page.request.post("/api/projects", { data: { name: uniqueName("Shared shelf") } }));
    await queryDatabase(`INSERT INTO "ProjectMember" (id, "projectId", "userId", name, "updatedAt") VALUES ($1, $2, $3, 'Push member', (now() AT TIME ZONE 'utc'))`, [
      randomUUID(),
      project.id,
      phone.userId,
    ]);
    await json(await page.request.post("/api/tasks", { data: { title: "Fix the shelf", projectId: project.id } }));
    await expect.poll(() => messagesFor(request, address)).toHaveLength(1);
  } finally {
    await memberContext.close();
  }
});

test("a member's phone hears of a person added to the project by name, and of a subtask given to them on someone's phone", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Push planner");
  const project = await json(await page.request.post("/api/projects", { data: { name: uniqueName("Street party") } }));
  const member = await addEditor(browser, page, project.id, "Push helper");
  try {
    const phone = await connectPhone(member, request);
    const address = newAddress();
    expect((await sync(phone, { push: address })).push).toBe(true);
    // The phone lists the project's people (#742), those without an account too.
    await json(await page.request.post(`/api/projects/${project.id}/members`, { data: { name: "Kim", role: "EDITOR" } }));
    await expect.poll(() => messagesFor(request, address)).toHaveLength(1);

    // Another phone of theirs, whose half minute hasn't begun.
    const [tablet, tabletAddress] = [await connectPhone(member, request), newAddress()];
    expect((await sync(tablet, { push: tabletAddress })).push).toBe(true);
    const { members } = await json<{ members: { id: string; name: string }[] }>(await page.request.get(`/api/projects/${project.id}`));
    const parent = { kind: "task", id: randomUUID(), version: null, deletedAt: null, fields: { title: "Close the street", projectId: project.id } };
    const subtask = { ...parent, id: randomUUID(), fields: { title: "Ask the council", parentId: parent.id, assigneeId: members.find((row) => row.name !== "Kim")!.id } };
    const owner = await connectPhone(page, request);
    expect((await sync(owner, { knows: ["subtasks", "assignees"], changes: [parent, subtask] })).results.map((result) => result.status)).toEqual(["saved", "saved"]);
    await expect.poll(() => messagesFor(request, tabletAddress)).toHaveLength(1);
  } finally {
    await member.context().close();
  }
});
