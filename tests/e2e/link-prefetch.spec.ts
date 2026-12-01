import { expect, test, type Page } from "@playwright/test";
import { expectHome } from "./helpers";

/*
 * Links prefetch their page once someone rests the pointer or keyboard focus on them, not as soon as
 * they're on screen (#626). Every page is dynamic (the root layout reads the session cookie), so each
 * prefetch is two server requests, and opening Home prefetched every link in view: about 28 requests,
 * most of what a visitor cost on Vercel (#601).
 */

test.skip(process.env.E2E_SERVER_MODE !== "start", "Next.js prefetches links in production builds only.");

/** The pages prefetched from now on, once per request: Next.js asks for a page's server components with its prefetch header. */
function recordPrefetches(page: Page) {
  const pages: string[] = [];
  page.on("request", (request) => {
    if (!request.headers()["next-router-prefetch"]) return;
    const url = new URL(request.url());
    url.searchParams.delete("_rsc");
    pages.push(`${url.pathname}${url.search}`);
  });
  return pages;
}

test("opening Home prefetches none of its links, and neither does the phone's menu (#626)", async ({ page, isMobile }) => {
  const prefetched = recordPrefetches(page);

  // A new visitor lands on Home in a guest workspace, whose sample fills it with links.
  await page.goto("/");
  await expectHome(page);
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(prefetched).toEqual([]);

  // Coming back loads Home again, and again its links and the app's wait until someone heads for one.
  await page.reload();
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  expect(prefetched).toEqual([]);

  if (isMobile) {
    // The menu's links all come into view at once, and wait too.
    await page.getByRole("button", { name: /^Open navigation/ }).click();
    const notes = page.getByRole("dialog", { name: "Navigation" }).getByRole("link", { name: "Notes" });
    await expect(notes).toBeVisible();
    // A link focused from a keyboard prefetches its page, so once Notes is fetched nothing else has been.
    await notes.focus();
    await expect.poll(() => prefetched).toContain("/notes");
    expect(new Set(prefetched)).toEqual(new Set(["/notes"]));
  }
});

test("a link prefetches its page once the pointer or keyboard focus rests on it (#626)", async ({ page, isMobile }) => {
  test.skip(isMobile, "A tap opens a link at once, with no pointer resting on it first.");
  await page.goto("/");
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  const prefetched = recordPrefetches(page);

  // Pointing at Home's Plan my day prefetches the Planner,
  await page.getByRole("link", { name: "Plan my day" }).hover();
  await expect.poll(() => prefetched).toContain("/planner");
  // and focusing the sidebar's Notes from the keyboard prefetches Notes.
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await sidebar.getByRole("link", { name: "Notes", exact: true }).focus();
  await expect.poll(() => prefetched).toContain("/notes");

  // A guest's ✦ opens the sign-up pop-up rather than the AI page, so pointing at it prefetches nothing.
  await sidebar.getByRole("link", { name: "AI", exact: true }).hover();
  await sidebar.getByRole("link", { name: "Goals", exact: true }).hover();
  await expect.poll(() => prefetched).toContain("/goals");
  expect(new Set(prefetched)).toEqual(new Set(["/planner", "/notes", "/goals"]));
});
