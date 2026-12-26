import { expect, test, type Page } from "@playwright/test";
import { accountMenuChoice, continueAsGuest, openAccountMenu } from "./helpers";

/*
 * Text size (DES-19, #338): the account menu's four sizes set the root font
 * size, so text, icons and spacing grow together, and the next page load
 * applies the saved size before the app's JavaScript runs. The open menu's
 * accessibility is scanned by accessibility.spec.ts.
 */

function rootFontSize(page: Page) {
  return page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
}

/** The computed font size of a throwaway element with these classes. */
function classFontSize(page: Page, className: string) {
  return page.evaluate((classes) => {
    const probe = document.createElement("span");
    probe.className = classes;
    probe.textContent = "A";
    document.body.append(probe);
    const size = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    return size;
  }, className);
}

test("the account menu changes the text size of the whole app, and a reload keeps it", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-text-size", "default");
  expect(await rootFontSize(page)).toBe(16);
  // The search button: a 2.125rem square on Home (#410), or 3rem in a phone's top bar (#779). includeHidden: the open
  // menu hides the rest of the page from role queries.
  const searchButton = (isMobile ? page.getByRole("banner", { includeHidden: true }) : page.locator("#main-content")).getByRole("button", {
    name: "Search",
    exact: true,
    includeHidden: true,
  });
  const buttonHeight = () => searchButton.evaluate((button) => button.getBoundingClientRect().height);
  expect(await buttonHeight()).toBe(isMobile ? 48 : 34);

  await openAccountMenu(page);
  const defaultSize = accountMenuChoice(page, /\bDefault$/);
  const large = accountMenuChoice(page, /\bLarge$/);
  await expect(defaultSize).toBeChecked();
  await large.click();

  await expect(html).toHaveAttribute("data-text-size", "large");
  // The menu stays open for trying more sizes, and shows which one is picked.
  await expect(large).toBeChecked();
  await expect(defaultSize).not.toBeChecked();
  // Text and spacing both grow: 14px body text becomes 15.75px, and the 34px search button 38.25px (a phone's 48px one, 54px).
  expect(await rootFontSize(page)).toBe(18);
  expect(await classFontSize(page, "text-sm")).toBe(15.75);
  expect(await buttonHeight()).toBe(isMobile ? 54 : 38.25);

  await page.keyboard.press("Escape");
  await page.reload();
  await expect(html).toHaveAttribute("data-text-size", "large");
  expect(await rootFontSize(page)).toBe(18);
});

test("a saved text size applies before the app's JavaScript runs, and an unknown one falls back to Default", async ({ page }) => {
  await continueAsGuest(page);
  const html = page.locator("html");

  await page.evaluate(() => localStorage.setItem("ai-multi-text-size", "larger"));
  // Without its scripts the app never starts, so only the inline script in <head> can set the size.
  await page.route(/\/_next\/static\//, (route) => (route.request().resourceType() === "script" ? route.abort() : route.continue()));
  await page.reload();
  await expect(html).toHaveAttribute("data-text-size", "larger");
  expect(await rootFontSize(page)).toBe(20);
  await page.unrouteAll();

  await page.evaluate(() => localStorage.setItem("ai-multi-text-size", "huge"));
  await page.reload();
  await expect(html).toHaveAttribute("data-text-size", "default");
  expect(await rootFontSize(page)).toBe(16);
});

// The app saves a theme, accent or text size only when someone picks one (#526). It used to save on
// start too, which could write "default" over a size the test above stored while Home was starting.
test("starting the app saves no theme, accent or text size, and picking one saves just that", async ({ page }) => {
  await page.addInitScript(() => {
    const keys = ["ai-multi-theme", "ai-multi-accent", "ai-multi-text-size"];
    const saves: string[] = [];
    (window as unknown as { settingSaves: string[] }).settingSaves = saves;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (keys.includes(key)) saves.push(`${key}=${value}`);
      setItem.call(this, key, value);
    };
  });
  const saves = () => page.evaluate(() => (window as unknown as { settingSaves: string[] }).settingSaves);

  await continueAsGuest(page);
  // The menu opens once the app has started, and React runs the start's effects before that.
  await openAccountMenu(page);
  const large = accountMenuChoice(page, /\bLarge$/);
  await expect(large).not.toBeChecked();
  expect(await saves()).toEqual([]);

  await large.click();
  await expect(page.locator("html")).toHaveAttribute("data-text-size", "large");
  expect(await saves()).toEqual(["ai-multi-text-size=large"]);
});

test("Small shrinks the text but keeps the smallest text at 11px, and phone fields at 16px", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  await openAccountMenu(page);
  await accountMenuChoice(page, /\bSmall$/).click();
  await expect(page.locator("html")).toHaveAttribute("data-text-size", "small");

  expect(await rootFontSize(page)).toBe(15);
  expect(await classFontSize(page, "text-sm")).toBe(13.125);
  expect(await classFontSize(page, "text-2xs")).toBe(11);

  // iOS Safari zooms into fields under 16px (#337), so on phones they stay 16px at Small too.
  await page.goto("/tasks");
  // A phone's search opens from its button (#521).
  if (isMobile) await page.getByRole("button", { name: "Search tasks" }).click();
  const search = page.getByPlaceholder("Search tasks");
  await expect(search).toBeVisible();
  expect(await search.evaluate((field) => parseFloat(getComputedStyle(field).fontSize))).toBe(isMobile ? 16 : 13.125);
});

test("at Larger the main pages still fit the screen without scrolling sideways", async ({ page }) => {
  await continueAsGuest(page);
  await page.evaluate(() => localStorage.setItem("ai-multi-text-size", "larger"));

  const overflowing: string[] = [];
  for (const path of ["/", "/tasks", "/events", "/notes", "/projects", "/chats"]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-text-size", "larger");
    await page.waitForLoadState("networkidle");
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, screen: window.innerWidth }));
    if (widths.page > widths.screen) overflowing.push(`${path}: ${widths.page}px wide on a ${widths.screen}px screen`);
  }
  expect(overflowing).toEqual([]);
});
