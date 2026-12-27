import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { animationsDone, continueAsGuest, dragOver, gapBelow, longPress, openAiChat, signUpAndLogIn, uniqueName } from "./helpers";

// Changing several tasks at once (#281): select with the row checkboxes, then use the bar. Phones select by holding a
// task, then tapping more (#521); tasks-phone.spec.ts covers that flow.

function row(page: Page, title: string) {
  return page.getByRole("listitem").filter({ has: page.getByRole("button", { name: title, exact: true }) });
}

const message = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });

/** Selects tasks: with their boxes on a computer; on a phone the first is held, then the others are tapped (#521). */
async function select(page: Page, titles: string[], isMobile: boolean) {
  for (const [index, title] of titles.entries()) {
    if (isMobile && index === 0) await longPress(page.getByRole("button", { name: title, exact: true }));
    else await page.getByRole("checkbox", { name: `Select ${title}` }).click();
  }
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText(`${titles.length} selected`);
  return bar;
}

/** Rests the pointer on a message, `x` px from its left, which keeps it open, and waits until it has slid in. */
async function keepOpen(page: Page, toast: Locator, x = 24) {
  await toast.hover({ position: { x, y: 24 } });
  await expect(toast).toHaveAttribute("data-mounted", "true");
  await animationsDone(page);
}

/** Sets the selected tasks' priority from the bar, and keeps its message open. */
async function setPriority(page: Page, bar: Locator, priority: string, x?: number) {
  await bar.getByRole("button", { name: "Priority" }).click();
  await page.getByRole("menuitem", { name: priority, exact: true }).click();
  const set = message(page, `set to ${priority} priority`);
  await keepOpen(page, set, x);
  return set;
}

/** How far a message ends above the bottom of the window. */
async function fromBottom(page: Page, toast: Locator) {
  const box = await toast.boundingBox();
  return box && Math.round(page.viewportSize()!.height - (box.y + box.height));
}

/**
 * Asks on every frame what's on top at the middle of each button and box in `within`, where a click lands, and at its
 * top edge. What it returns ends that, and names those that had something else over them.
 */
async function watchCovered(within: Locator) {
  const watch = await within.evaluateHandle((element) => {
    const names = new Set<string>();
    let frame = 0;
    const look = () => {
      for (const control of element.querySelectorAll("button, input")) {
        const { x, y, width, height } = control.getBoundingClientRect();
        const free = [height / 2, 1].every((down) => control.contains(document.elementFromPoint(x + width / 2, y + down)));
        if (!free) names.add(control.getAttribute("aria-label") ?? (control.textContent || control.id));
      }
      frame = requestAnimationFrame(look);
    };
    look();
    return {
      stop: () => {
        cancelAnimationFrame(frame);
        return [...names];
      },
    };
  });
  return () => watch.evaluate(({ stop }) => stop());
}

const covered = async (within: Locator) => (await watchCovered(within))();

test("bulk: select a range, set the priority, undo, then delete and undo", async ({ page, isMobile }) => {
  test.skip(isMobile, "Shift+click is for computers; phones select by holding a task.");
  const [a, b, c, d] = ["A", "B", "C", "D"].map((letter) => uniqueName(`Bulk ${letter}`));
  await continueAsGuest(page);
  // Created in order, so the list shows them newest first: D, C, B, A.
  for (const title of [a, b, c, d]) expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
  await page.goto("/tasks");
  await expect(row(page, a)).toBeVisible();

  // Click A, then Shift+click C: A, B and C are selected, D isn't.
  await page.getByRole("checkbox", { name: `Select ${a}` }).click();
  await page.getByRole("checkbox", { name: `Select ${c}` }).click({ modifiers: ["Shift"] });
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText("3 selected");
  await expect(page.getByRole("checkbox", { name: `Select ${b}` })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: `Select ${d}` })).not.toBeChecked();

  // One change for all three, then Undo puts each back.
  await bar.getByRole("button", { name: "Priority" }).click();
  await page.getByRole("menuitem", { name: "High" }).click();
  await expect(page.getByText("3 tasks set to High priority")).toBeVisible();
  for (const title of [a, b, c]) await expect(row(page, title).getByText("High priority")).toBeVisible();
  await expect(row(page, d).getByText("High priority")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Change undone")).toBeVisible();
  for (const title of [a, b, c]) await expect(row(page, title).getByText("High priority")).toHaveCount(0);

  // Delete moves them to the Trash; Undo brings them back.
  await bar.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete 3 tasks?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("3 tasks moved to Trash")).toBeVisible();
  for (const title of [a, b, c]) await expect(row(page, title)).toHaveCount(0);
  await expect(row(page, d)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Tasks restored")).toBeVisible();
  for (const title of [a, b, c]) await expect(row(page, title)).toBeVisible();
});

