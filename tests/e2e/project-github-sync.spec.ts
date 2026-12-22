import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { Pool } from "pg";
import { loginToGithub } from "./github-app-stub";
import { addEditor, comeBack, expectAccessible, middayTimeZone, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

// #283: the pull requests of a project's connected repository show on the tasks they name, start them, and finish them
// when they merge. GitHub is played by tests/e2e/github-app-stub.ts, where each test opens and merges pull requests of its
// own. They say when they last changed ("today at 3:42 PM"), so the browser runs where it's midday.
test.use({ timezoneId: middayTimeZone() });

type CreatedTask = { id: string; number: number; title: string };
type Github = Awaited<ReturnType<typeof loginToGithub>>;

const panel = (page: Page) => page.getByRole("region", { name: "GitHub" });
const pullRequests = (page: Page) => page.getByRole("region", { name: /^Pull requests/ });
const activity = (page: Page) => page.getByRole("region", { name: "Activity" });
const status = (page: Page, name: string) => page.getByRole("button", { name: `Status: ${name}`, exact: true });

async function newProject(page: Page) {
  const response = await page.request.post("/api/projects", { data: { name: uniqueName("GitHub sync") } });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

async function addTask(page: Page, projectId: string | null, title: string) {
  const response = await page.request.post("/api/tasks", { data: { title, projectId } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as CreatedTask;
}

/** Someone new, whose project is connected to their private repository "plans". */
async function connectedProject(page: Page, context: BrowserContext, label: string, repositories: Parameters<typeof loginToGithub>[1]["repositories"] = [{ name: "plans", private: true }]) {
  await signUpAndLogIn(page, label);
  const projectId = await newProject(page);
  const github = await loginToGithub(context, { authorized: true, installed: repositories.map(({ name }) => name), repositories });
  await connect(page, projectId, github);
  return { projectId, github };
}

async function connect(page: Page, projectId: string, github: Github) {
  await page.goto(`/projects/${projectId}`);
  await panel(page).getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByRole("dialog", { name: "Choose a repository" }).getByRole("option", { name: github.full("plans") }).click();
  await expect(panel(page).getByRole("button", { name: "Disconnect" })).toBeVisible();
}

/** Waits for the project's last sync to end, then makes it 3 minutes old, so the next page that shows its tasks asks GitHub again. */
async function dueAgain(projectId: string) {
  const age = `UPDATE "Project" SET "githubSyncStartedAt" = "githubSyncStartedAt" - interval '3 minutes', "githubSyncedAt" = "githubSyncedAt" - interval '3 minutes'
    WHERE id = $1 AND "githubSyncedAt" = "githubSyncStartedAt"`;
  await expect.poll(async () => (await queryDatabase(age, [projectId])).rowCount, { message: "the last sync ends" }).toBe(1);
}

/** Waits for a sync set off since `dueAgain`, by a page the test opened, say. */
async function synced(projectId: string) {
  const recent = `SELECT 1 FROM "Project" WHERE id = $1 AND "githubSyncedAt" = "githubSyncStartedAt" AND "githubSyncedAt" > now() AT TIME ZONE 'utc' - interval '2 minutes'`;
  await expect.poll(async () => (await queryDatabase(recent, [projectId])).rowCount, { message: "a page sets off a sync" }).toBe(1);
}

/** Brings the project up to date, as Sync now does. */
async function sync(page: Page, projectId: string) {
  await dueAgain(projectId);
  const response = await page.request.post(`/api/projects/${projectId}/github/sync`);
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { message: string; changed: boolean };
}

async function readTask(page: Page, id: string) {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()) as { status: string; priority: string; links: { number: number; closes: boolean; pasted: boolean }[] };
}

/** The syncs GitHub was asked for: how many times for the pull requests that changed, and what it answered. */
async function askedForChanges(github: Github) {
  return (await github.state()).requests.filter(({ path }) => /\/pulls\?state=all\b/.test(path)).map((request) => request.status);
}

test("a pull request starts the task it names and finishes it once it merges", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync owner");
  const task = await addTask(page, projectId, "Dark mode");
  const part = await addTask(page, projectId, "Settings page");
  const outside = await addTask(page, null, "Someone else's plans");

  // Opened on GitHub. The page that shows the task doesn't wait for GitHub: it takes in what the sync it sets off brings.
  await github.pull("plans", {
    title: "Dark colors for every page",
    branch: `am-${task.number}-dark-mode`,
    body: `Fixes AM-${task.number}. Part of AM-${part.number}. Closes AM-${outside.number}.`,
    author: "hubot",
  });
  await dueAgain(projectId);
  await page.clock.install();
  await page.goto(`/tasks/${task.id}`);
  await expect(pullRequests(page).getByRole("heading")).toContainText("0");
  const row = pullRequests(page).getByRole("listitem");
  await expect(row.getByRole("link")).toHaveAccessibleName("Dark colors for every page #21 (open pull request, opens GitHub in a new tab)");
  await expect(row.getByRole("link")).toHaveAttribute("href", `https://github.com/${github.full("plans")}/pull/21`);
  await expect(row).toContainText("hubot · Closes this task · updated today at");
  await expect(row.getByText("Open", { exact: true })).toBeVisible();
  await expect(pullRequests(page)).toContainText(
    `Put AM-${task.number} in the branch name, PR title or description. “Fixes AM-${task.number}” marks this task done when the PR merges; “Part of AM-${task.number}” links it without changing it.`,
  );
  await expect(status(page, "In progress")).toBeVisible();
  await expect(activity(page)).toContainText("AI Multi moved it to In progress via GitHub (PR #21)");
  await expectAccessible(page, "a task with an open pull request");

  // Merged on GitHub: whoever comes back to the tab sees it right away.
  await github.pull("plans", { number: 21, merge: true });
  await dueAgain(projectId);
  await comeBack(page);
  await expect(row.getByText("Merged", { exact: true })).toBeVisible();
  await expect(row).toContainText("merged today at");
  await expect(status(page, "Done")).toBeVisible();
  await expect(activity(page)).toContainText("AI Multi marked it done via GitHub (PR #21)");
  await expectAccessible(page, "a task its pull request finished");

  // "Part of" only links, with an icon on the task's row and its cards. A task outside the project stays as it was.
  await page.goto("/tasks");
  await expect(page.locator(`#task-${part.id}`)).toContainText("Pull request #21: merged");
  await expectAccessible(page, "the list");
  await page.goto(`/projects/${projectId}/board`);
  await expect(page.getByRole("article").filter({ hasText: part.title })).toContainText("Pull request #21: merged");
  await expectAccessible(page, "the board");
  await page.goto(`/tasks/${part.id}`);
  await expect(pullRequests(page).getByRole("listitem")).toContainText("Part of this task");
  await expect(status(page, "To do")).toBeVisible();
  expect(await readTask(page, outside.id)).toMatchObject({ status: "TODO", links: [] });
});

test("two people opening the project at once make one sync, and both see what it changed without a reload", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync pair");
  const editor = await addEditor(browser, page, projectId, "GitHub sync editor");
  const task = await addTask(page, projectId, "Dark mode");
  await dueAgain(projectId);
  await github.pull("plans", { title: `AM-${task.number}: dark mode` });
  const before = await askedForChanges(github);

  await Promise.all([page, editor].map((tab) => tab.goto(`/projects/${projectId}`)));
  for (const tab of [page, editor]) await expect(tab.getByRole("article").filter({ hasText: task.title })).toContainText("Pull request #21: open");
  expect((await askedForChanges(github)).slice(before.length)).toEqual([200]);

  // For the next 2 minutes, no page asks again.
  for (const path of ["/", "/tasks", "/today", "/board", `/projects/${projectId}/board`, `/tasks/${task.id}`]) await page.goto(path);
  await expect(pullRequests(page).getByRole("listitem")).toHaveCount(1);
  expect((await askedForChanges(github)).slice(before.length)).toEqual([200]);

  // After that, one does. GitHub says nothing changed, which costs the app next to nothing.
  await dueAgain(projectId);
  await page.goto("/tasks");
  await synced(projectId);
  expect((await askedForChanges(github)).slice(before.length)).toEqual([200, 304]);
  await editor.context().close();
});

test("the project's switches say what pull requests do, and whoever moves a task afterwards has the last word", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync switches");
  const editor = await addEditor(browser, page, projectId, "GitHub sync editor");
  const task = await addTask(page, projectId, "Dark mode");
  const opened = (tab: Page) => panel(tab).getByRole("switch", { name: "Pull request opened" });
  const merged = (tab: Page) => panel(tab).getByRole("switch", { name: "Pull request merged" });

  // Both on from the start. An editor sees them, but can't change them.
  await editor.goto(`/projects/${projectId}`);
  for (const rule of [opened(editor), merged(editor)]) {
    await expect(rule).toBeChecked();
    await expect(rule).toBeDisabled();
    // Something to see and to press, inside the panel.
    const [box, around] = [(await rule.boundingBox())!, (await panel(editor).boundingBox())!];
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
    expect(box.x + box.width).toBeLessThan(around.x + around.width);
  }
  const refused = await editor.request.patch(`/api/projects/${projectId}/github`, { data: { finishOnMerge: false } });
  expect(refused.status()).toBe(403);
  await editor.context().close();

  // Each is saved on its own: flipping the second counts while the first is still being saved.
  const settings = `**/api/projects/${projectId}/github`;
  const saves: Route[] = [];
  await page.route(settings, (route) => void saves.push(route));
  await opened(page).click();
  await merged(page).click();
  await expect.poll(() => saves.length, { message: "both are being saved" }).toBe(2);
  for (const save of saves) {
    await save.continue();
    expect((await save.request().response())?.ok()).toBe(true);
  }
  await page.unroute(settings);
  for (const rule of [opened(page), merged(page)]) await expect(rule).not.toBeChecked();
  await page.reload();
  for (const rule of [opened(page), merged(page)]) await expect(rule).not.toBeChecked();
  await expectAccessible(page, "the panel's settings");

  // Off, a pull request only links.
  await github.pull("plans", { body: `Fixes AM-${task.number}` });
  await sync(page, projectId);
  expect(await readTask(page, task.id)).toMatchObject({ status: "TODO", links: [{ number: 21, closes: true }] });
  await github.pull("plans", { number: 21, merge: true });
  await sync(page, projectId);
  expect((await readTask(page, task.id)).status).toBe("TODO");

  // On again, the next one finishes the task. Reopened by hand, it stays open, whatever GitHub changes later.
  await merged(page).click();
  await expect(merged(page)).toBeChecked();
  await github.pull("plans", { title: `Fixes AM-${task.number}`, merge: true });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 task moved, 1 link updated." });
  await page.goto(`/tasks/${task.id}`);
  await status(page, "Done").click();
  await page.getByRole("option", { name: "To do" }).click();
  await expect(status(page, "To do")).toBeVisible();
  await github.pull("plans", { number: 22, body: "Now with a description" });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub." });
  expect((await readTask(page, task.id)).status).toBe("TODO");
});

