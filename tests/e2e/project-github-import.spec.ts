import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { activity, connect, connectedProject, dueAgain, panel, settled, sync } from "./github-projects";
import { addEditor, expectAccessible, leaveAiBox, middayTimeZone, queryDatabase, sessionUserId } from "./helpers";
import { realtimeStubPort } from "./realtime-stub";

// #489: the owner and admins import the issues that a connected repository already has, 100 with each request, and go on
// with an import that was cancelled or left. GitHub is played by tests/e2e/github-app-stub.ts.
test.use({ timezoneId: middayTimeZone() });

type Run = { id: string; position: string | null; total: number; created: number; skipped: number; failed: number; finished: boolean };
type ImportedTask = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  createdAt: string;
  completedAt: string | null;
  projectId: string | null;
  labels: { label: { name: string } }[];
  links: { kind: string; number: number; state: string; follows: boolean; pasted: boolean }[];
};

const dialog = (page: Page) => page.getByRole("dialog");
const press = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
const choice = (page: Page, name: string) => dialog(page).getByRole("radio", { name, exact: true });
const choose = (page: Page, name: string) => dialog(page).getByText(name, { exact: true }).click();
const importButton = (page: Page, name = "Import issues") => panel(page).getByRole("button", { name, exact: true });
const progress = (page: Page) => dialog(page).getByRole("progressbar");

/** Many issues for a repository, "Issue 1" and so on. */
const issues = (count: number) => Array.from({ length: count }, (_, index) => `Issue ${index + 1}`);

/** The summary at the end: how many issues it created, skipped and failed. */
async function expectSummary(page: Page, ...numbers: [created: number, skipped: number, failed: number]) {
  await expect(dialog(page).getByRole("heading", { name: "Import finished" })).toBeVisible();
  await expect(dialog(page).getByRole("term")).toHaveText(["Created", "Skipped", "Failed"]);
  await expect(dialog(page).getByRole("definition")).toHaveText(numbers.map((number) => number.toLocaleString("en-US")));
}

/** The project's tasks as the app lists them, by title. */
async function tasksOf(page: Page, projectId: string) {
  const tasks = (await (await page.request.get("/api/tasks")).json()) as ImportedTask[];
  return Object.fromEntries(tasks.filter((task) => task.projectId === projectId).map((task) => [task.title, task]));
}

/** Holds back the browser's requests for an import's pages. `asked` waits for one, and `next` lets it go. */
async function holdPages(page: Page) {
  let waiting: (() => void) | null = null;
  await page.route("**/github/import", async (route) => {
    if (route.request().method() === "PATCH") await new Promise<void>((go) => (waiting = go));
    // The page can be gone by now, and its request with it.
    await route.continue().catch(() => undefined);
  });
  const asked = () => expect.poll(() => waiting !== null, { message: "the import asks for its next page" }).toBe(true);
  return {
    asked,
    async next() {
      await asked();
      waiting!();
      waiting = null;
    },
    /** For a page that was left while its request waited. */
    drop: () => void (waiting = null),
  };
}

