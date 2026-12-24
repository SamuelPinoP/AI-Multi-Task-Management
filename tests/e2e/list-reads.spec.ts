import { expect, test } from "@playwright/test";
import { middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";
import { startServer, tapDatabase } from "./own-server";

// What the database sends for each list of tasks (#768). The free plan sends 5 GB a month, and lists that read whole
// descriptions could use that up without the browser ever getting them, so no check in a page sees it. This one starts a
// second server on the same build and database, with a wire of its own in between that keeps what comes through.

test.skip(process.env.E2E_SERVER_MODE !== "start", "Two dev servers can't share a folder.");

// The day's tasks are on Today and the Calendar, so the browser runs where it's midday.
test.use({ timezoneId: middayTimeZone() });

let database: Awaited<ReturnType<typeof tapDatabase>>;
let server: Awaited<ReturnType<typeof startServer>>;

test.beforeAll(async () => {
  database = await tapDatabase();
  server = await startServer(database.url);
});

test.afterAll(async () => {
  await server?.stop();
  database?.close();
});

test("no list of tasks reads their whole descriptions, nor tasks it doesn't show", async ({ page }) => {
  test.setTimeout(120_000);
  // The account and its tasks come from the main server, and its cookie opens both.
  await signUpAndLogIn(page, "List reader");
  const create = async (url: string, data: Record<string, unknown>) => {
    const response = await page.request.post(url, { data });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const [title, undated, start, end] = ["Due today", "No due date", "Starting", "Ending"].map(uniqueName);
  const { id: projectId } = await create("/api/projects", { name: uniqueName("List reads") });
  const dueDate = await page.evaluate(() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  const task = await create("/api/tasks", { title, projectId, dueDate, description: `${start} ${"and so on, for a long while. ".repeat(200)}${end}` });
  const other = await create("/api/tasks", { title: undated, projectId });

  /** What the database sends of the two tasks until the page shows the first and is quiet. */
  const read = async (act: () => Promise<unknown>, shown = page.getByText(title)) => {
    database.forget();
    await act();
    await expect(shown.filter({ visible: true }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(database.sent(title), `the task came through the tap for ${page.url()}`).toBe(true);
    return { description: database.sent(end) ? "whole" : database.sent(start) ? "start" : "none", undated: database.sent(undated) };
  };
  const open = (url: string) => () => page.goto(`${server.origin}${url}`);
  const titleField = page.getByRole("textbox", { name: "Title", exact: true });

  // Its own page reads all of it, which shows that the tap hears a whole description.
  expect(await read(open(`/tasks/${task.id}`), titleField)).toMatchObject({ description: "whole" });

  const lists: Record<string, Awaited<ReturnType<typeof read>>> = {
    Tasks: await read(open("/tasks")),
    Boards: await read(open("/board")),
    "A project's board": await read(open(`/projects/${projectId}/board`)),
    "A project's page": await read(open(`/projects/${projectId}`)),
    Calendar: await read(open("/events/calendar")),
    "Calendar, opened for a task": await read(open(`/events/calendar?task=${other.id}`)),
    Events: await read(open("/events")),
    Roadmap: await read(open("/roadmap")),
    Today: await read(open("/today")),
    Home: await read(open("/")),
  };
  // Its field takes typing once the page listens.
  await open(`/tasks/${other.id}`)();
  await expect(titleField).toBeEditable();
  await page.waitForLoadState("networkidle");
  lists["A task's blockers to choose from"] = await read(() => page.getByRole("button", { name: "Add a task", exact: true }).click(), page.getByRole("option", { name: title }));

  expect(lists).toEqual({
    Tasks: { description: "start", undated: true },
    Boards: { description: "start", undated: true },
    "A project's board": { description: "start", undated: true },
    "A project's page": { description: "start", undated: true },
    Calendar: { description: "none", undated: false },
    "Calendar, opened for a task": { description: "none", undated: true },
    Events: { description: "none", undated: false },
    Roadmap: { description: "none", undated: false },
    Today: { description: "none", undated: true },
    Home: { description: "none", undated: true },
    "A task's blockers to choose from": { description: "none", undated: true },
  });
});
