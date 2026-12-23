import { expect, test, type Browser, type Page } from "@playwright/test";
import { previewOf } from "../../src/lib/task-preview";
import { addEditor, middayTimeZone, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

// Lists read the start of a task's description, or none of it (#768): only the task's own page has it whole. So a list
// saves a task without it, and a search in one asks the server. list-reads.spec.ts checks what the database sends.

// Some of these tasks are due today, so the browser runs where it's midday.
test.use({ timezoneId: middayTimeZone() });

type Task = { id: string; title: string };

/** Longer than any list shows, with marks, line ends and last spaces that a save could tidy away. */
const LONG = `## Summary\n\n${"Every word of this stays as it was written. ".repeat(40)}\n\n## Notes\r\n\r\n- [ ] **One** thing\n- [x] Another   \n\nThe last words.  \n`;

/** Today's date where the browser is, or the one `days` on, as the API takes it. */
function dateInputValue(page: Page, days = 0) {
  return page.evaluate((add) => {
    const date = new Date();
    date.setDate(date.getDate() + add);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }, days);
}

async function create<T = Task>(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(path, { data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as T;
}

/** A task with exactly this description: the API would trim it. */
async function taskWith(page: Page, description: string, fields: Record<string, unknown> = {}) {
  const task = await create(page, "/api/tasks", { title: uniqueName("Described"), ...fields });
  await queryDatabase(`UPDATE "Task" SET description = $1 WHERE id = $2`, [description, task.id]);
  return task;
}

/** A task as the database has it. */
async function saved(id: string) {
  const { rows } = await queryDatabase<{ status: string; due: string | null; assignee: string | null; description: string | null }>(
    `SELECT status, to_char("dueDate", 'YYYY-MM-DD') AS due, (SELECT name FROM "ProjectMember" WHERE id = "assigneeId") AS assignee, description FROM "Task" WHERE id = $1`,
    [id],
  );
  return rows[0];
}

const card = (page: Page, title: string) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });

/** Every list a task can be changed from, but the Roadmap, whose Mark Done saves nothing (#738). */
const changes: {
  from: string;
  path: (ids: { project: string; task: string }) => string;
  /** Off for a task without a due date; the others are due today. */
  due?: boolean;
  /** What else has to be there. */
  before?: (page: Page, project: string, browser: Browser) => Promise<unknown>;
  change: (page: Page, task: Task) => Promise<unknown>;
  expected: (page: Page) => Promise<Record<string, unknown>>;
}[] = [
  {
    from: "Tasks",
    path: () => "/tasks",
    change: (page, { title }) => page.getByRole("button", { name: `Mark done: ${title}` }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "Tasks, with the bar for several",
    path: () => "/tasks",
    change: async (page, { title }) => {
      await page.getByRole("checkbox", { name: `Select ${title}` }).click();
      await page.getByRole("toolbar", { name: "Selected tasks" }).getByRole("button", { name: "Due date" }).click();
      await page.getByRole("button", { name: /^Tomorrow/ }).click();
    },
    expected: async (page) => ({ due: await dateInputValue(page, 1) }),
  },
  {
    from: "a project's page",
    path: ({ project }) => `/projects/${project}`,
    before: async (page, project, browser) => (await addEditor(browser, page, project, "Assignee")).context().close(),
    change: (page, { title }) => card(page, title).getByLabel("Assignee").selectOption({ index: 1 }),
    expected: async () => ({ assignee: expect.stringMatching(/^Assignee /) }),
  },
  {
    from: "a project's board",
    path: ({ project }) => `/projects/${project}/board`,
    change: (page, { title }) => card(page, title).getByRole("button", { name: "Move to In Progress" }).click(),
    expected: async () => ({ status: "IN_PROGRESS" }),
  },
  {
    from: "Boards",
    path: () => "/board",
    change: (page, { title }) => card(page, title).getByRole("button", { name: "Move to Done" }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "Today",
    path: () => "/today",
    change: (page, { title }) => page.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: "Mark done" }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "Home",
    path: () => "/",
    change: (page, { title }) => page.getByRole("button", { name: `Complete ${title}` }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "Home's Suggested next",
    path: () => "/",
    // This one is what to do now, so the other is suggested next.
    before: async (page) => create(page, "/api/tasks", { title: uniqueName("Now"), priority: "URGENT", dueDate: await dateInputValue(page, -1) }),
    change: (page, { title }) => page.getByRole("button", { name: `Start ${title}` }).click(),
    expected: async () => ({ status: "IN_PROGRESS" }),
  },
  {
    from: "Events",
    path: () => "/events",
    change: (page, { title }) => page.getByRole("checkbox", { name: `Done: ${title}` }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "the Calendar",
    path: ({ task }) => `/events/calendar?task=${task}`,
    change: (page, { title }) => page.getByRole("dialog").getByRole("button", { name: `Mark done: ${title}` }).click(),
    expected: async () => ({ status: "DONE" }),
  },
  {
    from: "the Calendar, by picking its first day",
    path: ({ task }) => `/events/calendar?task=${task}`,
    due: false,
    change: async (page) => {
      // Before the task is here, a click on a day opens the day.
      await expect(page.getByText("Pick a day below to set one.")).toBeVisible();
      await page.getByRole("button", { name: /, today, / }).click();
    },
    expected: async (page) => ({ due: await dateInputValue(page) }),
  },
];

for (const { from, path, due = true, before, change, expected } of changes) {
  test(`a change from ${from} leaves the task's description as it was, to the last character`, async ({ page, browser }) => {
    await signUpAndLogIn(page, "Describer");
    const { id: project } = await create<{ id: string }>(page, "/api/projects", { name: uniqueName("Descriptions") });
    const task = await taskWith(page, LONG, { projectId: project, ...(due ? { dueDate: await dateInputValue(page) } : {}) });
    await before?.(page, project, browser);

    await page.goto(path({ project, task: task.id }));
    await change(page, task);
    await expect.poll(() => saved(task.id)).toMatchObject(await expected(page));
    expect((await saved(task.id)).description).toBe(LONG);
  });
}

test("a project's page and the boards cut a long description, and the task's own page shows and edits all of it", async ({ page }) => {
  await signUpAndLogIn(page, "Reader");
  const { id: project } = await create<{ id: string }>(page, "/api/projects", { name: uniqueName("Descriptions") });
  const text = Array.from({ length: 300 }, (_, index) => `word${index}`).join(" ");
  const plain = await taskWith(page, text, { projectId: project });
  const short = await taskWith(page, "Ring *Ana*\nabout the keys", { projectId: project });
  const sectioned = await taskWith(page, `## Summary\n\n**Pack** ${text}`, { projectId: project });

  for (const path of [`/projects/${project}`, `/projects/${project}/board`, "/board"]) {
    await page.goto(path);
    const shown = card(page, plain.title).getByRole("paragraph").filter({ hasText: "word0" });
    await expect(shown, path).toHaveText(/^word0 word1 .* word\d+…$/);
    const cut = (await shown.textContent())!;
    expect(cut.length, path).toBeGreaterThan(180);
    expect(cut.length, path).toBeLessThanOrEqual(200);
    expect(text.startsWith(`${cut.slice(0, -1)} `), `${path} cuts it at a word: ${cut}`).toBe(true);
    // As they showed before: a short one whole, and one in sections by its first text.
    await expect(card(page, short.title), path).toContainText("Ring *Ana* about the keys");
    await expect(card(page, sectioned.title).getByRole("paragraph").filter({ hasText: "word0" }), path).toHaveText(/^Pack word0 word1 .* word\d+…$/);
  }

  // Tasks shows the same words beside the title.
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name: plain.title, exact: true })).toHaveAccessibleDescription(/^word0 word1 .* word\d+…$/);
  await expect(page.getByRole("button", { name: sectioned.title, exact: true })).toHaveAccessibleDescription(/^Pack word0 word1 .* word\d+…$/);

  await page.goto(`/tasks/${plain.id}`);
  const field = page.locator("#main-content").getByRole("textbox", { name: "Description", exact: true });
  await expect(field).toHaveValue(text);
  await field.fill(`${text} and one more`);
  await field.blur();
  await expect.poll(async () => (await saved(plain.id)).description).toBe(`${text} and one more`);
});

test("a search on Tasks and Events finds words at the end of a long description, as they're typed", async ({ page }) => {
  await signUpAndLogIn(page, "Searcher");
  const dueDate = await dateInputValue(page, 1);
  const last = uniqueName("Ending");
  const found = await taskWith(page, `${"Nothing to see here. ".repeat(60)}\n\n${last}: 100%_sure`, { dueDate });
  // To the database's search, % and _ stand for any text: this one must not match them.
  const other = await taskWith(page, "Of 100 people, all are sure.", { dueDate });

  for (const [path, box, shown] of [
    ["/tasks", "Search tasks", (title: string) => page.getByRole("button", { name: title, exact: true })],
    ["/events", "Search events and tasks", (title: string) => page.getByRole("link", { name: title, exact: true })],
  ] as const) {
    await page.goto(path);
    const search = page.getByRole("searchbox", { name: box });
    for (const words of [last.toUpperCase(), "100%_sure"]) {
      await search.fill("");
      await expect(shown(other.title), path).toBeVisible();
      await search.fill(words);
      await expect(shown(other.title), `${path}: ${words}`).toHaveCount(0);
      await expect(shown(found.title), `${path}: ${words}`).toBeVisible();
    }
    // What the page has already shows at once, whatever the server finds.
    await search.fill(other.title);
    await expect(shown(other.title), path).toBeVisible();
    await expect(shown(found.title), path).toHaveCount(0);
  }
});

test("a search that can't look inside the descriptions says so, and Try again looks", async ({ page }) => {
  await signUpAndLogIn(page, "Searcher");
  const last = uniqueName("Ending");
  const task = await taskWith(page, `${"Nothing to see here. ".repeat(60)}\n\n${last}`, { dueDate: await dateInputValue(page, 1) });
  const lookups = (url: URL) => url.pathname === "/api/search/descriptions";

  for (const [path, box, nothing, failed, role] of [
    ["/tasks", "Search tasks", "No tasks match these filters.", "Could not search inside the descriptions, so some tasks may be missing.", "button"],
    ["/events", "Search events and tasks", "No events yet.", "Could not search inside the tasks' descriptions, so some tasks may be missing.", "link"],
  ] as const) {
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    await page.route(lookups, async (route) => {
      await asked;
      await route.fulfill({ status: 500, json: { error: "Failed to search" } });
    });
    await page.goto(path);
    const found = page.getByRole(role, { name: task.title, exact: true });
    await expect(found).toBeVisible();
    await page.getByRole("searchbox", { name: box }).fill(last);
    // Until the server answers, nothing says that there's no such task.
    await expect(page.getByText("Searching descriptions…")).toBeVisible();
    await expect(page.getByText(nothing)).toHaveCount(0);
    answer();
    await expect(page.getByText(failed)).toBeVisible();

    await page.unroute(lookups);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(found).toBeVisible();
    await expect(page.getByText(failed)).toHaveCount(0);
  }
});

test("the task list brings the start of each description, none of it, or for a page from before all of it", async ({ page }) => {
  await signUpAndLogIn(page, "Lister");
  const dueDate = await dateInputValue(page, 1);
  const words = "Some words to fill the start of it, and more. ".repeat(20);
  const descriptions = [
    "Ring *Ana*\nabout the keys",
    words,
    "🙂 ".repeat(300),
    `## Summary\n\n${words}\n\n## Notes\n\nLater`,
    `Before **any** section: ${words}\n\n## Notes\n\nLater`,
    // An estimate never shows, however long the text under it is (#434).
    `## Estimate\n\n2 h\n\n${words}\n\n## Summary\n\nPack the *kitchen*.`,
    // Links count by the words they show.
    `## Links\n\n${`[One](https://example.test/${"long/".repeat(20)}) `.repeat(8)}and the rest of it`,
    "## Summary\n\n## Estimate\n\n1 h",
    "",
  ];
  const tasks = [];
  for (const [index, description] of descriptions.entries()) tasks.push(await taskWith(page, description, index % 2 ? { dueDate } : {}));
  const undated = await create(page, "/api/tasks", { title: uniqueName("Undated") });

  type Listed = { id: string; dueDate: string | null; description?: string | null; preview?: string | null };
  const list = async (query: string) => (await (await page.request.get(`/api/tasks${query}`)).json()) as Listed[];
  const byId = (rows: Listed[]) => new Map(rows.map((row) => [row.id, row]));

  const previews = byId(await list("?description=preview"));
  expect(previews.size).toBe(descriptions.length + 1);
  for (const [index, description] of descriptions.entries()) {
    const row = previews.get(tasks[index].id)!;
    expect(row, description.slice(0, 40)).not.toHaveProperty("description");
    expect(row.preview, description.slice(0, 40)).toBe(previewOf(description));
  }
  expect(previews.get(undated.id)!.preview).toBeNull();

  const without = await list("?description=none");
  expect(without).toHaveLength(descriptions.length + 1);
  for (const row of without) for (const field of ["description", "preview"]) expect(row).not.toHaveProperty(field);

  const due = await list("?description=none&due=1");
  expect(due.map(({ id }) => id).sort()).toEqual(tasks.filter((_, index) => index % 2).map(({ id }) => id).sort());
  expect(byId(await list(`?description=none&due=1&task=${undated.id}`)).get(undated.id)).toMatchObject({ dueDate: null });

  // A tab open since before #768 asks like this, and sends each description back with what it saves.
  const whole = byId(await list(""));
  for (const [index, description] of descriptions.entries()) expect(whole.get(tasks[index].id)!.description).toBe(description);
});