async function setIssueSync(page: Page, projectId: string, on: boolean) {
  const response = await page.request.patch(`/api/projects/${projectId}/github`, { data: { syncIssues: on } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Imports through the API, as the dialog does. */
const importer = (request: APIRequestContext, projectId: string) => {
  const url = `/api/projects/${projectId}/github/import`;
  const run = async (response: Awaited<ReturnType<APIRequestContext["fetch"]>>) => {
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { run: Run }).run;
  };
  return {
    start: async (scope: string) => run(await request.post(url, { data: { scope } })),
    next: async ({ id, position }: Run) => run(await request.patch(url, { data: { id, position } })),
  };
};

test("a repository's open and closed issues become tasks once, however often they're imported", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub import owner", [
    { name: "plans", private: true, issues: ["Too bright", "Too slow", "Too loud"], pulls: ["Dim the lights"] },
  ]);
  await github.issue("plans", { number: 1, body: "At *night*.", labels: ["bug"] });
  await github.issue("plans", { number: 3, close: true });

  // The count for each choice comes before anything is made.
  await importButton(page).click();
  await expect(dialog(page)).toContainText(`Issues in ${github.full("plans")} become tasks in this project, closed ones as Done. Those that already did are skipped.`);
  await expect(choice(page, "Open")).toBeChecked();
  await expect(dialog(page).getByText("2 open issues")).toBeVisible();
  await expect(dialog(page)).toContainText("“Sync new issues” is off, so the tasks link to their issues but don't follow them.");
  await choose(page, "Closed");
  await expect(dialog(page).getByText("1 closed issue")).toBeVisible();
  await choose(page, "Both");
  await expect(dialog(page).getByText("3 issues")).toBeVisible();
  await expectAccessible(page, "the choice of issues");
  expect(await tasksOf(page, projectId)).toEqual({});

  await press(page, "Import").click();
  await expectSummary(page, 3, 0, 0);
  await expect(dialog(page)).toContainText(`Open and closed issues from ${github.full("plans")}.`);
  await expectAccessible(page, "the summary");
  await press(page, "Done").click();
  await expect(dialog(page)).toHaveCount(0);
  // They're on the page already.
  for (const title of ["Too bright", "Too slow", "Too loud"]) await expect(page.getByRole("article").filter({ hasText: title })).toBeVisible();

  const tasks = await tasksOf(page, projectId);
  const link = { kind: "ISSUE", follows: false, pasted: true };
  expect(tasks).toMatchObject({
    "Too bright": { description: "At *night*.", status: "TODO", completedAt: null, createdAt: "2026-10-20T15:00:00.000Z", links: [{ ...link, number: 1, state: "OPEN" }] },
    "Too slow": { status: "TODO", links: [{ ...link, number: 2, state: "OPEN" }] },
    "Too loud": { status: "DONE", completedAt: expect.any(String), links: [{ ...link, number: 3, state: "CLOSED" }] },
  });
  expect(Object.keys(tasks)).toHaveLength(3);
  expect(tasks["Too bright"].labels.map(({ label }) => label.name)).toEqual(["bug"]);
  // Activity says it once for all of them, and each task's history says who.
  const { rows } = await queryDatabase(`SELECT action::text, message FROM "Activity" WHERE "projectId" = $1 AND action <> 'CREATED_PROJECT'`, [projectId]);
  expect(rows).toEqual([{ action: "IMPORTED_TASKS", message: `Imported issues from ${github.full("plans")}` }]);
  await page.goto(`/tasks/${tasks["Too bright"].id}`);
  await expect(activity(page)).toContainText(/GitHub import owner \w+ created the task via GitHub \(issue #1\)/);
  await expect(page.getByLabel("Title")).toBeEditable();

  // Again, with one more on GitHub and one deleted here for good, which doesn't come back.
  expect((await page.request.delete(`/api/tasks/${tasks["Too slow"].id}`)).ok()).toBe(true);
  expect((await page.request.delete("/api/trash")).ok()).toBe(true);
  await github.issue("plans", { title: "Too dark" });
  await page.goto(`/projects/${projectId}`);
  await importButton(page).click();
  await choose(page, "Both");
  await expect(dialog(page).getByText("4 issues")).toBeVisible();
  await press(page, "Import").click();
  await expectSummary(page, 1, 3, 0);
  await expect(dialog(page)).toContainText("Skipped issues became tasks here before.");
  expect(Object.keys(await tasksOf(page, projectId)).sort()).toEqual(["Too bright", "Too dark", "Too loud"]);
});

test("with sync on, imported tasks follow their issues, whichever of the two made them", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub import follower", [{ name: "plans", issues: ["Too bright", "Too slow"] }]);
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { title: "Too dark" });
  await sync(page, projectId);
  expect(Object.keys(await tasksOf(page, projectId))).toEqual(["Too dark"]);

  await page.goto(`/projects/${projectId}`);
  await importButton(page).click();
  await expect(dialog(page)).toContainText("“Sync new issues” is on, so the tasks follow their issues.");
  await expect(dialog(page).getByText("3 open issues")).toBeVisible();
  await press(page, "Import").click();
  await expectSummary(page, 2, 1, 0);
  await press(page, "Done").click();
  const tasks = await tasksOf(page, projectId);
  expect(Object.values(tasks).map(({ links }) => links.map(({ follows, pasted }) => ({ follows, pasted })))).toEqual(Array(3).fill([{ follows: true, pasted: false }]));

  // They keep up with GitHub, and the next sync makes none of them again.
  await github.issue("plans", { number: 1, title: "Too bright at night", close: true });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 task moved.", changed: true });
  const after = await tasksOf(page, projectId);
  expect(Object.keys(after).sort()).toEqual(["Too bright at night", "Too dark", "Too slow"]);
  expect(after["Too bright at night"]).toMatchObject({ id: tasks["Too bright"].id, status: "DONE" });
});

