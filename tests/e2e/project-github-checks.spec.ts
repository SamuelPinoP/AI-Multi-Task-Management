import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { listen } from "./attached-files";
import { addTask, connectedProject, dueAgain, panel, readTask, settled, sync, synced, type Github } from "./github-projects";
import { addEditor, expectAccessible, leaveAiBox, middayTimeZone, queryDatabase } from "./helpers";

// #491: when a workflow's last run on the default branch of a project's connected repository failed, the project offers a
// task to fix it. GitHub is played by tests/e2e/github-app-stub.ts, where each test ends the runs it needs. The offers say
// when a run failed ("today at 3:42 PM"), so the browser runs where it's midday.
test.use({ timezoneId: middayTimeZone() });

const failingChecks = (page: Page) => panel(page).getByRole("list", { name: "Failing checks" });
const offer = (page: Page, check: string) => failingChecks(page).getByRole("listitem").filter({ hasText: `Fix failing check: ${check}` });

/**
 * Someone new, whose project is connected and has had the sync that connecting sets off, on a page that they opened since. So
 * only the test's own syncs find what its runs do.
 */
async function syncedProject(page: Page, context: BrowserContext, label: string) {
  const connected = await connectedProject(page, context, label);
  await synced(connected.projectId);
  await page.goto(`/projects/${connected.projectId}`);
  return connected;
}

/** The panel is there, with nothing on offer. */
async function expectNoOffers(page: Page) {
  await expect(panel(page).getByRole("button", { name: "Sync now" })).toBeVisible();
  await expect(failingChecks(page)).toHaveCount(0);
}

/** What GitHub answered each time it was asked for the runs. */
async function askedForRuns(github: Github) {
  return (await github.state()).requests.filter(({ path }) => path.includes("/actions/runs?")).map((request) => request.status);
}

test("a check that fails on the default branch comes with a task, which links to the run and names the commit", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await syncedProject(page, context, "GitHub checks owner");
  await github.run("plans", { workflow: "CI" });
  const failed = await github.run("plans", { workflow: "CI", conclusion: "failure", message: "Make *every* page blue (#12)\n\nIt was green." });
  // None of these says that the default branch passes, or that it doesn't.
  await github.run("plans", { workflow: "CI", branch: "blue-pages" });
  await github.run("plans", { workflow: "CI", event: "pull_request" });
  await github.run("plans", { workflow: "CI", conclusion: "cancelled" });
  await github.run("plans", { workflow: "Lint", conclusion: "failure", branch: "blue-pages" });
  await github.run("plans", { workflow: "Lint", conclusion: null });

  await settled(page);
  await dueAgain(projectId);
  await panel(page).getByRole("button", { name: "Sync now" }).click();
  await expect(panel(page).getByText("1 failing check found.")).toBeVisible();
  await expect(failingChecks(page).getByRole("listitem")).toHaveCount(1);
  await expect(offer(page, "CI")).toContainText(/ · main · failed today at \d+:\d\d [AP]M/);
  const run = `https://github.com/${github.full("plans")}/actions/runs/${failed.id}`;
  const commit = `https://github.com/${github.full("plans")}/commit/${failed.sha}`;
  await expect(offer(page, "CI").getByRole("link", { name: "Run #2 (opens GitHub in a new tab)" })).toHaveAttribute("href", run);
  await expect(offer(page, "CI").getByRole("link", { name: `${failed.sha.slice(0, 7)} (opens GitHub in a new tab)` })).toHaveAttribute("href", commit);
  await expect(offer(page, "CI")).toContainText("Make *every* page blue (#12)");
  await expectAccessible(page, "a failing check");

  await offer(page, "CI").getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Task created")).toBeVisible();
  await expectNoOffers(page);
  // A list shows the description's words, without the Markdown that makes its links.
  const said = `CI #2 failed on main, at commit ${failed.sha.slice(0, 7)}: Make *every* page blue (#12)`;
  await expect(page.getByRole("article").filter({ hasText: "Fix failing check: CI" })).toContainText(said);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Fix failing check: CI");
  const description = page.getByRole("region", { name: "Failed run" });
  await expect(description).toContainText(said);
  await expect(description.getByRole("link", { name: "CI #2" })).toHaveAttribute("href", run);
  await expect(description.getByRole("link", { name: failed.sha.slice(0, 7) })).toHaveAttribute("href", commit);
  const taskId = new URL(page.url()).pathname.split("/")[2];
  expect(await readTask(page, taskId)).toMatchObject({ status: "TODO", priority: "NONE" });

  // The same failure never comes back: not when it's run again, and not once its task is gone.
  await github.run("plans", { workflow: "CI", run_number: 2, conclusion: "timed_out" });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub.", changed: false });
  expect((await page.request.delete(`/api/tasks/${taskId}`)).ok()).toBe(true);
  await github.run("plans", { workflow: "CI", run_number: 2, conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ changed: false });
  await page.goto(`/projects/${projectId}`);
  await expectNoOffers(page);
});

