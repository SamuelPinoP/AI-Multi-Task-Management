import { expect, test, type Page } from "@playwright/test";
import { avatarColor } from "../../src/lib/project-color";
import { TEXT_SIZES } from "../../src/lib/text-size";
import { accountMenu, accountMenuItem, continueAsGuest, expectHome, openAccountMenu, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

/*
 * The bar above the page on phones and tablets (#779), the same as the Android app's: the menu button with its dot
 * (app-shell.spec.ts), the logo and AI Multi's name, search, and who is signed in, or Sign up for a guest. An open
 * chat has a bar of its own instead (#420), and computers have none (#410): the sidebar holds all of this.
 */

const PHONES_ONLY = "Computers have no bar above the page (#410).";

function bar(page: Page) {
  return page.getByRole("banner");
}

/** The bar's links and buttons, from left to right. */
async function controls(page: Page) {
  return bar(page)
    .locator("a, button")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        const [x, y] = [(left + right) / 2, (top + bottom) / 2];
        const hits = (dx: number, dy: number) => element.contains(document.elementFromPoint(x + dx, y + dy));
        return {
          name: element.getAttribute("aria-label") ?? element.textContent,
          box: { left, right, top, bottom },
          /** Its words are on one line, and end inside it. */
          whole:
            element.scrollWidth <= element.clientWidth &&
            [...element.childNodes].every((node) => {
              const range = document.createRange();
              range.selectNode(node);
              return node.nodeType !== Node.TEXT_NODE || range.getClientRects().length === 1;
            }),
          /** A tap up to 22 px from its middle opens it, so 44 px each way. */
          fingerSized: hits(-21.9, 0) && hits(21.9, 0) && hits(0, -21.9) && hits(0, 21.9),
        };
      }),
    );
}

async function names(page: Page) {
  return (await controls(page)).map(({ name }) => name);
}

async function boxes(page: Page) {
  return (await controls(page)).map(({ box }) => box);
}

test("every page has the same bar: the menu, AI Multi, search and your picture", async ({ page, context, isMobile }) => {
  test.skip(!isMobile, PHONES_ONLY);
  await signUpAndLogIn(page, "Top bar", { name: "Ana Ruiz" });
  const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("Bar project") } })).json()) as { id: string };
  const places = await boxes(page);

  for (const path of ["/", "/tasks", "/events", "/notes", "/projects", `/projects/${project.id}`, "/board", "/tree", "/chats", "/ai", "/account"]) {
    await page.goto(path);
    await expect(bar(page)).toBeVisible();
    expect(await names(page), path).toEqual(["Open navigation", "AI Multi", "Search", "Account: Ana Ruiz"]);
    // Nothing in it moves from page to page.
    expect(await boxes(page), path).toEqual(places);
  }

  // Your initial, on the color you have in Chats and members lists.
  const picture = bar(page).getByRole("button", { name: "Account: Ana Ruiz", exact: true }).locator("span");
  await expect(picture).toHaveText("A");
  const [red, green, blue] = avatarColor(await sessionUserId(context)).match(/\w\w/g)!.map((part) => parseInt(part, 16));
  await expect(picture).toHaveCSS("background-color", `rgb(${red}, ${green}, ${blue})`);

  await bar(page).getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByPlaceholder("Search or run a command...")).toBeFocused();
  await page.keyboard.press("Escape");
  await bar(page).getByRole("link", { name: "AI Multi", exact: true }).click();
  await expectHome(page);

  // The bar is there as long as the tabs are at the bottom.
  const tabs = page.getByRole("navigation", { name: "Primary" });
  await page.setViewportSize({ width: 1023, height: 800 });
  await expect(tabs).toBeVisible();
  await expect(bar(page)).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(tabs).toBeHidden();
  await expect(bar(page)).toBeHidden();
});

