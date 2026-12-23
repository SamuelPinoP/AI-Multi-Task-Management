import { expect, test, type Page } from "@playwright/test";
import { accountMenuButton, continueAsGuest, expectHome, openAccountMenu, openSection, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

function dateInputValue(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

test("New task adds a task, updates the sidebar and is found by search", async ({ page, isMobile }) => {
  const title = uniqueName("Shell task");
  await continueAsGuest(page);

  // The sidebar button on wide screens, the center tab on a phone.
  await page.getByRole("button", { name: "New task" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Priority: No priority" }).click();
  await page.getByRole("option", { name: "High" }).click();
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Task created")).toBeVisible();
  if (!isMobile) {
    await expect(page.getByRole("link", { name: "Tasks, 1 open" })).toBeVisible();
    await page.keyboard.press("Control+K");
  } else {
    await page.getByRole("button", { name: "Search" }).click();
  }

  await page.getByPlaceholder("Search or run a command...").fill(title);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  // A found task opens as its page (#352).
  await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
  await expect(page.getByLabel("Title")).toHaveValue(title);
  await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
});

test("The sidebar's counts come with the page, and only moving to another page fetches them again (#601)", async ({ page }) => {
  await continueAsGuest(page);
  const countFetches: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/workspace-nav") countFetches.push(request.url());
  });

  // A page load brings fresh counts from the server: fetching them again was one more server request per page.
  await page.reload();
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  expect(countFetches).toHaveLength(0);

  // Moving around without a page load does fetch them, so they stay current.
  await openSection(page, "Notes");
  await expect(page).toHaveURL(/\/notes$/);
  await expect.poll(() => countFetches.length).toBe(1);
});

test("Account menu switches the theme, a reload keeps it, and logs out", async ({ page }) => {
  await continueAsGuest(page);

  await openAccountMenu(page);
  await page.getByRole("menuitemradio", { name: /Dark/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  // Picking a theme saves it (#526), so the next load starts dark.
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);

  // A guest workspace has no password, so leaving it asks first (#458). Then, like any signed-out
  // visitor (#544), a new guest workspace opens, with the sample content this one didn't have.
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Leave guest workspace" }).click();
  await page.getByRole("dialog", { name: "Leave the guest workspace?" }).getByRole("button", { name: "Leave" }).click();
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await expectHome(page);
});

// The legal documents left a guest's Home for the settings menu (#545), so a guest, who has no Account
// settings, reaches both from any page.
test("the settings menu opens the Privacy Policy and the Terms of Service", async ({ page }) => {
  await continueAsGuest(page);
  await openAccountMenu(page);
  await page.getByRole("group", { name: "Legal" }).getByRole("menuitem", { name: "Privacy Policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();

  await page.goBack();
  await expectHome(page);
  await openAccountMenu(page);
  await page.getByRole("group", { name: "Legal" }).getByRole("menuitem", { name: "Terms of Service" }).click();
  await expect(page).toHaveURL(/\/terms$/);
  await expect(page.getByRole("heading", { level: 1, name: "Terms of Service" })).toBeVisible();
});

test("an account's settings menu has both documents too", async ({ page }) => {
  await signUpAndLogIn(page, "Legal menu");
  await openAccountMenu(page);
  const legal = page.getByRole("group", { name: "Legal" });
  await expect(legal.getByRole("menuitem", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
  await expect(legal.getByRole("menuitem", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
});

test("Sidebar collapses and stays collapsed after a reload", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  await continueAsGuest(page);

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Notes" })).toBeVisible();

  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});

const SIDEBAR_ORDER = ["Home", "Chats", "Tasks", "Work", "Calendar", "Notes", "My day", "Boards"];

/** The sidebar's pages and group names, in the order they're drawn, by their first words ("Tasks, 3 open" is "Tasks"). */
async function sidebarOrder(page: Page) {
  const names = await page
    .getByRole("navigation", { name: "Workspace" })
    .locator("a, p")
    .evaluateAll((elements) => elements.map((element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").split(",")[0].trim()));
  return names.filter((name) => SIDEBAR_ORDER.includes(name));
}

test("The sidebar lists Home, Chats and Tasks, then Work: Calendar, Notes, My day and Boards (#519)", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  if (isMobile) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await expect(page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Boards", exact: true })).toBeVisible();
  expect(await sidebarOrder(page)).toEqual(SIDEBAR_ORDER);
  if (isMobile) return;

  // The icon rail keeps the order, with a line where the Work group starts.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  expect(await sidebarOrder(page)).toEqual(SIDEBAR_ORDER.filter((name) => name !== "Work"));
});

test("Dragging the sidebar's edge resizes it, snaps it to the icon rail and remembers the width; a click folds and opens it", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  await continueAsGuest(page);

  const nav = page.getByRole("navigation", { name: "Workspace" });
  const edge = page.getByRole("separator", { name: "Resize sidebar" });
  const width = async () => Math.round((await page.locator("#app-sidebar").boundingBox())!.width);
  // 224 px to start with (#415), and the edge says so to screen readers.
  await expect.poll(width).toBe(224);
  await expect(edge).toHaveAttribute("aria-valuenow", "224");

  const box = (await edge.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(300, y, { steps: 5 });
  await expect.poll(width).toBe(300);
  // Short of 176 px it holds there, where "AI Multi" still fits beside the logo.
  await page.mouse.move(150, y, { steps: 5 });
  await expect.poll(width).toBe(176);
  expect(await nav.getByText("AI Multi", { exact: true }).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // Further, it snaps to the icon rail.
  await page.mouse.move(90, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect.poll(width).toBe(56);
  await expect(edge).toHaveAttribute("aria-valuetext", "Icons only");

  // The rail survives a reload, and expanding brings back the width from before the drag.
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect.poll(width).toBe(56);
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect.poll(width).toBe(224);

  // The keyboard: → widens it by 16 px, Enter collapses it and opens it again, and a reload keeps it.
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(width).toBe(240);
  await page.keyboard.press("Enter");
  await expect.poll(width).toBe(56);
  await page.keyboard.press("Enter");
  await expect.poll(width).toBe(240);
  await page.reload();
  await expect.poll(width).toBe(240);

  // A click on the edge, without dragging, folds it to the icon rail, and another opens it at the
  // width it had (Samuel, November 21: "a simple click is enough").
  await expect(edge).toHaveAttribute("title", "Drag to resize. Click to collapse.");
  await edge.click();
  await expect.poll(width).toBe(56);
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect(edge).toHaveAttribute("title", "Drag to resize. Click to expand.");
  await edge.click();
  await expect.poll(width).toBe(240);
  await page.reload();
  await expect.poll(width).toBe(240);
});

test("The browser tab and the sidebar show the AI Multi logo", async ({ page, isMobile }) => {
  await continueAsGuest(page);

  // Every page's tab icon is favicon.ico alone, with an image fitted to each tab size:
  // an SVG icon would win over it and look soft (#716).
  const icons = await page.locator('link[rel="icon"]').evaluateAll((links) =>
    [...new Set(links.map((link) => `${link.getAttribute("href")} ${link.getAttribute("type") ?? ""}`))],
  );
  expect(icons.filter((icon) => icon.includes("image/svg+xml")), icons.join(", ")).toEqual([]);
  const ico = icons.find((icon) => icon.startsWith("/favicon.ico"))?.split(" ")[0];
  expect(ico, icons.join(", ")).toBeTruthy();
  const icoResponse = await page.request.get(ico!);
  expect(icoResponse.ok()).toBe(true);
  // An icon file (type 1) with eight images, 16 to 64 px. Chrome reads no more, the largest first (#770).
  const icoFile = await icoResponse.body();
  expect([icoFile.readUInt16LE(2), icoFile.readUInt16LE(4)]).toEqual([1, 8]);

  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  // The logo is decorative; screen readers hear the name once, even with the sidebar collapsed.
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await expect(sidebar.getByText("AI Multi", { exact: true })).toBeVisible();
  // No "Guest workspace" or "<name>'s workspace" under it any more (#415).
  await expect(sidebar.getByText(/workspace$/)).toHaveCount(0);
  // At 1x the sidebar's logo is the image fitted to its 32 px, loaded (#732).
  const logo = sidebar.locator('img[alt=""]').first();
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((image: HTMLImageElement) => [new URL(image.currentSrc).pathname, image.naturalWidth])).toEqual(["/icons/logo-32.png", 32]);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(sidebar.getByText("AI Multi", { exact: true })).toHaveClass(/sr-only/);
});

test("A sidebar project opens to its pages and stays open after a reload", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  const name = uniqueName("Sidebar project");
  await continueAsGuest(page);
  await openSection(page, "Projects");
  await page.getByLabel("Add a project").fill(name);
  await page.getByLabel("Add a project").press("Enter");

  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  const toggle = sidebar.getByRole("button", { name: `${name} pages` });
  const pages = sidebar.getByRole("group", { name: `${name} pages` });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await pages.getByRole("link", { name: "Chat" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+\/chat$/);
  await expect(pages.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // A closed project stands in for the page you're on.
  await expect(sidebar.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
});

test("The sidebar + creates a project and opens it", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  const name = uniqueName("Sidebar new project");
  await continueAsGuest(page);

  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await sidebar.getByRole("button", { name: "Create a project" }).click();
  const sheet = page.getByRole("dialog", { name: "New project" });
  await sheet.getByLabel("Name").fill(name);
  await sheet.getByRole("button", { name: "Create project" }).click();
  await expect(sheet).toBeHidden();

  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const pages = sidebar.getByRole("group", { name: `${name} pages` });
  await expect(pages.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
});

/** Where the Calendar's Agenda and Month tabs start; both views share the header, so it never moves. */
async function calendarTabsPosition(page: Page) {
  const box = (await page.getByRole("navigation", { name: "Calendar views" }).boundingBox())!;
  return { x: Math.round(box.x), y: Math.round(box.y) };
}

/** How far the window itself scrolls; the shell scrolls inside main, so it should be 0. */
function windowOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
}

test("Long pages scroll inside the main area, never the whole window", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  test.setTimeout(120_000);
  await continueAsGuest(page);

  // A daily event fills the Events agenda with 60 days of rows, each with a hidden
  // "repeats" label; a new project's page has the GitHub panel's hidden label far down.
  // Hidden (sr-only) text is absolutely positioned, so it once escaped the scrolling
  // main area and made the window scroll too: a second scrollbar.
  const post = async (url: string, data: Record<string, unknown>) => (await page.request.post(url, { data })).json();
  const project = (await post("/api/projects", { name: uniqueName("Scroll project"), color: "#0f9488" })) as { id: string };
  await post("/api/events", { title: "Daily stand-up", startDate: dateInputValue(-1), startTime: "09:00", endDate: "", endTime: "", recurrence: "DAILY", projectId: project.id });
  await post("/api/tasks", { title: "Scroll task", dueDate: dateInputValue(0), projectId: project.id });
  await post("/api/notes", { title: "Scroll note", content: "Some text", projectId: project.id });

  const main = page.locator("#main-content");
  const overflowing: string[] = [];
  for (const path of ["/", "/today", "/chats", "/tasks", "/projects", `/projects/${project.id}`, `/projects/${project.id}/board`, `/projects/${project.id}/chat`, "/notes", "/events", "/events/calendar", "/board", "/tree", "/planner", "/goals", "/roadmap", "/trash"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const extra = await windowOverflow(page);
    if (extra !== 0) overflowing.push(`${path}: ${extra}px`);
  }
  expect(overflowing).toEqual([]);

  // The two pages from the report really are long, so main is what scrolls.
  for (const path of ["/events", `/projects/${project.id}`]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(await main.evaluate((element) => element.scrollHeight > element.clientHeight * 2), path).toBe(true);
  }

  // The collapsed sidebar's labels are hidden text too, below the fold on a short window. Its list
  // scrolls under the pinned top (#308), and the window still doesn't.
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  const list = page.getByRole("navigation", { name: "Workspace" }).locator("div.overflow-y-auto");
  expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  expect(await windowOverflow(page)).toBe(0);
});

test("Long titles never make a page wider than a phone screen", async ({ page, isMobile }) => {
  test.skip(!isMobile, "The pages only get too narrow on phones.");
  test.setTimeout(120_000);
  await continueAsGuest(page);

  // The page wrappers are grids: an `auto` column can't shrink below its widest
  // row's one-line width, so a long title used to widen the whole page (#288).
  const long = "Renew passport photos and book the visa appointment before the trip";
  const post = async (url: string, data: Record<string, unknown>) => (await page.request.post(url, { data })).json();
  const project = (await post("/api/projects", { name: uniqueName("A project with a rather long name for a phone"), color: "#0f9488" })) as { id: string };
  await post("/api/tasks", { title: long, dueDate: dateInputValue(1), priority: "HIGH", projectId: project.id });
  await post("/api/tasks", { title: `${long} (personal)`, dueDate: dateInputValue(0) });
  await post("/api/notes", { title: long, content: "Some text", projectId: project.id });
  await post("/api/events", { title: long, startDate: dateInputValue(0), startTime: "16:00", endDate: "", endTime: "", recurrence: "NONE", projectId: project.id });
  const deleted = (await post("/api/tasks", { title: `${long} (deleted)`, dueDate: dateInputValue(2) })) as { id: string };
  await page.request.delete(`/api/tasks/${deleted.id}`);

  const main = page.locator("#main-content");
  const tooWide: string[] = [];
  for (const path of ["/", "/today", "/chats", "/tasks", "/tasks/board", "/projects", `/projects/${project.id}`, `/projects/${project.id}/board`, `/projects/${project.id}/chat`, "/notes", "/events", "/events/calendar", "/board", "/tree", "/planner", "/goals", "/roadmap", "/trash"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const extra = await main.evaluate((element) => element.scrollWidth - element.clientWidth);
    if (extra > 0) tooWide.push(`${path}: ${extra}px`);
  }
  expect(tooWide).toEqual([]);
});

test("Phone tabs and the menu reach every section", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Bottom tabs only show on phones.");
  await continueAsGuest(page);

  // The Calendar tab opens the same page as the sidebar's Calendar item (DES-13):
  // the Agenda at first, then whichever view was used last, and it's current on both.
  const tabs = page.getByRole("navigation", { name: "Primary" });
  const calendar = tabs.getByRole("link", { name: "Calendar" });
  const views = page.getByRole("navigation", { name: "Calendar views" });
  await calendar.click();
  await expect(page).toHaveURL(/\/events$/);
  await expect(calendar).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("0 in the next 7 days")).toBeVisible();
  const agendaTabs = await calendarTabsPosition(page);
  await views.getByRole("link", { name: "Month" }).click();
  await expect(page).toHaveURL(/\/events\/calendar$/);
  await expect(views.getByRole("link", { name: "Month" })).toHaveAttribute("aria-current", "page");
  await expect(calendar).toHaveAttribute("aria-current", "page");
  // On a phone too, the header keeps to one line on both views, so the tabs stay under the finger.
  expect(await calendarTabsPosition(page)).toEqual(agendaTabs);
  await tabs.getByRole("link", { name: "Home" }).click();
  await expectHome(page);
  await calendar.click();
  await expect(page).toHaveURL(/\/events\/calendar$/);

  await openSection(page, "Boards");
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Trash waits in the menu's bottom bar once it holds something (#404, design 2C).
  const note = (await (await page.request.post("/api/notes", { data: { title: uniqueName("Phone trash"), content: "" } })).json()) as { id: string };
  expect((await page.request.delete(`/api/notes/${note.id}`)).ok()).toBe(true);
  await page.reload();
  await openSection(page, "Trash, 1 item");
  await expect(page).toHaveURL(/\/trash$/);
});

test("One Calendar item opens the Agenda and Month tabs and remembers the last one", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  await continueAsGuest(page);
  const created = await page.request.post("/api/events", {
    data: { title: uniqueName("Tab event"), startDate: dateInputValue(1), startTime: "10:00", endDate: "", endTime: "", recurrence: "NONE" },
  });
  const event = (await created.json()) as { id: string };

  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  const calendar = sidebar.getByRole("link", { name: "Calendar", exact: true });
  const views = page.getByRole("navigation", { name: "Calendar views" });
  await expect(sidebar.getByRole("link", { name: "Events" })).toHaveCount(0);

  // A new account starts on the Agenda.
  await calendar.click();
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
  await expect(views.getByRole("link", { name: "Agenda" })).toHaveAttribute("aria-current", "page");
  await expect(calendar).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("1 in the next 7 days")).toBeVisible();
  const agendaTabs = await calendarTabsPosition(page);

  await views.getByRole("link", { name: "Month" }).click();
  await expect(page).toHaveURL(/\/events\/calendar$/);
  await expect(views.getByRole("link", { name: "Month" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible();
  await expect(calendar).toHaveAttribute("aria-current", "page");
  expect(await calendarTabsPosition(page)).toEqual(agendaTabs);

  // From another page, and after a reload, Calendar opens the Month it was left on.
  await sidebar.getByRole("link", { name: "Home", exact: true }).click();
  await expectHome(page);
  await page.reload();
  await expect(calendar).toHaveAttribute("href", "/events/calendar");
  await calendar.click();
  await expect(page).toHaveURL(/\/events\/calendar$/);

  // Opening one event (what the month, search and Home link to) shows it on the Agenda,
  // but it isn't picking a view: closing it and coming back still opens the Month.
  await page.goto(`/events?event=${event.id}`);
  await expect(page.getByRole("dialog", { name: "Edit event" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/events$/);
  await sidebar.getByRole("link", { name: "Home", exact: true }).click();
  await expectHome(page);
  await calendar.click();
  await expect(page).toHaveURL(/\/events\/calendar$/);

  // The old addresses still work, each on its own tab; opening one makes it the view Calendar opens.
  await page.goto("/events");
  await expect(views.getByRole("link", { name: "Agenda" })).toHaveAttribute("aria-current", "page");
  await expect(calendar).toHaveAttribute("href", "/events");
  await page.goto("/events/calendar");
  await expect(views.getByRole("link", { name: "Month" })).toHaveAttribute("aria-current", "page");
  await expect(calendar).toHaveAttribute("href", "/events/calendar");
});

test("The sidebar's bottom bar holds the profile, the bell and Trash, which shows only while it has something", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  // An account: a guest has the guest profile there instead (#458; guest-mode.spec.ts).
  const { name } = await signUpAndLogIn(page, "Bottom bar");

  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  const profile = accountMenuButton(page);
  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  const trash = page.getByRole("link", { name: /^Trash, \d+ items?$/ });
  const collapse = page.getByRole("button", { name: "Collapse sidebar" });

  // The profile and the bell are in the sidebar (#404), and desktop has no top bar at all (#410).
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(profile).toHaveAccessibleName(`${name} Settings and theme`);
  await expect(bell).toBeVisible();
  // Collapse sits by the logo now, above the links.
  expect((await collapse.boundingBox())!.y).toBeLessThan((await sidebar.getByRole("link", { name: "Home", exact: true }).boundingBox())!.y);

  // An empty Trash has no button (design 2C), but the command palette still opens it.
  await expect(trash).toHaveCount(0);
  await page.keyboard.press("Control+K");
  await page.getByPlaceholder("Search or run a command...").fill("trash");
  await page.getByRole("option", { name: "Trash", exact: true }).click();
  await expect(page).toHaveURL(/\/trash$/);

  // A deleted note puts Trash on the bar: one row under the whole sidebar, profile, bell, then Trash.
  const note = (await (await page.request.post("/api/notes", { data: { title: uniqueName("Trashed note"), content: "" } })).json()) as { id: string };
  expect((await page.request.delete(`/api/notes/${note.id}`)).ok()).toBe(true);
  await sidebar.getByRole("link", { name: "Home", exact: true }).click();
  await expectHome(page);
  await expect(trash).toHaveAccessibleName("Trash, 1 item");
  const roadmapBox = (await sidebar.getByRole("link", { name: "Roadmap" }).boundingBox())!;
  const [profileBox, bellBox, trashBox] = await Promise.all([profile, bell, trash].map(async (item) => (await item.boundingBox())!));
  for (const box of [profileBox, bellBox, trashBox]) expect(box.y).toBeGreaterThan(roadmapBox.y + roadmapBox.height);
  expect(Math.abs(bellBox.y + bellBox.height / 2 - (trashBox.y + trashBox.height / 2))).toBeLessThan(2);
  expect(profileBox.x + profileBox.width).toBeLessThanOrEqual(bellBox.x);
  expect(bellBox.x + bellBox.width).toBeLessThanOrEqual(trashBox.x);

  await trash.click();
  await expect(page).toHaveURL(/\/trash$/);
  await expect(trash).toHaveAttribute("aria-current", "page");

  // Collapsed, the three stack in the same order and keep their names.
  await collapse.click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect(profile).toHaveAccessibleName(`${name} Settings and theme`);
  const stacked = await Promise.all([profile, bell, trash].map(async (item) => (await item.boundingBox())!));
  expect(stacked[0].y + stacked[0].height).toBeLessThanOrEqual(stacked[1].y);
  expect(stacked[1].y + stacked[1].height).toBeLessThanOrEqual(stacked[2].y);
  await page.getByRole("button", { name: "Expand sidebar" }).click();

  // Emptying Trash takes its button away at once.
  await page.getByRole("button", { name: "Empty Trash" }).click();
  await page.getByRole("dialog", { name: "Empty trash?" }).getByRole("button", { name: "Empty Trash" }).click();
  await expect(page.getByText("Trash emptied successfully.")).toBeVisible();
  await expect(trash).toHaveCount(0);
});

test("On a phone the bar is at the bottom of the menu, and the menu button shows new notifications", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phones only: on wide screens the sidebar is always there.");
  const { email } = await signUpAndLogIn(page, "E2E phone bar");
  await queryDatabase(
    `INSERT INTO "Notification" (id, "userId", type, title, "createdAt")
     SELECT 'e2e_' || md5(random()::text), id, 'MENTION', 'Ana mentioned you in Launch', now() AT TIME ZONE 'utc' FROM "User" WHERE email = $1`,
    [email],
  );
  await page.goto("/");
  await expectHome(page);

  const menuButton = page.getByRole("button", { name: "Open navigation, 1 new notification" });
  await menuButton.click();
  const sheet = page.getByRole("dialog", { name: "Navigation" });
  const bell = sheet.getByRole("button", { name: "Notifications, 1 new" });
  await expect(bell).toBeVisible();
  await expect(accountMenuButton(page)).toBeVisible();
  // The bar is the sheet's last row.
  const sheetBox = (await sheet.boundingBox())!;
  const bellBox = (await bell.boundingBox())!;
  expect(sheetBox.y + sheetBox.height - (bellBox.y + bellBox.height)).toBeLessThan(60);

  // Following a notification closes the menu and clears the dot.
  await bell.click();
  await page.getByRole("menuitem", { name: /Ana mentioned you in Launch/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeVisible();
});

/** The middle of a box, for comparing where two controls sit. */
function middle(box: { x: number; y: number; width: number; height: number }) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("The AI's sparkle sits beside New task, never scrolls away, and opens the AI page (#308)", async ({ page, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones; the next test covers it.");
  // Short enough that the sidebar's list scrolls.
  await page.setViewportSize({ width: 1280, height: 520 });
  // An account: a guest's ✦ opens the sign-up pop-up instead (#458; guest-mode.spec.ts).
  await signUpAndLogIn(page, "Sparkle");

  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  const ai = sidebar.getByRole("link", { name: "AI", exact: true });
  const newTask = sidebar.getByRole("button", { name: "New task", exact: true });
  const aiBox = (await ai.boundingBox())!;
  const newTaskBox = (await newTask.boundingBox())!;
  // S3: on New task's row, right after it.
  expect(Math.abs(middle(aiBox).y - middle(newTaskBox).y)).toBeLessThan(2);
  expect(aiBox.x).toBeGreaterThan(newTaskBox.x + newTaskBox.width);
  await expect(ai).toHaveAttribute("href", "/ai");
  await expect(ai.locator("svg path")).toHaveCount(2);

  // The list under it scrolls; the top with the sparkle stays where it is.
  const roadmap = sidebar.getByRole("link", { name: "Roadmap" });
  await roadmap.scrollIntoViewIfNeeded();
  await expect(roadmap).toBeInViewport();
  const scrolled = await sidebar.locator("div.overflow-y-auto").evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  expect((await ai.boundingBox())!.y).toBe(aiBox.y);
  await expect(ai).toBeInViewport();

  // Only the AI has sparkles: the Planner has a compass.
  await expect(sidebar.getByRole("link", { name: "Planner" }).locator("svg.lucide-compass")).toHaveCount(1);

  await ai.hover();
  await expect(page.locator("[data-tooltip]")).toHaveText("Ask AI Multi Ctrl J");
  await ai.click();
  await expect(page).toHaveURL(/\/ai$/);
  await expect(ai).toHaveAttribute("aria-current", "page");

  // On the icon rail it goes under +. The sidebar narrows over 200 ms, and + and ✦ are both centred
  // in it, so they're measured once it's the 56 px rail; mid-way, the column narrows between the two
  // reads (#464).
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect.poll(async () => Math.round((await page.locator("#app-sidebar").boundingBox())!.width)).toBe(56);
  const plus = (await newTask.boundingBox())!;
  const railAi = (await ai.boundingBox())!;
  expect(Math.abs(middle(railAi).x - middle(plus).x)).toBeLessThan(2);
  expect(railAi.y).toBeGreaterThan(plus.y + plus.height);
  await expect(ai).toHaveAttribute("aria-current", "page");
});

test("On a phone the sparkle is pinned beside New task at the top of the menu (#308)", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phones only.");
  await signUpAndLogIn(page, "Sparkle");
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Navigation" });
  const ai = sheet.getByRole("link", { name: "AI", exact: true });
  const newTask = sheet.getByRole("button", { name: "New task", exact: true });
  await expect(ai).toBeVisible();
  const aiBox = (await ai.boundingBox())!;
  expect(Math.abs(middle(aiBox).y - middle((await newTask.boundingBox())!).y)).toBeLessThan(2);

  // Pinned: scrolling the menu's list leaves it where it was.
  await sheet.getByRole("link", { name: "Roadmap" }).scrollIntoViewIfNeeded();
  expect((await ai.boundingBox())!.y).toBe(aiBox.y);

  await ai.click();
  await expect(page).toHaveURL(/\/ai$/);
  await expect(sheet).toBeHidden();
});
