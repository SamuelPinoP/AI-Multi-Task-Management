import { expect, test } from "@playwright/test";
import { accountMenuButton, expectHome, openAccountMenu, sessionUserId, signUpAndLogIn, userExists } from "./helpers";

/*
 * Visitors land in the app (#460): a new one gets a guest workspace with sample content and lands
 * on Home, started from the browser. So does a browser that has signed in before (#544), which logs
 * in from the guest profile, and so does logging out of an account.
 */

test("a new visitor lands on Home in a guest workspace with sample content", async ({ page }) => {
  await page.goto("/");
  await expectHome(page);
  await expect(page).toHaveURL(/\/$/);
  // The sample: tasks around today in two projects, a note, and events.
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Fix the signup form" }).first()).toBeVisible();

  // None of it counts against the guest's own.
  const profile = page.getByRole("region", { name: "Guest workspace" });
  if (!(await profile.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await expect(profile.getByText("5 left")).toBeVisible();
  await expect(profile.getByText("2 left")).toBeVisible();
});

test("logging out lands in a guest workspace like every visitor, and Log in opens the account again", async ({ page, context }) => {
  const account = await signUpAndLogIn(page, "Returning");
  const accountId = await sessionUserId(context);
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Log out" }).click();

  // Like every visitor (#544): Home in a new guest workspace, not the log-in page, with no form open.
  await expectHome(page);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Email or username")).toHaveCount(0);
  const guest = await sessionUserId(context);
  expect(guest).not.toBe(accountId);
  // Signing in to an account remembers that this browser has, for 400 days: it lands here all the same.
  expect((await context.cookies()).map((cookie) => cookie.name)).toContain("ai_multi_signed_in_before");

  // Log in, in the guest profile, opens the pop-up (#543), and logging in opens the account.
  const profile = page.getByRole("region", { name: "Guest workspace" });
  if (!(await profile.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await profile.getByRole("button", { name: "Log in", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Log in to AI Multi" });
  await dialog.getByLabel("Email or username").fill(account.username);
  await dialog.getByLabel("Password").fill(account.password);
  await dialog.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(accountMenuButton(page)).toHaveAccessibleName(`${account.name} Settings and theme`);
  await expectHome(page);
  await expect(page.getByRole("region", { name: "Guest workspace" })).toHaveCount(0);

  // The guest workspace held only its sample, so it went with the login instead of staying behind.
  expect(await userExists(guest)).toBe(false);
});

test("old /logout links go Home, signed out or in, and never end a session", async ({ page, context, request }) => {
  // Signed out: Home, which starts a guest workspace, not the log-in page.
  const signedOut = await request.get("/logout", { maxRedirects: 0 });
  expect(signedOut.status()).toBe(307);
  expect(new URL(signedOut.headers().location, "http://local.invalid").pathname).toBe("/");
  await page.goto("/logout");
  await expectHome(page);
  await expect(page).toHaveURL(/\/$/);

  // Signed in, the same: a link's prefetch must never log anyone out.
  const guest = await sessionUserId(context);
  await page.goto("/logout");
  await expectHome(page);
  expect(await sessionUserId(context)).toBe(guest);
});

test("without scripts, / only shows the start page and makes no workspace", async ({ browser, baseURL }) => {
  // The uptime check and link previews read "/" this way.
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "AI Multi" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
    expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain("ai_multi_task_session");
  } finally {
    await context.close();
  }
});

test("with guest workspaces off, / offers sign-up and log-in instead of a log-in wall", async ({ page }) => {
  // The server shows this when GUEST_LOGIN_ENABLED is off, as on previews until it's turned on; the
  // browser falls back to it when the start route says guests were switched off meanwhile.
  await page.route("**/api/auth/guest/start", (route) => route.fulfill({ status: 403, json: { error: "guest-disabled" } }));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign up free" })).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: "Log in", exact: true })).toHaveAttribute("href", "/login");
  await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
  await expect(page.getByText("Setting up your workspace…")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("link", { name: "Sign up free" }).click();
  await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
});

test("the start route refuses other sites, automated visitors and a second workspace", async ({ page, request }) => {
  // No browser headers saying it's this site: refused, so another site can't swap someone's session.
  const bare = await request.post("/api/auth/guest/start", { data: {} });
  expect(bare.status()).toBe(403);
  expect(await bare.json()).toEqual({ error: "cross-site" });
  expect((await request.post("/api/auth/guest/start", { data: {}, headers: { "sec-fetch-site": "cross-site" } })).status()).toBe(403);

  // Crawlers that run scripts get none either.
  const crawler = await request.post("/api/auth/guest/start", {
    data: {},
    headers: { "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
  });
  expect(crawler.status()).toBe(403);
  expect(await crawler.json()).toEqual({ error: "automated" });

  // Someone already signed in keeps their session.
  await page.goto("/");
  await expectHome(page);
  const again = await page.request.post("/api/auth/guest/start", { data: {}, headers: { "sec-fetch-site": "same-origin" } });
  expect(again.status()).toBe(409);
});
