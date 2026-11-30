import { createHash } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { queryDatabase, signUpAndLogIn } from "./helpers";

// #618: a link into the app opened signed out, and a session that ended while the app was open, both
// open the log-in page, which says why in one line and comes back to the page after logging in.

const LINK_LINE = "Log in to open this page.";
const ENDED_LINE = "Your session ended. Log in again to continue.";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Ends this browser's session as Log out of other devices does from elsewhere: the cookie stays, the session is gone. */
async function endSession(context: BrowserContext) {
  const cookie = (await context.cookies()).find((item) => item.name === "ai_multi_task_session");
  expect(cookie, "session cookie").toBeTruthy();
  await queryDatabase(`DELETE FROM "Session" WHERE token = $1`, [sha256(cookie!.value)]);
}

async function logIn(page: Page, email: string, password: string) {
  await page.getByLabel("Email or username").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

test("a link opened signed out says to log in to open the page, then opens it", async ({ page, context }) => {
  const { email, password } = await signUpAndLogIn(page, "E2E login reason");
  await context.clearCookies();

  // A page that doesn't exist asks the same way: the line gives nothing away.
  await page.goto("/t/999999999");
  await expect(page).toHaveURL(/\/login\?error=login-required&next=%2Ft%2F999999999$/);
  await expect(page.getByText(LINK_LINE)).toBeVisible();

  await page.goto("/tasks");
  await expect(page).toHaveURL(/\/login\?error=login-required&next=%2Ftasks$/);
  await expect(page.getByText(LINK_LINE)).toBeVisible();
  await logIn(page, email, password);
  await expect(page).toHaveURL(/\/tasks$/);
});

test("a session that ended says so, and logging in again comes back to the page", async ({ page, context }) => {
  const { email, password } = await signUpAndLogIn(page, "E2E login reason");

  // A page rendered on the server (requirePageUser).
  await endSession(context);
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=%2Ftoday$/);
  await expect(page.getByText(ENDED_LINE)).toBeVisible();
  await expect(page.getByText(LINK_LINE)).toHaveCount(0);
  await logIn(page, email, password);
  await expect(page).toHaveURL(/\/today$/);

  // A page that loads its data in the browser, which the app shell sends to log in.
  await endSession(context);
  await page.goto("/trash");
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=%2Ftrash$/);
  await expect(page.getByText(ENDED_LINE)).toBeVisible();
});
