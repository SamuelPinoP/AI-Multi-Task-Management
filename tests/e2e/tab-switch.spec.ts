import { expect, test, type Page, type Request } from "@playwright/test";
import { expectHome, middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";

/*
 * Switching tabs goes straight from one finished page to the next (#777): no loading screen, no
 * placeholder and no empty page in between, not even for a frame. A tab opened before opens again
 * at once, without waiting for the server, unless something changed since.
 *
 * Each switch used to show the app's loading screen for about 300 ms, and Notes, Tasks, Calendar and
 * others then a placeholder of their own while they fetched their list.
 */

const productionOnly = "Like Next.js's own links, the app has pages ready ahead in production builds only.";

// Pages show today's tasks and events, so the browser runs where it's midday (#615).
test.use({ timezoneId: middayTimeZone() });

type Look = { path: string; text: string; loading: boolean };

/** Requests for a page's data: its server components, and the API a page reads its lists from. */
function isPageData(request: Request) {
  const { pathname } = new URL(request.url());
  return Boolean(request.headers().rsc) || (request.method() === "GET" && pathname.startsWith("/api/") && pathname !== "/api/workspace-nav");
}

/** Late answers, as over a slow connection: whatever a page shows meanwhile stays up long enough to be seen. */
async function slowDown(page: Page, ms: number) {
  await page.route(
    (url) => url.origin === new URL(page.url()).origin && !url.pathname.startsWith("/_next/static/"),
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      await route.continue().catch(() => undefined);
    },
  );
}

/**
 * Has the first click come before React has started the page, as on a slow device. React works in turns, and begins each with a
 * message to itself. Here the messages wait for the click, so React hears only after it that the pointer is on the link, and
 * then for 300 ms more, so the tab is still opening once the pointer has been there long enough to load it ahead.
 */
async function startAfterFirstClick(page: Page) {
  await page.addInitScript(() => {
    let free: Promise<unknown> = new Promise((resolve) => window.addEventListener("click", resolve, { capture: true, once: true }));
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: unknown[]) {
      void free.then(() => Reflect.apply(post, this, message));
    };
    // React repeats an event that it couldn't handle in time.
    window.addEventListener("mouseover", (event) => {
      if (!event.isTrusted) free = new Promise((resolve) => setTimeout(resolve, 300));
    });
  });
}

/**
 * Notes what the main column shows, frame by frame: one entry for each time it changed. `looks()` hands them over once the
 * column has been still for longer than `slowDown()` holds an answer, so whatever the page fetches or draws last counts too.
 */
async function watchMain(page: Page) {
  await page.evaluate(() => {
    const visible = (element: Element) => {
      const { width, height } = element.getBoundingClientRect();
      return width > 1 && height > 1 && getComputedStyle(element).visibility !== "hidden";
    };
    const seen: Look[] = [];
    let changedAt = 0;
    let frame = 0;
    const look = () => {
      const main = document.getElementById("main-content");
      const text = main?.innerText.trim() ?? "";
      const loading = /\bLoading\b/.test(text) || [...(main?.querySelectorAll('[aria-busy="true"], .animate-pulse') ?? [])].some(visible);
      const last = seen.at(-1);
      if (!last || last.text !== text || last.loading !== loading) {
        seen.push({ path: location.pathname, text, loading });
        changedAt = performance.now();
      }
      frame = requestAnimationFrame(look);
    };
    look();
    const still = () => performance.now() - Math.max(changedAt, askedAt) > 600;
    let askedAt = 0;
    Object.assign(window, {
      stopWatchingMain: async () => {
        askedAt = performance.now();
        while (!still()) await new Promise(requestAnimationFrame);
        cancelAnimationFrame(frame);
        return seen;
      },
    });
  });
  return () => page.evaluate(() => (window as unknown as { stopWatchingMain: () => Promise<Look[]> }).stopWatchingMain());
}

