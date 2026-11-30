import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";

// comeBack() moves the clock half a minute on. Past midnight, Events would move today's event into
// Past and Calendar could turn to a month without it (#615), so the browser runs where it's midday
// and the changes take today's date from the page.
test.use({ timezoneId: middayTimeZone() });

/** Half a minute away (say, on the phone), then the window gets focus again. */
async function comeBack(page: Page) {
  await page.clock.fastForward(31_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/** The page's date `daysFromToday` days on, as a date input takes it. */
function dateInputValue(page: Page, daysFromToday: number) {
  return page.evaluate((days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }, daysFromToday);
}

async function ok<T = { id: string }>(request: Promise<APIResponse>) {
  const response = await request;
  expect(response.ok(), `${response.url()} -> ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function createEvent(page: Page, title: string) {
  const startDate = await dateInputValue(page, 0);
  return ok(page.request.post("/api/events", { data: { title, startDate, startTime: "09:00", endDate: "", endTime: "", recurrence: "NONE" } }));
}

// Each page, and a change made through the API, as another device would.
const pages: { name: string; path: string; change: (page: Page, title: string) => Promise<unknown> }[] = [
  { name: "Tasks", path: "/tasks", change: (page, title) => ok(page.request.post("/api/tasks", { data: { title } })) },
  { name: "Events", path: "/events", change: createEvent },
  { name: "Calendar", path: "/events/calendar", change: createEvent },
  {
    name: "Goals",
    path: "/goals",
    change: async (page, title) => {
      const { week } = await ok<{ week: { key: string } }>(page.request.get("/api/goals"));
      return ok(page.request.post("/api/goals", { data: { title, targetWeek: week.key } }));
    },
  },
  {
    name: "Roadmap",
    path: "/roadmap",
    change: async (page, title) => ok(page.request.post("/api/tasks", { data: { title, dueDate: await dateInputValue(page, 1) } })),
  },
  {
    name: "Trash",
    path: "/trash",
    change: async (page, title) => {
      const note = await ok(page.request.post("/api/notes", { data: { title, content: "" } }));
      return ok(page.request.delete(`/api/notes/${note.id}`));
    },
  },
];

for (const { name, path, change } of pages) {
  test(`${name} shows a change made on another device when you come back`, async ({ page }) => {
    await signUpAndLogIn(page, `E2E ${name}`);
    await page.clock.install();
    await page.goto(path);
    await page.waitForLoadState("networkidle");

    const title = uniqueName(`${name} from elsewhere`);
    await change(page, title);
    await expect(page.getByText(title)).toHaveCount(0);
    await comeBack(page);
    // Some pages also keep a hidden copy, such as the calendar's day previews.
    await expect(page.getByText(title).filter({ visible: true }).first()).toBeVisible();
  });
}

test("Notes shows a note added elsewhere and keeps what's typed in the open note", async ({ page }) => {
  await signUpAndLogIn(page, "E2E Notes");
  const open = uniqueName("Open note");
  await ok(page.request.post("/api/notes", { data: { title: open, content: "Saved earlier" } }));
  await page.clock.install();
  await page.goto("/notes");
  await page.getByRole("button", { name: open }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Note", { exact: true }).fill("Typed just now");

  const other = uniqueName("Note from elsewhere");
  await ok(page.request.post("/api/notes", { data: { title: other, content: "" } }));
  await comeBack(page);
  await expect(editor.getByLabel("Note", { exact: true })).toHaveValue("Typed just now");
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: other })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ has: page.getByRole("button", { name: open }) })).toContainText("Typed just now");
});

test("coming back while offline waits for the connection", async ({ page }) => {
  await signUpAndLogIn(page, "E2E offline");
  await page.clock.install();
  await page.goto("/tasks");
  await page.waitForLoadState("networkidle");
  const title = uniqueName("Task added while offline");
  await ok(page.request.post("/api/tasks", { data: { title } }));

  const taskRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/tasks") taskRequests.push(request.url());
  });
  await page.context().setOffline(true);
  await comeBack(page);
  // A refresh would start at once; give it a moment to show up if it did.
  await page.waitForTimeout(500);
  expect(taskRequests).toEqual([]);

  await page.context().setOffline(false);
  await expect(page.getByText(title)).toBeVisible();
});
