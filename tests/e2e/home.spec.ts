import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { TEXT_SIZES } from "../../src/lib/text-size";
import { continueAsGuest, expectAccessible, middayTimeZone, openSearchWithShortcut, signUpAndLogIn, uniqueName } from "./helpers";

test("a new workspace shows one next step in every empty card", async ({ page }) => {
  await continueAsGuest(page);

  await expect(page.getByText("Nothing is due today.")).toBeVisible();
  for (const name of ["Due today: 0", "Overdue: 0", "Done this week: 0"]) {
    await expect(page.getByRole("group", { name })).toBeVisible();
  }
  await expect(page.getByText("Add your first task")).toBeVisible();
  await expect(page.getByRole("link", { name: "Plan an event" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create your first project" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invite a teammate" })).toBeVisible();

  // With no events and no tasks, Now and next is one line (DES-10).
  const band = page.getByRole("region", { name: "Now and next" });
  await expect(band).toHaveText(/^No events today and no open tasks\.\s*Add a task$/);
  await band.getByRole("button", { name: "Add a task" }).click();
  await expect(page.getByLabel("Add a task", { exact: true })).toBeFocused();
  // The quick add has buttons for each detail (#362); typed codes still work.
  const details = page.getByRole("group", { name: "Task details" });
  for (const name of ["Due date", "Project", "Priority", "Assignee", "Labels"]) {
    await expect(details.getByRole("button", { name, exact: true })).toBeVisible();
  }
});

test("search is a button on Home, left of Plan my day, now that no page has a search bar", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const main = page.locator("#main-content");
  const search = main.getByRole("button", { name: "Search", exact: true });
  const plan = main.getByRole("link", { name: "Plan my day" });
  await expect(plan).toBeVisible();
  if (isMobile) {
    // A phone's top bar has it (#779), so Home has no second one (#780).
    await expect(search).toHaveCount(0);
  } else {
    // To the left of Plan my day, and as tall (#410).
    const [searchBox, planBox] = [(await search.boundingBox())!, (await plan.boundingBox())!];
    expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(planBox.x);
    expect(Math.abs(searchBox.height - planBox.height)).toBeLessThan(1);
    await search.click();
    await expect(page.getByPlaceholder("Search or run a command...")).toBeFocused();
    await page.keyboard.press("Escape");
  }

  await page.goto("/tasks");
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
  await expect(page.getByText("Search or run a command")).toHaveCount(0);
  if (isMobile) {
    // A phone's top bar has search on every page (#779).
    await page.getByRole("banner").getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByPlaceholder("Search or run a command...")).toBeFocused();
  } else {
    // Desktop has no bar above the page; Ctrl+K still opens search from anywhere.
    await expect(page.getByRole("banner")).toHaveCount(0);
    await openSearchWithShortcut(page);
  }
});