/** A tab's link: in the sidebar on a computer, in the bottom tabs or the menu on a phone. */
async function tabLink(page: Page, name: string) {
  const link = page
    .locator('#app-sidebar, nav[aria-label="Primary"], [role="dialog"]')
    .getByRole("link", { name: new RegExp(`^${name}(,|$)`) })
    .filter({ visible: true })
    .first();
  // Named "Open navigation, 2 new notifications" while the bell has something (#404).
  if (!(await link.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await expect(link).toBeVisible();
  return link;
}

/**
 * Opens a tab, and waits until it's there. The page before stays on screen until then and may show the same task, project
 * or note, so this waits for the tab's own heading too.
 */
async function openTab(page: Page, name: string, shows: string) {
  await (await tabLink(page, name)).click();
  if (name === "Home") await expectHome(page);
  else await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  await expect(shown(page, shows)).toBeVisible();
}

/** Text on the page that's open, where someone can see it. */
function shown(page: Page, text: string) {
  return page.locator("#main-content").getByText(text).filter({ visible: true }).first();
}

/** Something in each tab for the page to load, and what shows that it has. */
async function fillWorkspace(page: Page) {
  const create = async (url: string, data: Record<string, unknown>) => {
    const response = await page.request.post(url, { data });
    expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
    return (await response.json()) as { id: string };
  };
  const names = {
    project: uniqueName("Garden"),
    note: uniqueName("Seed list"),
    task: uniqueName("Water the beds"),
    event: uniqueName("Plant swap"),
    goal: uniqueName("Plant ten trees"),
    trashed: uniqueName("Old plan"),
  };
  const today = await page.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  const { id: projectId } = await create("/api/projects", { name: names.project });
  await create(`/api/projects/${projectId}/comments`, { message: "The first seeds are in." });
  await create("/api/notes", { title: names.note, content: "Beans, peas and squash", projectId });
  await create("/api/tasks", { title: names.task, projectId, dueDate: today, description: "Before noon" });
  await create("/api/events", { title: names.event, startDate: today, startTime: "18:00", endDate: "", endTime: "19:00", recurrence: "NONE", projectId });
  const { week } = (await (await page.request.get("/api/goals")).json()) as { week: { key: string } };
  await create("/api/goals", { title: names.goal, targetWeek: week.key });
  const { id: trashedId } = await create("/api/notes", { title: names.trashed, content: "" });
  expect((await page.request.delete(`/api/notes/${trashedId}`)).ok()).toBe(true);
  return { ...names, projectId };
}

test("switching tabs goes straight to the finished page, with no loading screen or placeholder (#777)", async ({ page }) => {
  test.setTimeout(180_000);
  await signUpAndLogIn(page, "Tab switcher");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  // "just now" turning into "1 min ago" halfway through a switch would read as a second step.
  await page.clock.setFixedTime(new Date());
  await slowDown(page, 250);

  // Two of them have a second view, one tab further, and a project has tabs of its own.
  const tabs: { name: string; path: string; shows: string; view?: boolean }[] = [
    { name: "Notes", path: "/notes", shows: names.note },
    { name: "Chats", path: "/chats", shows: names.project },
    { name: "Tasks", path: "/tasks", shows: names.task },
    { name: "Calendar", path: "/events", shows: names.event },
    { name: "Month", path: "/events/calendar", shows: names.event, view: true },
    { name: "Agenda", path: "/events", shows: names.event, view: true },
    { name: "My day", path: "/today", shows: names.task },
    { name: "Boards", path: "/board", shows: names.task },
    { name: "Tree View", path: "/tree", shows: "Boards", view: true },
    { name: "Planner", path: "/planner", shows: "Planner" },
    { name: "Goals", path: "/goals", shows: names.goal },
    { name: "Roadmap", path: "/roadmap", shows: names.task },
    { name: "Integrations", path: "/integrations", shows: "Integrations" },
    { name: "Trash", path: "/trash", shows: names.trashed },
    { name: "AI", path: "/ai", shows: "" },
    { name: "Projects", path: "/projects", shows: names.project },
    { name: names.project, path: `/projects/${names.projectId}`, shows: names.task, view: true },
    { name: "Chat", path: `/projects/${names.projectId}/chat`, shows: "The first seeds are in.", view: true },
    { name: "Home", path: "/", shows: names.task },
  ];

  // Each tab for the first time, and then again.
  for (const visit of ["first", "second"]) {
    for (const { name, path, shows, view } of tabs) {
      const link = view ? page.locator("#main-content").getByRole("link", { name, exact: true }) : await tabLink(page, name);
      const looks = await watchMain(page);
      await link.click();
      await expect(page).toHaveURL((url) => url.pathname === path);
      await expect(shown(page, shows)).toBeVisible();
      const seen = await looks();

      const steps = seen.map(({ path: at, text, loading }) => `${at}${loading ? " LOADING" : ""}: ${text.replace(/\s+/g, " ").slice(0, 160) || "(empty)"}`);
      expect(steps, `${name}, ${visit} visit: from the page before to the finished one`).toHaveLength(2);
      expect(seen.some(({ text, loading }) => loading || !text), `${name}, ${visit} visit: ${steps.join("\n")}`).toBe(false);
    }
  }
});

test("a tab opened before opens again at once, without waiting for the server (#777)", async ({ page }) => {
  test.skip(process.env.E2E_SERVER_MODE !== "start", productionOnly);
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Tab returner");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  for (const [name, shows] of [["Notes", names.note], ["Chats", names.project], ["Tasks", names.task], ["Home", names.event]]) {
    await openTab(page, name, shows);
    await page.waitForLoadState("networkidle");
  }

  // From here on, no page data arrives at all.
  const asked: string[] = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    if (!isPageData(request)) return route.fallback();
    // An outline isn't the page: the list in Chats asks for one per chat, to have the chats' titles ready.
    if (!request.headers()["next-router-prefetch"]) asked.push(new URL(request.url()).pathname);
    // Neither answered nor refused, as while a slow server is still at work.
  });
  for (const [name, shows] of [["Notes", names.note], ["Chats", names.project], ["Tasks", names.task], ["Notes", names.note], ["Home", names.event]]) {
    await openTab(page, name, shows);
  }
  expect(asked, "nothing changed, so no page is asked for again").toEqual([]);
});

