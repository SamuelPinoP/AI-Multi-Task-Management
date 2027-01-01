import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { READ_ONLY_MESSAGE } from "../../src/lib/mobile/access";
import { APP_ROUTES, type AppRoute } from "../../src/lib/mobile/website-api-core";
import { weekDayKeys } from "../../src/lib/weekly-review";
import { listen } from "./attached-files";
import { addEditor, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, messagesFor, newAddress, phoneToken, type Phone } from "./phone";
import { json, SOON } from "./phone-with-files";

// The website's own API with the Android app's sign-in (#786): the same routes answer a phone's token and a browser's
// cookie. The rules are unit tested for every route on the list (src/lib/mobile/website-api-core.test.ts); here they run
// on the server.

const VIA = "AI Multi for Android";

type Activity = { comments: { id: string; body: string; mine: boolean }[]; events: { kind: string; via: string | null }[]; canComment: boolean };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A request with the phone's token, as the app sends it. */
const call = (phone: Pick<Phone, "request" | "token">, method: Method, address: string, data?: unknown) =>
  phone.request.fetch(address, { method, headers: { authorization: `Bearer ${phone.token}` }, ...(data === undefined ? {} : { data }) });

/** The phone's first sync, which says where its push messages go. */
async function syncFor(phone: Phone, address: string) {
  const sync = await json<{ push: boolean }>(await call(phone, "POST", "/api/mobile/sync", { account: phone.userId, cursor: null, changes: [], push: address }));
  expect(sync.push).toBe(true);
}

const addProject = async (page: Page, name: string) => (await json(await page.request.post("/api/projects", { data: { name: uniqueName(name) } }))).id;
const addTask = async (page: Page, data: Record<string, unknown>) => (await json(await page.request.post("/api/tasks", { data }))).id;
/** The week that the Goals page opens on, such as 2027-W01. */
const thisWeek = async (browser: APIRequestContext) => (await json<{ week: { key: string } }>(await browser.get("/api/goals"))).week.key;
const trash = async (page: Page, id: string) => expect((await page.request.delete(`/api/tasks/${id}`)).ok()).toBe(true);

/** What Activity says that the person did, the oldest first. */
async function activityOf(userId: string) {
  const { rows } = await queryDatabase<{ message: string }>(`SELECT message FROM "Activity" WHERE "userId" = $1 ORDER BY "createdAt", id`, [userId]);
  return rows.map((row) => row.message);
}

test("a task's comments on the phone: it reads them and adds one, which the person's own page, a teammate's and their phone hear of", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Comment reader");
  const project = await addProject(page, "Garden");
  const task = await addTask(page, { title: "Plant tulips", projectId: project });
  const mate = await addEditor(browser, page, project, "Comment teammate");
  try {
    await json(await mate.request.post(`/api/tasks/${task}/comments`, { data: { body: "Which colors?" } }));
    const [phone, matesPhone] = [await connectPhone(page, request), await connectPhone(mate, request)];
    const address = newAddress();
    await syncFor(matesPhone, address);

    const read = await call(phone, "GET", `/api/tasks/${task}/activity`);
    expect(read.headers()["cache-control"]).toBe("no-store");
    expect((await json<Activity>(read)).comments).toMatchObject([{ body: "Which colors?", mine: false }]);

    const own = page.getByRole("region", { name: "Activity" });
    const theirs = mate.getByRole("region", { name: "Activity" });
    await Promise.all([listen(page, `/tasks/${task}`), listen(mate, `/tasks/${task}`)]);
    await expect(own).toContainText("Which colors?");
    await expect(theirs).toContainText("Which colors?");

    const added = await call(phone, "POST", `/api/tasks/${task}/comments`, { body: "Red and yellow" });
    expect(added.status()).toBe(201);
    expect(added.headers()["cache-control"]).toBe("no-store");
    const comment = await json(added);
    await expect(own).toContainText("Red and yellow", SOON);
    await expect(theirs).toContainText("Red and yellow", SOON);
    await expect.poll(() => messagesFor(request, address)).toHaveLength(1);

    // So do the other things on its page, such as what blocks it.
    const bulbs = await addTask(page, { title: "Buy the bulbs", projectId: project });
    expect((await call(phone, "POST", `/api/tasks/${task}/dependencies`, { blockedById: bulbs })).ok()).toBe(true);
    for (const open of [page, mate]) await expect(open.getByRole("link", { name: "Buy the bulbs" })).toBeVisible(SOON);

    expect((await call(phone, "PATCH", `/api/tasks/${task}/comments/${comment.id}`, { body: "Red and white" })).status()).toBe(200);
    await expect(theirs).toContainText("Red and white", SOON);
    // Someone else's comment isn't theirs to delete, as on the website.
    const [question] = (await json<Activity>(read)).comments;
    expect((await call(matesPhone, "DELETE", `/api/tasks/${task}/comments/${comment.id}`)).status()).not.toBe(200);
    expect((await call(matesPhone, "DELETE", `/api/tasks/${task}/comments/${question.id}`)).status()).toBe(200);
    await expect(own).not.toContainText("Which colors?", SOON);
    expect((await json<Activity>(await page.request.get(`/api/tasks/${task}/activity`))).comments).toMatchObject([{ body: "Red and white", mine: true }]);
  } finally {
    await mate.context().close();
  }
});