test("a later failure comes with a task of its own, until the check passes", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await syncedProject(page, context, "GitHub checks later");
  const checks = `/api/projects/${projectId}/github/checks`;
  const first = await github.run("plans", { workflow: "CI", conclusion: "failure" });
  await sync(page, projectId);
  const created = await page.request.post(`${checks}/${first.id}`);
  expect(created.status(), await created.text()).toBe(201);
  const task = (await created.json()) as { id: string; number: number };

  // It failed again before anyone fixed it, which that task may well be about.
  await github.run("plans", { workflow: "CI", conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 failing check found.", changed: true });
  await page.goto(`/projects/${projectId}`);
  await expect(offer(page, "CI")).toContainText(`Run #2`);
  await expect(offer(page, "CI")).toContainText(`AM-${task.number} is still open for an earlier failure.`);
  await expect(offer(page, "CI").getByRole("link", { name: `AM-${task.number}` })).toHaveAttribute("href", `/tasks/${task.id}`);
  await expectAccessible(page, "a check that failed again");
  expect((await page.request.patch("/api/tasks/bulk", { data: { ids: [task.id], change: { status: "DONE" } } })).ok()).toBe(true);
  await page.reload();
  await expect(offer(page, "CI")).toBeVisible();
  await expect(offer(page, "CI")).not.toContainText("earlier failure");

  // An offer nobody took is for the last failure, and goes once a run passes, here the same one when it's run again.
  await github.run("plans", { workflow: "CI", conclusion: "failure" });
  await sync(page, projectId);
  await page.reload();
  await expect(failingChecks(page).getByRole("listitem")).toHaveCount(1);
  await expect(offer(page, "CI")).toContainText(`Run #3`);
  await github.run("plans", { workflow: "CI", run_number: 3 });
  await settled(page);
  await dueAgain(projectId);
  await panel(page).getByRole("button", { name: "Sync now" }).click();
  await expect(panel(page).getByText("1 check passes again.")).toBeVisible();
  await expectNoOffers(page);

  // A task that an AI app made for the run counts too (#479).
  const last = await github.run("plans", { workflow: "CI", conclusion: "startup_failure" });
  await sync(page, projectId);
  await page.reload();
  await expect(offer(page, "CI")).toContainText("Run #4");
  const made = await addTask(page, projectId, "Look into CI");
  const address = `https://github.com/${github.full("plans")}/actions/runs/${last.id}`;
  await queryDatabase(`INSERT INTO "TaskLink" (id, "taskId", url, kind, "updatedAt") VALUES ($1, $2, $3, 'SOURCE', now() AT TIME ZONE 'utc')`, [`source-${made.id}`, made.id, address]);
  await page.reload();
  await expectNoOffers(page);
});

test("dismissing a check is for everyone in the project and for good, and two people at once make one task", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await syncedProject(page, context, "GitHub checks pair");
  const editor = await addEditor(browser, page, projectId, "GitHub checks editor");
  // A run's own name can say little about its workflow, and a long one has to fit a phone.
  const workflow = "Build-and-publish-the-documentation-website-for-every-supported-language";
  await github.run("plans", { workflow: "CodeQL", name: "Push on main", conclusion: "failure", message: `Merge pull request #12 from ${github.login}/${"long-branch-name-".repeat(6)}` });
  const long = await github.run("plans", { workflow, conclusion: "failure", message: "" });
  await github.run("plans", { workflow: "CI" });
  expect(await sync(page, projectId)).toMatchObject({ message: "2 failing checks found." });

  // Both hear at once what the other one does.
  for (const tab of [page, editor]) {
    await listen(tab, `/projects/${projectId}`);
    await expect(failingChecks(tab).getByRole("listitem")).toHaveCount(2);
  }
  await expectAccessible(page, "two failing checks");
  await leaveAiBox(editor);
  await offer(editor, "CodeQL").getByRole("button", { name: "Dismiss" }).focus();
  await editor.keyboard.press("Enter");
  await expect(editor.getByText("Check dismissed")).toBeVisible();
  for (const tab of [page, editor]) {
    await expect(offer(tab, "CodeQL")).toHaveCount(0);
    await expect(offer(tab, workflow)).toBeVisible();
  }
  // Remembered when it's run again and fails again. A later run that fails is another failure.
  await github.run("plans", { workflow: "CodeQL", run_number: 1, conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ changed: false });
  await github.run("plans", { workflow: "CodeQL", conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 failing check found." });
  await listen(page, `/projects/${projectId}`);
  await expect(offer(page, "CodeQL")).toContainText("Run #2");

  const address = `/api/projects/${projectId}/github/checks/${long.id}`;
  const answers = await Promise.all([page, editor].map((tab) => tab.request.post(address)));
  expect(answers.map((answer) => answer.status()).sort()).toEqual([201, 409]);
  expect(await answers.find((answer) => answer.status() === 409)!.json()).toEqual({ error: "Someone already took care of this check, or it has run again since.", expired: true });
  const { rows } = await queryDatabase(`SELECT title FROM "Task" WHERE "projectId" = $1`, [projectId]);
  expect(rows).toEqual([{ title: `Fix failing check: ${workflow}` }]);

  // Someone took care of the other one a moment ago, which this page doesn't know yet.
  await expect(offer(page, workflow)).toHaveCount(0);
  await settled(page);
  await queryDatabase(`UPDATE "FailingCheck" SET state = 'DISMISSED' WHERE "projectId" = $1 AND name = 'CodeQL'`, [projectId]);
  await offer(page, "CodeQL").getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Someone already took care of this check, or it has run again since.")).toBeVisible();
  await expectNoOffers(page);
  await editor.context().close();
});

test("a sync asks for the runs once, and goes on without them when GitHub doesn't answer", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await syncedProject(page, context, "GitHub checks requests");
  await settled(page);
  const before = (await askedForRuns(github)).length;
  await github.run("plans", { workflow: "CI", conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 failing check found." });
  expect(await sync(page, projectId)).toMatchObject({ message: "Nothing new on GitHub." });
  expect((await askedForRuns(github)).slice(before)).toEqual([200, 304]);
  const [{ path }] = (await github.state()).requests.filter((request) => request.path.includes("/actions/runs?")).slice(before);
  expect(new URL(path, "https://api.github.com").search).toBe("?branch=main&status=completed&exclude_pull_requests=true&per_page=100");

  // Pull requests go on moving tasks, and the offer stays, though the check passes by now.
  const task = await addTask(page, projectId, "Dark mode");
  await github.pull("plans", { title: `Fixes AM-${task.number}` });
  await github.run("plans", { workflow: "CI" });
  await github.refuse("runs");
  expect(await sync(page, projectId)).toMatchObject({ message: "1 task moved, 1 link updated." });
  await page.goto(`/projects/${projectId}`);
  await expect(offer(page, "CI")).toBeVisible();
  await github.refuse(null);
  expect(await sync(page, projectId)).toMatchObject({ message: "1 check passes again." });

  // Without a repository there's nothing left of its checks.
  await github.run("plans", { workflow: "CI", conclusion: "failure" });
  await sync(page, projectId);
  expect((await page.request.delete(`/api/projects/${projectId}/github`, { data: {} })).ok()).toBe(true);
  const { rows } = await queryDatabase(
    `SELECT "githubDefaultBranch", "githubRunsEtag", (SELECT count(*)::int FROM "FailingCheck" WHERE "projectId" = "Project".id) AS checks FROM "Project" WHERE id = $1`,
    [projectId],
  );
  expect(rows).toEqual([{ githubDefaultBranch: null, githubRunsEtag: null, checks: 0 }]);
});

test("a project follows its repository to another default branch", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { projectId, github } = await syncedProject(page, context, "GitHub checks branch");
  await settled(page);
  const branch = async () => (await queryDatabase<{ branch: string | null }>(`SELECT "githubDefaultBranch" AS branch FROM "Project" WHERE id = $1`, [projectId])).rows[0].branch;
  expect(await branch()).toBe("main");
  // One connected before the app kept it: the next sync asks for it.
  await queryDatabase(`UPDATE "Project" SET "githubDefaultBranch" = NULL WHERE id = $1`, [projectId]);
  await github.run("plans", { workflow: "CI", conclusion: "failure" });
  expect(await sync(page, projectId)).toMatchObject({ message: "1 failing check found." });
  expect(await branch()).toBe("main");

  await github.setDefaultBranch("plans", "trunk");
  await github.run("plans", { workflow: "Nightly", conclusion: "failure" });
  await page.goto(`/projects/${projectId}`);
  await expect(offer(page, "CI")).toBeVisible();
  await expect.poll(branch).toBe("trunk");
  expect(await sync(page, projectId)).toMatchObject({ message: "1 failing check found." });
  await page.reload();
  await expect(offer(page, "Nightly")).toContainText(" · trunk · failed today at");
});
