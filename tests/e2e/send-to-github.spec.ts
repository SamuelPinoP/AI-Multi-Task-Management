import { expect, test, type Page } from "@playwright/test";
import { activity, connectAccount, connectedProject, dueAgain, newProject, panel, pullRequests, setIssueSync, status, sync } from "./github-projects";
import { addEditor, expectAccessible, leaveAiBox, middayTimeZone, queryDatabase, signUpAndLogIn } from "./helpers";

// #490: "Send to GitHub" in a task's menu opens an issue from the task, in the repository its project is connected to, and
// links the task to it. GitHub is played by tests/e2e/github-app-stub.ts, which keeps what it's sent.
test.use({ timezoneId: middayTimeZone() });

type SentTask = {
  id: string;
  number: number;
  title: string;
  description: string | null;
  status: string;
  assignee: { name: string } | null;
  labels: { label: { name: string } }[];
  links: { kind: string; number: number; title: string; state: string; follows: boolean; pasted: boolean }[];
};

const more = (page: Page) => page.getByRole("button", { name: "More actions", exact: true });
const menuItem = (page: Page) => page.getByRole("menuitem", { name: "Send to GitHub" });
const question = (page: Page) => page.getByRole("dialog", { name: "Send this task to GitHub?" });
const send = (page: Page) => question(page).getByRole("button", { name: "Send to GitHub" });
const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
/** The issue's row on the task's page. */
const issueRow = (page: Page, title: string) => pullRequests(page).getByRole("listitem").filter({ hasText: title });

async function answer<Body>(response: Awaited<ReturnType<Page["request"]["get"]>>) {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as Body;
}

const addTask = async (page: Page, projectId: string | null, title: string, fields: Record<string, unknown> = {}) =>
  answer<SentTask>(await page.request.post("/api/tasks", { data: { title, projectId, ...fields } }));
const readTask = async (page: Page, id: string) => answer<SentTask>(await page.request.get(`/api/tasks/${id}`));
const labelNames = (task: SentTask) => task.labels.map(({ label }) => label.name).sort();

/** The people in the project besides its owner. */
const membersOf = async (page: Page, projectId: string) =>
  (await answer<{ members: { id: string; name: string; user: { id: string } }[] }>(await page.request.get(`/api/projects/${projectId}`))).members;

/** Adds labels to the project and gives their IDs. */
async function addLabels(page: Page, projectId: string, ...names: string[]) {
  const ids: string[] = [];
  for (const name of names) ids.push((await answer<{ id: string }>(await page.request.post("/api/labels", { data: { name, projectId } }))).id);
  return ids;
}

/** Opens the question from the menu on the task's page. */
async function ask(page: Page) {
  await more(page).click();
  await menuItem(page).click();
  await expect(question(page)).toBeVisible();
}