test("bulk: Ctrl+A selects every task shown, Escape clears, and Mark done completes them", async ({ page, isMobile }) => {
  test.skip(isMobile, "Keyboard shortcuts are for computers; phones select by holding a task.");
  const first = uniqueName("Bulk first");
  const second = uniqueName("Bulk second");
  await continueAsGuest(page);
  for (const title of [first, second]) expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
  await page.goto("/tasks");
  await expect(row(page, first)).toBeVisible();

  await page.locator("body").press("ControlOrMeta+a");
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText("2 selected");
  await page.locator("body").press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Search tasks" })).toBeVisible();

  await page.getByRole("checkbox", { name: `Select ${first}` }).click();
  await page.getByRole("checkbox", { name: `Select ${second}` }).click();
  await bar.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("2 tasks marked done")).toBeVisible();
  // They fold away into Done (#520), and the bar goes with them; the Done tab shows them.
  await expect(bar).toHaveCount(0);
  await page.getByRole("radio", { name: "Done" }).click();
  for (const title of [first, second]) {
    await expect(page.getByRole("button", { name: `Done: ${title}` })).toHaveAttribute("aria-pressed", "true");
  }
});

for (const who of ["a guest", "an account"]) {
  test(`Escape closes only what the bulk bar opened, and clears the selection once nothing is open: ${who} (#817)`, async ({ page, isMobile }) => {
    test.skip(isMobile, "Keyboard shortcuts are for computers; phones select by holding a task.");
    if (who === "a guest") await continueAsGuest(page);
    else await signUpAndLogIn(page, "Bulk Escape");
    // Every button in the bar works for tasks of one project with a section.
    const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("Escape project") } })).json()) as { id: string };
    expect((await page.request.post(`/api/projects/${project.id}/sections`, { data: { name: "Escape section" } })).ok()).toBe(true);
    const [first, second, third] = ["one", "two", "three"].map((name) => uniqueName(`Escape ${name}`));
    for (const title of [first, second, third]) expect((await page.request.post("/api/tasks", { data: { title, projectId: project.id } })).ok()).toBe(true);
    await page.goto("/tasks");
    const bar = await select(page, [first, second], isMobile);

    const opened = page.getByRole("menu").or(page.getByRole("dialog"));
    for (const name of ["Priority", "Labels", "Project", "Section", "Due date", "Assignee", "Delete"]) {
      await bar.getByRole("button", { name, exact: true }).click();
      await expect(opened, `${name} opens`).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(opened, `Escape closes ${name}`).toHaveCount(0);
      await expect(bar, `Escape in ${name} keeps the selection`).toContainText("2 selected");
    }
    for (const title of [first, second]) await expect(page.getByRole("checkbox", { name: `Select ${title}` })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: `Select ${third}` })).not.toBeChecked();

    // An account's AI box has the keyboard again (#609), and Tab leaves it. The box marks the next Escape as handled
    // too, though nothing closes.
    if (who === "an account") {
      await expect(page.getByRole("textbox", { name: "Ask AI Multi" })).toBeFocused();
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+a");
    await expect(bar).toContainText("3 selected");
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
  });
}

