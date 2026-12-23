import { expect, test, type APIResponse, type Locator, type Page } from "@playwright/test";
import { activity, addTask, connect, connectedProject, dueAgain, newProject, panel, pullRequests, settled, status, sync, synced } from "./github-projects";
import { addEditor, expectAccessible, leaveAiBox, longPress, middayTimeZone, queryDatabase, uniqueName } from "./helpers";

// #488: while a project syncs its repository's new issues, each one becomes a task that follows it, and what the task takes
// from the issue is changed on GitHub only. GitHub is played by tests/e2e/github-app-stub.ts, where each test opens, edits
// and closes issues of its own.
test.use({ timezoneId: middayTimeZone() });

const syncIssues = (page: Page) => panel(page).getByRole("switch", { name: "Sync new issues" });
const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const editLinks = (within: Page | Locator) => within.getByRole("link", { name: "Edit in GitHub" });

type FollowerTask = {
  id: string;
  number: number;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  completedAt: string | null;
  projectId: string | null;
  assignee: { name: string } | null;
  labels: { label: { id: string; name: string } }[];
  links: { kind: string; number: number; follows: boolean; pasted: boolean; state: string }[];
};

/** The project's tasks as the app lists them, by title. */
async function tasksOf(page: Page, projectId: string) {
  const tasks = (await (await page.request.get("/api/tasks")).json()) as FollowerTask[];
  return new Map(tasks.filter((task) => task.projectId === projectId).map((task) => [task.title, task]));
}

/** What a page sends to save a task: all of it, as it was when the page was drawn, with `change`. */
const saved = ({ title, description, status, priority, projectId }: FollowerTask, change: Record<string, unknown> = {}) => ({
  data: { title, description: description ?? "", status, statusSeen: status, priority, recurrence: "NONE", projectId, ...change },
});

/** Flips the switch, or does what `click` does, and loads the page again once that's saved. Until then, another click doesn't count. */
async function flip(page: Page, on: boolean, click = () => syncIssues(page).click()) {
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith("/github"));
  await click();
  await expect(syncIssues(page)).toBeChecked({ checked: on });
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(syncIssues(page)).toBeChecked({ checked: on });
}

/** Turns the switch on or off through the API, as the panel does. */
async function setIssueSync(page: Page, projectId: string, on: boolean) {
  const response = await page.request.patch(`/api/projects/${projectId}/github`, { data: { syncIssues: on } });
  expect(response.ok(), await response.text()).toBe(true);
  expect(await response.json()).toMatchObject({ syncIssues: on });
}

/** Gives someone the GitHub username they'd have after connecting GitHub (#487). */
async function connectAccount(userId: string, username: string) {
  const { rowCount } = await queryDatabase(`UPDATE "User" SET "githubUsername" = $2 WHERE id = $1`, [userId, username]);
  expect(rowCount).toBe(1);
}