test("a task's menu opens an issue that says what the task says, and links the task to it", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sender", [
    { name: "plans", private: true, issues: ["From before"], labels: ["bug", "design"], assignable: ["hubot"] },
  ]);
  const editor = await addEditor(browser, page, projectId, "GitHub sender's editor");
  const [member] = await membersOf(page, projectId);
  await connectAccount(member.user.id, "Hubot");
  const description = "Everywhere, **also** at night.\n\n## Steps\n\n- [x] Pick the colors\n- [ ] Try them";
  const task = await addTask(page, projectId, "Dark mode", { description, assigneeId: member.id, labelIds: await addLabels(page, projectId, "Design", "Internal") });

  // From the menu to GitHub with the keyboard alone.
  await page.goto(`/tasks/${task.id}`);
  const origin = new URL(page.url()).origin;
  await leaveAiBox(page);
  await more(page).focus();
  await page.keyboard.press("Enter");
  await expect(menuItem(page)).toBeVisible();
  await expectAccessible(page, "the menu with Send to GitHub", '[role="menu"]');
  await page.keyboard.press("s");
  await expect(menuItem(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question(page)).toContainText(`This opens an issue in ${github.full("plans")} with the task's title and description. Everyone who can see the repository can read it.`);
  await expect(question(page)).toContainText("Labels go along if the repository has them, and the assignee if they connected a GitHub account.");
  await expect(question(page)).toContainText("“Sync new issues” is off, so the task links to the issue but doesn't follow it.");
  await expectAccessible(page, "the question before it's sent");
  // Enter by itself sends nothing: Cancel comes first.
  await expect(question(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(send(page)).toBeFocused();
  await page.keyboard.press("Enter");

  const toast = page.getByRole("listitem").filter({ hasText: "Sent to GitHub as issue #2" });
  await expect(toast).toContainText("Dark mode");
  await expect(question(page)).toHaveCount(0);
  const row = issueRow(page, "Dark mode");
  await expect(row.getByRole("link")).toHaveAccessibleName("Dark mode #2 (open issue, opens GitHub in a new tab)");
  await expect(row).toContainText("ai-multi-e2e[bot] · updated today at");
  await expectAccessible(page, "a task that was sent");
  // The page itself is GitHub's, which no test asks for.
  await context.route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>The issue</title>" }));
  const [opened] = await Promise.all([context.waitForEvent("page"), toast.getByRole("button", { name: "Open in GitHub" }).click()]);
  expect(opened.url()).toBe(`https://github.com/${github.full("plans")}/issues/2`);
  await opened.close();

  // The issue has the task's Markdown and its link, and of its labels the one GitHub has. GitHub would make the other.
  const { repositories, requests, installationTokens } = await github.state();
  const [plans] = repositories;
  const link = `${origin}/t/${task.number}`;
  expect(plans.issues[1]).toMatchObject({
    number: 2,
    title: "Dark mode",
    body: `${description}\n\nFrom AI Multi: [AM-${task.number}](${link})`,
    author: "ai-multi-e2e[bot]",
    labels: ["design"],
    assignees: ["hubot"],
    state: "open",
  });
  expect(plans.labels).toEqual(["bug", "design"]);
  await page.goto(link);
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));

  // One request opened it, with the only token that may write, and only for this.
  expect(requests.filter(({ path }) => path.endsWith("/issues"))).toEqual([{ path: `/repositories/${plans.id}/issues`, status: 201 }]);
  expect(installationTokens.filter(({ permissions }) => Object.values(permissions).includes("write"))).toEqual([{ repository_ids: [plans.id], permissions: { metadata: "read", issues: "write" } }]);

  // The task is as it was, still people's to change, and its menu no longer offers a second issue.
  const sent = await readTask(page, task.id);
  expect(sent).toMatchObject({ title: "Dark mode", description, status: "TODO", assignee: { name: member.name }, links: [{ kind: "ISSUE", number: 2, state: "OPEN", follows: false, pasted: true }] });
  expect(labelNames(sent)).toEqual(["Design", "Internal"]);
  await expect(page.getByLabel("Title")).toBeEditable();
  await more(page).click();
  await expect(page.getByRole("menuitem", { name: "Copy branch name" })).toBeVisible();
  await expect(menuItem(page)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Importing the repository's issues passes over it, and with the switch on later, the task still doesn't follow it.
  const importing = `/api/projects/${projectId}/github/import`;
  const { run } = await answer<{ run: { id: string; position: string | null } }>(await page.request.post(importing, { data: { scope: "all" } }));
  expect(await answer(await page.request.patch(importing, { data: { id: run.id, position: run.position } }))).toMatchObject({ run: { created: 1, skipped: 1, finished: true } });
  await setIssueSync(page, projectId, true);
  await github.issue("plans", { number: 2, body: "Changed on GitHub." });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 link updated." });
  const { rows } = await queryDatabase(`SELECT title, description FROM "Task" WHERE "projectId" = $1 ORDER BY title`, [projectId]);
  expect(rows).toEqual([{ title: "Dark mode", description }, { title: "From before", description: null }]);
  await editor.context().close();
});