test("the row's Mark done button completes one task into Done, and Undo brings it back (#520)", async ({ page }) => {
  const title = uniqueName("Row done");
  await continueAsGuest(page);
  expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
  await page.goto("/tasks");
  await page.getByRole("button", { name: `Mark done: ${title}` }).click();
  await expect(page.getByText("Task completed")).toBeVisible();

  // Done starts folded; unfolded, the task's button is green.
  const fold = page.getByRole("region", { name: /^Done/ }).getByRole("button", { name: /^Done \d+$/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  await expect(page.getByRole("button", { name: `Done: ${title}` })).toHaveAttribute("aria-pressed", "true");

  // Undo in the message puts it back as it was.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: `Mark done: ${title}` })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: /^Done/ })).toHaveCount(0);
});

test("the bulk bar floats above the AI bar, and the last task scrolls clear of it (#520)", async ({ page, isMobile }) => {
  test.skip(isMobile, "On phones the bar sits above the AI button and the tabs; tasks-phone.spec.ts checks it.");
  // An account: guests don't get the AI bar (#458).
  await signUpAndLogIn(page, "Bulk float");
  await page.setViewportSize({ width: 1280, height: 600 });
  const titles = Array.from({ length: 12 }, (_, index) => uniqueName(`Float ${String(index + 1).padStart(2, "0")}`));
  for (const title of titles) expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
  await page.goto("/tasks");
  await page.getByRole("checkbox", { name: `Select ${titles[0]}` }).click();

  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  const ai = page.getByRole("form", { name: "Ask AI Multi" });
  await expect(bar).toBeVisible();
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const barBox = (await bar.boundingBox())!;
  const aiBox = (await ai.boundingBox())!;
  // Centred over the list like the AI bar, and above it with a gap.
  expect(Math.abs(barBox.x + barBox.width / 2 - (aiBox.x + aiBox.width / 2))).toBeLessThan(2);
  expect(aiBox.y - (barBox.y + barBox.height)).toBeGreaterThanOrEqual(8);

  // Scrolled to the end, every task can sit above the bar.
  await page.locator("#main-content").evaluate((main) => main.scrollTo(0, main.scrollHeight));
  const rows = page.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: /^Select Float/ }) });
  const lastBox = (await rows.last().boundingBox())!;
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
});

test("the bulk bar passes axe in both themes and fits a phone screen", async ({ page, isMobile }) => {
  const titles = [uniqueName("Axe one"), uniqueName("Axe two")];
  await continueAsGuest(page);
  for (const title of titles) expect((await page.request.post("/api/tasks", { data: { title, priority: "HIGH" } })).ok()).toBe(true);
  await page.goto("/tasks");
  // Each row's box on a computer; a phone holds the first task, and then a tap selects the next (#521).
  if (isMobile) {
    await longPress(page.getByRole("button", { name: titles[0], exact: true }));
    await page.getByRole("checkbox", { name: `Select ${titles[1]}` }).click();
  } else {
    for (const title of titles) await page.getByRole("checkbox", { name: `Select ${title}` }).click();
  }
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText("2 selected");

  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).include("#main-content").analyze();
    expect(results.violations.map((violation) => `${theme}: ${violation.id} ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
  }
  // The bar scrolls inside itself; the page never scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

for (const who of ["a guest", "an account"]) {
  test(`a message never covers the bulk bar's buttons, nor what they open: ${who} (#814)`, async ({ page, isMobile }) => {
    const [first, second, third] = ["one", "two", "three"].map((name) => uniqueName(`Covered ${name}`));
    if (who === "a guest") await continueAsGuest(page);
    else await signUpAndLogIn(page, "Bulk covered");
    for (const title of [first, second, third]) expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
    await page.goto("/tasks");

    // Where a message shows while nothing is selected.
    await page.getByRole("button", { name: `Mark done: ${third}` }).click();
    const done = message(page, "Task completed");
    await keepOpen(page, done);
    const usualPlace = await fromBottom(page, done);
    await done.getByRole("button", { name: "Close toast" }).click();
    await expect(done).toHaveCount(0);

    // The bar's buttons stay free while a change's message shows, and while the next one slides in, rests and slides out.
    const bar = await select(page, [first, second], isMobile);
    const high = await setPriority(page, bar, "High");
    const coveredMeanwhile = await watchCovered(bar);
    await high.getByRole("button", { name: "Undo" }).click();
    await message(page, "Change undone").getByRole("button", { name: "Close toast" }).click();
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    expect(await coveredMeanwhile()).toEqual([]);

    // What a button opens goes over the message. The pointer stays on the message, beside the pop-up, so it stays open.
    const low = await setPriority(page, bar, "Low", isMobile ? 24 : 330);
    await bar.getByRole("button", { name: "Due date" }).dispatchEvent("click");
    const dates = page.getByRole("dialog").filter({ hasText: "No due date" });
    await expect(dates).toBeVisible();
    await animationsDone(page);
    expect(await covered(dates)).toEqual([]);
    expect(await covered(low), "the pop-up opened where the message is").not.toEqual([]);

    // With nothing selected, the message is back in its usual place.
    await bar.getByRole("button", { name: "Clear the selection" }).dispatchEvent("click");
    await expect(bar).toHaveCount(0);
    await expect.poll(() => fromBottom(page, low)).toBe(usualPlace);
  });
}

