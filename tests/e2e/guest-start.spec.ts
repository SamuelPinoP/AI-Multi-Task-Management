import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import {
  accountMenuButton,
  endSession,
  expectHome,
  holdGuestStart,
  isServerAction,
  openAccountMenu,
  openSection,
  refuseGuestStart,
  sessionUserId,
  signUpAndLogIn,
  userExists,
} from "./helpers";

/*
 * Visitors land in the app (#460): a new one gets a guest workspace with sample content and lands
 * on Home, started from the browser. So does a browser that has signed in before (#544), which logs
 * in from the guest profile, and so does logging out of an account. The start page starts it with a server
 * action, whose answer brings Home in place (#628).
 */

test("a new visitor lands on Home in a guest workspace with sample content", async ({ page, context, baseURL }) => {
  // Home comes with the answer to the start page's own request (#628): no reload, and no API route, which on
  // Vercel runs in a function of its own that usually has to start cold for it. Files aside, nothing else
  // reaches the server, from the page or from its service worker.
  const served: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(baseURL!).origin || url.pathname.startsWith("/_next/static/") || /\.\w+$/.test(url.pathname)) return;
    served.push(`${request.method()} ${url.pathname}${isServerAction(request) ? " (action)" : ""}`);
  });
  await page.goto("/");
  await expectHome(page);
  await expect(page).toHaveURL(/\/$/);
  // The sample: tasks around today in two projects, a note, and events.
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Fix the signup form" }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(served).toEqual(["GET /", "POST / (action)"]);

  // None of it counts against the guest's own.
  const profile = page.getByRole("region", { name: "Guest workspace" });
  if (!(await profile.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await expect(profile.getByText("5 left")).toBeVisible();
  await expect(profile.getByText("2 left")).toBeVisible();

  // The page is made for the new guest (#611), as if it had opened for them: no "another tab" banner, its
  // requests to the API name the guest, and the sidebar counts refresh from the next page on.
  await expect(page.getByText(/(in|from) another tab\./)).toHaveCount(0);
  const guest = await sessionUserId(context);
  const counts = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/workspace-nav");
  await openSection(page, "Notes");
  expect((await counts).headers()["x-ai-multi-user"]).toBe(guest);
});

test("a guest whose session ended gets a new workspace from Home, on a page of its own", async ({ page, context }) => {
  await page.goto("/");
  await expectHome(page);
  const first = await sessionUserId(context);
  await openSection(page, "Notes");
  await expect(page).toHaveURL(/\/notes$/);
  // The session ends while the page stays open, as 30 days unused or Log out of other devices would (#618).
  await endSession(context);

  // Home, opened from that page, is the start page again. The page was made for the first guest (#611), so the
  // new workspace opens on a page of its own instead of taking this one's place.
  const opened = page.waitForRequest((request) => request.isNavigationRequest() && new URL(request.url()).pathname === "/");
  await openSection(page, "Home");
  await opened;
  await expectHome(page);
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  expect(await sessionUserId(context)).not.toBe(first);
  await expect(page.getByText(/(in|from) another tab\./)).toHaveCount(0);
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
  // browser falls back to it when the start page's action says guests were switched off meanwhile.
  await refuseGuestStart(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign up free" })).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: "Log in", exact: true })).toHaveAttribute("href", "/login");
  await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
  await expect(page.getByText("Setting up your workspace…")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("link", { name: "Sign up free" }).click();
  await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
});

test("the start page's action refuses other sites, automated visitors and a second workspace", async ({ page, request }) => {
  // The action as the start page sends it, held back so that no workspace starts.
  const release = await holdGuestStart(page);
  const sent = page.waitForRequest(isServerAction);
  await page.goto("/");
  const action = await sent;
  await expect(page.getByText("The guest workspace didn't start.")).toBeVisible();
  await release();
  const send = (client: APIRequestContext, headers: Record<string, string>) =>
    client.post("/", {
      headers: {
        accept: action.headers().accept,
        "content-type": action.headers()["content-type"],
        "next-action": action.headers()["next-action"],
        "next-router-state-tree": action.headers()["next-router-state-tree"],
        ...headers,
      },
      data: action.postData() ?? "",
    });
  /** The answer, which never starts a session. */
  const answer = async (response: APIResponse) => {
    expect(response.headers()["set-cookie"] ?? "").not.toContain("ai_multi_task_session");
    return response.text();
  };

  // No browser headers saying it's this site: refused, so another site can't swap someone's session.
  expect(await answer(await send(request, {}))).toContain('"error":"cross-site"');
  expect(await answer(await send(request, { "sec-fetch-site": "cross-site" }))).toContain('"error":"cross-site"');
  // Another site's page names itself in Origin, and Next.js refuses the action before it runs.
  expect((await send(request, { origin: "https://elsewhere.example" })).ok()).toBe(false);

  // Crawlers that run scripts get none either.
  const crawler = { "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" };
  expect(await answer(await send(request, crawler))).toContain('"error":"automated"');

  // Someone already signed in keeps their session.
  await page.reload();
  await expectHome(page);
  const guest = await sessionUserId(page.context());
  expect(await answer(await send(page.request, { "sec-fetch-site": "same-origin" }))).toContain('"error":"signed-in"');
  expect(await sessionUserId(page.context())).toBe(guest);
});