test("with the switch on, a new issue becomes a task that follows it", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub issues owner", [{ name: "plans", private: true, issues: ["From before"] }]);
  const editor = await addEditor(browser, page, projectId, "GitHub issues editor");
  const { members } = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as { members: { name: string; user: { id: string } }[] };
  const [{ name, user }] = members;
  await connectAccount(user.id, "Hubot");
  const label = await page.request.post("/api/labels", { data: { name: "Design", projectId } });
  expect(label.ok(), await label.text()).toBe(true);

  // Off from the start: an issue opened now stays on GitHub.
  await page.goto(`/projects/${projectId}`);
  await expect(syncIssues(page)).not.toBeChecked();
  await github.issue("plans", { title: "While it was off" });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub.", changed: false });

  await flip(page, true);
  await expectAccessible(page, "the panel with the switch on");

  // GitHub gives whole seconds, so an issue opened in the second of the click counts as new. This one was opened before it.
  await queryDatabase(`UPDATE "Project" SET "githubIssuesSince" = "githubIssuesSince" + interval '1 second' WHERE id = $1`, [projectId]);
  await page.waitForTimeout(1_000);
  await github.issue("plans", {
    title: "The settings page is too bright",
    body: "<!-- Thanks for reporting! -->\n\nDark mode **doesn't reach it**.\n\n![The page at night](https://example.com/night.png)\n\n## Steps\n\n1. Open *Settings*\n2. Look away",
    labels: ["design", "bug"],
    assignees: ["octocat", "hubot"],
  });
  await github.pull("plans", { title: "A pull request is no issue" });
  await settled(page);
  await dueAgain(projectId);
  await panel(page).getByRole("button", { name: "Sync now" }).click();
  await expect(panel(page).getByRole("status")).toHaveText("1 task added.");
  const card = page.getByRole("article").filter({ hasText: "The settings page is too bright" });
  await expect(card).toContainText(name);
  // The issues that were there, the one from while it was off, and the pull request made no task.
  const tasks = await tasksOf(page, projectId);
  expect([...tasks.keys()]).toEqual(["The settings page is too bright"]);

  // Its page has what the issue says, formatted, and says where to change it. A stranger's picture isn't loaded.
  const task = tasks.get("The settings page is too bright")!;
  const address = `https://github.com/${github.full("plans")}/issues/3`;
  await page.goto(`/tasks/${task.id}`);
  await expect(page.getByLabel("Title")).toHaveValue("The settings page is too bright");
  await expect(page.getByText(`Follows issue #3 in ${github.full("plans")}`)).toBeVisible();
  const description = page.getByRole("region", { name: "Description" });
  await expect(description).toHaveText("Dark mode doesn't reach it. The page at night");
  await expect(description.locator("strong")).toHaveText("doesn't reach it");
  await expect(description.getByRole("link", { name: "The page at night" })).toHaveAttribute("href", "https://example.com/night.png");
  await expect(page.locator("main img[src^='https://example.com']")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Steps" }).getByRole("listitem")).toHaveText(["Open Settings", "Look away"]);
  await expect(properties(page)).toContainText("To do");
  await expect(properties(page)).toContainText(name);
  await expect(properties(page)).toContainText("Design");
  await expect(properties(page)).toContainText("bug");
  await expect(pullRequests(page).getByRole("listitem")).toContainText("mona · This task follows it · updated today at");
  await expect(activity(page)).toContainText("AI Multi created the task via GitHub (issue #3)");

  // Title, status, assignee, labels and description, and in place of Mark done.
  await expect(editLinks(page)).toHaveCount(5);
  for (const link of await editLinks(page).all()) await expect(link).toHaveAttribute("href", address);
  await expect(page.getByRole("link", { name: "Close in GitHub" })).toHaveAttribute("href", address);
  await expect(page.getByLabel("Title")).not.toBeEditable();
  await expect(status(page, "To do")).toHaveCount(0);
  for (const locked of ["Mark done", "Change labels", "Add a section", "Edit Steps", "Estimate"]) await expect(page.getByRole("button", { name: locked })).toHaveCount(0);
  await expectAccessible(page, "a task that follows an issue");

  // The rest is people's to change.
  await page.getByRole("button", { name: "Priority: No priority" }).click();
  await page.getByRole("option", { name: "High" }).click();
  await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
  await page.getByLabel("Add a sub-task").fill("Find the color");
  await page.getByLabel("Add a sub-task").press("Enter");
  await expect(page.getByRole("link", { name: "Find the color" })).toBeVisible();
  await expect(page.getByText(`Follows issue #3 in ${github.full("plans")}`)).toBeVisible();

  // Someone else in the project sees the switch, but can't change it.
  await editor.goto(`/projects/${projectId}`);
  await expect(syncIssues(editor)).toBeChecked();
  await expect(syncIssues(editor)).toBeDisabled();
  expect((await editor.request.patch(`/api/projects/${projectId}/github`, { data: { syncIssues: false } })).status()).toBe(403);
  await editor.context().close();
});

test("the ? beside the switch says what it does, from the keyboard too", async ({ page, context }) => {
  const { projectId, github } = await connectedProject(page, context, "GitHub issues help");
  await page.goto(`/projects/${projectId}`);
  const help = panel(page).getByRole("button", { name: "About Sync new issues" });
  const text = page.getByRole("dialog").filter({ hasText: "each new issue opened in" });
  await help.click();
  await expect(text).toContainText(
    `When this is on, each new issue opened in ${github.full("plans")} becomes a task in this project, and its title, description, status, labels and assignee keep following GitHub. AI Multi checks GitHub when someone opens this project or clicks Sync now, so a change made on GitHub shows up on the next visit.`,
  );
  await expect(text).toContainText("Issues that already exist aren’t added; use Import issues for those. Turning sync off keeps the tasks and stops updating them.");
  await expectAccessible(page, "the switch's help");
  // All of it on the screen, a phone's too.
  const [box, screen] = [(await text.boundingBox())!, page.viewportSize()!];
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
  await page.keyboard.press("Escape");
  await expect(text).toHaveCount(0);

  // The switch comes right after it, and reading the help didn't flip it.
  await page.reload();
  await expect(help).toBeVisible();
  await leaveAiBox(page);
  await help.focus();
  await page.keyboard.press("Enter");
  await expect(text).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(text).toHaveCount(0);
  await expect(help).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(syncIssues(page)).toBeFocused();
  await expect(syncIssues(page)).not.toBeChecked();
  await page.keyboard.press("Space");
  await expect(syncIssues(page)).toBeChecked();
});

