import { expect, test, type Locator, type Page } from "@playwright/test";
import { animationsDone, expectAccessible, signUpAndLogIn } from "./helpers";

// expectAccessible (helpers.ts) looks at the whole page, and so at a message that comes, piles up or goes as axe reads it.

/** A message with a second line and a button, which stays because the pointer is on it. */
async function showMessage(page: Page) {
  await signUpAndLogIn(page, "Message reader");
  expect((await page.request.post("/api/tasks", { data: { title: "Water the beds" } })).ok()).toBe(true);
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Mark done: Water the beds" }).click();
  const message = page.locator("[data-sonner-toast]").filter({ hasText: "Task completed" });
  await message.hover();
  await animationsDone(page);
  return message;
}

for (const { state, marks, fades } of [
  { state: "on its way out", marks: { removed: "true" }, fades: (message: Locator) => message },
  { state: "going behind a newer one", marks: { front: "false", expanded: "false" }, fades: (message: Locator) => message.locator("[data-content]") },
]) {
  test(`a message ${state} doesn't fail the check for its fading colors`, async ({ page }) => {
    const message = await showMessage(page);
    // Sonner marks it so, then fades and moves it. Here that starts once axe has loaded, and the message stays in its place, half faded.
    await message.evaluate((element: HTMLElement, marks) => {
      for (const part of [element, ...(element.children as HTMLCollectionOf<HTMLElement>)]) part.style.transition = "opacity 3600s linear -1800s, transform 3600s";
      let axe: unknown;
      Object.defineProperty(window, "axe", {
        configurable: true,
        get: () => axe,
        set(value) {
          axe = value;
          Object.assign(element.dataset, marks);
        },
      });
    }, marks);
    await expectAccessible(page, `a message ${state}`);
    await expect(fades(message)).toHaveCSS("opacity", "0");
  });
}

test("a message whose words are too pale fails the check", async ({ page }) => {
  const message = await showMessage(page);
  await expectAccessible(page, "a message");
  await message.getByText("Water the beds").evaluate((element) => element.style.setProperty("color", "#bbb", "important"));
  await expect(expectAccessible(page, "a message with pale words")).rejects.toThrow(/a message with pale words[^]*color-contrast/);
});