test("a long import shows how far it is, and goes on after Cancel or leaving the page", async ({ page, context }) => {
  test.setTimeout(180_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub import resumer", [{ name: "plans", issues: issues(230), pulls: ["Not an issue"] }]);
  const pages = await holdPages(page);
  await importButton(page).click();
  await expect(dialog(page).getByText("230 open issues")).toBeVisible();
  await press(page, "Import").click();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "0 of 230 issues");
  await pages.next();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "100 of 230 issues");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "43");
  await expect(dialog(page)).toContainText("Keep this page open until it's done. If you leave, you can resume it later.");
  await expect(press(page, "Close")).toHaveCount(0);
  await expectAccessible(page, "an import that runs");

  // Cancel waits for the page that's on its way, and what's done stays.
  await pages.asked();
  await press(page, "Cancel").click();
  await expect(press(page, "Stopping...")).toBeDisabled();
  await pages.next();
  await expect(dialog(page).getByRole("heading", { name: "Import not finished" })).toBeVisible();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "200 of 230 issues");
  await expectAccessible(page, "an import that was cancelled");
  await press(page, "Close").click();
  await expect(importButton(page, "Resume import")).toBeVisible();

  // Another day, it goes on from there.
  await page.reload();
  await importButton(page, "Resume import").click();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "200 of 230 issues");
  await press(page, "Resume").click();
  await pages.next();
  await expectSummary(page, 230, 0, 0);
  await press(page, "Done").click();
  await expect(importButton(page)).toBeVisible();
  const count = () => queryDatabase(`SELECT count(*)::int AS tasks, count(DISTINCT title)::int AS titles FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect((await count()).rows).toEqual([{ tasks: 230, titles: 230 }]);
  // Three requests for three pages, and none twice.
  const asked = async () => (await github.state()).requests.filter(({ path }) => path.includes("sort=created")).length;
  expect(await asked()).toBe(3);

  // Left halfway, without Cancel.
  await importButton(page).click();
  await expect(dialog(page).getByText("230 open issues")).toBeVisible();
  await press(page, "Import").click();
  await pages.next();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "100 of 230 issues");
  await page.goto("/tasks");
  pages.drop();
  await page.goto(`/projects/${projectId}`);
  await importButton(page, "Resume import").click();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "100 of 230 issues");
  await press(page, "Resume").click();
  await pages.next();
  await pages.next();
  await expectSummary(page, 0, 230, 0);
  expect(await asked()).toBe(6);
  expect((await count()).rows).toEqual([{ tasks: 230, titles: 230 }]);
  await press(page, "Done").click();

  // Start over forgets how far one got.
  await importButton(page).click();
  await press(page, "Import").click();
  await pages.asked();
  await press(page, "Cancel").click();
  await pages.next();
  await press(page, "Start over").click();
  await expect(dialog(page).getByText("230 open issues")).toBeVisible();
  await press(page, "Cancel").click();
  await expect(importButton(page)).toBeVisible();
  await page.reload();
  await expect(importButton(page)).toBeVisible();
});

test("an import that was started over doesn't come back", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId } = await connectedProject(page, context, "GitHub import restarter", [{ name: "plans", issues: issues(120) }]);
  const pages = await holdPages(page);
  await importButton(page).click();
  await press(page, "Import").click();
  await pages.asked();
  await press(page, "Cancel").click();
  await pages.next();
  await expect(press(page, "Resume")).toBeVisible();
  // The page behind the dialog has the tasks, and this import, by the time it's started over.
  await expect(page.locator("article").filter({ hasText: "Issue 100" })).toBeAttached();
  await press(page, "Start over").click();
  await expect(dialog(page).getByText("120 open issues")).toBeVisible();
  await press(page, "Cancel").click();
  await expect(importButton(page)).toBeVisible();

  // One that takes this tab's place in another tab is the one that goes on.
  await importButton(page).click();
  await press(page, "Import").click();
  await pages.asked();
  await press(page, "Cancel").click();
  await pages.next();
  await expect(press(page, "Resume")).toBeVisible();
  const { start, next } = importer(page.request, projectId);
  await next(await start("open"));
  await press(page, "Resume").click();
  await pages.next();
  await expect(dialog(page).getByRole("alert")).toHaveText("Someone started this import over. Close this, then import again.");
  await press(page, "Close").click();
  await importButton(page, "Resume import").click();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "100 of 120 issues");
  await press(page, "Resume").click();
  await pages.next();
  await expectSummary(page, 20, 100, 0);
});

test("an import that loses the connection says so, and goes on once it's back", async ({ page, context }) => {
  await connectedProject(page, context, "GitHub import traveler", [{ name: "plans", issues: issues(120) }]);
  const pages = await holdPages(page);
  await importButton(page).click();
  await press(page, "Import").click();
  await pages.next();
  await expect(progress(page)).toHaveAttribute("aria-valuetext", "100 of 120 issues");
  await pages.asked();
  await context.setOffline(true);
  await pages.next();
  await expect(dialog(page).getByRole("alert")).toHaveText("Couldn't import the next issues. Try again.");
  // The page stays as it is: loading it again would bring the browser's own page for that.
  await page.waitForTimeout(1_000);
  await expect(press(page, "Resume")).toBeVisible();
  await context.setOffline(false);
  await press(page, "Resume").click();
  await pages.next();
  await expectSummary(page, 120, 0, 0);
});

test("the keyboard alone imports issues, and Escape cancels", async ({ page, context }) => {
  const { projectId } = await connectedProject(page, context, "GitHub import typist", [{ name: "plans", issues: issues(120) }]);
  const pages = await holdPages(page);
  await page.goto(`/projects/${projectId}`);
  await expect(importButton(page)).toBeVisible();
  await leaveAiBox(page);
  await importButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(choice(page, "Open")).toBeFocused();
  await expect(dialog(page).getByText("120 open issues")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(choice(page, "Closed")).toBeChecked();
  await expect(dialog(page).getByText("No closed issues")).toBeVisible();
  await expect(press(page, "Import")).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(choice(page, "Both")).toBeChecked();
  // On a phone, Import comes first on the screen, but not in the order.
  await page.keyboard.press("Tab");
  await expect(press(page, "Cancel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(press(page, "Import")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(press(page, "Cancel")).toBeFocused();
  await pages.asked();
  await page.keyboard.press("Escape");
  await expect(press(page, "Stopping...")).toBeVisible();
  await pages.next();
  await expect(press(page, "Resume")).toBeFocused();
  await page.keyboard.press("Enter");
  await pages.next();
  await expect(press(page, "Done")).toBeFocused();
  await expectSummary(page, 120, 0, 0);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(importButton(page)).toBeFocused();
});

test("over 2,000 issues, it asks for a narrower choice", async ({ page, context }) => {
  const { projectId, github } = await connectedProject(page, context, "GitHub import chooser", [{ name: "plans", issues: issues(2_003) }]);
  for (const number of [1, 2]) await github.issue("plans", { number, close: true });
  await importButton(page).click();
  await expect(dialog(page).getByText("2,001 open issues")).toBeVisible();
  await expect(dialog(page)).toContainText("One import takes up to 2,000 issues.");
  await expect(press(page, "Import")).toBeDisabled();
  await choose(page, "Both");
  await expect(dialog(page).getByText("2,003 issues")).toBeVisible();
  await expect(dialog(page)).toContainText("One import takes up to 2,000 issues. Choose Closed, which has 2.");
  await expect(press(page, "Import")).toBeDisabled();
  // The server says so too.
  const refused = await page.request.post(`/api/projects/${projectId}/github/import`, { data: { scope: "all" } });
  expect([refused.status(), await refused.json()]).toEqual([400, { error: "One import takes up to 2,000 issues. Choose Closed, which has 2." }]);

  await choose(page, "Closed");
  await press(page, "Import").click();
  await expectSummary(page, 2, 0, 0);
  expect(Object.keys(await tasksOf(page, projectId)).sort()).toEqual(["Issue 1", "Issue 2"]);
});

test("an issue that can't be imported keeps none of the others out, and the summary says why", async ({ page, context }) => {
  const { projectId, github } = await connectedProject(page, context, "GitHub import doubter", [{ name: "plans", issues: issues(5) }]);
  // The database takes no such character, and GitHub always says when an issue was opened.
  await github.issue("plans", { number: 2, title: "Issue\u0000 2" });
  await github.issue("plans", { number: 4, created_at: "" });
  await importButton(page).click();
  await expect(dialog(page).getByText("5 open issues")).toBeVisible();
  await press(page, "Import").click();
  await expectSummary(page, 3, 0, 2);
  await expect(dialog(page).getByRole("list", { name: "Failed issues" }).getByRole("listitem")).toHaveText(["#4 What GitHub said about it couldn't be read.", "#2 It couldn't be saved here."]);
  await expectAccessible(page, "a summary with failures");
  expect(Object.keys(await tasksOf(page, projectId)).sort()).toEqual(["Issue 1", "Issue 3", "Issue 5"]);
  await press(page, "Done").click();

  // Put right on GitHub, the next import takes them.
  await github.issue("plans", { number: 2, title: "Issue 2" });
  await github.issue("plans", { number: 4, created_at: "2026-10-21T15:00:00Z" });
  await importButton(page).click();
  await expect(dialog(page).getByText("5 open issues")).toBeVisible();
  await press(page, "Import").click();
  await expectSummary(page, 2, 3, 0);

  // When GitHub can't be read, the dialog says so and stays where it is.
  await press(page, "Done").click();
  await settled(page);
  await github.uninstall();
  await importButton(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(`AI Multi was uninstalled on GitHub, so it can't read ${github.full("plans")} any more.`);
  await expect(press(page, "Import")).toBeDisabled();
  await expect(press(page, "Count again")).toBeEnabled();
});