test("a task follows its issue: edited, closed, reopened, in the Trash, and never made twice", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub issues follower");
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { title: "Too bright", body: "At night.", labels: ["bug"] });
  // A slow GitHub: a second run sets out while the first still waits for its answers, and both hear of the new issue.
  await page.goto("about:blank");
  await dueAgain(projectId);
  await github.hold();
  const runs: Promise<APIResponse>[] = [];
  for (const asked of [2, 4]) {
    await queryDatabase(`UPDATE "Project" SET "githubSyncStartedAt" = "githubSyncStartedAt" - interval '3 minutes' WHERE id = $1`, [projectId]);
    runs.push(page.request.post(`/api/projects/${projectId}/github/sync`));
    await expect.poll(async () => (await github.state()).waiting, { message: "the run waits for the pull requests and the issues" }).toBe(asked);
  }
  await github.release();
  for (const response of await Promise.all(runs)) expect(response.ok(), await response.text()).toBe(true);
  const { rows } = await queryDatabase(`SELECT title FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect(rows).toEqual([{ title: "Too bright" }]);
  const read = async (title: string) => (await tasksOf(page, projectId)).get(title);
  const { id, number } = (await read("Too bright"))!;

  // Edited and labeled.
  await github.issue("plans", { number: 1, title: "Too  bright\tat night", body: "Since *Monday*.", labels: ["Bug", "help wanted"] });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 task updated.", changed: true });
  const edited = (await read("Too bright at night"))!;
  expect(edited).toMatchObject({ id, description: "Since *Monday*.", status: "TODO" });
  expect(edited.labels.map(({ label }) => label.name).sort()).toEqual(["bug", "help wanted"]);
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub." });

  // Closed, then reopened.
  await github.issue("plans", { number: 1, close: true });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 task moved." });
  expect(await read("Too bright at night")).toMatchObject({ status: "DONE", completedAt: expect.any(String) });
  await page.goto(`/tasks/${id}`);
  await expect(page.getByRole("link", { name: "Done · Reopen in GitHub" })).toBeVisible();
  await expect(activity(page)).toContainText("AI Multi marked it done via GitHub (issue #1)");
  await expectAccessible(page, "a finished task that follows an issue");
  await github.issue("plans", { number: 1, reopen: true });
  await sync(page, projectId);
  expect(await read("Too bright at night")).toMatchObject({ status: "TODO", completedAt: null });

  // A pull request works on it as on any other task.
  await github.pull("plans", { title: "Dim the lights", body: `Fixes AM-${number}`, merge: true });
  await sync(page, projectId);
  expect((await read("Too bright at night"))!.status).toBe("DONE");
  await page.goto(`/tasks/${id}`);
  await expect(properties(page)).toContainText("Issue #1 is still open.");

  // In the Trash it keeps up, so it's right once it's back.
  expect((await page.request.delete(`/api/tasks/${id}`)).ok()).toBe(true);
  await github.issue("plans", { number: 1, title: "Too bright, still", close: true });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub." });
  expect((await page.request.patch("/api/trash", { data: { type: "task", id } })).ok()).toBe(true);
  expect(await read("Too bright, still")).toMatchObject({ id, status: "DONE" });

  // Deleted for good, or moved to another project, it doesn't come back, whatever the issue does.
  await github.issue("plans", { title: "Too dark" });
  await sync(page, projectId);
  const dark = (await read("Too dark"))!;
  const other = await newProject(page);
  expect((await page.request.patch(`/api/tasks/${dark.id}`, saved(dark, { projectId: other }))).ok()).toBe(true);
  expect((await page.request.delete(`/api/tasks/${id}`)).ok()).toBe(true);
  expect((await page.request.delete("/api/trash")).ok()).toBe(true);
  await github.issue("plans", { number: 1, reopen: true });
  await github.issue("plans", { number: 2, title: "Too dark, again" });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub." });
  expect((await tasksOf(page, projectId)).size).toBe(0);
  expect((await tasksOf(page, other)).get("Too dark")).toMatchObject({ id: dark.id, links: [] });
});

test("what a task takes from its issue is changed on GitHub only, wherever someone tries", async ({ page, context, isMobile }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub issues keeper");
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { title: "Too bright", body: "At night." });
  await github.issue("plans", { title: "Too slow" });
  await sync(page, projectId);
  const plain = await addTask(page, projectId, "Pick a color");
  const read = async () => (await tasksOf(page, projectId)).get("Too bright")!;
  const task = await read();
  const refusal = "“Too bright” follows issue #1 on GitHub. Change its title, description, status, labels and assignee there.";

  // A new status is refused. Everything else a page sends along is as it was when the page was drawn, and changes nothing.
  const done = await page.request.patch(`/api/tasks/${task.id}`, saved(task, { status: "DONE", statusSeen: undefined }));
  expect([done.status(), await done.json()]).toEqual([409, { error: refusal }]);
  expect((await page.request.patch(`/api/tasks/${task.id}`, saved(task, { title: "Mine", description: "Mine", labelIds: [], priority: "URGENT" }))).ok()).toBe(true);
  expect(await read()).toMatchObject({ description: "At night.", status: "TODO", priority: "URGENT" });
  const estimate = await page.request.post(`/api/tasks/${task.id}/estimate`);
  expect([estimate.status(), await estimate.json()]).toEqual([409, { error: refusal }]);

  // On the board and in the project's list.
  await page.goto(`/projects/${projectId}/board`);
  const card = page.getByRole("article").filter({ hasText: "Too bright" });
  await expect(editLinks(card)).toBeVisible();
  await expect(card.getByRole("button", { name: /^Move to/ })).toHaveCount(0);
  await expect(page.getByRole("article").filter({ hasText: "Pick a color" }).getByRole("button", { name: "Move to Done" })).toBeVisible();
  await expectAccessible(page, "the board with a task that follows an issue");
  await page.goto(`/projects/${projectId}`);
  const row = page.getByRole("article").filter({ hasText: "Too bright" });
  await expect(editLinks(row)).toBeVisible();
  await expect(row.getByRole("combobox")).toHaveCount(0);

  // On the Tasks page, alone and among others.
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Mark done: Too bright" }).click();
  const toast = page.getByRole("listitem").filter({ hasText: "on GitHub" });
  await expect(toast).toContainText(refusal);
  const [github1] = await Promise.all([context.waitForEvent("page"), toast.getByRole("button", { name: "Edit in GitHub" }).click()]);
  expect(github1.url()).toBe(`https://github.com/${github.full("plans")}/issues/1`);
  await github1.close();
  // On a phone, holding a task selects it, and gives the others their boxes.
  if (isMobile) await longPress(page.getByRole("button", { name: "Too bright", exact: true }));
  else await page.getByRole("checkbox", { name: "Select Too bright" }).click();
  for (const title of ["Too slow", "Pick a color"]) await page.getByRole("checkbox", { name: `Select ${title}` }).click();
  await page.getByRole("button", { name: "Mark done", exact: true }).click();
  const several = page.getByRole("listitem").filter({ hasText: "so nothing changed" });
  await expect(several).toContainText(/“Too (bright|slow)” and “Too (bright|slow)” follow issues on GitHub, so nothing changed\. Change their status, labels and assignees there\./);
  expect((await tasksOf(page, projectId)).get("Pick a color")).toMatchObject({ status: "TODO" });
  await several.getByRole("button", { name: "Change the others" }).click();
  await expect.poll(async () => (await tasksOf(page, projectId)).get("Pick a color")?.status).toBe("DONE");
  expect((await read()).status).toBe("TODO");

  // Changes to several that leave the issue's part alone go through, and so does their Undo.
  const ids = [task.id, plain.id];
  const change = await page.request.patch("/api/tasks/bulk", { data: { ids, change: { priority: "LOW" } } });
  expect(change.ok(), await change.text()).toBe(true);
  await github.issue("plans", { number: 1, close: true });
  await sync(page, projectId);
  const { previous } = (await change.json()) as { previous: unknown };
  expect((await page.request.patch("/api/tasks/bulk", { data: { restore: previous } })).ok()).toBe(true);
  expect(await read()).toMatchObject({ status: "DONE", priority: "URGENT" });
});