test("quick add puts a task in Focus; completing it can be undone", async ({ page }) => {
  const title = uniqueName("Quick task");
  await continueAsGuest(page);
  const focus = page.locator("section").filter({ has: page.getByRole("heading", { name: "Focus", exact: true }) });

  await page.getByLabel("Add a task").fill(title);
  await page.getByLabel("Add a task").press("Enter");
  await expect(page.getByText("Task added")).toBeVisible();
  await expect(focus.getByRole("link", { name: title })).toBeVisible();
  await expect(page.getByLabel("Add a task")).toHaveValue("");
  // Activity says who did it (DES-11).
  const activity = page.locator("section").filter({ has: page.getByRole("heading", { name: "Activity" }) });
  await expect(activity).toContainText(`You created the task “${title}”`);

  await focus.getByRole("button", { name: `Complete ${title}` }).click();
  await expect(focus.getByRole("link", { name: title })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Done this week: 1" })).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(focus.getByRole("link", { name: title })).toBeVisible();
  await expect(page.getByRole("group", { name: "Done this week: 0" })).toBeVisible();
});

test("Focus orders overdue work first and project health flags it", async ({ page }) => {
  // An account: it makes more projects than a guest workspace holds (#458).
  await signUpAndLogIn(page, "Focus order");
  const late = uniqueName("Late task");
  const later = uniqueName("Later task");
  const project = (await (
    await page.request.post("/api/projects", { data: { name: uniqueName("Health project") } })
  ).json()) as { id: string; name: string };
  const idle = (await (
    await page.request.post("/api/projects", { data: { name: uniqueName("Idle project") } })
  ).json()) as { id: string; name: string };

  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  for (const data of [
    { title: later, dueDate: day(3), priority: "HIGH" },
    { title: late, dueDate: day(-2), priority: "LOW", projectId: project.id },
    { title: uniqueName("Waiting task"), projectId: idle.id },
  ]) {
    expect((await page.request.post("/api/tasks", { data })).ok()).toBe(true);
  }

  await page.reload();
  const focus = page.locator("section").filter({ has: page.getByRole("heading", { name: "Focus", exact: true }) });
  await expect(focus.getByRole("listitem").first()).toContainText(late);
  await expect(focus.getByRole("listitem").first()).toContainText("2 days late");
  await expect(page.getByRole("group", { name: "Overdue: 1" })).toBeVisible();

  await expect(focus.getByRole("link", { name: "View all tasks" })).toHaveAttribute("href", "/tasks");

  const projects = page.locator("section").filter({ has: page.getByRole("heading", { name: "Projects", exact: true }) });
  await expect(projects.getByRole("link", { name: "View all projects" })).toHaveAttribute("href", "/projects");
  const row = projects.getByRole("listitem").filter({ hasText: project.name });
  await expect(row).toContainText("At risk");
  await expect(row).toContainText("1 overdue");
  await expect(row.getByRole("list", { name: `${project.name} members` }).getByTitle("You")).toBeVisible();
  // Nothing done or in progress reads "Not started", not "On track" (DES-11).
  const idleRow = projects.getByRole("listitem").filter({ hasText: idle.name });
  await expect(idleRow).toContainText("Not started");
  await expect(idleRow).toContainText("1 task, none started");

  // A chat nobody else can read stays off Home: Team chat is for shared projects.
  expect((await page.request.post(`/api/projects/${project.id}/comments`, { data: { message: "Note to self" } })).status()).toBe(201);
  await page.reload();
  await expect(focus).toBeVisible();
  await expect(page.getByRole("heading", { name: "Team chat" })).toHaveCount(0);
});

test("a teammate's message shows in Team chat with an unread mark, and Activity names them", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const owner = await signUpAndLogIn(page, "E2E home owner");
  const projectName = uniqueName("Team home");
  const project = (await (await page.request.post("/api/projects", { data: { name: projectName } })).json()) as { id: string };
  const taskTitle = uniqueName("Shared task");
  expect((await page.request.post("/api/tasks", { data: { title: taskTitle, projectId: project.id } })).ok()).toBe(true);

  const memberContext = await browser.newContext({ baseURL });
  const member = await memberContext.newPage();
  try {
    const { email } = await signUpAndLogIn(member, "E2E home member");
    expect((await page.request.post(`/api/projects/${project.id}/invitations`, { data: { email, role: "EDITOR" } })).status()).toBe(201);
    const invitations = (await (await member.request.get("/api/project-invitations")).json()) as { id: string; project: { id: string } }[];
    const invitation = invitations.find((item) => item.project.id === project.id)!;
    expect((await member.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
    const message = `${uniqueName("Ready for review")}: the hero copy, the pricing table and the signup flow all changed today`;
    expect((await page.request.post(`/api/projects/${project.id}/comments`, { data: { message } })).status()).toBe(201);

    await member.goto("/");
    const chat = member.locator("section").filter({ has: member.getByRole("heading", { name: "Team chat" }) });
    const row = chat.getByRole("link", { name: new RegExp(projectName) });
    await expect(row).toContainText(message);
    await expect(row).toContainText("1 unread message");
    await expect(chat.getByRole("link", { name: "View all chats" })).toHaveAttribute("href", "/chats");
    // A long message is cut short inside the card; it doesn't push the time and the count past its edge.
    const card = (await chat.boundingBox())!;
    const link = (await row.boundingBox())!;
    expect(link.x + link.width).toBeLessThanOrEqual(card.x + card.width);

    // The project's avatars name both people, and Activity says who did what.
    const projects = member.locator("section").filter({ has: member.getByRole("heading", { name: "Projects", exact: true }) });
    const people = projects.getByRole("list", { name: `${projectName} members` });
    await expect(people.getByRole("listitem")).toHaveCount(2);
    await expect(people.getByTitle(owner.name)).toBeVisible();
    await expect(people.getByTitle("You")).toBeVisible();
    const activity = member.locator("section").filter({ has: member.getByRole("heading", { name: "Activity" }) });
    await expect(activity).toContainText(`${owner.name} created the task “${taskTitle}”`);

    for (const theme of ["light", "dark"]) {
      await member.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
      await member.reload();
      await expect(row).toBeVisible();
      const results = await new AxeBuilder({ page: member }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`), `Home with Team chat (${theme})`).toEqual([]);
    }

    // The row opens that chat, which marks it read.
    await row.click();
    await expect(member).toHaveURL(new RegExp(`/chats\\?project=${project.id}$`));
    await member.goto("/");
    await expect(row).toContainText(message);
    await expect(row).not.toContainText("unread");
  } finally {
    await memberContext.close();
  }
});

/*
 * On a phone Home starts with a row for the day, the Android app's own (#780, SamuelPinoP/Multi#898): the date, what's
 * due, and Plan my day. The browser runs where it's midday, so "today" stays the same while a test runs.
 */
test.describe("Home on a phone starts with your day", () => {
  const timezoneId = middayTimeZone();
  test.use({ timezoneId });
  test.skip(({ isMobile }) => !isMobile, "Computers keep the greeting.");

  const row = (page: Page) => page.locator("#main-content header");
  const today = (page: Page) =>
    page.evaluate(() => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" }).format(new Date()));

  async function signUp(page: Page) {
    await signUpAndLogIn(page, "Day row", { name: "Ana Ruiz" });
    // From here on the server knows which day it is for the browser.
    await expect
      .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "tz")?.value)
      .toBe(encodeURIComponent(timezoneId));
  }

  /** Adds `count` tasks due `days` from today, and shows Home with them. */
  async function addTasks(page: Page, count: number, days: number) {
    const dueDate = await page.evaluate((offset) => {
      const date = new Date();
      date.setDate(date.getDate() + offset);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    }, days);
    for (let index = 0; index < count; index += 1) {
      expect((await page.request.post("/api/tasks", { data: { title: uniqueName("Due task"), dueDate } })).ok()).toBe(true);
    }
  }

  /** Where the row's parts are on the screen, and whether any word in it is cut. */
  function measure(page: Page) {
    return row(page).evaluate((header) => {
      const box = (element: Element) => {
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return { left, right, top, bottom, width, height };
      };
      const [day, summary, plan] = ["h1", "h1 + p", "a"].map((part) => header.querySelector<HTMLElement>(part)!);
      const middle = { x: (box(plan).left + box(plan).right) / 2, y: (box(plan).top + box(plan).bottom) / 2 };
      const hits = (dx: number, dy: number) => plan.contains(document.elementFromPoint(middle.x + dx, middle.y + dy));
      return {
        row: box(header),
        day: box(day),
        summary: box(summary),
        plan: box(plan),
        firstCard: box(document.querySelector('[aria-label="Now and next"]')!),
        whole: [day, summary, plan].every((part) => part.scrollWidth <= part.clientWidth),
        /** A tap up to 22 px from the button's middle opens it, so 44 px each way. */
        fingerSized: hits(-21.9, 0) && hits(21.9, 0) && hits(0, -21.9) && hits(0, 21.9),
        /** How far the page can be scrolled sideways. */
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
  }

  test("in one row of 48 px at 360, 384 and 412 px wide, with a long summary too", async ({ page }) => {
    await signUp(page);
    const day = await today(page);
    const plan = row(page).getByRole("link", { name: "Plan my day", exact: true });

    for (const { summary, due = 0, overdue = 0 } of [
      { summary: "Nothing is due today." },
      { summary: "1 task due today.", due: 1 },
      { summary: "3 tasks due today and 12 overdue.", due: 2, overdue: 12 },
    ]) {
      await addTasks(page, due, 0);
      await addTasks(page, overdue, -3);
      await page.reload();
      for (const width of [360, 384, 412]) {
        await test.step(`${width} px: ${summary}`, async () => {
          await page.setViewportSize({ width, height: 800 });
          // The date is the page's heading, with what's due under it and nothing above it.
          await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(day);
          await expect(row(page).getByText(summary, { exact: true })).toBeVisible();
          await expect(page.getByText(/^Good (morning|afternoon|evening)/)).toBeHidden();
          await expect(page.getByRole("button", { name: "Search", exact: true })).toHaveCount(1);

          const at = await measure(page);
          expect(at.row.height, "the row's height").toBeLessThanOrEqual(48);
          expect(at.firstCard.top, "where the first card starts").toBeLessThanOrEqual(125);
          // Each line is one line, and whole: 20 px text on 26, and 14 on 20.
          expect([at.day.height, at.summary.height]).toEqual([26, 20]);
          expect(at.whole, "every word is whole").toBe(true);
          // Plan my day ends where the cards do, and a long summary leaves it room for "Plan".
          expect(at.plan.right).toBeCloseTo(at.firstCard.right, 1);
          expect(at.plan.left).toBeGreaterThanOrEqual(at.summary.right);
          expect(at.fingerSized, "Plan my day is 44 px for a finger").toBe(true);
          await expect(plan).toBeVisible();
          const shortened = (await plan.getByText("my day", { exact: true }).boundingBox())!.width <= 1;
          expect(shortened, "it says only Plan").toBe(overdue > 0 && width < 412);
        });
      }
    }

    // What's overdue is in red, and everything in the row can be read, in light and dark.
    for (const [theme, red] of [["light", "rgb(179, 54, 31)"], ["dark", "rgb(240, 139, 117)"]]) {
      await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
      await page.reload();
      await expect(row(page).getByText("12 overdue", { exact: true })).toHaveCSS("color", red);
      const results = await new AxeBuilder({ page }).include("#main-content header").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`), `the row (${theme})`).toEqual([]);
    }

    await plan.click();
    await expect(page).toHaveURL(/\/planner$/);
  });

  test("on a 320 px screen nothing in the row is cut or covered, at every text size", async ({ page }) => {
    await signUp(page);
    await addTasks(page, 3, 0);
    await addTasks(page, 12, -3);
    await page.setViewportSize({ width: 320, height: 640 });

    for (const { id, name: size } of TEXT_SIZES) {
      await page.evaluate((value) => localStorage.setItem("ai-multi-text-size", value), id);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-text-size", id);
      await expect(row(page).getByText("3 tasks due today and 12 overdue.", { exact: true })).toBeVisible();

      const at = await measure(page);
      expect(at.whole, `${size}: every word is whole`).toBe(true);
      expect(at.sideways, `${size}: the page fits the screen`).toBe(0);
      expect(Math.max(at.day.right, at.summary.right), `${size}: the words end before the button`).toBeLessThanOrEqual(at.plan.left);
      expect(at.plan.right, `${size}: the button ends where the cards do`).toBeCloseTo(at.firstCard.right, 1);
      expect(at.fingerSized, `${size}: the button is 44 px for a finger`).toBe(true);
      expect(at.summary.bottom, `${size}: the first card is under the words`).toBeLessThan(at.firstCard.top);
    }
  });

  test("as long as the bar with search is at the top; wider, Home keeps its greeting", async ({ page }) => {
    await signUp(page);
    await page.reload();
    const heading = page.getByRole("heading", { level: 1 });
    const search = page.locator("#main-content").getByRole("button", { name: "Search", exact: true });

    await page.setViewportSize({ width: 1023, height: 800 });
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(heading).toHaveAccessibleName(await today(page));
    await expect(search).toHaveCount(0);

    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(heading).toHaveAccessibleName("Good afternoon, Ana");
    await expect(search).toBeVisible();
  });
});

