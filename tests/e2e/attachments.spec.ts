import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { continueAsGuest, logIn, openAccountMenu, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";
import { realtimeStubPort } from "./realtime-stub";

// Files attached to notes and tasks (#743). Each device is a browser of its own, with its own storage, so what one has
// another gets only through the cloud. Here that's a folder the app serves in place of the R2 bucket
// (src/lib/attachments/waiting-files.ts), and the live-updates Worker's stand-in (tests/e2e/realtime-stub.ts) says when
// there's something new.

const fixture = (name: string) => path.join(process.cwd(), "tests", "fixtures", name);

/** The browsers a test opens besides its own, closed after it. */
const others: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(others.splice(0).map((context) => context.close()));
});

/**
 * For a page that waits for a file and that no live update may tell: its person's own devices get none on their own (#744),
 * and a page that has just opened may not be connected yet. It looks again by itself after 10 seconds, then 20 more.
 */
const LOOKING_AGAIN = { timeout: 40_000 };

type Person = { email: string; password: string };

async function newDevice(browser: Browser) {
  const context = await browser.newContext();
  others.push(context);
  return context.newPage();
}

/** Another of the person's devices, logged in the way they would. */
async function anotherDevice(browser: Browser, { email, password }: Person) {
  const page = await newDevice(browser);
  await page.goto("/login");
  await logIn(page, email, password);
  await expect(page).toHaveURL(/\/$/);
  return page;
}