test("a message stays above the bulk bar as the AI bar below grows, goes and comes back (#814)", async ({ page, isMobile }) => {
  test.skip(isMobile, "On phones the AI bar is a button, which doesn't grow.");
  await signUpAndLogIn(page, "Bulk above AI");
  const titles = ["one", "two"].map((name) => uniqueName(`Above ${name}`));
  for (const title of titles) expect((await page.request.post("/api/tasks", { data: { title } })).ok()).toBe(true);
  await page.goto("/tasks");
  const bar = await select(page, titles, isMobile);
  const ai = page.getByRole("form", { name: "Ask AI Multi" });

  // A longer question lifts the bulk bar.
  const { y } = (await bar.boundingBox())!;
  await ai.getByRole("textbox", { name: "Ask AI Multi" }).fill("Plan these two:\nfirst\nsecond\nand then\nthe rest");
  await expect.poll(async () => y - (await bar.boundingBox())!.y).toBeGreaterThan(50);
  const high = await setPriority(page, bar, "High");
  expect(await covered(bar)).toEqual([]);
  expect(await gapBelow(high, bar)).toBe(24);

  // Hiding the AI lets it down, and Undo lifts it again.
  await ai.getByRole("button", { name: "Minimize to a button" }).click();
  await page.getByRole("button", { name: "Ask AI Multi", exact: true }).hover();
  await page.getByRole("button", { name: "Hide from pages" }).click();
  const moved = message(page, "Moved to");
  await expect.poll(() => gapBelow(moved, bar)).toBe(24);
  await moved.getByRole("button", { name: "Undo" }).click();
  await expect(moved).toHaveCount(0);
  const low = await setPriority(page, bar, "Low");
  expect(await covered(bar)).toEqual([]);
  expect(await gapBelow(low, bar)).toBe(24);
});

/** Opens Tasks with three tasks of a project that has a section, all outside it, and selects the first two. */
async function selectTwoOfThree(page: Page, isMobile: boolean) {
  const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("Kept project") } })).json()) as { id: string };
  const section = uniqueName("Kept section");
  expect((await page.request.post(`/api/projects/${project.id}/sections`, { data: { name: section } })).ok()).toBe(true);
  const [first, second, third] = ["one", "two", "three"].map((name) => uniqueName(`Kept ${name}`));
  for (const title of [first, second, third]) expect((await page.request.post("/api/tasks", { data: { title, projectId: project.id } })).ok()).toBe(true);
  await page.goto("/tasks");
  const bar = await select(page, [first, second], isMobile);
  return {
    bar,
    task: page.getByRole("button", { name: first, exact: true }),
    section: page.getByRole("region", { name: section }),
    /** The same two are still selected. */
    async expectKept() {
      await expect(bar).toContainText("2 selected");
      for (const title of [first, second]) await expect(page.getByRole("checkbox", { name: `Select ${title}` })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: `Select ${third}` })).not.toBeChecked();
    },
  };
}