test("turned off, the tasks stay, are people's to change, and never follow again", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub issues leaver");
  await page.goto(`/projects/${projectId}`);
  // Nothing follows an issue yet, so there's nothing to ask about.
  for (const on of [true, false, true]) await flip(page, on);
  await github.issue("plans", { title: "Too bright", body: "At night.", labels: ["bug"] });
  await sync(page, projectId);
  const { id } = (await tasksOf(page, projectId)).get("Too bright")!;

  await page.reload();
  await syncIssues(page).click();
  const dialog = page.getByRole("dialog", { name: "Stop syncing new issues?" });
  await expect(dialog).toContainText("The task made from an issue stays, and people can change it here. It stops following GitHub for good, also if you turn this on again.");
  await expectAccessible(page, "the question before it's turned off");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(syncIssues(page)).toBeChecked();
  await syncIssues(page).click();
  await flip(page, false, () => dialog.getByRole("button", { name: "Stop syncing" }).click());

  // An issue opened now makes no task, and the task no longer changes with its own, on again or not.
  await github.issue("plans", { number: 1, title: "Too bright on GitHub", close: true });
  await github.issue("plans", { title: "Opened while it was off" });
  await sync(page, projectId);
  await page.waitForTimeout(1_000);
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { number: 1, body: "Since Monday." });
  await github.issue("plans", { number: 2, body: "Still here." });
  await sync(page, projectId);
  expect([...(await tasksOf(page, projectId)).values()]).toMatchObject([
    { id, title: "Too bright", description: "At night.", status: "TODO", links: [{ kind: "ISSUE", number: 1, state: "CLOSED", follows: false, pasted: true }] },
  ]);

  await page.goto(`/tasks/${id}`);
  await expect(editLinks(page)).toHaveCount(0);
  await page.getByLabel("Title").fill("Too bright at night");
  await page.getByLabel("Title").press("Enter");
  await status(page, "To do").click();
  await page.getByRole("option", { name: "In progress" }).click();
  await expect(status(page, "In progress")).toBeVisible();
  expect((await tasksOf(page, projectId)).get("Too bright at night")).toMatchObject({ id, status: "IN_PROGRESS" });
  // Its issue stays on it as a link, which someone can take off.
  await pullRequests(page).getByRole("button", { name: "Remove #1 from this task" }).click();
  await expect(page.getByText("Link removed")).toBeVisible();
});