/** Opens a page, and waits until it hears of teammates' changes. */
async function listen(page: Page, address: string) {
  const userId = await sessionUserId(page.context());
  await page.goto(address);
  const sockets = async () => (await (await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/sockets?user=${userId}`)).json()) as { open: number };
  await expect.poll(async () => (await sockets()).open).toBeGreaterThan(0);
}

async function addProject(owner: Page) {
  return ((await (await owner.request.post("/api/projects", { data: { name: uniqueName("E2E files") } })).json()) as { id: string }).id;
}

/** Someone new joins the owner's project, on a device of their own. */
async function join(browser: Browser, owner: Page, projectId: string) {
  const page = await newDevice(browser);
  const person = await signUpAndLogIn(page, "E2E files member");
  expect((await owner.request.post(`/api/projects/${projectId}/invitations`, { data: { email: person.email, role: "EDITOR" } })).status()).toBe(201);
  const [invitation] = (await (await page.request.get("/api/project-invitations")).json()) as { id: string }[];
  expect((await page.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
  return { page, person };
}

async function addNote(page: Page, data: Record<string, unknown> = {}) {
  const response = await page.request.post("/api/notes", { data: { title: uniqueName("Note with files"), content: "Photos from the trip.", ...data } });
  expect(response.status()).toBe(201);
  return `/notes?openNote=${((await response.json()) as { id: string }).id}&focus=content`;
}

async function addTask(page: Page, data: Record<string, unknown> = {}) {
  const response = await page.request.post("/api/tasks", { data: { title: uniqueName("Task with files"), ...data } });
  expect(response.status()).toBe(201);
  return `/tasks/${((await response.json()) as { id: string }).id}`;
}

/** Opens a task's page and waits until it listens: its title takes typing only then. */
async function openTask(page: Page, address: string) {
  await page.goto(address);
  await expect(page.getByLabel("Title")).toBeEditable();
}

const attachments = (page: Page) => page.getByRole("region", { name: "Attachments" });
const pick = (page: Page, ...names: string[]) => attachments(page).locator('input[type="file"]').setInputFiles(names.map(fixture));
/** The button on a file that opens it, or gets it here first. */
const file = (page: Page, action: "Open" | "Play" | "Get", name: string) => attachments(page).getByRole("button", { name: `${action} ${name}`, exact: true });
/** How wide the picture on a photo's tile is, in its own pixels, once it's drawn. */
const pictureWidth = (page: Page, source: string) =>
  attachments(page).locator(`img[src^="${source}"]`).last().evaluate((image) => (image as HTMLImageElement).naturalWidth);

/** Picks an action from a file's menu. */
async function choose(page: Page, name: string, action: string) {
  await attachments(page).getByRole("button", { name: `More actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

/** The files a browser's private storage has for the site: their sizes, by attachment. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const found: Record<string, number> = {};
    for (const { name } of await indexedDB.databases()) {
      if (!name?.startsWith("ai-multi-files:")) continue;
      const database = await answer(indexedDB.open(name));
      if (database.objectStoreNames.contains("files")) {
        const files = database.transaction("files").objectStore("files");
        const [ids, blobs] = await Promise.all([answer(files.getAllKeys()), answer(files.getAll() as IDBRequest<Blob[]>)]);
        ids.forEach((id, index) => (found[String(id)] = blobs[index].size));
      }
      database.close();
    }
    return found;
  });

/** Whether a file waits in the cloud for a device. */
const inCloud = async (page: Page, id: string) => (await page.request.get(`/api/attachments/${id}/file`)).status() === 200;

test("a photo on a shared task is on every member's devices before anyone opens it, then leaves the cloud", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const { page: member, person } = await join(browser, page, projectId);
  const address = await addTask(page, { projectId });
  // The member's phone is signed in and off. Their computer shows another page.
  const phone = await anotherDevice(browser, person);
  await phone.goto("about:blank");
  await listen(member, "/goals");

  await openTask(page, address);
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  const files = await kept(page);
  const [id] = Object.keys(files);
  expect(files).toEqual({ [id]: expect.any(Number) });
  await expect.poll(() => kept(member)).toEqual(files);
  expect(await inCloud(member, id), "the phone still needs it").toBe(true);

  // Opening the task shows it from the computer itself: neither the file nor its preview is asked for.
  const asked: string[] = [];
  member.on("request", (request) => void (request.url().includes(id) && asked.push(request.url())));
  await member.goto(address);
  await expect.poll(() => pictureWidth(member, "blob:")).toBeGreaterThan(240);
  await file(member, "Open", "sample-photo.png").click();
  await expect(member.getByRole("dialog", { name: "sample-photo.png" }).getByRole("img", { name: "sample-photo.png" })).toBeVisible();
  expect(asked.filter((url) => !url.startsWith("blob:"))).toEqual([]);

  await phone.goto("/");
  await expect.poll(() => kept(phone)).toEqual(files);
  await expect.poll(() => inCloud(page, id), "every device has it now").toBe(false);
});

test("after 7 days a file leaves the cloud, and a device that was off gets it from someone else's", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const { page: member } = await join(browser, page, projectId);
  await member.goto("about:blank");
  const address = await addNote(page, { projectId });

  await page.goto(address);
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  const files = await kept(page);
  const [id] = Object.keys(files);
  await expect.poll(() => inCloud(page, id)).toBe(true);
  await queryDatabase(`UPDATE "WaitingFile" SET "storedAt" = "storedAt" - interval '7 days' WHERE "attachmentId" = $1 AND "storedAt" IS NOT NULL`, [id]);
  expect((await page.request.get("/api/cron/cleanup")).ok()).toBe(true);
  expect(await inCloud(page, id)).toBe(false);

  // With the owner's device off too, the note shows the small picture, and what it waits for.
  await page.goto("about:blank");
  await member.goto(address);
  await expect(attachments(member).getByText("Waiting for a device that has this file")).toBeVisible();
  await expect.poll(() => pictureWidth(member, `/api/attachments/${id}/preview`)).toBeGreaterThan(100);
  expect(await kept(member)).toEqual({});

  // The owner opens any page, and the member's note shows the photo itself.
  await page.goto("/");
  await expect.poll(() => kept(member), LOOKING_AGAIN).toEqual(files);
  await expect(file(member, "Open", "sample-photo.png")).toBeEnabled();
  await expect.poll(() => pictureWidth(member, "blob:")).toBeGreaterThan(240);
});

test("someone who joins gets the project's earlier files, and someone removed loses them", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const address = await addTask(page, { projectId });
  await openTask(page, address);
  await pick(page, "sample-tasks.csv");
  await expect(file(page, "Open", "sample-tasks.csv")).toBeEnabled();
  const files = await kept(page);
  const [id] = Object.keys(files);
  expect(await inCloud(page, id), "nobody else needed it").toBe(false);

  // The owner's device sends it as soon as the new member's asks, though nobody touches it.
  const { page: member } = await join(browser, page, projectId);
  await listen(page, "/goals");
  await member.goto(address);
  await expect.poll(() => kept(member), LOOKING_AGAIN).toEqual(files);
  await file(member, "Open", "sample-tasks.csv").click();
  await expect(member.getByRole("dialog", { name: "sample-tasks.csv" }).getByRole("table")).toBeVisible();
  // They add a note of their own to the project, with a photo.
  const theirs = await addNote(member, { projectId });
  await member.goto(theirs);
  await pick(member, "sample-photo.png");
  await expect.poll(async () => Object.keys(await kept(page)).length).toBe(2);
  const both = await kept(page);

  const { members } = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as { members: { id: string; userId: string | null }[] };
  const membership = members.find((item) => item.userId && item.id)!;
  expect((await page.request.delete(`/api/projects/${projectId}/members/${membership.id}`)).ok()).toBe(true);
  await member.goto("/");
  await expect.poll(() => kept(member)).toEqual({});
  for (const each of Object.keys(both)) {
    for (const what of ["file", "preview"]) expect((await member.request.get(`/api/attachments/${each}/${what}`)).status()).toBe(404);
  }
  // Asking for them by name gets nothing either.
  const answer = await member.request.post("/api/attachments/device", { data: { held: [], wanted: Object.keys(both) } });
  expect(await answer.json()).toMatchObject({ get: [], send: [], gone: [] });

  // The note they made still shows to them, without its photo. What's attached to it now stays with the project's people too.
  await member.goto(theirs);
  await expect(attachments(member).getByRole("button", { name: "Add files" })).toBeVisible();
  await expect(attachments(member).getByText("sample-photo.png")).toHaveCount(0);
  await page.goto(theirs);
  const attached = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/attachments");
  await pick(page, "sample-tasks.csv");
  expect(await (await attached).json(), "no other device needs it").toMatchObject({ send: null, noRoom: false });
  expect(await kept(page)).toMatchObject(both);
});