for (const who of ["a guest", "an account with the AI's box", "an account with the AI as a button"]) {
  test(`Escape while dragging selected tasks only cancels the drag: ${who} (#819)`, async ({ page, isMobile }) => {
    test.skip(isMobile, "Tasks drag on a computer; phones move them from the bar's Project menu.");
    if (who === "a guest") await continueAsGuest(page);
    else await signUpAndLogIn(page, "Bulk drag");
    const { bar, task, section, expectKept } = await selectTwoOfThree(page, isMobile);
    if (who === "an account with the AI as a button") {
      await page.getByRole("button", { name: "Minimize to a button" }).click();
      await expect(page.getByRole("button", { name: "Ask AI Multi", exact: true })).toBeVisible();
    }

    // The other selected task comes along, as the chip at the pointer says.
    await dragOver(page, task, section);
    const chip = page.getByText("+1", { exact: true });
    await expect(chip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(chip).toHaveCount(0);
    await expectKept();

    // Letting go of the mouse moves nothing now, and with nothing dragged the next Escape clears the selection.
    await page.mouse.up();
    await expect(section).toContainText("No tasks yet.");
    await expectKept();
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
  });
}

test("Escape while dragging selected tasks leaves the AI's chat open too (#819)", async ({ page, isMobile }) => {
  test.skip(isMobile, "Tasks drag on a computer; phones move them from the bar's Project menu.");
  // Room for the list beside the chat.
  await page.setViewportSize({ width: 1600, height: 1200 });
  await signUpAndLogIn(page, "Bulk drag chat");
  const { task, section, expectKept } = await selectTwoOfThree(page, isMobile);
  const chat = await openAiChat(page);

  // The chat's box keeps the keyboard while the mouse drags (#609), so the chat hears this Escape too.
  await dragOver(page, task, section);
  const chip = page.getByText("+1", { exact: true });
  await expect(chip).toBeVisible();
  await expect(chat.getByRole("textbox", { name: "Message the AI" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chip).toHaveCount(0);
  await expect(chat).toBeVisible();
  await expectKept();

  // With nothing dragged, the next one closes the chat, and only that.
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(chat).toHaveCount(0);
  await expectKept();
  await expect(section).toContainText("No tasks yet.");
});

test("Escape that closes the AI's chat keeps the selection, from its buttons and its history too (#819)", async ({ page, isMobile }) => {
  test.skip(isMobile, "On phones the chat is a sheet over the whole screen.");
  await signUpAndLogIn(page, "Bulk chat");
  const { bar, expectKept } = await selectTwoOfThree(page, isMobile);

  const chat = await openAiChat(page);
  await page.keyboard.press("Shift+Tab");
  await expect(chat.locator("button:focus")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chat).toHaveCount(0);
  await expectKept();

  // While it lists the past chats, in place of its box, the chat itself has the keyboard (#609).
  await openAiChat(page);
  await chat.getByRole("button", { name: "Chat history" }).click();
  await expect(chat).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chat).toHaveCount(0);
  await expectKept();

  // The AI's box has the keyboard again, and Tab leaves it. With nothing open, one Escape clears the selection.
  await expect(page.getByRole("textbox", { name: "Ask AI Multi" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
});

/**
 * Drags the two selected tasks from `from` over `to` and ends the drag with `cancel`, the mouse button still down. Then it
 * waits longer than the 50 ms for which dnd-kit stops clicks itself, by the page's own clock.
 */
async function cancelDrag(page: Page, from: Locator, to: Locator, cancel: () => Promise<unknown>) {
  const chip = page.getByText("+1", { exact: true });
  await dragOver(page, from, to);
  await expect(chip).toBeVisible();
  await cancel();
  await expect(chip).toHaveCount(0);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
}

test("after Escape cancels a drag, letting go of the mouse isn't a click, however late (#822)", async ({ page, isMobile }) => {
  test.skip(isMobile, "Tasks drag on a computer; phones move them from the bar's Project menu.");
  await continueAsGuest(page);
  const { task, expectKept } = await selectTwoOfThree(page, isMobile);
  const own = page.getByRole("listitem").filter({ has: task });
  const markDone = own.getByRole("button", { name: /^Mark done/ });

  // Let go over what was pressed, where a click would open the task, mark it done or deselect it.
  for (const pressed of [task, markDone, own.getByRole("checkbox")]) {
    await cancelDrag(page, pressed, pressed, () => page.keyboard.press("Escape"));
    await page.mouse.up();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/tasks$/);
    await expectKept();
    await expect(markDone).toBeVisible();
  }

  // The next click is a real one.
  await task.click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
});

for (const [when, cancel] of [
  ["the window is resized", (page: Page) => page.setViewportSize({ width: page.viewportSize()!.width - 20, height: 720 })],
  ["the tab is hidden", (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange", { bubbles: true })))],
] as const) {
  test(`a drag cancelled because ${when} does nothing else, and the next click counts (#822)`, async ({ page, isMobile }) => {
    test.skip(isMobile, "Tasks drag on a computer; phones move them from the bar's Project menu.");
    await continueAsGuest(page);
    const { task, section, expectKept } = await selectTwoOfThree(page, isMobile);
    await cancelDrag(page, task, section, () => cancel(page));
    await task.hover();
    await page.mouse.up();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/tasks$/);
    await expectKept();

    // Outside the window, the page may not hear the mouse let go. The next click still opens the task.
    await cancelDrag(page, task, section, () => cancel(page));
    await task.click();
    await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  });
}

test("a cancelled drag stops no other click: Enter's, or a press that wasn't a drag yet (#822)", async ({ page, isMobile }) => {
  test.skip(isMobile, "Tasks drag on a computer; phones move them from the bar's Project menu.");
  await continueAsGuest(page);
  const { task, section } = await selectTwoOfThree(page, isMobile);
  await cancelDrag(page, task, section, () => page.keyboard.press("Escape"));
  await task.press("Enter");
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  await page.mouse.up();

  await page.goto("/tasks");
  await task.hover();
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
});
