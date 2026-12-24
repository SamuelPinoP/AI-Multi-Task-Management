import { expect, test } from "@playwright/test";
import { expectHome, leaveAiBox, signUpAndLogIn, uniqueName } from "./helpers";
import { startServer, tapDatabase } from "./own-server";

// What people see while the database can't be reached, on a server whose way to it this test cuts.

test.skip(process.env.E2E_SERVER_MODE !== "start", "Two dev servers can't share a folder.");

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

test("while the database is out of reach a tab says so, the app around it stays, and Try again opens the tab once it's back (#777)", async ({ page }) => {
  const account = await signUpAndLogIn(page, "Outage");
  const title = uniqueName("Still here");
  expect((await page.request.post("/api/tasks", { data: { title } })).status()).toBe(201);
  await page.goto(server.origin);
  await expectHome(page);
  // Before the page has started, a click on a tab loads a new document, which leaves nothing in the browser.
  await leaveAiBox(page);
  // A tab's name goes on with its number, as in "Tasks, 1 to do".
  const openTab = (name: string) =>
    page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: new RegExp(`^${name}(,|$)`) }).click();
  await openTab("Tasks");
  await expect(page.getByText(title).filter({ visible: true }).first()).toBeVisible();
  await openTab("Home");
  await expectHome(page);

  const expectOnlyThePageFailed = async () => {
    await expect(page.getByRole("heading", { name: "We couldn't load this page." })).toBeVisible();
    await expect(page.getByRole("button", { name: `${account.name} Settings and theme` })).toBeVisible();
  };
  const tryAgain = page.getByRole("button", { name: "Try again" });

  // After a change, the next visit to a tab asks the server, for the app around the page too.
  await page.evaluate(() => fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "A change", content: "" }) }));
  database.cut();
  await openTab("Tasks");
  await expectOnlyThePageFailed();
  // One that wasn't opened yet, and trying again too early.
  await openTab("Notes");
  await expect(page).toHaveURL(/\/notes$/);
  await expectOnlyThePageFailed();
  const askedAgain = page.waitForRequest((request) => Boolean(request.headers().rsc));
  await tryAgain.click();
  await (await askedAgain).response();
  await expectOnlyThePageFailed();

  database.mend();
  await tryAgain.click();
  await expect(page.getByRole("heading", { level: 1, name: "Notes" })).toBeVisible();
  await expect(page.getByText("A change").filter({ visible: true }).first()).toBeVisible();
  await openTab("Tasks");
  await expect(page.getByText(title).filter({ visible: true }).first()).toBeVisible();

  // A full load has no app to keep.
  database.cut();
  expect((await page.goto(`${server.origin}/tasks`))?.status()).toBe(500);
});
