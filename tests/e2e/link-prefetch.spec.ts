import { expect, test, type Page } from "@playwright/test";
import { expectHome } from "./helpers";

/*
 * A tab loads ahead once someone rests the pointer or keyboard focus on a link to it, not as soon as
 * the link is on screen (#626). Every page is dynamic (the root layout reads the session cookie), so
 * each one is two server requests, and opening Home prefetched every link in view: about 28 requests,
 * most of what a visitor cost on Vercel (#601). It comes whole, so the click asks for nothing more (#777).
 */

test.skip(process.env.E2E_SERVER_MODE !== "start", "Next.js prefetches links in production builds only.");

/** The pages loaded without a new document from now on, once per request: a page's outline is one, and what's on it another. */
function recordPages(page: Page) {
  const pages: string[] = [];
  page.on("request", (request) => {
    if (!request.headers().rsc) return;
    const url = new URL(request.url());
    url.searchParams.delete("_rsc");
    pages.push(`${url.pathname}${url.search}`);
  });
  return pages;
}

test("opening Home prefetches none of its links, and neither does the phone's menu (#626)", async ({ page, isMobile }) => {
  const loaded = recordPages(page);

  // A new visitor lands on Home in a guest workspace, whose sample fills it with links.
  await page.goto("/");
  await expectHome(page);
  await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(loaded).toEqual([]);

  // Coming back loads Home again, and again its links and the app's wait until someone heads for one.
  await page.reload();
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  expect(loaded).toEqual([]);

  if (isMobile) {
    // The menu's links all come into view at once, and wait too.
    await page.getByRole("button", { name: /^Open navigation/ }).click();
    const notes = page.getByRole("dialog", { name: "Navigation" }).getByRole("link", { name: "Notes" });
    await expect(notes).toBeVisible();
    // A link focused from a keyboard prefetches its page, so once Notes is fetched nothing else has been.
    await notes.focus();
    await expect.poll(() => loaded).toContain("/notes");
    expect(new Set(loaded)).toEqual(new Set(["/notes"]));
  }
});

test("a tab loads ahead once the pointer or keyboard focus rests on its link, and the click asks for nothing more (#626, #777)", async ({ page, isMobile }) => {
  test.skip(isMobile, "A tap opens a link at once, with no pointer resting on it first.");
  await page.goto("/");
  await expectHome(page);
  await page.waitForLoadState("networkidle");
  const loaded = recordPages(page);

  // Pointing at Home's Plan my day loads the Planner,
  await page.getByRole("link", { name: "Plan my day" }).hover();
  await expect.poll(() => loaded).toContain("/planner");
  // and focusing the sidebar's Notes from the keyboard loads Notes.
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await sidebar.getByRole("link", { name: "Notes", exact: true }).focus();
  await expect.poll(() => loaded).toContain("/notes");

  // A guest's ✦ opens the sign-up pop-up rather than the AI page, so pointing at it loads nothing. Neither does a link
  // to a page that isn't a tab, such as a task.
  await sidebar.getByRole("link", { name: "AI", exact: true }).hover();
  await page.waitForTimeout(300);
  await page.getByRole("link", { name: "Write the launch post" }).first().hover();
  await page.waitForTimeout(300);
  const goals = sidebar.getByRole("link", { name: "Goals", exact: true });
  await goals.hover();
  await expect.poll(() => loaded.filter((path) => path === "/goals")).toHaveLength(2);
  expect(new Set(loaded)).toEqual(new Set(["/planner", "/notes", "/goals"]));

  await goals.click();
  await expect(page.getByRole("heading", { level: 1, name: "Goals" })).toBeVisible();
  expect(loaded.filter((path) => path === "/goals")).toHaveLength(2);
});