test("files can be picked, dropped or pasted on a task, of the kinds the chat takes", async ({ page, isMobile }) => {
  test.skip(isMobile, "Phones have nothing to drop, and no Ctrl V");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await signUpAndLogIn(page, "E2E files");
  await openTask(page, await addTask(page));
  await pick(page, "sample-brief.pdf", "sample-notes.docx", "sample-clip.webm");
  await expect(file(page, "Open", "sample-notes.docx")).toBeEnabled();
  await expect(file(page, "Play", "sample-clip.webm")).toBeEnabled();

  // Dropped anywhere on the page, one of them of a kind that isn't taken.
  const dragged = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["Milk, eggs"], "shopping.txt", { type: "text/plain" }));
    data.items.add(new File(["<script>"], "page.html", { type: "text/html" }));
    return data;
  });
  await page.dispatchEvent("body", "dragover", { dataTransfer: dragged });
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await page.dispatchEvent("body", "drop", { dataTransfer: dragged });
  await expect(page.getByText("Drop to attach")).toBeHidden();
  await expect(page.getByText("“page.html” can't be attached.")).toBeVisible();
  await expect(file(page, "Open", "shopping.txt")).toBeEnabled();

  // Ctrl V, while the AI's message box has the keyboard, as it does on a computer.
  const box = page.getByRole("textbox", { name: "Ask AI Multi" });
  await expect(box).toBeFocused();
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(40, 30);
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": canvas.convertToBlob({ type: "image/png" }) })]);
  });
  await page.keyboard.press("Control+V");
  await expect(attachments(page).getByRole("button", { name: /^Open Pasted image \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/ })).toBeEnabled();
  // Text still goes where it's pasted.
  await page.evaluate(() => navigator.clipboard.writeText("a plain sentence"));
  await page.keyboard.press("Control+V");
  await expect(box).toHaveValue("a plain sentence");

  // All of it is there after a reload, with no other device.
  await page.reload();
  await expect(attachments(page).getByRole("button", { name: /^(Open|Play) / })).toHaveCount(5);
  await expect(file(page, "Open", "shopping.txt")).toBeEnabled();
});

test("a PDF that can't be drawn still shows and opens, and is drawn once it can be", async ({ page }) => {
  await signUpAndLogIn(page, "E2E files");
  // What draws PDFs runs in a worker, whose script doesn't load at first, as when the connection drops.
  await page.addInitScript(() => {
    const RealWorker = window.Worker;
    window.Worker = class extends RealWorker {
      constructor(script: string | URL, options?: WorkerOptions) {
        super(document.documentElement.dataset.workersLoad ? script : "/not-there.js", options);
      }
    };
  });
  await openTask(page, await addTask(page));
  await pick(page, "sample-brief.pdf");
  await expect(file(page, "Open", "sample-brief.pdf")).toBeEnabled();
  await expect(attachments(page).getByText("PDF", { exact: true }), "its kind, beside its name and in place of its first page").toHaveCount(2);
  await file(page, "Open", "sample-brief.pdf").click();
  const viewer = page.getByRole("dialog", { name: "sample-brief.pdf" });
  await expect(viewer.locator("iframe"), "the browser's own viewer").toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  await page.evaluate(() => void (document.documentElement.dataset.workersLoad = "yes"));
  await file(page, "Open", "sample-brief.pdf").click();
  await expect(viewer.locator("canvas").first()).toBeVisible();
});