test("what the app reads there is what the website answers", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Same answers");
  const project = await addProject(page, "Shared plan");
  const mate = await addEditor(browser, page, project, "Same answers teammate");
  try {
    const matesId = await sessionUserId(mate.context());
    const task = await addTask(page, { title: "Book the hall", projectId: project });
    await json(await page.request.post(`/api/tasks/${task}/comments`, { data: { body: "For 40 people" } }));
    await json(await mate.request.post(`/api/direct-chats/${await sessionUserId(page.context())}/comments`, { data: { message: "Shall I call them?" } }));
    await json(await page.request.post(`/api/projects/${project}/invitations`, { data: { email: `${uniqueName("guest").replace(/\W+/g, "-")}@example.test`, role: "EDITOR" } }));
    await json(await page.request.post("/api/goals", { data: { title: "Plan the party", targetWeek: await thisWeek(page.request) } }));
    await json(await page.request.post("/api/tree-pages", { data: { title: "Party" } }));
    await json(await page.request.post("/api/calendar-feed"));
    await trash(page, await addTask(page, { title: "Buy balloons" }));

    const ids: Record<string, string> = { "tasks/[id]": task, "tasks/[id]/activity": task };
    const reads = (Object.keys(APP_ROUTES) as AppRoute[]).filter((route) => (APP_ROUTES[route] as readonly string[]).includes("GET"));
    const phone = await connectPhone(page, request, ["read"]);
    for (const route of reads) {
      const query = route === "projects/[id]/people" ? "?username=nobody-here" : "";
      const address = `/api/${route.replace("[userId]", matesId).replace("[id]", ids[route] ?? project)}${query}`;
      const [app, web] = [await call(phone, "GET", address), await page.request.get(address)];
      expect([app.status(), await app.json()], address).toEqual([web.status(), await web.json()]);
      expect(app.headers()["cache-control"], address).toBe("no-store");
    }
    expect((await json<{ comments: unknown[] }>(await call(phone, "GET", `/api/direct-chats/${matesId}/comments`))).comments).toHaveLength(1);
  } finally {
    await mate.context().close();
  }
});

test("a token that may only read changes nothing, on any route", async ({ page, request }) => {
  await signUpAndLogIn(page, "Only reads");
  const task = await addTask(page, { title: "Leave me alone" });
  const reader = await connectPhone(page, request, ["read"]);

  expect((await json<Activity>(await call(reader, "GET", `/api/tasks/${task}/activity`))).comments).toEqual([]);
  for (const route of Object.keys(APP_ROUTES) as AppRoute[]) {
    for (const method of APP_ROUTES[route].filter((open) => open !== "GET")) {
      const refused = await call(reader, method, `/api/${route.replace("tasks/[id]", `tasks/${task}`).replace(/\[\w+\]/g, "anything")}`, { body: "Hello", ids: [task] });
      expect(refused.status(), `${method} ${route}`).toBe(403);
      expect(await refused.json()).toEqual({ error: READ_ONLY_MESSAGE });
    }
  }
  expect((await json<Activity>(await call(reader, "GET", `/api/tasks/${task}/activity`))).comments).toEqual([]);
});

