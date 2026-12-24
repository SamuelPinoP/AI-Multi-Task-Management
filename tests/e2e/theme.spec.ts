import { expect, test, type Page } from "@playwright/test";
import { accountMenu, accountMenuChoice, continueAsGuest, expectHome, openAccountMenu, openSearchWithShortcut } from "./helpers";

/*
 * The theme (#807): System, Light or Dark in the account menu. System is what everyone starts with. It saves nothing and
 * goes by the device, which is a light one here until a test turns it dark. Contrast in light and dark is checked by
 * src/lib/design-tokens.test.ts and accessibility.spec.ts.
 */

const DARK = /\bdark\b/;

function savedTheme(page: Page) {
  return page.evaluate(() => localStorage.getItem("ai-multi-theme"));
}

/** Opens the account menu and checks that it has this theme picked, and only this one. */
async function expectPicked(page: Page, picked: "System" | "Light" | "Dark") {
  await openAccountMenu(page);
  for (const theme of ["System", "Light", "Dark"]) {
    await expect(accountMenuChoice(page, new RegExp(`^${theme}`))).toBeChecked({ checked: theme === picked });
  }
}

/** Picks a theme in the open account menu and closes it: a computer's menu closes by itself, a phone's sheet doesn't. */
async function pick(page: Page, theme: "System" | "Light" | "Dark") {
  await accountMenuChoice(page, new RegExp(`^${theme}`)).click();
  await page.keyboard.press("Escape");
  await expect(accountMenu(page)).toHaveCount(0);
}

test("System follows the device while the app is open, and picking it again forgets the saved theme", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const html = page.locator("html");
  await expectPicked(page, "System");
  // The sheet's order is in top-bar.spec.ts.
  if (!isMobile) {
    await expect(accountMenu(page)).toMatchAriaSnapshot(`
      - menuitemradio "System On" [checked]
      - menuitemradio "Light"
      - menuitemradio "Dark"
    `);
  }
  await expect(html).not.toHaveClass(DARK);
  // The device turns dark, as at sunset, and light again.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveClass(DARK);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).not.toHaveClass(DARK);
  expect(await savedTheme(page)).toBeNull();

  // A picked theme stays, whatever the device does and on the next load.
  await pick(page, "Dark");
  await expect(html).toHaveClass(DARK);
  expect(await savedTheme(page)).toBe("dark");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  // Two frames later the page has heard of the device's change.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(html).toHaveClass(DARK);
  await page.reload();
  await expectPicked(page, "Dark");
  await expect(html).toHaveClass(DARK);

  // Back to System, the app has the device's theme at once, and on the next load.
  await pick(page, "System");
  await expect(html).not.toHaveClass(DARK);
  expect(await savedTheme(page)).toBeNull();
  await page.reload();
  await expectPicked(page, "System");
  await expect(html).not.toHaveClass(DARK);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveClass(DARK);
});

test("the device's theme, or a picked one, applies before the app's JavaScript runs", async ({ page }) => {
  await continueAsGuest(page);
  const html = page.locator("html");
  // Without its scripts the app never starts, so only the page's inline script can set the theme.
  await page.route(/\/_next\/static\/chunks\//, (route) => route.abort());

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(html).toHaveClass(DARK);

  await page.evaluate(() => localStorage.setItem("ai-multi-theme", "light"));
  await page.reload();
  // The same script sets the accent, so by now it has run.
  await expect(html).toHaveAttribute("data-accent", "teal");
  await expect(html).not.toHaveClass(DARK);
});

test("the Theme button on the public pages switches what shows, also when that's the device's theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login");
  const html = page.locator("html");
  await expect(html).toHaveClass(DARK);
  // Once more if need be: a click is lost while the page has yet to hydrate.
  await expect(async () => {
    if ((await savedTheme(page)) === null) await page.getByRole("button", { name: "Toggle theme" }).click();
    await expect(html).not.toHaveClass(DARK, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  expect(await savedTheme(page)).toBe("light");

  // It's the theme of the app too.
  await page.getByRole("button", { name: /continue as guest/i }).click();
  await expectHome(page);
  await expectPicked(page, "Light");
  await expect(html).not.toHaveClass(DARK);
});

test("search offers the theme that doesn't show, also when that's the device's", async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await continueAsGuest(page);
  if (isMobile) {
    await page.getByRole("banner").getByRole("button", { name: "Search" }).click();
  } else {
    await openSearchWithShortcut(page);
  }

  await page.getByPlaceholder("Search or run a command...").fill("theme");
  await page.getByRole("option", { name: "Switch to light theme" }).click();
  await expect(page.locator("html")).not.toHaveClass(DARK);
  await expectPicked(page, "Light");
});