test("two tabs, or an import and a sync at once, make one task for each issue", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub import twins", [{ name: "plans", issues: issues(150) }]);
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { title: "Issue 151" });
  await settled(page);
  await page.goto("about:blank");
  const { start, next } = importer(page.request, projectId);
  const run = await start("all");
  expect(run).toMatchObject({ total: 151, created: 0, position: null, finished: false });

  // Two tabs ask for the first page, and only one of them counts.
  const [one, other] = await Promise.all([next(run), next(run)]);
  expect(one).toEqual(other);
  expect(one).toMatchObject({ created: 100, skipped: 0, finished: false });
  expect(await next(run), "the first page once more").toEqual(one);

  // The last one, while a sync brings the new issue too.
  await dueAgain(projectId);
  const [last, synced] = await Promise.all([next(one), page.request.post(`/api/projects/${projectId}/github/sync`)]);
  expect(synced.ok(), await synced.text()).toBe(true);
  expect(last).toMatchObject({ finished: true, failed: 0 });
  expect(last.created + last.skipped).toBe(151);
  const { rows } = await queryDatabase(`SELECT count(*)::int AS tasks, count(DISTINCT title)::int AS titles FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect(rows).toEqual([{ tasks: 151, titles: 151 }]);

  // Started over in another tab, the one from before doesn't go on.
  const again = await start("open");
  const old = await page.request.patch(`/api/projects/${projectId}/github/import`, { data: { id: run.id, position: null } });
  expect([old.status(), await old.json()]).toEqual([409, { error: "Someone started this import over. Close this, then import again." }]);
  expect(await next(again)).toMatchObject({ created: 0, skipped: 100 });

  // Another repository has issues of its own: nothing of this import is left.
  await page.goto(`/projects/${projectId}`);
  await expect(importButton(page, "Resume import")).toBeVisible();
  await panel(page).getByRole("button", { name: "Disconnect" }).click();
  await dialog(page).getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Repository disconnected")).toBeVisible();
  await connect(page, projectId, github);
  await expect(importButton(page)).toBeVisible();
});

test("others who have the project open see the tasks once an import stops or ends", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId } = await connectedProject(page, context, "GitHub import teller", [{ name: "plans", issues: issues(320) }]);
  const member = await addEditor(browser, page, projectId, "GitHub import watcher");
  const memberId = await sessionUserId(member.context());
  const live = async (path: string) => (await (await fetch(`http://127.0.0.1:${realtimeStubPort()}/test/${path}?user=${memberId}`)).json()) as { open: number; hints: number };
  await member.goto(`/projects/${projectId}`);
  await expect.poll(async () => (await live("sockets")).open).toBe(1);
  const task = (name: string) => member.getByRole("heading", { name, exact: true });
  const { hints } = await live("notified");
  // Once each time, and not for every page.
  const expectTold = (times: number) => expect.poll(async () => (await live("notified")).hints - hints, { message: "how often the others are told", timeout: 15_000 }).toBe(times);

  const pages = await holdPages(page);
  await importButton(page).click();
  await press(page, "Import").click();
  await pages.next();
  await pages.asked();
  await press(page, "Cancel").click();
  await pages.next();
  await expect(press(page, "Resume")).toBeVisible();
  await expectTold(1);
  await expect(task("Issue 200")).toBeVisible();
  await press(page, "Resume").click();
  await pages.next();
  await pages.next();
  await expectSummary(page, 320, 0, 0);
  await expect(task("Issue 320")).toBeVisible();
  await expectTold(2);
  await member.context().close();
});