test("moving a task out of the project, or disconnecting it, ends the following too", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub issues mover");
  const elsewhere = uniqueName("Elsewhere");
  expect((await page.request.post("/api/projects", { data: { name: elsewhere } })).ok()).toBe(true);
  await setIssueSync(page, projectId, true);
  for (const title of ["Too bright", "Too slow"]) await github.issue("plans", { title });
  await sync(page, projectId);
  const tasks = await tasksOf(page, projectId);

  await page.goto(`/tasks/${tasks.get("Too bright")!.id}`);
  await page.getByRole("button", { name: /^Project: / }).click();
  await page.getByRole("option", { name: elsewhere }).click();
  await expect(page.getByText(`Moved to ${elsewhere}`)).toBeVisible();
  await expect(page.getByText("It no longer follows issue #1.")).toBeVisible();
  await expect(status(page, "To do")).toBeEnabled();
  await expect(editLinks(page)).toHaveCount(0);
  await expect(page.getByLabel("Title")).toBeEditable();

  await page.goto(`/projects/${projectId}`);
  await panel(page).getByRole("button", { name: "Disconnect" }).click();
  const dialog = page.getByRole("dialog", { name: `Disconnect ${github.full("plans")}?` });
  await expect(dialog).toContainText("Tasks made from its issues stay, and stop following them.");
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Repository disconnected")).toBeVisible();
  expect((await tasksOf(page, projectId)).get("Too slow")).toMatchObject({ status: "TODO", links: [] });

  // Connected again, the switch starts off, as for any repository.
  await connect(page, projectId, github);
  await expect(syncIssues(page)).not.toBeChecked();
  await synced(projectId);
  expect([...(await tasksOf(page, projectId)).keys()]).toEqual(["Too slow"]);
});
