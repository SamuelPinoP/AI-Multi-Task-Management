import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";
import { connectPhone, type Phone } from "./phone";
import { realtimeStubPort } from "./realtime-stub";

// Live updates (#496), through the stand-in for the Worker (tests/e2e/realtime-stub.ts): a teammate's change, and
// one's own from the Android app (#744), reach open pages within seconds, a quiet page asks the app nothing, and
// with the Worker down a tab backs off and the chat checks on its own, as before.

async function stub<T>(path: string, method = "GET") {
  const response = await fetch(`http://127.0.0.1:${realtimeStubPort()}${path}`, { method });
  expect(response.ok, path).toBe(true);
  return (await response.json()) as T;
}
const openSockets = async (userId: string) => (await stub<{ open: number }>(`/test/sockets?user=${userId}`)).open;
const attempts = async (userId: string) => (await stub<{ attempts: number }>(`/test/attempts?user=${userId}`)).attempts;
const refuseSockets = (userId: string) => stub(`/test/refuse?user=${userId}&on=1`, "POST");
/** How many hints the server has sent someone, whether or not a tab of theirs was there to get them. */
const hintsSentTo = async (userId: string) => (await stub<{ hints: number }>(`/test/notified?user=${userId}`)).hints;

/** The teammates' browsers, closed after each test. */
const teammateContexts: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(teammateContexts.splice(0).map((context) => context.close()));
});

/** An owner, signed in on `owner`, and a teammate in a browser of their own who joined the owner's project. */
async function team(browser: Browser, baseURL: string | undefined, owner: Page) {
  await signUpAndLogIn(owner, "E2E live owner");
  const project = (await (await owner.request.post("/api/projects", { data: { name: uniqueName("E2E live") } })).json()) as { id: string };
  const context = await browser.newContext({ baseURL });
  teammateContexts.push(context);
  const teammate = await context.newPage();
  const { email } = await signUpAndLogIn(teammate, "E2E live teammate");
  expect((await owner.request.post(`/api/projects/${project.id}/invitations`, { data: { email, role: "EDITOR" } })).status()).toBe(201);
  const invitations = (await (await teammate.request.get("/api/project-invitations")).json()) as { id: string; project: { id: string } }[];
  const invitation = invitations.find((item) => item.project.id === project.id)!;
  expect((await teammate.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
  return { project, teammate, ownerId: await sessionUserId(owner.context()), teammateId: await sessionUserId(context) };
}

/** What a page's live-updates sockets send and receive. Call before the page loads. */
function watchSockets(page: Page) {
  const watched = { sent: [] as string[], received: [] as string[] };
  page.on("websocket", (socket) => {
    if (!socket.url().startsWith(`ws://127.0.0.1:${realtimeStubPort()}/`)) return;
    socket.on("framesent", ({ payload }) => void watched.sent.push(String(payload)));
    socket.on("framereceived", ({ payload }) => void watched.received.push(String(payload)));
  });
  return watched;
}

/**
 * The sockets a page opened to the stand-in, with the time on the page's clock when each opened, and how many have
 * closed, as the page itself counts them: Playwright announces a socket only once its handshake is on its way, so
 * right after the test moves the page's clock, its events can't yet tell whether the page has just opened one.
 * Call before the page loads.
 */
async function countSockets(page: Page) {
  await page.addInitScript((prefix) => {
    const counted = { openedAt: [] as number[], closed: 0 };
    Object.defineProperty(window, "__e2eSockets", { value: counted });
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!String(url).startsWith(prefix)) return;
        counted.openedAt.push(Date.now());
        this.addEventListener("close", () => (counted.closed += 1), { once: true });
      }
    } as typeof WebSocket;
  }, `ws://127.0.0.1:${realtimeStubPort()}/`);
  return () => page.evaluate(() => (window as unknown as { __e2eSockets: { openedAt: number[]; closed: number } }).__e2eSockets);
}