test("a file removed from one device stays on the others, and one anyone deletes leaves them all", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const address = await addTask(page, { projectId });
  await openTask(page, address);
  await pick(page, "sample-tasks.csv");
  await expect(file(page, "Open", "sample-tasks.csv")).toBeEnabled();
  const files = await kept(page);

  // Nowhere else yet, so removing it here says it would be gone.
  await choose(page, "sample-tasks.csv", "Remove from this device");
  const last = page.getByRole("dialog", { name: "Delete the last copy?" });
  await expect(last).toContainText("“sample-tasks.csv”");
  await last.getByRole("button", { name: "Cancel" }).click();
  await expect(last).toBeHidden();
  await expect(file(page, "Open", "sample-tasks.csv")).toBeEnabled();

  const { page: member } = await join(browser, page, projectId);
  await listen(page, address);
  await listen(member, address);
  await expect.poll(() => kept(member)).toEqual(files);

  // Now the member has it, so it just goes from here. It doesn't come back by itself, only when it's asked for.
  await choose(page, "sample-tasks.csv", "Remove from this device");
  await expect(page.getByText("Removed “sample-tasks.csv” from this device.")).toBeVisible();
  await page.goto("/");
  await listen(page, address);
  await expect(attachments(page).getByText("Removed from this device. Tap to get it again")).toBeVisible();
  expect(await kept(page)).toEqual({});
  await file(page, "Get", "sample-tasks.csv").click();
  await expect.poll(() => kept(page), LOOKING_AGAIN).toEqual(files);

  // The member didn't add it, and can delete it for everyone.
  await choose(member, "sample-tasks.csv", "Delete");
  const confirm = member.getByRole("dialog", { name: "Delete this attachment?" });
  await expect(confirm).toContainText("for everyone who can see it");
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toBeHidden();
  await expect(attachments(member).getByText("sample-tasks.csv")).toHaveCount(0);
  expect(await kept(member)).toEqual({});
  await expect.poll(() => kept(page)).toEqual({});
  await expect(attachments(page).getByText("sample-tasks.csv")).toHaveCount(0);
});

test("logging out takes the files out of the browser, and asks first when they're nowhere else", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const person = await signUpAndLogIn(page, "E2E files");
  const address = await addTask(page);
  await openTask(page, address);
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  const files = await kept(page);

  const logOut = async () => {
    await openAccountMenu(page);
    await page.getByRole("menuitem", { name: "Log out" }).click();
  };
  await logOut();
  const ask = page.getByRole("dialog", { name: "Log out and delete files?" });
  await expect(ask).toContainText("“sample-photo.png”");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();

  // A new sign-in asks for it by opening the task, and this device sends it as soon as someone is back at it.
  const laptop = await anotherDevice(browser, person);
  await laptop.goto(address);
  await expect(attachments(laptop).getByText("Waiting for a device that has this file")).toBeVisible();
  await page.goto("/");
  await expect.poll(() => kept(laptop), LOOKING_AGAIN).toEqual(files);

  // With a copy there, nothing is lost and nothing is asked. The browser's other tab lets go of the file too.
  const tab = await page.context().newPage();
  await tab.clock.install();
  await tab.goto(address);
  await expect(file(tab, "Open", "sample-photo.png")).toBeEnabled();
  await logOut();
  await expect(page.getByRole("heading", { name: /AI Multi/ }).first()).toBeVisible();
  await expect.poll(() => kept(page)).toEqual({});
  await expect(file(tab, "Open", "sample-photo.png")).toBeDisabled();
  expect(await kept(laptop)).toEqual(files);

  // Logged in again in one tab, someone who comes back to the other gets the file there as well.
  await page.goto("/login");
  await logIn(page, person.email, person.password);
  await expect(page).toHaveURL(/\/$/);
  await tab.clock.runFor(30_000);
  await attachments(tab).getByRole("heading", { name: "Attachments" }).click();
  await expect(attachments(tab).getByText("Waiting for a device that has this file")).toBeVisible();
  await laptop.goto("/");
  await expect.poll(() => kept(page), LOOKING_AGAIN).toEqual(files);
});