test("a tab opened before the page has started opens again without asking the server (#833)", async ({ page }) => {
  test.skip(process.env.E2E_SERVER_MODE !== "start", productionOnly);
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Tab early bird");
  const names = await fillWorkspace(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/tasks") asked.push(request.headers()["next-router-prefetch"] ? "outline" : "page");
  });
  const browser = await page.context().newCDPSession(page);
  await browser.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await startAfterFirstClick(page);
  await page.goto("/");
  await expectHome(page);
  for (const [name, shows] of [["Tasks", names.task], ["Projects", names.project]]) {
    // The app asks whether anything changed on each switch. Once that's answered, it has the page before ready again.
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspace-nav");
    await openTab(page, name, shows);
    await answered;
  }
  await openTab(page, "Tasks", names.task);
  expect(asked, "only the first click asks for Tasks").toEqual(["page"]);
});

test("Back and Forward show a page where it was left (#777)", async ({ page }) => {
  await signUpAndLogIn(page, "Tab scroller");
  const names = await fillWorkspace(page);
  // Low enough for both pages to scroll.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
  await page.goto("/");
  await expectHome(page);
  const main = page.locator("#main-content");
  const scrolledTo = () => main.evaluate((element) => Math.round(element.scrollTop));

  await openTab(page, "Roadmap", names.task);
  expect(await scrolledTo(), "a clicked tab opens at its top").toBe(0);
  await main.evaluate((element) => element.scrollTo(0, 150));
  await openTab(page, "Home", names.task);
  expect(await scrolledTo(), "a clicked tab opens at its top").toBe(0);
  await main.evaluate((element) => element.scrollTo(0, 60));

  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Roadmap" })).toBeVisible();
  expect(await scrolledTo()).toBe(150);
  await page.goForward();
  await expectHome(page);
  expect(await scrolledTo()).toBe(60);
});

test("working on a tab that opened at once doesn't load it again (#777)", async ({ page }) => {
  test.skip(process.env.E2E_SERVER_MODE !== "start", productionOnly);
  await signUpAndLogIn(page, "Tab worker");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  // The app asks the server whether anything changed on each switch, and after a change made here. This is its next answer.
  const answered = () => page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspace-nav");
  // Notes goes first: the first click can come before the page has started, and a tab opened that way doesn't stay ready.
  for (const [name, shows] of [["Notes", names.note], ["Tasks", names.task], ["Projects", names.project]]) {
    const opened = answered();
    await openTab(page, name, shows);
    await opened;
  }

  const pages: string[] = [];
  page.on("request", (request) => {
    if (request.headers().rsc && !request.headers()["next-router-prefetch"]) pages.push(new URL(request.url()).pathname);
  });
  const opened = answered();
  await openTab(page, "Tasks", names.task);
  // The change below waits for this answer, however long it takes. One that includes it has the app load the page again, and rightly so.
  expect(await (await opened).json(), "the server says that nothing changed").toHaveProperty("unchanged");
  const counted = answered();
  await page.getByRole("button", { name: `Mark done: ${names.task}` }).filter({ visible: true }).first().click();
  expect(await (await counted).json(), "the server says that something changed").not.toHaveProperty("unchanged");
  // The page has its own change already. Loading it again would have started by now.
  await page.waitForTimeout(500);
  expect(pages).toEqual([]);
});

test("a tab opens again with what changed since, and never shows how it was before (#777)", async ({ page }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "Tab changer");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  for (const [name, shows] of [["Tasks", names.task], ["Projects", names.project]]) {
    await openTab(page, name, shows);
    await page.waitForLoadState("networkidle");
  }
  await slowDown(page, 250);

  /** Adds a task from the page that's open, with the shell's New task. */
  const addTask = async (title: string) => {
    await page.getByRole("button", { name: "New task", exact: true }).filter({ visible: true }).click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await dialog.getByLabel("Title").fill(title);
    await dialog.getByRole("button", { name: "Create task" }).click();
    await expect(dialog).toBeHidden();
  };
  /** Each look of Tasks on the way there has the task in it. */
  const goingToTasks = async (title: string, go: () => Promise<unknown>) => {
    const looks = await watchMain(page);
    await go();
    await expect(shown(page, title)).toBeVisible();
    const ofTasks = (await looks()).filter(({ text }) => text.startsWith("Tasks"));
    expect(ofTasks.length).toBeGreaterThan(0);
    for (const { text } of ofTasks) expect(text).toContain(title);
  };

  const first = uniqueName("Buy string");
  await addTask(first);
  await goingToTasks(first, async () => (await tabLink(page, "Tasks")).click());

  // Back to a tab does the same.
  await openTab(page, "Projects", names.project);
  const second = uniqueName("Sharpen the shears");
  await addTask(second);
  await goingToTasks(second, () => page.goBack());
});