test("while the project syncs new issues, the task follows the one it became", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sender who syncs", [{ name: "plans", private: true, labels: ["design"], assignable: ["hubot"] }]);
  await setIssueSync(page, projectId, true);
  // Someone who connected GitHub, but whom this repository's issues can't be assigned to.
  const editor = await addEditor(browser, page, projectId, "GitHub outsider");
  await editor.context().close();
  const [member] = await membersOf(page, projectId);
  await connectAccount(member.user.id, "octocat");
  const labelIds = await addLabels(page, projectId, "Design", "Internal");
  const task = await addTask(page, projectId, "Dark mode", { description: "Everywhere.\n\n## Steps\n\n- [ ] Pick the colors", labelIds, assigneeId: member.id });
  await page.goto(`/tasks/${task.id}`);
  await ask(page);
  await expect(question(page)).toContainText("What doesn't go along comes off the task.");
  await expect(question(page)).toContainText("“Sync new issues” is on, so the task follows the issue: its title, description, status, labels and assignee then change on GitHub.");
  await expectAccessible(page, "the question while the project syncs");
  await send(page).click();

  // At once, it's a task that follows its issue: the issue's words, without the line that leads back here, and its labels.
  await expect(page.getByText(`Follows issue #1 in ${github.full("plans")}`)).toBeVisible();
  await expect(page.getByLabel("Title")).not.toBeEditable();
  await expect(page.getByRole("region", { name: "Description" })).toHaveText("Everywhere.");
  await expect(page.getByRole("region", { name: "Steps" }).getByRole("listitem")).toHaveText(["Pick the colors"]);
  await expect(page.locator("#main-content")).not.toContainText("From AI Multi");
  await expect(properties(page)).toContainText("Design");
  await expect(properties(page)).not.toContainText("Internal");
  await expect(properties(page)).toContainText("Unassigned");
  await expect(status(page, "To do")).toHaveCount(0);
  await expect(issueRow(page, "Dark mode")).toContainText("This task follows it");
  await expectAccessible(page, "a task that follows the issue it became");
  const { repositories, requests } = await github.state();
  const [issue] = repositories[0].issues;
  expect(issue).toMatchObject({ assignees: [], labels: ["design"], body: expect.stringContaining(`[AM-${task.number}](`) });
  expect(repositories[0].issues).toHaveLength(1);
  expect(requests.filter(({ path }) => path.endsWith("/issues")).map((request) => request.status)).toEqual([422, 201]);

  // A sync has nothing to add, and later ones bring what changes on GitHub, still without that line.
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub.", changed: false });
  await github.issue("plans", { number: 1, title: "Dark mode for all", body: `${issue.body}\n\nAnd in print.`, close: true });
  await sync(page, projectId);
  const { rows } = await queryDatabase(`SELECT id, title, description, status::text FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect(rows).toEqual([{ id: task.id, title: "Dark mode for all", description: "Everywhere.\n\n## Steps\n\n- [ ] Pick the colors\n\nAnd in print.", status: "DONE" }]);
  await page.reload();
  await expect(activity(page)).toContainText("AI Multi marked it done via GitHub (issue #1)");
});

test("two people who send a task at once, during a sync, open one issue and make no second task", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub senders");
  const editor = await addEditor(browser, page, projectId, "GitHub senders' editor");
  await setIssueSync(page, projectId, true);
  const task = await addTask(page, projectId, "Dark mode");
  await page.goto("about:blank");
  await dueAgain(projectId);

  // GitHub takes its time. A sync asks it for what changed, then comes the first one's issue, which is in the answer to the
  // sync. The other request waits for the first.
  await github.hold();
  const asked = (count: number) => expect.poll(async () => (await github.state()).waiting, { message: "GitHub was asked" }).toBe(count);
  const syncing = page.request.post(`/api/projects/${projectId}/github/sync`);
  await asked(2);
  const url = `/api/tasks/${task.id}/github-issue`;
  const first = page.request.post(url);
  await asked(3);
  const second = editor.request.post(url);
  const queued = `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FROM "Project"%FOR NO KEY UPDATE%'`;
  await expect.poll(async () => (await queryDatabase(queued)).rowCount, { message: "the second request waits its turn" }).toBeGreaterThan(0);
  await github.release();

  expect((await first).status(), await (await first).text()).toBe(200);
  expect([(await second).status(), await (await second).json()]).toEqual([409, { error: "This task is linked to issue #1 already." }]);
  expect((await syncing).ok(), await (await syncing).text()).toBe(true);
  expect((await github.state()).repositories[0].issues).toHaveLength(1);
  const { rows } = await queryDatabase(`SELECT id FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect(rows).toEqual([{ id: task.id }]);
  expect((await readTask(page, task.id)).links).toMatchObject([{ number: 1, follows: true }]);
  await editor.context().close();
});

test("when GitHub opens no issue, the question says why and the task stays as it was", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sender without luck");
  const task = await addTask(page, projectId, "Dark mode", { description: "Everywhere." });
  const issues = async () => (await github.state()).repositories[0].issues.length;
  await page.goto(`/tasks/${task.id}`);
  await ask(page);

  const repo = github.full("plans");
  for (const [refusal, words] of [
    ["off", `Issues are turned off in ${repo}. Turn them on in its settings on GitHub, then send the task again.`],
    ["archived", `GitHub doesn't let AI Multi open issues in ${repo}. The repository may be archived.`],
    ["limit", "GitHub is limiting requests right now. Try again in a few minutes."],
  ] as const) {
    await github.refuse(refusal);
    // The button keeps the keyboard, to try again.
    await send(page).focus();
    await page.keyboard.press("Enter");
    await expect(question(page).getByRole("alert")).toHaveText(words);
    await expect(send(page)).toBeFocused();
  }
  await expectAccessible(page, "the question with a problem");
  expect(await issues()).toBe(0);
  expect(await readTask(page, task.id)).toMatchObject({ title: "Dark mode", description: "Everywhere.", links: [] });

  // An answer that gets lost: the issue may be there, so nothing asks again by itself.
  await github.refuse("lost");
  await send(page).click();
  await expect(question(page).getByRole("alert")).toHaveText(`GitHub didn't confirm the new issue, so it may be there already. Look in ${repo} before you send the task again.`);
  expect(await issues()).toBe(1);
  expect((await readTask(page, task.id)).links).toEqual([]);

  // Once GitHub is well again, it works.
  await github.refuse(null);
  await send(page).click();
  await expect(page.getByText("Sent to GitHub as issue #2")).toBeVisible();
  await expect(issueRow(page, "Dark mode")).toBeVisible();

  // More text than an issue can hold isn't sent at all, nor is anything without the app.
  const long = await addTask(page, projectId, "Too long", { description: "x".repeat(65_600) });
  const refused = await page.request.post(`/api/tasks/${long.id}/github-issue`);
  expect([refused.status(), await refused.json()]).toEqual([400, { error: "The description is too long for an issue on GitHub, which takes 65,536 characters. Shorten it, then send the task again." }]);
  await github.uninstall();
  const short = await addTask(page, projectId, "Too late");
  const uninstalled = await page.request.post(`/api/tasks/${short.id}/github-issue`);
  expect([uninstalled.status(), await uninstalled.json()]).toEqual([
    502,
    { error: `AI Multi was uninstalled on GitHub, so it can't open issues in ${repo}. The project's owner and admins can connect it again on the project's page.` },
  ]);
  expect(await issues()).toBe(2);
});

