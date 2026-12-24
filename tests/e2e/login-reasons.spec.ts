import { expect, test } from "@playwright/test";
import { endSession, logIn, signUpAndLogIn } from "./helpers";

// #618: a link into the app opened signed out, and a session that ended while the app was open, both
// open the log-in page, which says why in one line and comes back to the page after logging in.

const LINK_LINE = "Log in to open this page.";
const ENDED_LINE = "Your session ended. Log in again to continue.";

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

  await endSession(context);
  await page.goto("/trash");
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=%2Ftrash$/);
  await expect(page.getByText(ENDED_LINE)).toBeVisible();

  // One that doesn't ask who's there, such as an address with no page: the app shell sends them to log in.
  await page.goto("/nowhere");
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=%2Fnowhere$/);
  await expect(page.getByText(ENDED_LINE)).toBeVisible();
});