test("a change made on another device shows on a tab that opened at once (#777)", async ({ page }) => {
  test.skip(process.env.E2E_SERVER_MODE !== "start", productionOnly);
  await signUpAndLogIn(page, "Tab two devices");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  for (const [name, shows] of [["Tasks", names.task], ["Projects", names.project]]) {
    await openTab(page, name, shows);
    await page.waitForLoadState("networkidle");
  }

  const elsewhere = uniqueName("Order compost");
  expect((await page.request.post("/api/tasks", { data: { title: elsewhere } })).ok()).toBe(true);
  // The tab opens as it was, and the shell's question whether anything changed, asked on each switch, brings the rest.
  await openTab(page, "Tasks", names.task);
  await expect(shown(page, elsewhere)).toBeVisible();
});

test("a tab still opens when loading it ahead failed (#777)", async ({ page, isMobile }) => {
  test.skip(process.env.E2E_SERVER_MODE !== "start", productionOnly);
  test.skip(isMobile, "A tap opens a link at once, with no pointer resting on it first.");
  await signUpAndLogIn(page, "Tab unlucky");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  await page.waitForLoadState("networkidle");

  // The pointer rests on Goals, and its page is on the way when the click comes. Then the connection drops.
  let drop = () => {};
  const dropped = new Promise<void>((resolve) => (drop = resolve));
  let onItsWay = 0;
  await page.route(
    (url) => url.pathname === "/goals",
    async (route) => {
      if (route.request().headers()["next-router-prefetch"] || onItsWay > 0) return route.fallback();
      onItsWay += 1;
      await dropped;
      await route.abort();
    },
  );
  const goals = await tabLink(page, "Goals");
  await goals.hover();
  await expect.poll(() => onItsWay).toBe(1);
  await goals.click();
  drop();
  await expect(shown(page, names.goal)).toBeVisible();
});

test("a tab that couldn't load is asked for again, by Try again and on the next visit (#777)", async ({ page }) => {
  await signUpAndLogIn(page, "Tab retrier");
  const names = await fillWorkspace(page);
  await page.goto("/events");
  await expect(shown(page, names.event)).toBeVisible();
  await page.waitForLoadState("networkidle");

  // The database refuses a zero byte in text, so the server can't read this page, as when the database is away for a moment.
  let failing = true;
  await page.route(
    (url) => url.pathname === "/events/calendar",
    (route) => {
      const url = new URL(route.request().url());
      if (failing) url.searchParams.set("task", "\0");
      return route.continue({ url: url.href });
    },
  );
  const sorry = "We couldn't load this page.";
  await page.locator("#main-content").getByRole("link", { name: "Month", exact: true }).click();
  await expect(shown(page, sorry)).toBeVisible();
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(shown(page, names.event)).toBeVisible();

  failing = true;
  await page.reload();
  await expect(shown(page, sorry)).toBeVisible();
  await openTab(page, "Notes", names.note);
  await page.waitForLoadState("networkidle");
  failing = false;
  // It opens the view someone used last.
  await openTab(page, "Calendar", names.event);
  await expect(page).toHaveURL((url) => url.pathname === "/events/calendar");
});

test("a clicked tab shows as selected at once, while its page is on the way (#777)", async ({ page }) => {
  await signUpAndLogIn(page, "Tab clicker");
  const names = await fillWorkspace(page);
  await page.goto("/");
  await expectHome(page);
  await page.waitForLoadState("networkidle");

  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(
    (url) => url.pathname === "/tasks",
    async (route) => {
      await answered;
      await route.continue();
    },
  );
  const tasks = await tabLink(page, "Tasks");
  await expect(tasks).not.toHaveAttribute("aria-current", "page");
  await tasks.click();
  await expect(tasks).toHaveAttribute("aria-current", "page");
  await expect(await tabLink(page, "Home")).not.toHaveAttribute("aria-current", "page");
  // Home stays until Tasks is there.
  await expectHome(page);
  answer();
  // Home shows the task too, so its name doesn't say that Tasks is there.
  await expect(page.getByRole("heading", { level: 1, name: "Tasks", exact: true })).toBeVisible();
  await expect(shown(page, names.task)).toBeVisible();
  await expect(tasks).toHaveAttribute("aria-current", "page");
});