/** A request from inside a tab, as the app makes it: it carries the tab's ID, so the hint it causes skips that tab. */
async function fromTab(page: Page, url: string, method: string, data: unknown) {
  return page.evaluate(
    async (call) => {
      const response = await fetch(call.url, { method: call.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(call.data) });
      return { status: response.status, body: (await response.json()) as { id?: string } };
    },
    { url, method, data },
  );
}

test("a teammate's tasks and messages show in open pages within 3 seconds, without a reload, in each of their tabs", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const { project, teammate, ownerId, teammateId } = await team(browser, baseURL, page);

  // The owner has Tasks open in two tabs, which share one socket; the teammate has it open too.
  const ownerTab = await page.context().newPage();
  await Promise.all([page.goto("/tasks"), ownerTab.goto("/tasks"), teammate.goto("/tasks")]);
  await expect.poll(() => openSockets(ownerId)).toBe(1);
  await expect.poll(() => openSockets(teammateId)).toBe(1);

  const title = uniqueName("Live task");
  const created = await fromTab(page, "/api/tasks", "POST", { title, projectId: project.id });
  expect(created.status).toBe(201);
  await Promise.all(
    [teammate, ownerTab].map((tab) => expect(tab.getByRole("button", { name: `Mark done: ${title}` })).toBeVisible({ timeout: 3_000 })),
  );

  const done = { title, status: "DONE", priority: "MEDIUM", recurrence: "NONE", projectId: project.id };
  expect((await fromTab(page, `/api/tasks/${created.body.id}`, "PATCH", done)).status).toBe(200);
  await Promise.all(
    [teammate, ownerTab].map((tab) => expect(tab.getByRole("button", { name: `Mark done: ${title}` })).toHaveCount(0, { timeout: 3_000 })),
  );

  await teammate.goto(`/projects/${project.id}/chat`);
  await expect(teammate.getByPlaceholder("Type here", { exact: true })).toBeVisible();
  await expect.poll(() => openSockets(teammateId)).toBe(1);
  const message = uniqueName("Live message");
  expect((await fromTab(page, `/api/projects/${project.id}/comments`, "POST", { message })).status).toBe(201);
  await expect(teammate.getByText(message)).toBeVisible({ timeout: 3_000 });
});

test("a tab that was still loading when a teammate changed something shows it too (#777)", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const { project, teammate, ownerId } = await team(browser, baseURL, page);
  const context = page.context();
  await page.close();

  // Alone in its browser, and then beside the tab that holds the browser's socket.
  for (const place of ["first", "second"]) {
    await expect.poll(() => openSockets(ownerId)).toBe(place === "first" ? 0 : 1);
    const tab = await context.newPage();
    // It has its page from the server, but none of its scripts yet, so it can't hear of a change.
    let letScriptsIn = () => {};
    const scriptsIn = new Promise<void>((resolve) => (letScriptsIn = resolve));
    await tab.route("**/_next/static/**/*.js", async (route) => {
      await scriptsIn;
      await route.continue();
    });
    await tab.goto("/tasks", { waitUntil: "domcontentloaded" });

    const title = uniqueName(`Meanwhile, ${place}`);
    const hints = await hintsSentTo(ownerId);
    expect((await fromTab(teammate, "/api/tasks", "POST", { title, projectId: project.id })).status).toBe(201);
    await expect.poll(() => hintsSentTo(ownerId)).toBe(hints + 1);
    letScriptsIn();
    await expect(tab.getByRole("button", { name: `Mark done: ${title}` }), `the ${place} tab`).toBeVisible();
  }
});