test("your picture opens the account sheet, and so does Settings and theme in the menu", async ({ page, isMobile }) => {
  test.skip(!isMobile, PHONES_ONLY);
  const { email } = await signUpAndLogIn(page, "Account sheet", { name: "Ana Ruiz" });
  const picture = bar(page).getByRole("button", { name: "Account: Ana Ruiz", exact: true });
  const sheet = page.getByRole("dialog", { name: "Account: Ana Ruiz" });

  await picture.click();
  await expect(sheet).toMatchAriaSnapshot(`
    - 'dialog "Account: Ana Ruiz"':
      - 'heading "Account: Ana Ruiz" [level=2]'
      - paragraph: ${email}
      - button "Close"
      - link "Account settings"
      - button "Send feedback"
      - radiogroup "Theme":
        - radio "System" [checked]
        - radio "Light"
        - radio "Dark"
      - radiogroup "Accent":
        - radio "Teal" [checked]
        - radio "Blue"
        - radio "Violet"
        - radio "Plum"
        - radio "Graphite"
      - radiogroup "Text size":
        - radio "S, Small"
        - radio "M, Default" [checked]
        - radio "L, Large"
        - radio "XL, Larger"
      - button "Log out"
      - group "Legal":
        - link "Privacy Policy"
        - link "Terms of Service"
  `);
  // Closed, it gives the keyboard back to the picture.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(picture).toBeFocused();

  // From the menu the same sheet opens, and the menu goes.
  await bar(page).getByRole("button", { name: "Open navigation" }).click();
  const menu = page.getByRole("dialog", { name: "Navigation" });
  await menu.getByRole("button", { name: "Ana Ruiz Settings and theme" }).click();
  await expect(sheet).toBeVisible();
  await expect(menu).toHaveCount(0);

  await sheet.getByRole("link", { name: "Account settings" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(sheet).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
});

test("a guest has Sign up in the bar, which keeps their work, and the account sheet in the menu", async ({ page, isMobile }) => {
  test.skip(!isMobile, PHONES_ONLY);
  await continueAsGuest(page);
  await page.goto("/tasks");
  expect(await names(page)).toEqual(["Open navigation", "AI Multi", "Search", "Sign up"]);

  await openAccountMenu(page);
  await expect(accountMenu(page)).toContainText("Saved on this browser for 30 days after your last visit.");
  await page.keyboard.press("Escape");
  await expect(accountMenu(page)).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Open navigation" })).toBeFocused();

  // The page that turns the workspace into an account (guest-mode.spec.ts), and comes back to this one.
  await bar(page).getByRole("link", { name: "Sign up", exact: true }).click();
  await expect(page).toHaveURL(/\/signup\?next=%2Ftasks$/);
  await expect(page.getByText("Everything in your guest workspace comes with you.")).toBeVisible();
});

test("a long name moves nothing in the bar: it's only in the account sheet", async ({ page, isMobile }) => {
  test.skip(!isMobile, PHONES_ONLY);
  const { email } = await signUpAndLogIn(page, "Long name", { name: "Ana Ruiz" });
  await page.setViewportSize({ width: 320, height: 640 });
  const places = await boxes(page);

  const name = "Maximiliana Alexandrina Featherstonehaugh-Cholmondeley of Wrocław";
  await queryDatabase(`UPDATE "User" SET name = $1 WHERE email = $2`, [name, email]);
  await page.reload();
  expect(await names(page)).toEqual(["Open navigation", "AI Multi", "Search", `Account: ${name}`]);
  expect(await boxes(page)).toEqual(places);
  expect((await bar(page).innerText()).split(/\s+/)).toEqual(["AI", "Multi", "M"]);

  await openAccountMenu(page);
  const title = accountMenu(page).getByRole("heading", { name });
  await expect(title).toBeInViewport({ ratio: 1 });
  expect(await title.evaluate((heading) => heading.scrollWidth <= heading.clientWidth && heading.scrollHeight <= heading.clientHeight)).toBe(true);

  // A name has no limit: one taller than the screen leaves the rest of the sheet in reach.
  await queryDatabase(`UPDATE "User" SET name = $1 WHERE email = $2`, ["Maximiliana ".repeat(40).trim(), email]);
  await page.reload();
  await openAccountMenu(page);
  const logOut = accountMenuItem(page, "Log out");
  await logOut.scrollIntoViewIfNeeded();
  await expect(logOut).toBeInViewport({ ratio: 1 });
});

for (const who of ["someone signed in", "a guest"]) {
  test(`on a 320 px screen the bar has room for ${who} at every text size`, async ({ page, isMobile }) => {
    test.skip(!isMobile, PHONES_ONLY);
    if (who === "a guest") await continueAsGuest(page);
    else await signUpAndLogIn(page, "Narrow phone");
    await page.setViewportSize({ width: 320, height: 640 });

    for (const { id, name: size } of TEXT_SIZES) {
      await page.evaluate((value) => localStorage.setItem("ai-multi-text-size", value), id);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-text-size", id);
      await expect(bar(page)).toBeVisible();
      const row = await controls(page);
      expect(row).toHaveLength(4);
      // One after the other, from edge to edge.
      let end = 0;
      for (const { name, box, whole, fingerSized } of row) {
        expect(box.left, `${size}: ${name} starts after what's before it`).toBeGreaterThanOrEqual(end);
        expect(whole, `${size}: ${name} is whole`).toBe(true);
        expect(fingerSized, `${size}: ${name} is 44 px for a finger`).toBe(true);
        end = box.right;
      }
      expect(end, `${size}: the last one ends on the screen`).toBeLessThanOrEqual(320);
    }
  });
}

test("on a 320 px screen the account sheet has room for its settings at every text size", async ({ page, isMobile }) => {
  test.skip(!isMobile, PHONES_ONLY);
  await signUpAndLogIn(page, "Narrow sheet");
  await page.setViewportSize({ width: 320, height: 640 });

  for (const { id, name: size } of TEXT_SIZES) {
    await page.evaluate((value) => localStorage.setItem("ai-multi-text-size", value), id);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-text-size", id);
    await openAccountMenu(page);
    for (const setting of ["Theme", "Accent", "Text size"]) {
      // Its name, then its choices.
      const parts = await accountMenu(page)
        .getByRole("radiogroup", { name: setting, exact: true })
        .evaluate((row) =>
          [row.firstElementChild!, ...row.querySelectorAll("label")].map((part) => {
            const { left, right, top, bottom } = part.getBoundingClientRect();
            return { left, right, top, bottom };
          }),
        );
      let before = { right: 0, bottom: 0 };
      for (const [index, part] of parts.entries()) {
        const what = `${size}: ${setting}, part ${index + 1}`;
        expect(part.left >= before.right || part.top >= before.bottom, `${what} starts after what's before it, or below`).toBe(true);
        expect(part.right, `${what} ends on the screen`).toBeLessThanOrEqual(320);
        before = part;
      }
    }
  }
});

test("an open chat has its own bar with the way back, and the list of chats has the app's", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const name = uniqueName("One bar project");
  const project = (await (await page.request.post("/api/projects", { data: { name } })).json()) as { id: string };

  // A project's chat: back, the photo, the name and search, with the name shown once.
  await page.goto(`/projects/${project.id}/chat`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Project" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator("#main-content").getByText(name, { exact: true }).filter({ visible: true })).toHaveCount(1);

  await page.goto("/chats");
  await expect(page.getByRole("heading", { level: 1, name: "Chats" })).toBeVisible();
  await expect(bar(page)).toHaveCount(isMobile ? 1 : 0);
  await page.locator("#chat-list").getByRole("link", { name }).click();
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByRole("heading", { name })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  if (isMobile) {
    await expect(page.getByText(name, { exact: true }).filter({ visible: true })).toHaveCount(1);
    await conversation.getByRole("link", { name: "All chats" }).click();
    await expect(page.locator("#chat-list")).toBeVisible();
    await expect(bar(page)).toHaveCount(1);
  }

  // The bar goes by the address, so the address of a chat that isn't there gives way to the list's.
  await page.goto("/chats?project=no-such-project");
  await expect(page).toHaveURL(/\/chats$/);
  await expect(page.locator("#chat-list")).toBeVisible();
  await expect(bar(page)).toHaveCount(isMobile ? 1 : 0);
});