// DES-10: the band compares event times with the user's wall clock. The browser
// runs in a zone where it is midday right now, so the events below stay on one
// day whatever the time in UTC. CI runs the server in UTC.
test.describe("Now and next", () => {
  const timezoneId = middayTimeZone();
  test.use({ timezoneId });

  /** As a guest, or with an account: a guest's workspace holds only two events. */
  async function signIn(page: Page, { account = false } = {}) {
    await (account ? signUpAndLogIn(page, "Now and next") : continueAsGuest(page));
    await expect
      .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "tz")?.value)
      .toBe(encodeURIComponent(timezoneId));
  }

  /** The browser's date `days` from today, and its wall-clock time `minutes` from now, as the forms take them. */
  async function wallClock(page: Page, days: number, minutes: number[] = []) {
    return page.evaluate(
      ({ days, minutes }) => {
        const pad = (value: number) => String(value).padStart(2, "0");
        const now = new Date();
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
        return {
          date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
          times: minutes.map((offset) => {
            const at = new Date(now.getTime() + offset * 60_000);
            return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
          }),
        };
      },
      { days, minutes },
    );
  }

  test("shows the event under way, the next event, and a task to start", async ({ page }) => {
    test.info().annotations.push({ type: "time zone", description: timezoneId });
    const review = uniqueName("Design review");
    const standup = uniqueName("Standup");
    const task = uniqueName("Ship the report");
    await signIn(page);

    const {
      date,
      times: [start, end, nextStart, nextEnd],
    } = await wallClock(page, 0, [-30, 30, 90, 105]);
    for (const data of [
      { title: review, startDate: date, startTime: start, endDate: "", endTime: end, recurrence: "NONE" },
      { title: standup, startDate: date, startTime: nextStart, endDate: "", endTime: nextEnd, recurrence: "NONE" },
    ]) {
      expect((await page.request.post("/api/events", { data })).ok()).toBe(true);
    }
    expect((await page.request.post("/api/tasks", { data: { title: task, dueDate: date, priority: "HIGH" } })).ok()).toBe(true);

    await page.reload();
    const band = page.getByRole("region", { name: "Now and next" });
    await expect(band.getByRole("link", { name: review })).toBeVisible();
    await expect(band.getByRole("progressbar", { name: `${review} progress` })).toBeVisible();
    await expect(band).toContainText(/\d+ min left · until/);
    await expect(band.getByRole("link", { name: standup })).toBeVisible();
    await expect(band).toContainText(/in 1 h \d+ min/);
    await expect(band).toContainText(task);

    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
      await page.reload();
      await expect(band.getByRole("button", { name: `Start ${task}` })).toBeVisible();
      const results = await new AxeBuilder({ page }).include('[aria-label="Now and next"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`), `the band (${theme})`).toEqual([]);
    }

    // Start marks the task In progress and opens it.
    await band.getByRole("button", { name: `Start ${task}` }).click();
    await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
    await expect(page.getByText("Task started")).toBeVisible();
    await expect(page.getByRole("button", { name: "Status: In progress" })).toBeVisible();
  });

  test("with nothing under way, Now shows the top Focus task and Next points to the calendar", async ({ page }) => {
    test.info().annotations.push({ type: "time zone", description: timezoneId });
    const late = uniqueName("Late report");
    const later = uniqueName("Call the venue");
    await signIn(page);

    const { date: yesterday } = await wallClock(page, -1);
    const { date: today } = await wallClock(page, 0);
    for (const data of [
      { title: late, dueDate: yesterday, priority: "LOW" },
      { title: later, dueDate: today },
    ]) {
      expect((await page.request.post("/api/tasks", { data })).ok()).toBe(true);
    }

    await page.reload();
    const band = page.getByRole("region", { name: "Now and next" });
    await expect(band.getByRole("link", { name: late })).toBeVisible();
    await expect(band).toContainText("Top of your list · Yesterday");
    await expect(band).toContainText("No events today");
    await expect(band.getByRole("link", { name: "Open calendar" })).toHaveAttribute("href", "/events/calendar");
    // Suggested next skips the task Now already shows.
    await expect(band.getByRole("button", { name: `Start ${later}` })).toBeVisible();
    await expect(band.getByRole("button", { name: `Start ${late}` })).toHaveCount(0);
  });

  /** Adds an event today for each title, at its start time, or all day when that's "". It's midday now. */
  async function addEvents(page: Page, starts: Record<string, string>) {
    const { date } = await wallClock(page, 0);
    for (const [title, startTime] of Object.entries(starts)) {
      const data = { title, startDate: date, startTime, endDate: "", endTime: "", recurrence: "NONE" };
      expect((await page.request.post("/api/events", { data })).ok()).toBe(true);
    }
  }

  test("Next also shows the event after it, and each opens its own (#801)", async ({ page }) => {
    test.info().annotations.push({ type: "time zone", description: timezoneId });
    await signIn(page, { account: true });
    const band = page.getByRole("region", { name: "Now and next" });
    const next = band.getByRole("link", { name: "Planning", exact: true });
    const then = band.getByRole("link", { name: /^Then / });

    // One event left, and another that lasts all day: nothing comes after it.
    await addEvents(page, { Planning: "14:00", "Team offsite": "" });
    await page.reload();
    await expect(next).toBeVisible();
    await expect(then).toHaveCount(0);

    // Of two more, the first to start.
    await addEvents(page, { Dinner: "19:00", Dentist: "15:00" });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
      await page.reload();
      await expect(next).toBeVisible();
      await expect(band).toContainText(/2:00 PM · in (1 h )?\d+ min/);
      await expect(then).toHaveAccessibleName("Then Dentist, 3:00 PM");
      await expectAccessible(page, `Home with two events left (${theme})`, '[aria-label="Now and next"]');
    }

    for (const [link, title] of [[then, "Dentist"], [next, "Planning"]] as const) {
      await link.click();
      await expect(page.getByRole("dialog", { name: "Edit event" }).getByLabel("Title")).toHaveValue(title);
      await page.goto("/");
    }
  });

  test("the event after Next: a long title is cut, never its time, and a wide screen's band stays as tall (#801)", async ({ page, isMobile }) => {
    test.info().annotations.push({ type: "time zone", description: timezoneId });
    await signIn(page, { account: true });
    const { date } = await wallClock(page, 0);
    // One task for Now and one for Suggested next, whose buttons make it the tallest part.
    for (const title of ["Ship the report", "Call the venue"]) {
      expect((await page.request.post("/api/tasks", { data: { title, dueDate: date } })).ok()).toBe(true);
    }
    const band = page.getByRole("region", { name: "Now and next" });
    const height = async () => (await band.boundingBox())!.height;

    await addEvents(page, { Planning: "14:00" });
    await page.reload();
    await expect(band.getByRole("button", { name: /^Start / })).toBeVisible();
    const usual = await height();
    await addEvents(page, { "Customer interview with the whole research team": "15:00" });

    // Where a phone's line is too narrow to read a title beside a time, the time goes under it.
    for (const { width, size, under } of isMobile
      ? [
          { width: 412, size: "default", under: false },
          { width: 384, size: "default", under: false },
          { width: 320, size: "default", under: true },
          { width: 412, size: "larger", under: true },
        ]
      : [
          { width: 1280, size: "default", under: false },
          { width: 1280, size: "larger", under: false },
        ]) {
      const state = `${width} px, ${size} text`;
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((value) => localStorage.setItem("ai-multi-text-size", value), size);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-text-size", size);
      const then = band.getByRole("link", { name: "Then Customer interview with the whole research team, 3:00 PM" });
      await expect(then).toBeVisible();

      const line = await then.evaluate((link) => {
        const [title, time] = [...link.children] as HTMLElement[];
        const part = link.parentElement!;
        const [all, name, at, around] = [link, title, time, part].map((element) => element.getBoundingClientRect());
        const opens = (x: number, y: number) => link.contains(document.elementFromPoint(x, y));
        return {
          rowsOfTitle: Math.round(name.height / parseFloat(getComputedStyle(title).lineHeight)),
          titleCut: title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight,
          timeUnder: at.top >= name.bottom - 1,
          timeWhole: at.left >= all.left - 1 && at.right <= all.right + 1 && time.scrollWidth <= time.clientWidth + 1,
          partsAsTall: [...part.parentElement!.children].every((other) => Math.abs(other.getBoundingClientRect().height - around.height) < 1),
          /** A finger opens it at the part's edges too. */
          tappedAtEdges: opens(around.left + 1, all.bottom + 4) && opens(around.right - 1, all.bottom + 4),
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(line, state).toEqual({
        rowsOfTitle: under ? 2 : 1,
        titleCut: true,
        timeUnder: under,
        timeWhole: true,
        partsAsTall: !isMobile,
        tappedAtEdges: isMobile,
        sideways: 0,
      });
      if (!isMobile && size === "default") expect(await height(), state).toBeCloseTo(usual, 0);
    }
  });
});
