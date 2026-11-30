import { expect, test } from "@playwright/test";
import { accountMenuButton, expectHome, openAccountMenu, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

/*
 * Every tab of a browser shares one session cookie, so logging out or in in one tab changes who the
 * others save as. Since logging out lands in a new guest workspace (#608), a tab still showing the
 * account would save into it.
 */

test("after logging out in one tab, a task added in another tab still showing the account doesn't land in the guest workspace", async ({
  context,
  page,
}) => {
  const account = await signUpAndLogIn(page, "Two tabs");
  const accountId = await sessionUserId(context);
  const other = await context.newPage();
  await other.goto("/tasks");
  const input = other.getByRole("textbox", { name: "Add a task", exact: true });
  await expect(input).toBeVisible();

  // Log out in the first tab: Home, in a new guest workspace with its sample.
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await expectHome(page);
  const guestId = await sessionUserId(context);
  expect(guestId).not.toBe(accountId);

  // The other tab still shows the account, and adds a task there.
  await expect(accountMenuButton(other)).toHaveAccessibleName(`${account.name} Settings and theme`);
  const title = uniqueName("Other tab task");
  const saved = other.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/tasks");
  await input.fill(title);
  await input.press("Enter");
  await saved;

  const { rows } = await queryDatabase<{ userId: string }>(`SELECT "userId" FROM "Task" WHERE title = $1`, [title]);
  expect(rows.map((row) => row.userId), "who the task was saved for").not.toContain(guestId);
});