test("a token that doesn't work, or on a route that's closed to the app, gets 401, though the browser it comes from is signed in", async ({ page, request }) => {
  await signUpAndLogIn(page, "Signed in beside it");
  const task = await addTask(page, { title: "Mine" });
  const phone = await connectPhone(page, request);
  const address = `/api/tasks/${task}/activity`;
  // The same requests as the phone's, with the browser's cookie too.
  const beside = (token: string, method: Method = "GET", to = address, data?: unknown) => call({ request: page.request, token }, method, to, data);
  const origin = new URL((await page.request.get(address)).url()).origin;
  const resource = `${origin}/api/mobile`;
  const mine = { userId: phone.userId, grantId: phone.grantId, clientId: phone.clientId, scopes: ["read", "write"] };
  expect((await beside(phone.token)).status()).toBe(200);

  const broken = {
    "not a token": "nonsense",
    changed: `${phone.token.slice(0, -4)}AAAA`,
    expired: phoneToken({ ...mine, resource, now: new Date(Date.now() - 61 * 60 * 1000) }),
    "an AI app's": phoneToken({ ...mine, resource: `${origin}/api/mcp` }),
  };
  for (const [what, token] of Object.entries(broken)) {
    for (const refused of [await beside(token), await beside(token, "POST", `/api/tasks/${task}/comments`, { body: "Who am I?" })]) {
      expect(refused.status(), what).toBe(401);
      expect(refused.headers()["www-authenticate"], what).toContain("Bearer");
      expect(refused.headers()["cache-control"], what).toBe("no-store");
    }
  }
  // Closed to the app: what it syncs, its sign-in's own pages, and other methods of a route that's open.
  const closed: [Method, string][] = [
    ["GET", "/api/tasks"],
    ["PATCH", `/api/tasks/${task}`],
    ["DELETE", `/api/tasks/${task}`],
    ["GET", "/api/search?q=mine"],
    ["DELETE", `/api/connected-apps/${phone.grantId}`],
    ["PATCH", "/api/account"],
    ["GET", "/api/realtime/token"],
  ];
  for (const [method, to] of closed) expect((await beside(phone.token, method, to, method === "GET" ? undefined : {})).status(), `${method} ${to}`).toBe(401);

  // The browser is still signed in, its task is as it was, and the phone works until it's disconnected.
  expect((await json<Activity>(await page.request.get(address))).comments).toEqual([]);
  expect((await call(phone, "GET", address)).status()).toBe(200);
  expect((await page.request.delete(`/api/connected-apps/${phone.grantId}`)).ok()).toBe(true);
  expect((await beside(phone.token)).status()).toBe(401);
});

test("what the app changes on tasks says so in their history and in Activity", async ({ page, request }) => {
  await signUpAndLogIn(page, "Says so");
  const [first, second] = [await addTask(page, { title: "Water the plants" }), await addTask(page, { title: "Feed the cat" })];
  const phone = await connectPhone(page, request);
  const history = async (id: string) => (await json<Activity>(await call(phone, "GET", `/api/tasks/${id}/activity`))).events.map(({ kind, via }) => [kind, via]);
  const before = (await activityOf(phone.userId)).length;

  await json(await call(phone, "PATCH", "/api/tasks/bulk", { ids: [first, second], change: { status: "DONE" } }));
  await json(await call(phone, "DELETE", "/api/tasks/bulk", { ids: [second] }));
  await json(await call(phone, "PATCH", "/api/trash", { type: "task", id: second }));
  expect(await history(first)).toEqual([["CREATED", null], ["STATUS", VIA]]);

  // A goal's new task, and what a week that's over carries to the next.
  const week = await thisWeek(page.request);
  const goal = await json(await call(phone, "POST", "/api/goals", { title: "A calm week", targetWeek: week }));
  const made = await json(await call(phone, "POST", `/api/goals/${goal.id}/tasks`, { title: "Do nothing" }));
  expect(await history(made.id)).toEqual([["CREATED", VIA]]);
  const slipped = await addTask(page, { title: "Overdue", dueDate: weekDayKeys(week)[0] });
  expect(await json<{ tasks: number }>(await call(phone, "POST", "/api/goals/carry-forward", { week }))).toMatchObject({ tasks: 1 });
  expect(await history(slipped)).toEqual([["CREATED", null], ["DUE_DATE", VIA]]);

  const said = (await activityOf(phone.userId)).slice(before);
  expect([...said].sort()).toEqual(
    [
      `Completed task: “Water the plants” via ${VIA}`,
      `Completed task: “Feed the cat” via ${VIA}`,
      `Deleted task: “Feed the cat” via ${VIA}`,
      `Restored task: “Feed the cat” via ${VIA}`,
      `Created task: “Do nothing” via ${VIA}`,
      "Created task: “Overdue”",
    ].sort(),
  );
  // The page says it in words.
  await page.goto(`/tasks/${first}`);
  await expect(page.getByRole("region", { name: "Activity" })).toContainText(`marked it done via ${VIA}`);
});