test("a file there's no room for stays on its device, which sends it once there is", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const { page: member } = await join(browser, page, projectId);
  await listen(member, "/goals");
  // As if 500 MB of the owner's files were waiting for someone's device.
  const full = `waiting-files/e2e-${crypto.randomUUID()}`;
  const now = "(now() AT TIME ZONE 'utc')";
  await queryDatabase(`INSERT INTO "WaitingFile" (key, size, "userId", "sendBy", "storedAt") VALUES ($1, $2, $3, ${now}, ${now})`, [full, 500 * 1024 * 1024, await sessionUserId(page.context())]);

  await openTask(page, await addTask(page, { projectId }));
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  const files = await kept(page);
  await attachments(page).getByRole("button", { name: "More actions for sample-photo.png" }).click();
  await expect(page.getByText("Stays on this device until there’s room in the cloud for it")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await kept(member)).toEqual({});

  // It asks again every few minutes: here as if they had passed.
  await queryDatabase(`DELETE FROM "WaitingFile" WHERE key = $1`, [full]);
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("ai-multi-files:"))!;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), againAt: 1 }));
  });
  await page.goto("/");
  await expect.poll(() => kept(member)).toEqual(files);
});

test("a file that doesn't get through is tried again less and less often, and goes once it can", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const { page: member } = await join(browser, page, projectId);
  await member.goto("about:blank");
  const address = await addTask(page, { projectId });
  await page.clock.install();
  await openTask(page, address);

  // The first two never leave the browser. The cloud takes the others, but they aren't there when AI Multi looks.
  let tries = 0;
  const lose = (route: Route) => {
    tries += 1;
    return tries <= 2 ? route.abort() : route.fulfill({ status: 200 });
  };
  await page.route("**/api/attachments/*/file", lose);
  await pick(page, "sample-photo.png");
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  await expect.poll(() => tries).toBe(1);
  // Three minutes, a few seconds at a time, so what each try starts can finish before the clock moves on.
  for (let seconds = 0; seconds < 180; seconds += 5) {
    await page.clock.runFor(5_000);
    await page.waitForTimeout(60);
  }
  expect(tries, "at once, then after 5, 20 and 60 seconds").toBeGreaterThanOrEqual(3);
  expect(tries).toBeLessThanOrEqual(5);

  // Opened where AI Multi can't be reached, it says so, and a tap tries again.
  const id = Object.keys(await kept(page))[0];
  await page.unroute("**/api/attachments/*/file", lose);
  await page.clock.runFor(5 * 60_000);
  await expect.poll(() => inCloud(page, id)).toBe(true);
  await member.route("**/api/attachments/device", (route) => route.abort());
  await member.goto(address);
  await expect(attachments(member).getByText("Couldn't reach AI Multi. Tap to try again")).toBeVisible();
  await member.unroute("**/api/attachments/device");
  await file(member, "Get", "sample-photo.png").click();
  await expect.poll(async () => Object.keys(await kept(member))).toEqual([id]);
});

test("a guest who attaches a file is asked to sign up", async ({ page }) => {
  await continueAsGuest(page);
  await openTask(page, await addTask(page));
  await pick(page, "sample-photo.png");
  await expect(page.getByRole("dialog", { name: "Attaching files needs a free account" })).toBeVisible();
  expect(await kept(page)).toEqual({});
});

test("on a phone a video waits for Wi-Fi, or for a tap", async ({ page, browser, isMobile }) => {
  test.skip(!isMobile, "Only phones have a data plan to spare");
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E files owner");
  const projectId = await addProject(page);
  const { page: member } = await join(browser, page, projectId);
  const address = await addNote(page, { projectId });
  await page.goto(address);
  await pick(page, "sample-clip.webm", "sample-photo.png");
  await expect(file(page, "Play", "sample-clip.webm")).toBeEnabled();
  await expect(file(page, "Open", "sample-photo.png")).toBeEnabled();
  const files = await kept(page);
  expect(Object.keys(files)).toHaveLength(2);

  await member.goto("/goals");
  await expect.poll(async () => Object.values(await kept(member))).toEqual([Math.min(...Object.values(files))]);
  await member.goto(address);
  const words = attachments(member).getByText("Downloads on Wi-Fi. Tap to get it now");
  await expect(words).toBeVisible();
  const covered = await words.evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    return [...element.parentElement!.querySelectorAll("svg")].filter((mark) => mark.parentElement!.getBoundingClientRect().bottom > top).length;
  });
  expect(covered, "buttons and marks under the words, on a tile this small").toBe(0);
  await file(member, "Get", "sample-clip.webm").click();
  // It plays as soon as it's here.
  const video = member.getByRole("dialog", { name: "sample-clip.webm" }).locator("video[controls]");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0.2);
  expect(await kept(member)).toEqual(files);
});