test("what's still being typed or saved goes along, or waits", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sender in a hurry");
  const task = await addTask(page, projectId, "Dark mode", { description: "Everywhere.\n\n## Steps\n\nPick the colors." });
  await page.goto(`/tasks/${task.id}`);

  // A section that's open holds words that aren't saved.
  await page.getByRole("button", { name: "Edit Steps" }).click();
  await page.getByLabel("Section text").fill("Pick the colors, then try them.");
  await ask(page);
  await expect(question(page)).toContainText("Save or cancel the section you're editing first, so the issue has it.");
  await expect(send(page)).toBeDisabled();
  await expectAccessible(page, "the question while a section is open");
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await expect(question(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Steps" })).toBeEnabled();

  // A title is saved as soon as it's left, for the menu here. A slow server has it before GitHub does.
  let save = () => {};
  const held = new Promise<void>((go) => (save = go));
  await page.route(`**/api/tasks/${task.id}`, async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.continue();
  });
  await page.getByLabel("Title").fill("Dark mode for all");
  await ask(page);
  await expect(send(page)).toBeDisabled();
  save();
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect(page.getByText("Sent to GitHub as issue #1")).toBeVisible();
  const [issue] = (await github.state()).repositories[0].issues;
  expect(issue.title).toBe("Dark mode for all");
  expect(issue.body).toContain("Pick the colors, then try them.");
});