test("a pasted address links a pull request or an issue of the project's repository, until it's removed", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync paster", [
    { name: "plans", private: true, pulls: ["Draft the launch plan"], issues: ["Pick a date"] },
    { name: "site", pulls: ["Another one"] },
  ]);
  const task = await addTask(page, projectId, "Launch");
  await page.goto(`/tasks/${task.id}`);
  const field = page.getByLabel("Link a pull request or an issue by its address");
  const link = pullRequests(page).getByRole("button", { name: "Link", exact: true });
  const address = (repository: string, path: string) => `https://github.com/${github.full(repository)}/${path}`;

  // Only this repository's, and only what it has.
  await field.fill(address("site", "pull/21"));
  await link.click();
  await expect(pullRequests(page).getByRole("alert")).toHaveText(`Paste the address of a pull request or an issue in ${github.full("plans")}.`);
  await expect(field).toHaveValue(address("site", "pull/21"));
  await field.fill(address("plans", "pull/99"));
  await expect(pullRequests(page).getByRole("alert")).toHaveCount(0);
  await link.click();
  await expect(pullRequests(page).getByRole("alert")).toHaveText(`${github.full("plans")} has no pull request #99.`);
  // What's in the field and not linked yet comes back with the page (#619).
  await page.reload();
  await expect(field).toHaveValue(address("plans", "pull/99"));

  // A pull request that doesn't name the task starts it, like one that does.
  await field.fill(address("plans", "pull/21/files"));
  await link.click();
  const rows = pullRequests(page).getByRole("listitem");
  await expect(rows.filter({ hasText: "Draft the launch plan" })).toContainText("Part of this task");
  await expect(field).toHaveValue("");
  await expect(status(page, "In progress")).toBeVisible();
  await expect(activity(page)).toContainText("moved it to In progress via GitHub (PR #21)");

  // An issue shows on its own, and moves nothing.
  await field.fill(address("plans", "issues/1#issuecomment-2"));
  await link.click();
  await expect(rows.filter({ hasText: "Pick a date" }).getByRole("link")).toHaveAccessibleName("Pick a date #1 (open issue, opens GitHub in a new tab)");
  await expect(rows).toHaveCount(2);
  await expectAccessible(page, "a task with pasted links");
  await github.issue("plans", { number: 1, close: true });
  await sync(page, projectId);
  await page.reload();
  await expect(rows.filter({ hasText: "Pick a date" }).getByText("Closed", { exact: true })).toBeVisible();
  await expect(status(page, "In progress")).toBeVisible();

  await rows.getByRole("button", { name: "Remove #21 from this task" }).click();
  await expect(page.getByText("Link removed")).toBeVisible();
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(rows).toHaveCount(1);
  // One that names the task has no button: "Skip AM-142" on GitHub is what takes it off.
  await github.pull("plans", { number: 21, body: `Refs AM-${task.number}` });
  await sync(page, projectId);
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(rows.getByRole("button", { name: "Remove #21 from this task" })).toHaveCount(0);
  await github.pull("plans", { number: 21, body: `Skip AM-${task.number}` });
  await sync(page, projectId);
  await page.reload();
  await expect(rows).toHaveCount(1);
});

