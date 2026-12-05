import { expect, test, type Page } from "@playwright/test";
import { accountMenuButton, openAccountMenu, plusTab, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

/*
 * Every tab of a browser shares one session cookie, so logging out or in in one tab changes who the others
 * act for. Since logging out lands in a new guest workspace (#608), a tab still showing the account saved
 * into it (#611). The other tabs say so instead, and the server refuses what they send meanwhile.
 */

/** Who tasks with this title were saved for. */
async function savedFor(title: string) {
  const { rows } = await queryDatabase<{ userId: string }>(`SELECT "userId" FROM "Task" WHERE title = $1`, [title]);
  return rows.map((row) => row.userId);
}

/** Logs out from the profile menu: Home, in a new guest workspace with its sample. */
async function logOut(page: Page) {
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
}

/** Logs in from the guest workspace's profile, with the pop-up (#543). */
async function logInFromGuest(page: Page, account: { name: string; username: string; password: string }) {
  const profile = page.getByRole("region", { name: "Guest workspace" });
  if (!(await profile.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await profile.getByRole("button", { name: "Log in", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Log in to AI Multi" });
  await dialog.getByLabel("Email or username").fill(account.username);
  await dialog.getByLabel("Password").fill(account.password);
  await dialog.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(accountMenuButton(page)).toHaveAccessibleName(`${account.name} Settings and theme`);
}

function taskPosted(page: Page) {
  return page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/tasks");
}

test("after logging out in one tab, another still showing the account says so, keeps what was typed and saves nothing in the guest workspace", async ({
  context,
  page,
  isMobile,
}) => {
  const account = await signUpAndLogIn(page, "Two tabs");
  const accountId = await sessionUserId(context);
  const other = await context.newPage();
  // Home's add box on a computer, as the Tasks page has none (#659). On a phone the Tasks page's add box is a sheet
  // from the + tab (#521), tapped again until the page listens: the tab can answer before the Tasks page has started.
  await other.goto(isMobile ? "/tasks" : "/");
  const input = other.getByRole("textbox", { name: "Add a task", exact: true });
  if (isMobile) {
    await expect(async () => {
      if (!(await input.isVisible())) await plusTab(other).click();
      await expect(input).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  }
  const title = uniqueName("Other tab task");
  await input.fill(title);

  await logOut(page);
  const guestId = await sessionUserId(context);
  expect(guestId).not.toBe(accountId);
  // The tab that logged out shows the guest workspace, with nothing to say.
  await expect(page.getByText("in another tab")).toHaveCount(0);

  // The other tab says so, and what was typed there stays.
  const banner = other.getByText("You logged out in another tab.");
  await expect(banner).toBeVisible();
  await expect(input).toHaveValue(title);

  // Saving there is refused, so the task lands in neither workspace.
  const refused = taskPosted(other);
  await input.press("Enter");
  expect((await refused).status()).toBe(401);
  expect(await savedFor(title)).toEqual([]);
  await expect(input).toHaveValue(title);

  // Back in the same account in the first tab, the other tab is right again: the notice goes and saving works.
  await logInFromGuest(page, account);
  await expect(banner).toHaveCount(0);
  const saved = taskPosted(other);
  await input.press("Enter");
  expect((await saved).status()).toBe(201);
  expect(await savedFor(title)).toEqual([accountId]);
});

test("after logging in from a guest workspace in one tab, another tab of the guest workspace says so, and Reload opens the account there", async ({
  context,
  page,
}) => {
  const account = await signUpAndLogIn(page, "Guest tabs");
  await logOut(page);
  const other = await context.newPage();
  await other.goto("/tasks");
  await expect(other.getByText("Write the launch post").first()).toBeVisible();

  await logInFromGuest(page, account);
  await expect(other.getByText("You logged in from another tab.")).toBeVisible();

  // What the guest workspace's tab sends now is refused, so the account doesn't get it.
  const title = uniqueName("Guest tab task");
  const status = await other.evaluate(
    async (taskTitle) =>
      (await fetch("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: taskTitle }) })).status,
    title,
  );
  expect(status).toBe(401);
  expect(await savedFor(title)).toEqual([]);

  await other.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(accountMenuButton(other)).toHaveAccessibleName(`${account.name} Settings and theme`);
  await expect(other).toHaveURL(/\/tasks$/);
  await expect(other.getByText("You logged in from another tab.")).toHaveCount(0);
});

test("after logging out in one tab, the Planner left open in another creates no task in the guest workspace", async ({ context, page, isMobile }) => {
  test.skip(isMobile, "The same form on every screen.");
  await signUpAndLogIn(page, "Planner tabs");
  // A recent note makes a suggestion that creates a task (src/lib/smart-planner.ts).
  const note = uniqueName("Planner note");
  expect((await page.request.post("/api/notes", { data: { title: note, content: "" } })).status()).toBe(201);
  const other = await context.newPage();
  await other.goto("/planner");
  const suggestion = other.getByRole("article").filter({ hasText: `Turn note into action: ${note}` });
  await expect(suggestion).toBeVisible();

  await logOut(page);
  await expect(other.getByText("You logged out in another tab.")).toBeVisible();
  // The planner saves with a form of its own, not the API.
  const sent = other.waitForResponse((response) => response.request().method() === "POST" && Boolean(response.request().headers()["next-action"]));
  await suggestion.getByRole("button", { name: "Create task" }).click();
  await sent;
  expect(await savedFor(`Action from note: ${note}`)).toEqual([]);
});

test("the API answers a request from a page made for someone else as signed out, and others as before", async ({ page, isMobile }) => {
  test.skip(isMobile, "No screen is involved.");
  await signUpAndLogIn(page, "Page user");
  const accountId = await sessionUserId(page.context());
  const post = (title: string, headers?: Record<string, string>) => page.request.post("/api/tasks", { data: { title }, headers });

  const refused = uniqueName("Refused task");
  expect((await post(refused, { "x-ai-multi-user": "someone-else" })).status()).toBe(401);
  expect((await page.request.get("/api/tasks", { headers: { "x-ai-multi-user": "someone-else" } })).status()).toBe(401);
  expect(await savedFor(refused)).toEqual([]);

  // From a page made for this account, or from something that doesn't say, such as a script: saved.
  const ownPage = uniqueName("Own page task");
  expect((await post(ownPage, { "x-ai-multi-user": accountId })).status()).toBe(201);
  const noHeader = uniqueName("Script task");
  expect((await post(noHeader)).status()).toBe(201);
  expect([...(await savedFor(ownPage)), ...(await savedFor(noHeader))]).toEqual([accountId, accountId]);
});