test("it's offered only where it can work, to people who can edit the task", async ({ page, context, browser, isMobile }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await connectedProject(page, context, "GitHub sender from the list");
  const editor = await addEditor(browser, page, projectId, "GitHub sender who leaves");
  const task = await addTask(page, projectId, "Dark mode");
  const elsewhere = await addTask(page, await newProject(page), "Not connected");
  const personal = await addTask(page, null, "Mine alone");
  const url = (id: string) => `/api/tasks/${id}/github-issue`;
  const copies = page.getByRole("menuitem", { name: "Copy branch name" });

  // A project without a repository, and a task of no project.
  for (const { id } of [elsewhere, personal]) {
    await page.goto(`/tasks/${id}`);
    await more(page).click();
    await expect(copies).toBeVisible();
    await expect(menuItem(page)).toHaveCount(0);
    const refused = await page.request.post(url(id));
    expect([refused.status(), await refused.json()]).toEqual([409, { error: "Connect the task's project to GitHub first." }]);
  }

  // The Tasks page has it in the rows' menus. Phone rows have none (#521).
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name: "Dark mode", exact: true })).toBeVisible();
  if (isMobile) {
    await expect(page.getByRole("button", { name: /^More actions for / })).toHaveCount(0);
  } else {
    const rowMenu = (title: string) => page.getByRole("button", { name: `More actions for ${title}` });
    await rowMenu("Not connected").click();
    await expect(copies).toBeVisible();
    await expect(menuItem(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(copies).toHaveCount(0);
    await rowMenu("Dark mode").click();
    await menuItem(page).click();
    await send(page).click();
    await expect(page.getByText("Sent to GitHub as issue #1")).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    await rowMenu("Dark mode").click();
    await expect(copies).toBeVisible();
    await expect(menuItem(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect((await readTask(page, task.id)).links).toMatchObject([{ number: 1 }]);
  }

  // Nobody else gets that far: someone who left the project still sees the task they made there, but can't edit it.
  const left = await addTask(editor, projectId, "Made by someone who left");
  for (const { id } of await membersOf(page, projectId)) await page.request.delete(`/api/projects/${projectId}/members/${id}`);
  await editor.goto(`/tasks/${left.id}`);
  await more(editor).click();
  await expect(editor.getByRole("menuitem", { name: "Copy branch name" })).toBeVisible();
  await expect(menuItem(editor)).toHaveCount(0);
  expect((await editor.request.post(url(left.id))).status()).toBe(403);
  const { requests } = await github.state();
  expect(requests.filter(({ path }) => path.endsWith("/issues"))).toHaveLength(isMobile ? 0 : 1);
  await editor.context().close();

  const stranger = await browser.newContext();
  const theirs = await stranger.newPage();
  await signUpAndLogIn(theirs, "GitHub stranger");
  expect((await theirs.request.post(url(task.id))).status()).toBe(404);
  await stranger.close();

  // Disconnected, the menu is as it was before.
  await page.goto(`/projects/${projectId}`);
  await panel(page).getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog", { name: /^Disconnect / }).getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Repository disconnected")).toBeVisible();
  await page.goto(`/tasks/${left.id}`);
  await more(page).click();
  await expect(copies).toBeVisible();
  await expect(menuItem(page)).toHaveCount(0);
});
