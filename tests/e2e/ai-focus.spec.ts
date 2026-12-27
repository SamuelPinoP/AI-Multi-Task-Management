import { expect, test, type Page } from "@playwright/test";
import { AI_NOTICE_VERSION } from "../../src/lib/ai/notice";
import { expectHome, openSection, signUpAndLogIn, uniqueName } from "./helpers";

// The AI's message box keeps the keyboard on a computer (#609): after logging in, on every page and
// through every click, so a task can be typed at any moment. Esc and Tab give it up for shortcuts.

const aiBox = (page: Page) => page.getByRole("form", { name: "Ask AI Multi" }).getByRole("textbox", { name: "Ask AI Multi" });
const chat = (page: Page) => page.getByRole("region", { name: "AI chat" });
const chatBox = (page: Page) => chat(page).getByRole("textbox", { name: "Message the AI" });

/** The page itself has the keyboard: nothing on it is focused. */
async function expectNothingFocused(page: Page) {
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
}

function highlighted(page: Page) {
  return page.evaluate(() => window.getSelection()?.toString() ?? "");
}

test.describe("on a computer", () => {
  test.skip(({ isMobile }) => isMobile, "Phones open the chat full screen; see below.");

  test("after logging in, the AI box has the keyboard, and keeps it on Notes and through clicks and double-clicks", async ({ page }) => {
    const account = await signUpAndLogIn(page, "E2E AI focus");
    await page.context().clearCookies();
    await page.goto("/login");
    await page.getByLabel("Email or username").fill(account.username);
    await page.getByLabel("Password").fill(account.password);
    await page.getByRole("button", { name: "Log in" }).click();
    await expectHome(page);
    await expect(aiBox(page)).toBeFocused();
    await page.keyboard.type("Buy milk");
    await expect(aiBox(page)).toHaveValue("Buy milk");

    await openSection(page, "Notes");
    await expect(page).toHaveURL(/\/notes$/);
    await expect(aiBox(page)).toBeFocused();

    // A click or a double-click on the page, its heading or a button leaves the keyboard in the box,
    // and highlights nothing.
    const heading = page.getByRole("heading", { level: 1 });
    await heading.click();
    await expect(aiBox(page)).toBeFocused();
    await heading.dblclick();
    await expect(aiBox(page)).toBeFocused();
    expect(await highlighted(page)).toBe("");
    await page.locator("#main-content").click({ position: { x: 5, y: 5 } });
    await page.locator("#main-content").dblclick({ position: { x: 5, y: 5 } });
    await expect(aiBox(page)).toBeFocused();
    await page.keyboard.type(" and eggs");
    await expect(aiBox(page)).toHaveValue(/and eggs$/);
  });

  test("a key typed while the page is still starting goes into the box, never to a shortcut", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus start");
    // Someone who types the moment the page shows: N, again and again from the start, until the box
    // has the keyboard (or a shortcut opened a dialog). A key while React is still waking the page up
    // makes it finish at once and start the keeper during that very key, which must still go to the
    // box: before this was caught, it reached the shortcuts and N opened New task.
    await page.addInitScript(() => {
      if (location.pathname !== "/tasks") return;
      let presses = 0;
      const press = () => {
        if (document.activeElement?.getAttribute("aria-label") === "Ask AI Multi" || document.querySelector('[role="dialog"]')) return;
        document.body?.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }));
        if (++presses < 5_000) window.setTimeout(press, 0);
      };
      press();
    });
    await page.goto("/tasks");
    await expect(aiBox(page)).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Esc leaves the box right after a dialog closed, and while the page's last part still arrives", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus Esc");
    await page.goto("/tasks");
    await expect(aiBox(page)).toBeFocused();
    // A dialog is an element at the end of the body, and the box looks again 50 ms after one closes. With Esc
    // pressed in between, the box took the keyboard back.
    await page.evaluate(async () => {
      document.body.appendChild(document.createElement("div")).remove();
      await new Promise((resolve) => setTimeout(resolve));
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(200);
    await expectNothingFocused(page);
    // On a slow page, React sends the parts that weren't ready yet in hidden elements there, and removes each once
    // its part is in place. That isn't a dialog closing.
    await page.evaluate(() => {
      const part = document.body.appendChild(document.createElement("div"));
      part.hidden = true;
      part.remove();
    });
    await page.waitForTimeout(200);
    await expectNothingFocused(page);
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  });

  test("a note opened from the list gets the keyboard, and gives it back once it closes", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus notes");
    const title = uniqueName("Focus note");
    expect((await page.request.post("/api/notes", { data: { title, content: "Written before." } })).ok()).toBe(true);
    await page.goto("/notes");
    await expect(aiBox(page)).toBeFocused();

    await page.getByRole("button", { name: title }).click();
    const editor = page.getByRole("dialog");
    const text = editor.getByRole("textbox", { name: "Note", exact: true });
    await expect(text).toBeFocused();
    await page.keyboard.type(" And after.");
    await expect(text).toHaveValue("Written before. And after.");
    await editor.getByRole("button", { name: "Done" }).click();
    await expect(editor).toBeHidden();
    await expect(aiBox(page)).toBeFocused();
  });

  test("a task opened from the list leaves the keyboard in the box; its pencil edits, then gives it back; New task gets it", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus tasks");
    const title = uniqueName("Focus task");
    expect((await page.request.post("/api/tasks", { data: { title, description: "## Summary\n\nThe first summary." } })).status()).toBe(201);
    await page.goto("/tasks");
    await expect(aiBox(page)).toBeFocused();

    await page.getByRole("button", { name: title, exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\/[^/?]+$/);
    const main = page.locator("#main-content");
    await expect(main.getByText("The first summary.")).toBeVisible();
    await expect(aiBox(page)).toBeFocused();

    // The pencil's editor has the keyboard until it's saved.
    await main.getByRole("button", { name: "Edit Summary" }).click();
    const text = main.getByRole("textbox", { name: "Section text" });
    await expect(text).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("The new summary.");
    await main.getByRole("button", { name: "Save" }).click();
    await expect(main.getByText("The new summary.")).toBeVisible();
    await expect(text).toHaveCount(0);
    await expect(aiBox(page)).toBeFocused();

    // New task gives the keyboard to the new task's title, and the box takes it back after.
    await page.getByRole("button", { name: "New task" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New task" });
    await expect(dialog.getByPlaceholder("Task title")).toBeFocused();
    await page.keyboard.type("Typed straight in");
    await dialog.getByRole("button", { name: "Create task" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Task created")).toBeVisible();
    await expect(aiBox(page)).toBeFocused();
  });

  test("a pop-up keeps the keyboard while it saves, so sections can be added one after another; the box has it after", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus sections");
    const project = uniqueName("Focus project");
    const { id } = (await (await page.request.post("/api/projects", { data: { name: project } })).json()) as { id: string };
    expect((await page.request.post("/api/tasks", { data: { title: uniqueName("Focus task"), projectId: id } })).status()).toBe(201);
    // Add is off until the section is saved, so the keyboard leaves it (#828).
    await page.route("**/api/projects/*/sections", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.continue();
    });
    await page.goto("/tasks");
    await expect(aiBox(page)).toBeFocused();

    await page.getByRole("region", { name: project }).getByRole("button", { name: "New section", exact: true }).click();
    const panel = page.getByRole("dialog", { name: `Sections in ${project}` });
    const name = panel.getByRole("textbox", { name: "New section name" });
    for (const section of ["Design", "Security"]) {
      await expect(name).toBeFocused();
      await page.keyboard.type(section);
      await panel.getByRole("button", { name: "Add", exact: true }).click();
      await expect(panel.getByRole("listitem").filter({ hasText: section })).toBeVisible();
    }
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(aiBox(page)).toBeFocused();
  });

  test("Esc leaves the box for the shortcuts until the next click; Tab leaves it until Tab again or five seconds", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus keys");
    await page.clock.install();
    await page.goto("/");
    await expect(aiBox(page)).toBeFocused();

    // Esc: the single-key shortcuts work, and a dialog one opens gives the keyboard back as it closes.
    await page.keyboard.press("Escape");
    await expectNothingFocused(page);
    await page.keyboard.press("?");
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts.getByText("Leave the AI box, to use these keys")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcuts).toBeHidden();
    await expect(aiBox(page)).toBeFocused();

    // After Esc, Tab moves through the page as usual, until a click.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
    await expect(aiBox(page)).not.toBeFocused();
    await page.locator("#main-content").click({ position: { x: 5, y: 5 } });
    await expect(aiBox(page)).toBeFocused();

    // Tab gives the keyboard up for a moment, and Tab again takes it back.
    await page.keyboard.press("Tab");
    await expectNothingFocused(page);
    await page.keyboard.press("Tab");
    await expect(aiBox(page)).toBeFocused();

    // So do five seconds without a key; a key starts the five seconds again.
    await page.keyboard.press("Tab");
    await page.clock.runFor(4_000);
    await page.keyboard.press("Shift");
    await page.clock.runFor(4_000);
    await expectNothingFocused(page);
    await page.clock.runFor(1_500);
    await expect(aiBox(page)).toBeFocused();

    // A shortcut in that moment works: N opens New task, whose title gets the keyboard.
    await page.keyboard.press("Tab");
    await page.keyboard.press("n");
    await expect(page.getByRole("dialog", { name: "New task" }).getByPlaceholder("Task title")).toBeFocused();
  });

  test("an answer's text can be highlighted and copied, and the next key typed goes back into the box", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus answers");
    expect((await page.request.post("/api/agent/notice", { data: { version: AI_NOTICE_VERSION } })).status()).toBe(200);
    await page.goto("/");
    await expect(aiBox(page)).toBeFocused();
    await page.keyboard.type("Hello there, is anything due this week?");
    await page.keyboard.press("Enter");
    const answer = chat(page).getByText("You asked: Hello there");
    await expect(answer).toBeVisible();
    await expect(chatBox(page)).toBeFocused();

    await answer.dblclick();
    await expect.poll(() => highlighted(page)).not.toBe("");
    await expect(chatBox(page)).not.toBeFocused();
    // Copying keeps the highlight.
    await page.keyboard.press("ControlOrMeta+c");
    expect(await highlighted(page)).not.toBe("");
    await expect(chatBox(page)).not.toBeFocused();

    await page.keyboard.type("Thanks");
    await expect(chatBox(page)).toBeFocused();
    await expect(chatBox(page)).toHaveValue("Thanks");
  });
});

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "Phones only.");

  test("nothing takes the keyboard, so no on-screen keyboard opens by itself", async ({ page }) => {
    await signUpAndLogIn(page, "E2E AI focus phone");
    await expectNothingFocused(page);
    await openSection(page, "Notes");
    await expect(page).toHaveURL(/\/notes$/);
    await expectNothingFocused(page);
  });
});