test("a task's pull requests stay with the project they came from", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync mover");
  const other = await newProject(page);
  const task = await addTask(page, projectId, "Dark mode");
  await github.pull("plans", { title: `AM-${task.number}: dark mode` });
  await sync(page, projectId);
  const move = async (to: string) => {
    const { status: seen } = await readTask(page, task.id);
    const response = await page.request.patch(`/api/tasks/${task.id}`, { data: { title: task.title, status: seen, priority: "NONE", recurrence: "NONE", projectId: to } });
    expect(response.ok(), await response.text()).toBe(true);
  };

  // In a project without that repository, the task has none of it, and its people see none of it.
  await move(other);
  expect((await readTask(page, task.id)).links).toEqual([]);
  await page.goto(`/tasks/${task.id}`);
  await expect(activity(page)).toContainText("moved it to");
  await expect(pullRequests(page)).toHaveCount(0);
  await github.pull("plans", { number: 21, body: `Fixes AM-${task.number}`, merge: true });
  await sync(page, projectId);
  expect(await readTask(page, task.id)).toMatchObject({ status: "IN_PROGRESS", links: [] });

  // Back in the project, the next sync finds the pull request again, though nothing changed on GitHub meanwhile.
  await move(projectId);
  await sync(page, projectId);
  expect((await readTask(page, task.id)).links).toMatchObject([{ number: 21, closes: true }]);

  // Disconnecting takes the pull requests off every task.
  await page.goto(`/projects/${projectId}`);
  await panel(page).getByRole("button", { name: "Disconnect" }).click();
  const dialog = page.getByRole("dialog", { name: `Disconnect ${github.full("plans")}?` });
  await expect(dialog).toContainText("Its pull requests and issues stop showing in this project and on its tasks.");
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Repository disconnected")).toBeVisible();
  expect((await readTask(page, task.id)).links).toEqual([]);
});