test("a goal, which only the person sees, shows on their own open page when it's set on the phone", async ({ page, request }) => {
  await signUpAndLogIn(page, "Only mine");
  const phone = await connectPhone(page, request);
  await listen(page, "/goals");
  await json(await call(phone, "POST", "/api/goals", { title: "Learn to juggle", targetWeek: await thisWeek(page.request) }));
  await expect(page.getByRole("heading", { name: "Learn to juggle" })).toBeVisible(SOON);
});

test("a message pinned on the phone shows as pinned in the chats that are open on the website, the person's own and a teammate's", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Pins it");
  const project = await addProject(page, "Choir");
  const mate = await addEditor(browser, page, project, "Choir teammate");
  try {
    const [me, them] = [await sessionUserId(page.context()), await sessionUserId(mate.context())];
    const chats = [`/api/projects/${project}/comments`, `/api/direct-chats/${them}/comments`];
    const messages = ["Practice is at 7", "Bring the scores"];
    const ids = [];
    for (const [index, chat] of chats.entries()) ids.push((await json(await page.request.post(chat, { data: { message: messages[index] } }))).id);
    const phone = await connectPhone(page, request);
    await Promise.all([listen(page, `/chats?project=${project}`), listen(mate, `/chats?person=${me}`)]);

    for (const [index, open] of [page, mate].entries()) {
      const pinned = open.getByRole("region", { name: "Pinned messages" });
      await expect(pinned).toHaveCount(0);
      await json(await call(phone, "PATCH", `${chats[index]}/${ids[index]}`, { pinned: true }));
      await expect(pinned).toContainText(messages[index], SOON);
    }
  } finally {
    await mate.context().close();
  }
});

test("emptying the Trash on the phone reaches everyone who had it in theirs", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Empties it");
  const project = await addProject(page, "Attic");
  const mate = await addEditor(browser, page, project, "Trash teammate");
  try {
    await trash(page, await addTask(page, { title: "Broken lamp", projectId: project }));
    const [phone, other, matesPhone] = [await connectPhone(page, request), await connectPhone(page, request), await connectPhone(mate, request)];
    const [otherAddress, matesAddress] = [newAddress(), newAddress()];
    await Promise.all([syncFor(other, otherAddress), syncFor(matesPhone, matesAddress)]);
    await listen(mate, "/trash");
    await expect(mate.getByText("Broken lamp")).toBeVisible();

    expect(await json(await call(phone, "DELETE", "/api/trash"))).toMatchObject({ deleted: { tasks: 1 } });
    await expect(mate.getByText("Broken lamp")).toHaveCount(0, SOON);
    for (const address of [otherAddress, matesAddress]) await expect.poll(() => messagesFor(request, address)).toHaveLength(1);
  } finally {
    await mate.context().close();
  }
});

test("logging out of the other devices on the phone ends every browser's session, and the phone stays connected", async ({ page, request }) => {
  await signUpAndLogIn(page, "Left it open");
  const task = await addTask(page, { title: "On the library's computer" });
  const phone = await connectPhone(page, request);
  expect(await json(await call(phone, "DELETE", "/api/account/sessions"))).toEqual({ loggedOut: 1 });
  expect((await page.request.get(`/api/tasks/${task}/activity`)).status()).toBe(401);
  expect((await call(phone, "GET", `/api/tasks/${task}/activity`)).status()).toBe(200);
});

/** An address the phone makes up: nothing in AI Multi has it. */
const unknown = () => randomUUID();

test("the app gets nothing that the person couldn't open on the website", async ({ page, browser, request }) => {
  await signUpAndLogIn(page, "Owner of it");
  const project = await addProject(page, "Private");
  const task = await addTask(page, { title: "Secret", projectId: project });
  const stranger = await browser.newContext();
  try {
    const other = await stranger.newPage();
    await signUpAndLogIn(other, "Someone else");
    const phone = await connectPhone(other, request);
    for (const id of [task, unknown()]) {
      expect((await call(phone, "GET", `/api/tasks/${id}/activity`)).status()).toBe(404);
      expect((await call(phone, "POST", `/api/tasks/${id}/comments`, { body: "Hello?" })).status()).toBe(404);
    }
    expect((await call(phone, "GET", `/api/projects/${project}/invitations`)).status()).toBe(404);
    expect((await call(phone, "POST", `/api/projects/${project}/sections`, { name: "Mine now" })).status()).toBe(404);
  } finally {
    await stranger.close();
  }
});
