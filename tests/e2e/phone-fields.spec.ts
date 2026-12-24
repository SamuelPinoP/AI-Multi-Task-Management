import { expect, test, type Locator, type Page } from "@playwright/test";
import { continueAsGuest, openSearchWithShortcut, plusTab, signUpAndLogIn } from "./helpers";

/*
 * Form fields on phones (#337). iOS Safari zooms the page in when a field's
 * text is under 16px and leaves it zoomed, so below 640px every text field
 * uses at least 16px. Wider screens keep their 14px fields. Chromium never
 * zooms like that, so these tests read the computed size instead.
 */

/** Fields that take typed text; checkboxes, radios and buttons don't. */
const textFields =
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="hidden"], [type="button"], [type="submit"], [type="reset"], [type="image"]), textarea, select';

function fontSize(field: Locator) {
  return field.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
}

/** Each visible text field on the page, named by its label, placeholder or id, with its font size. */
function visibleFieldSizes(page: Page) {
  return page.locator(textFields).evaluateAll((fields) =>
    fields
      .filter((field) => field.checkVisibility())
      .map((field) => ({
        name: field.getAttribute("aria-label") || field.getAttribute("placeholder") || field.id || field.tagName,
        size: parseFloat(getComputedStyle(field).fontSize),
      })),
  );
}

test("the sign-in fields use 16px text on phones and 14px on wider screens", async ({ page, isMobile }) => {
  await page.goto("/login");
  for (const field of [page.getByLabel("Email"), page.getByLabel("Password")]) {
    expect(await fontSize(field)).toBe(isMobile ? 16 : 14);
  }
});

test("the command palette's search field uses 16px text on phones and 14px on wider screens", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  if (isMobile) {
    await page.getByRole("banner").getByRole("button", { name: "Search" }).click();
  } else {
    await openSearchWithShortcut(page);
  }
  const search = page.getByPlaceholder("Search or run a command...");
  await expect(search).toBeVisible();
  expect(await fontSize(search)).toBe(isMobile ? 16 : 14);
});

test("every visible field on the main pages uses at least 16px text on phones", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Wider screens keep their sizes; the tests above check them.");
  await continueAsGuest(page);

  const tooSmall: string[] = [];
  let checked = 0;
  for (const path of ["/tasks", "/notes", "/projects", "/goals"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    // On phones the Tasks page's search opens from its button (#521), and the + opens the New task pop-up (#667).
    if (path === "/tasks") {
      await page.getByRole("button", { name: "Search tasks" }).click();
      await plusTab(page).click();
      await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
    }
    const fields = await visibleFieldSizes(page);
    checked += fields.length;
    tooSmall.push(...fields.filter((field) => field.size < 16).map((field) => `${path}: ${field.name} (${field.size}px)`));
  }
  expect(tooSmall).toEqual([]);
  // Guards against a page change that leaves nothing to check.
  expect(checked).toBeGreaterThan(5);
});

/*
 * Sizes such as text-[0.9375rem] set the font size outright, so the floor in
 * globals.css doesn't reach them: fields that use one need max-sm:text-base
 * (#670). The pages below have such fields.
 */

/** The visible text fields under 16px, as "name (size)". */
async function fieldsUnder16px(page: Page) {
  return (await visibleFieldSizes(page)).filter((field) => field.size < 16).map((field) => `${field.name} (${field.size}px)`);
}

test("a task page's fields use at least 16px text on phones, and its description 15px on wider screens", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const response = await page.request.post("/api/tasks", { data: { title: "E2E Renew the passport", description: "Bring the old one." } });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  await page.goto(`/tasks/${id}`);
  const main = page.locator("#main-content");
  const description = main.getByRole("textbox", { name: "Description" });
  await expect(description).toHaveValue("Bring the old one.");
  if (!isMobile) {
    expect(await fontSize(description)).toBe(15);
    return;
  }
  // A new section's title and text are fields too (#433).
  await main.getByRole("button", { name: "Add a section" }).click();
  await expect(main.getByRole("textbox", { name: "Section title" })).toBeFocused();
  expect(await fieldsUnder16px(page)).toEqual([]);
});

test("the AI page's fields use at least 16px text on phones, and its message box 15px and chat search 13px on wider screens", async ({ page, isMobile }) => {
  await signUpAndLogIn(page, "E2E AI fields");
  await page.goto("/ai");
  const message = page.getByRole("textbox", { name: "Message the AI" });
  const search = page.getByRole("searchbox", { name: "Search chats" });
  await expect(message).toBeVisible();
  if (!isMobile) {
    await expect(search).toBeVisible();
    expect([await fontSize(message), await fontSize(search)]).toEqual([15, 13]);
    return;
  }
  const tooSmall = await fieldsUnder16px(page);
  // On phones the chats show in the conversation's place.
  await page.getByRole("button", { name: "Your chats" }).click();
  await expect(search).toBeVisible();
  tooSmall.push(...(await fieldsUnder16px(page)));
  expect(tooSmall).toEqual([]);
});
