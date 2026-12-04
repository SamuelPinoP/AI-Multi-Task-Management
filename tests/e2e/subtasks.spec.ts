import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { continueAsGuest, uniqueName } from "./helpers";

test("subtasks, dependencies, the board and the planner (SMART-02)", async ({ page, isMobile }) => {
  await continueAsGuest(page);
  const launch = uniqueName("Launch site");
  const deploy = uniqueName("Deploy");
  // Deploy is due today, so the planner lists it even while it's blocked.
  const today = await page.evaluate(() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });
  expect((await page.request.post("/api/tasks", { data: { title: launch } })).ok()).toBe(true);
  expect((await page.request.post("/api/tasks", { data: { title: deploy, dueDate: today } })).ok()).toBe(true);

  // Subtasks: add two on the parent's page (#352) and tick one off.
  await page.goto("/tasks");
  await page.getByRole("button", { name: launch, exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue(launch);
  const subtasks = page.getByRole("region", { name: /^Sub-tasks/ });
  for (const title of ["Write copy", "Fix links"]) {
    await subtasks.getByLabel("Add a sub-task").fill(title);
    await subtasks.getByLabel("Add a sub-task").press("Enter");
    await expect(subtasks.getByRole("link", { name: title, exact: true })).toBeVisible();
  }
  await expect(subtasks).toContainText("0 of 2 subtasks done");
  await subtasks.getByRole("button", { name: "Mark done: Write copy" }).click();
  await expect(subtasks).toContainText("1 of 2 subtasks done");

  // A subtask has its own page, which links back to its parent and keeps the parent's project.
  await subtasks.getByRole("link", { name: "Fix links", exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Fix links");
  await expect(page.getByRole("button", { name: /^Project:/ })).toBeDisabled();
  await page.getByRole("link", { name: `Sub-task of ${launch}` }).click();
  await expect(page.getByLabel("Title")).toHaveValue(launch);
  await page.goto("/tasks");

  // The list shows the parent with its ring; subtasks appear only when searching.
  const launchRow = page.locator("li", { has: page.getByRole("button", { name: launch, exact: true }) });
  await expect(launchRow).toContainText("1 of 2 subtasks done");
  await expect(page.getByRole("button", { name: "Fix links", exact: true })).toHaveCount(0);
  // A phone's search opens from its button (#521).
  if (isMobile) await page.getByRole("button", { name: "Search tasks" }).click();
  await page.getByRole("searchbox", { name: "Search tasks" }).fill("Fix links");
  await expect(page.getByRole("button", { name: "Fix links", exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search tasks" }).fill("");

  // Dependencies: Deploy waits on Launch site.
  await page.getByRole("button", { name: deploy, exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue(deploy);
  const properties = page.getByRole("complementary", { name: "Properties" });
  await properties.getByRole("button", { name: "Add a task" }).click();
  await page.getByRole("option", { name: launch }).click();
  await expect(properties.getByRole("link", { name: launch, exact: true })).toBeVisible();
  // The page passes axe's WCAG A/AA rules.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const axe = await new AxeBuilder({ page }).include("#main-content").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(axe.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);
  await page.goto("/tasks");
  const deployRow = page.locator("li", { has: page.getByRole("button", { name: deploy, exact: true }) });
  await expect(deployRow).toContainText("Blocked");

  // A loop is refused.
  await page.getByRole("button", { name: launch, exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue(launch);
  await properties.getByRole("button", { name: "Add a task" }).click();
  await page.getByRole("option", { name: deploy }).click();
  await expect(page.getByText("These tasks would end up waiting on each other.")).toBeVisible();

  // The planner puts the task that unblocks work first.
  await page.goto("/planner");
  await expect(page.getByText(/^Unblocks 1 task\./).first()).toBeVisible();
  await expect(page.getByText(new RegExp(`^Waiting on “${launch}”`)).first()).toBeVisible();

  // The board shows top-level cards with the ring and the badge.
  await page.goto("/board");
  await expect(page.getByRole("heading", { name: "Fix links" })).toHaveCount(0);
  const launchCard = page.locator("article", { has: page.getByRole("heading", { name: launch }) });
  await expect(launchCard).toContainText("1 of 2 subtasks done");
  const deployCard = page.locator("article", { has: page.getByRole("heading", { name: deploy }) });
  await expect(deployCard).toContainText("Blocked");

  // Removing the dependency clears the badge.
  await page.goto("/tasks");
  await page.getByRole("button", { name: deploy, exact: true }).click();
  await expect(page.getByLabel("Title")).toHaveValue(deploy);
  await properties.getByRole("button", { name: `Stop waiting on ${launch}` }).click();
  await expect(properties.getByRole("link", { name: launch, exact: true })).toHaveCount(0);
  await page.goto("/tasks");
  await expect(deployRow).not.toContainText("Blocked");
});

test("a subtask's breadcrumb has one chevron between each pair of names at every width (#584)", async ({ page, isMobile }) => {
  test.skip(!isMobile, "It sets each width itself, so the phone run covers computers too.");
  await continueAsGuest(page);
  const [projectName, parentTitle, title] = [uniqueName("Website"), uniqueName("Launch site"), uniqueName("Fix links")];
  const create = async (url: string, data: object) => {
    const response = await page.request.post(url, { data });
    expect(response.status()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const project = await create("/api/projects", { name: projectName });
  const parent = await create("/api/tasks", { title: parentTitle, projectId: project.id });
  const subtask = await create("/api/tasks", { title, parentId: parent.id });
  await page.goto(`/tasks/${subtask.id}`);
  await expect(page.getByLabel("Title")).toHaveValue(title);

  // What the breadcrumb shows, in order, with › for each chevron: a name that hides takes the chevron before it along.
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  const shown = () =>
    breadcrumb
      .locator(":scope > *")
      .filter({ visible: true })
      .evaluateAll((parts) => parts.map((part) => (part instanceof SVGElement ? "›" : part.textContent)));
  const widths: [number, string[]][] = [
    [375, ["Tasks", "›", title]],
    [700, ["Tasks", "›", projectName, "›", title]],
    [1280, ["Tasks", "›", projectName, "›", parentTitle, "›", title]],
  ];
  for (const [width, parts] of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expect.soft.poll(shown, `${width} px wide`).toEqual(parts);
  }
});

test("a task's page and a sub-task opened from it log no duplicate React keys (#653)", async ({ page }) => {
  await continueAsGuest(page);
  // React checks keys only in development, so this fails on a dev server (`npm run test:e2e`) and not on CI's
  // production build: there, ESLint's react/jsx-key rule (eslint.config.mjs) catches two siblings with one key.
  const keyErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("same key")) keyErrors.push(message.text().split("\n")[0]);
  });
  const create = async (data: object) => {
    const response = await page.request.post("/api/tasks", { data });
    expect(response.status()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const [parentTitle, title] = [uniqueName("Launch site"), uniqueName("Fix links")];
  const parent = await create({ title: parentTitle, description: "Ship the new site." });
  await create({ title, parentId: parent.id, description: "Repair every broken link." });

  await page.goto(`/tasks/${parent.id}`);
  const description = page.getByRole("textbox", { name: "Description", exact: true });
  await expect(description).toHaveValue("Ship the new site.");
  // React has checked the page's keys once it runs it in the browser: the link then has its fiber.
  const link = page.getByRole("region", { name: /^Sub-tasks/ }).getByRole("link", { name: title, exact: true });
  await expect.poll(() => link.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactFiber")))).toBe(true);
  // The sub-task's page starts afresh, with its own description.
  await link.click();
  await expect(page.getByLabel("Title")).toHaveValue(title);
  await expect(description).toHaveValue("Repair every broken link.");
  expect(keyErrors).toEqual([]);
});
