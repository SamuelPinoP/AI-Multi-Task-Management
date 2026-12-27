import { expect, type BrowserContext, type Locator, type Page, type Request } from "@playwright/test";
import { loginToGithub } from "./github-app-stub";
import { queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

// A project connected to a repository on GitHub's stand-in (./github-app-stub.ts), and its syncs, for the specs about what
// they bring, pull requests (#283) and issues (#488), and about the tasks that become issues (#490).

type CreatedTask = { id: string; number: number; title: string };
export type Github = Awaited<ReturnType<typeof loginToGithub>>;

export const panel = (page: Page) => page.getByRole("region", { name: "GitHub" });
export const pullRequests = (page: Page) => page.getByRole("region", { name: /^Pull requests/ });
export const activity = (page: Page) => page.getByRole("region", { name: "Activity" });
export const status = (page: Page, name: string) => page.getByRole("button", { name: `Status: ${name}`, exact: true });

export async function newProject(page: Page) {
  const response = await page.request.post("/api/projects", { data: { name: uniqueName("GitHub sync") } });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

export async function addTask(page: Page, projectId: string | null, title: string) {
  const response = await page.request.post("/api/tasks", { data: { title, projectId } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as CreatedTask;
}

/** What each page asked the server and has no answer to yet. */
const unanswered = new WeakMap<Page, Set<Request>>();

function countRequests(page: Page) {
  const asked = new Set<Request>();
  unanswered.set(page, asked);
  page.on("request", (request) => {
    // Another page: Chrome may never say what became of the last one's.
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) asked.clear();
    asked.add(request);
  });
  page.on("requestfinished", (request) => asked.delete(request));
  page.on("requestfailed", (request) => asked.delete(request));
}

/** Someone new, whose project is connected to their private repository "plans". */
export async function connectedProject(page: Page, context: BrowserContext, label: string, repositories: Parameters<typeof loginToGithub>[1]["repositories"] = [{ name: "plans", private: true }]) {
  countRequests(page);
  await signUpAndLogIn(page, label);
  const projectId = await newProject(page);
  const github = await loginToGithub(context, { authorized: true, installed: repositories.map(({ name }) => name), repositories });
  await connect(page, projectId, github);
  return { projectId, github };
}

export async function connect(page: Page, projectId: string, github: Github) {
  await page.goto(`/projects/${projectId}`);
  await panel(page).getByRole("button", { name: "Connect GitHub" }).click();
  await page.getByRole("dialog", { name: "Choose a repository" }).getByRole("option", { name: github.full("plans") }).click();
  await expect(panel(page).getByRole("button", { name: "Disconnect" })).toBeVisible();
}

/** Waits for the project's last sync to end, then makes it 3 minutes old, so the next page that shows its tasks asks GitHub again. */
export async function dueAgain(projectId: string) {
  const age = `UPDATE "Project" SET "githubSyncStartedAt" = "githubSyncStartedAt" - interval '3 minutes', "githubSyncedAt" = "githubSyncedAt" - interval '3 minutes'
    WHERE id = $1 AND "githubSyncedAt" = "githubSyncStartedAt"`;
  await expect.poll(async () => (await queryDatabase(age, [projectId])).rowCount, { message: "the last sync ends" }).toBe(1);
}

/** Waits for a sync set off since `dueAgain`, by a page the test opened, say. */
export async function synced(projectId: string) {
  const recent = `SELECT 1 FROM "Project" WHERE id = $1 AND "githubSyncedAt" = "githubSyncStartedAt" AND "githubSyncedAt" > now() AT TIME ZONE 'utc' - interval '2 minutes'`;
  await expect.poll(async () => (await queryDatabase(recent, [projectId])).rowCount, { message: "a page sets off a sync" }).toBe(1);
}

/**
 * Waits until the page has all its answers, before `dueAgain` and a sync the test is about. Until then, what someone clicked
 * may not be saved, and a page that's being drawn again, say after a change in the project, asks GitHub too once it's sent: it
 * could take that sync's turn. A page that just loaded hasn't asked for anything yet, so this waits for its GitHub panel too:
 * answering that one, the server may write down the repository's new name or default branch (#829).
 */
export async function settled(page: Page) {
  await expect(panel(page).getByText("Loading from GitHub...")).toHaveCount(0);
  await expect.poll(() => [...unanswered.get(page)!].map((request) => request.url()), { message: "the page has its answers" }).toEqual([]);
}

/** Brings the project up to date, as Sync now does. */
export async function sync(page: Page, projectId: string) {
  await settled(page);
  await dueAgain(projectId);
  const response = await page.request.post(`/api/projects/${projectId}/github/sync`);
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { message: string; changed: boolean };
}

/** Turns "Sync new issues" on or off, as the panel does. */
export async function setIssueSync(page: Page, projectId: string, on: boolean) {
  const response = await page.request.patch(`/api/projects/${projectId}/github`, { data: { syncIssues: on } });
  expect(response.ok(), await response.text()).toBe(true);
  expect(await response.json()).toMatchObject({ syncIssues: on });
}

/** Clicks what opens `address` on GitHub in a new tab. The page there is GitHub's own, which no test asks for, so an empty one stands in. */
export async function expectOpensOnGithub(context: BrowserContext, button: Locator, address: string) {
  const pages = "https://github.com/**";
  await context.route(pages, (route) => route.fulfill({ contentType: "text/html", body: "<title>GitHub</title>" }));
  const [opened] = await Promise.all([context.waitForEvent("page"), button.click()]);
  expect(opened.url()).toBe(address);
  await opened.close();
  await context.unroute(pages);
}

/** Gives someone the GitHub username they'd have after connecting GitHub (#487). */
export async function connectAccount(userId: string, username: string) {
  const { rowCount } = await queryDatabase(`UPDATE "User" SET "githubUsername" = $2 WHERE id = $1`, [userId, username]);
  expect(rowCount).toBe(1);
}

export async function readTask(page: Page, id: string) {
  return (await (await page.request.get(`/api/tasks/${id}`)).json()) as {
    status: string;
    priority: string;
    links: { number: number; closes: boolean; pasted: boolean; follows: boolean }[];
  };
}