test("Sync now says what came of it, for everyone in the project, at most every 2 minutes", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync now");
  const editor = await addEditor(browser, page, projectId, "GitHub sync editor");
  const task = await addTask(page, projectId, "Dark mode");
  const syncNow = (tab: Page) => panel(tab).getByRole("button", { name: "Sync now" });
  const says = (tab: Page) => panel(tab).getByRole("status");

  // Connecting set one off already.
  await syncNow(page).click();
  await expect(says(page)).toHaveText(/^GitHub was asked less than 2 minutes ago\. You can sync again in \d+ seconds?\.$/);
  await expect(panel(page)).toContainText(/Last synced today at \d+:\d\d [AP]M/);
  await dueAgain(projectId);
  await syncNow(page).click();
  await expect(says(page)).toHaveText("Nothing new on GitHub.");

  // An editor's brings the task up to date on the page they're on.
  await editor.goto(`/projects/${projectId}`);
  const card = editor.getByRole("article").filter({ hasText: task.title });
  await expect(card).toBeVisible();
  await github.pull("plans", { title: `AM-${task.number}: dark mode`, draft: true });
  await dueAgain(projectId);
  await syncNow(editor).click();
  await expect(says(editor)).toHaveText("1 task moved, 1 link updated.");
  await expect(card).toContainText("Pull request #21: draft");
  await expect(card).toContainText("Status: IN_PROGRESS");
  await editor.context().close();

  // When GitHub can't be read, it says why.
  await github.suspend();
  await dueAgain(projectId);
  await syncNow(page).click();
  await expect(says(page)).toHaveText(`AI Multi is suspended on GitHub, so it can't read ${github.full("plans")} until the suspension is lifted there.`);
});