test("while nothing changes, an open chat asks the app nothing, and a hint brings the next message", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const { project, teammate, teammateId } = await team(browser, baseURL, page);
  const frames = watchSockets(teammate);

  await teammate.clock.install();
  // Once connected, the chat checks once for what came while it connected, then waits for hints.
  const firstCheck = teammate.waitForResponse((response) => response.url().includes(`/api/projects/${project.id}/comments?version=`));
  await teammate.goto(`/projects/${project.id}/chat`);
  await expect(teammate.getByPlaceholder("Type here", { exact: true })).toBeVisible();
  await expect.poll(() => openSockets(teammateId)).toBe(1);
  await firstCheck;
  await teammate.waitForLoadState("networkidle");

  const appRequests: string[] = [];
  teammate.on("request", (request) => {
    if (request.url().startsWith(baseURL!)) appRequests.push(request.url());
  });
  // From here the page's clock moves only when the test moves it, a second at a time. Three quiet minutes, in
  // which the chat used to check 8 times. The socket checks itself each minute with a ping the Worker answers,
  // which is no request to the app; its pong comes back before the page's clock moves on, as it would in real time.
  await teammate.clock.pauseAt((await teammate.evaluate(() => Date.now())) + 100);
  const count = (list: string[], text: string) => list.filter((frame) => frame === text).length;
  for (let second = 0; second < 180; second += 1) {
    await teammate.clock.runFor(1_000);
    await expect.poll(() => count(frames.received, "pong")).toBe(count(frames.sent, "ping"));
  }
  expect(appRequests).toEqual([]);
  expect(count(frames.sent, "ping")).toBeGreaterThanOrEqual(2);
  expect(await openSockets(teammateId)).toBe(1);
  expect(await attempts(teammateId)).toBe(1);

  // The hint arrives at once; the tab gathers hints for a second before it asks, so the page's clock moves on.
  const message = uniqueName("Live message");
  expect((await page.request.post(`/api/projects/${project.id}/comments`, { data: { message } })).status()).toBe(201);
  await expect.poll(() => frames.received.some((frame) => frame.includes('"chat"'))).toBe(true);
  const shown = teammate.getByText(message);
  await expect(async () => {
    await teammate.clock.runFor(250);
    await expect(shown).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
});

test("with the Worker down, a tab tries 6 times in the minute after its first attempt, and the chat checks every 7 seconds as before", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  const { project, teammate, teammateId } = await team(browser, baseURL, page);
  await refuseSockets(teammateId);
  const sockets = await countSockets(teammate);

  await teammate.clock.install();
  await teammate.goto(`/projects/${project.id}/chat`);
  await expect(teammate.getByPlaceholder("Type here", { exact: true })).toBeVisible();
  // From here the page's clock moves only when the test moves it, a second at a time, and only once each socket
  // the page opened was refused, as it would be in real time. The first waits for a ticket from the app, so it may
  // open after the clock stopped.
  await teammate.clock.pauseAt((await teammate.evaluate(() => Date.now())) + 100);
  const settled = async () => {
    const { openedAt, closed } = await sockets();
    return openedAt.length > 0 && closed === openedAt.length;
  };
  await expect.poll(settled).toBe(true);
  async function wait(seconds: number) {
    for (let second = 0; second < seconds; second += 1) {
      await teammate.clock.runFor(1_000);
      await expect.poll(settled).toBe(true);
    }
  }

  // A message the socket can't bring: the chat's first check, 7 seconds after it opened, does.
  const message = uniqueName("Message while the Worker is down");
  expect((await page.request.post(`/api/projects/${project.id}/comments`, { data: { message } })).status()).toBe(201);
  await wait(7);
  await expect(teammate.getByText(message)).toBeVisible();

  // Waits of 1, 2, 4, 8 and 16 seconds, each up to a quarter longer, bring 5 more attempts within 39 seconds of the
  // first; the next wait, of at least 32 seconds, puts the 7th past the minute.
  const [first] = (await sockets()).openedAt;
  await wait(Math.ceil((first + 60_000 - (await teammate.evaluate(() => Date.now()))) / 1_000));
  const { openedAt } = await sockets();
  expect(openedAt.filter((at) => at < first + 60_000)).toHaveLength(6);
  // Each reached the stand-in, which refused it, and none is left open.
  expect(await attempts(teammateId)).toBe(openedAt.length);
  expect(await openSockets(teammateId)).toBe(0);
});