test("importing is for the project's owner and admins", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId } = await connectedProject(page, context, "GitHub import keeper", [{ name: "plans", issues: ["Too bright"] }]);
  const member = await addEditor(browser, page, projectId, "GitHub import member");
  await member.goto(`/projects/${projectId}`);
  await expect(panel(member).getByRole("button", { name: "Sync now" })).toBeVisible();
  await expect(importButton(member)).toHaveCount(0);
  const url = `/api/projects/${projectId}/github/import`;
  expect((await member.request.post(url, { data: { scope: "open" } })).status()).toBe(403);

  // Made an admin, they can.
  const { members } = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as { members: { id: string }[] };
  const promoted = await page.request.patch(`/api/projects/${projectId}/members/${members[0].id}`, { data: { role: "ADMIN" } });
  expect(promoted.ok(), await promoted.text()).toBe(true);
  await member.reload();
  await importButton(member).click();
  await expect(dialog(member).getByText("1 open issue")).toBeVisible();
  await press(member, "Import").click();
  await expectSummary(member, 1, 0, 0);
  await member.context().close();

  const bad = await page.request.post(url, { data: { scope: "everything" } });
  expect([bad.status(), await bad.json()]).toEqual([400, { error: "Choose the open issues, the closed ones or both." }]);
});