test("a page open since before a pull request merged takes in the merge, and never undoes it", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sync stale");
  const task = await addTask(page, projectId, "Dark mode");
  await github.pull("plans", { body: `Fixes AM-${task.number}` });
  await sync(page, projectId);
  await page.goto(`/tasks/${task.id}`);
  await expect(status(page, "In progress")).toBeVisible();

  // Merged, and synced by another tab. This one still shows the task in progress when its priority changes.
  await github.pull("plans", { number: 21, merge: true });
  await sync(page, projectId);
  await expect(status(page, "In progress")).toBeVisible();
  await page.getByRole("button", { name: "Priority: No priority" }).click();
  await page.getByRole("option", { name: "High" }).click();
  await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
  await expect(status(page, "Done")).toBeVisible();
  expect(await readTask(page, task.id)).toMatchObject({ status: "DONE", priority: "HIGH" });

  // A board does the same on coming back to it.
  const second = await addTask(page, projectId, "Light mode");
  await github.pull("plans", { body: `Fixes AM-${second.number}` });
  await sync(page, projectId);
  await page.clock.install();
  await page.goto(`/projects/${projectId}/board`);
  const card = page.getByRole("article").filter({ hasText: second.title });
  await expect(card.getByRole("button", { name: "Move to Done" })).toBeVisible();
  await github.pull("plans", { number: 22, merge: true });
  await dueAgain(projectId);
  await comeBack(page);
  await expect(card.getByRole("button", { name: "Move to To Do" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Move to Done" })).toHaveCount(0);
});

test("a save under way while a pull request merges leaves the task done", async ({ page }) => {
  await signUpAndLogIn(page, "GitHub sync race");
  const projectId = await newProject(page);
  const task = await addTask(page, projectId, "Dark mode");
  // A sync's part of it, in SQL: it holds the task while the save, which has read the old status, waits to write.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const merging = await pool.connect();
  try {
    await merging.query("BEGIN");
    const { rows } = await merging.query(`SELECT pg_backend_pid() AS pid FROM "Task" WHERE id = $1 FOR NO KEY UPDATE`, [task.id]);
    const saving = page.request.patch(`/api/tasks/${task.id}`, {
      data: { title: task.title, status: "TODO", statusSeen: "TODO", priority: "HIGH", recurrence: "NONE", projectId },
    });
    const waiting = () => queryDatabase(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`, [rows[0].pid]);
    await expect.poll(async () => (await waiting()).rowCount, { message: "the save waits for the task" }).toBe(1);
    await merging.query(`UPDATE "Task" SET status = 'DONE', "completedAt" = now() AT TIME ZONE 'utc' WHERE id = $1`, [task.id]);
    await merging.query("COMMIT");
    expect((await saving).ok()).toBe(true);
  } finally {
    merging.release();
    await pool.end();
  }

  expect(await readTask(page, task.id)).toMatchObject({ status: "DONE", completedAt: expect.any(String), priority: "HIGH" });
  // The history doesn't say that whoever changed the priority finished the task.
  const { events } = (await (await page.request.get(`/api/tasks/${task.id}/activity`)).json()) as { events: { kind: string }[] };
  expect(events.map(({ kind }) => kind).sort()).toEqual(["CREATED", "PRIORITY"]);
  const { rowCount } = await queryDatabase(`SELECT 1 FROM "Activity" WHERE "entityId" = $1 AND action = 'COMPLETED_TASK'`, [task.id]);
  expect(rowCount).toBe(0);
});