/** What someone changed on their phone, as the Android app syncs it (#688): the version of each item, in order. */
async function syncFrom(phone: Phone, changes: { kind: string; id: string; version?: string; fields: Record<string, unknown> }[]) {
  const response = await phone.request.post("/api/mobile/sync", {
    headers: { authorization: `Bearer ${phone.token}` },
    data: { account: phone.userId, cursor: null, changes: changes.map((change) => ({ version: null, deletedAt: null, ...change })) },
  });
  expect(response.status(), await response.text()).toBe(200);
  const { results } = (await response.json()) as { results: { status: string; version: string }[] };
  expect(results.map((result) => result.status)).toEqual(changes.map(() => "saved"));
  return results.map((result) => result.version);
}

test("what someone changes on their phone shows in their open page within 3 seconds, without a reload, though nobody else sees it", async ({ page, request }) => {
  await signUpAndLogIn(page, "E2E live phone");
  const phone = await connectPhone(page, request);
  await page.goto("/tasks");
  await expect.poll(() => openSockets(phone.userId)).toBe(1);
  await page.evaluate(() => Object.assign(window, { e2eSamePage: true }));

  const task = { kind: "task", id: randomUUID() };
  const title = uniqueName("Only mine");
  const markDone = page.getByRole("button", { name: `Mark done: ${title}` });
  const [version] = await syncFrom(phone, [{ ...task, fields: { title } }]);
  await expect(markDone).toBeVisible({ timeout: 3_000 });
  await syncFrom(phone, [{ ...task, version, fields: { status: "DONE" } }]);
  await expect(markDone).toHaveCount(0, { timeout: 3_000 });
  expect(await page.evaluate(() => "e2eSamePage" in window), "it never reloaded").toBe(true);
  expect(await hintsSentTo(phone.userId), "one for each sync that changed something").toBe(2);

  // What they change on a page is there already, and a sync that only reads changes nothing: neither sends a hint.
  const onThePage = uniqueName("On the page");
  expect((await fromTab(page, "/api/tasks", "POST", { title: onThePage })).status).toBe(201);
  await syncFrom(phone, []);
  // Everything else a phone syncs does, one hint for each sync.
  const others = [
    { kind: "project", id: randomUUID(), fields: { name: uniqueName("E2E alone"), color: "#0f9488" } },
    { kind: "label", id: randomUUID(), fields: { name: "Errands", color: "#0f9488", projectId: null } },
    { kind: "note", id: randomUUID(), fields: { title: "Shopping", content: "Milk" } },
    { kind: "event", id: randomUUID(), fields: { title: "Dentist", date: "2027-01-12" } },
  ];
  for (const [index, change] of others.entries()) {
    await syncFrom(phone, [change]);
    await expect.poll(() => hintsSentTo(phone.userId), change.kind).toBe(3 + index);
  }
  await expect(page.getByRole("button", { name: `Mark done: ${onThePage}` }), "the hints refreshed the page").toBeVisible({ timeout: 3_000 });
});

test("someone who shares no project and has no phone connected never connects, and their changes send no hint", async ({ page, request }) => {
  await signUpAndLogIn(page, "E2E live alone");
  const userId = await sessionUserId(page.context());
  const tickets: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/realtime/token")) tickets.push(request.url());
  });
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(tickets).toEqual([]);
  expect(await attempts(userId)).toBe(0);

  expect((await fromTab(page, "/api/tasks", "POST", { title: uniqueName("Alone") })).status).toBe(201);
  const phone = await connectPhone(page, request);
  expect(await hintsSentTo(userId)).toBe(0);
  // From a phone, a change does, and one for the change before it would have come by now.
  await syncFrom(phone, [{ kind: "task", id: randomUUID(), fields: { title: uniqueName("On the phone") } }]);
  await expect.poll(() => hintsSentTo(userId)).toBe(1);

  // Their pages connect while the phone is, and no longer once they disconnect it.
  await page.reload();
  await expect.poll(() => openSockets(userId)).toBe(1);
  expect((await page.request.delete(`/api/connected-apps/${phone.grantId}`)).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await openSockets(userId)).toBe(0);
  expect(await attempts(userId), "only the one from before").toBe(1);
});
