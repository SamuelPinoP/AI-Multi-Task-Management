import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { animationsDone, continueAsGuest, dragOver, longPress, uniqueName } from "./helpers";

// Sections inside a project on the Tasks page (#650, design B): a band's New section sets them up in a pop-up (a sheet
// on phones), each section shows under the project's tasks in no section, and tasks go in from their ⋯, by dragging,
// from the selection bar or from a section's own +. A section's ⋯ renames, recolors, moves and deletes it, with Undo.

async function post<T = { id: string; name: string }>(page: Page, url: string, data: Record<string, unknown>) {
  const response = await page.request.post(url, { data });
  expect(response.ok(), `${url} -> ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** axe's WCAG 2.1 A and AA violations inside `include`, a CSS selector, once open animations have ended. */
async function violations(page: Page, include: string) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).include(include).analyze();
  return results.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(" ")}`);
}

test("New section sets up a project's sections, and tasks go in from ⋯ with Undo, by dragging and from a section's +", async ({ page, isMobile }) => {
  test.skip(isMobile, "A computer's pop-up, menus and dragging; phones are tested below.");
  await continueAsGuest(page);
  await post(page, "/api/tasks", { title: uniqueName("In no project") });
  await page.goto("/tasks");

  // New project sits in every band's bar, beside New section on a project's, and opens the New project form.
  await page.locator("#main-content").getByRole("button", { name: "New project", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  await page.keyboard.press("Escape");

  const project = await post(page, "/api/projects", { name: uniqueName("Sections project") });
  const [first, second] = [uniqueName("First loose"), uniqueName("Second loose")];
  for (const title of [first, second]) await post(page, "/api/tasks", { title, projectId: project.id });
  await page.goto("/tasks");
  const band = page.getByRole("region", { name: project.name });

  // New section opens the project's sections, with the cursor in the name box; Enter or Add adds one.
  await band.getByRole("button", { name: "New section", exact: true }).click();
  const panel = page.getByRole("dialog", { name: `Sections in ${project.name}` });
  await expect(panel).toContainText("No sections yet.");
  const name = panel.getByRole("textbox", { name: "New section name" });
  await expect(name).toBeFocused();
  await name.fill("Security");
  await name.press("Enter");
  await expect(panel.getByText("Added Security.")).toBeAttached();
  await name.fill("Design");
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await expect(panel.getByRole("list", { name: "Sections" }).getByRole("listitem")).toHaveText([/^Security/, /^Design/]);
  await expect(name).toBeFocused();

  // A name the project already has, in any case, is refused there and then.
  await name.fill("security");
  await name.press("Enter");
  await expect(panel.getByRole("alert")).toHaveText("“Security” is already a section in this project.");
  await expect(name).toHaveValue("security");
  expect(await violations(page, "[role=dialog]")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // The band shows its sections under its tasks in no section; an empty one says how to fill it.
  const security = band.getByRole("region", { name: "Security" });
  const design = band.getByRole("region", { name: "Design" });
  await expect(band.getByRole("heading", { level: 3 })).toHaveText(["Security", "Design"]);
  await expect(security).toContainText("No tasks yet. Drag tasks here, or add one with +.");
  expect(await violations(page, "#main-content")).toEqual([]);

  // A task's ⋯ → Move to section, a submenu the keyboard opens too, puts it in one, with Undo.
  await band.getByRole("button", { name: `More actions for ${first}` }).click();
  await page.getByRole("menuitem", { name: "Move to section" }).press("ArrowRight");
  await page.getByRole("menuitemradio", { name: "Security" }).press("Enter");
  await expect(page.getByText("1 task moved to Security")).toBeVisible();
  await expect(security.getByRole("button", { name: first, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Change undone")).toBeVisible();
  await expect(security.getByRole("button", { name: first, exact: true })).toHaveCount(0);
  await expect(band.getByRole("button", { name: first, exact: true })).toBeVisible();

  // Dragging a task onto a section puts it there.
  await dragOver(page, band.getByRole("button", { name: second, exact: true }), design);
  await page.mouse.up();
  await expect(page.getByText("1 task moved to Design")).toBeVisible();
  await expect(design.getByRole("button", { name: second, exact: true })).toBeVisible();

  // A section's + starts a task in it from the New task pop-up, with the project and the section picked (#659).
  await design.getByRole("button", { name: "New task in Design" }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(dialog.getByRole("button", { name: `Project: ${project.name}` })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Section: Design" })).toBeVisible();
  const third = uniqueName("Added in Design");
  await dialog.getByLabel("Title").fill(third);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  await expect(design.getByRole("button", { name: third, exact: true })).toBeVisible();
  await expect(design.getByRole("heading", { level: 3 })).toHaveText("Design");
  await expect(design).toContainText("2 active");

  // Saved: a reload shows the same.
  await page.reload();
  await expect(design.getByRole("button", { name: second, exact: true })).toBeVisible();
  await expect(design.getByRole("button", { name: third, exact: true })).toBeVisible();
  await expect(security).toContainText("No tasks yet.");
});

for (const [where, width] of [["pop-up", 1280], ["sheet, in a narrow window", 600]] as const) {
  test(`Escape while dragging a section only cancels the drag: New section's ${where} (#822)`, async ({ page, isMobile }) => {
    test.skip(isMobile, "Escape and the mouse are a computer's.");
    await page.setViewportSize({ width, height: 720 });
    await continueAsGuest(page);
    const project = await post(page, "/api/projects", { name: uniqueName("Dragged sections") });
    for (const name of ["Security", "Design"]) await post(page, `/api/projects/${project.id}/sections`, { name });
    await page.goto("/tasks");
    await page.getByRole("region", { name: project.name }).getByRole("button", { name: "New section", exact: true }).click();
    const panel = page.getByRole("dialog", { name: `Sections in ${project.name}` });
    const sections = panel.getByRole("list", { name: "Sections" }).getByRole("listitem");
    await expect(sections).toHaveText([/^Security/, /^Design/]);
    await animationsDone(page);

    await dragOver(page, sections.nth(1).getByTitle("Drag to reorder"), sections.first());
    await expect(panel.getByText("Design is over Security.")).toBeAttached();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveAttribute("data-state", "open");
    await expect(panel.getByText("Moving Design was cancelled.")).toBeAttached();
    await page.mouse.up();
    await expect(sections).toHaveText([/^Security/, /^Design/]);

    // Dragged again and let go, it moves. With nothing dragged, the next Escape closes the list.
    await dragOver(page, sections.nth(1).getByTitle("Drag to reorder"), sections.first());
    await page.mouse.up();
    await expect(sections).toHaveText([/^Design/, /^Security/]);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  });
}

test("a section's ⋯ renames, recolors and moves it, Delete keeps its tasks, and a task's page and the selection bar move tasks", async ({ page, isMobile }) => {
  test.skip(isMobile, "A computer's menus; phones are tested below.");
  await continueAsGuest(page);
  const project = await post(page, "/api/projects", { name: uniqueName("Section menu project") });
  await post(page, `/api/projects/${project.id}/sections`, { name: "Security" });
  const design = await post(page, `/api/projects/${project.id}/sections`, { name: "Design" });
  const task = uniqueName("Designed task");
  const created = await post(page, "/api/tasks", { title: task, projectId: project.id, sectionId: design.id });
  await page.goto("/tasks");
  const band = page.getByRole("region", { name: project.name });
  const headings = band.getByRole("heading", { level: 3 });
  await expect(headings).toHaveText(["Security", "Design"]);

  // Rename turns the name into a text box; Enter saves.
  await band.getByRole("button", { name: "More for Design" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const field = band.getByRole("textbox", { name: "Rename Design" });
  await expect(field).toBeFocused();
  await field.fill("Product design");
  await field.press("Enter");
  await expect(headings).toHaveText(["Security", "Product design"]);
  const productDesign = band.getByRole("region", { name: "Product design" });

  // Color is a submenu of the six section colors.
  await productDesign.getByRole("button", { name: "More for Product design" }).click();
  await page.getByRole("menuitem", { name: "Color" }).press("ArrowRight");
  await expect(page.getByRole("menuitemradio")).toHaveText(["Rose", "Violet", "Blue", "Amber", "Teal", "Slate"]);
  await expect(page.getByRole("menuitemradio", { name: "Violet" })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Teal" }).press("Enter");
  await expect(productDesign.locator("h3 [style]")).toHaveAttribute("style", /--section-teal\)/);

  // The last section can only move up.
  await productDesign.getByRole("button", { name: "More for Product design" }).click();
  await expect(page.getByRole("menuitem", { name: "Move down" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect(headings).toHaveText(["Product design", "Security"]);

  // All three are saved.
  await page.reload();
  await expect(headings).toHaveText(["Product design", "Security"]);
  await expect(productDesign.locator("h3 [style]")).toHaveAttribute("style", /--section-teal\)/);

  // Deleting a section keeps its tasks in the project, in no section; Undo brings it back with them.
  await productDesign.getByRole("button", { name: "More for Product design" }).click();
  await page.getByRole("menuitem", { name: "Delete section" }).click();
  await expect(page.getByText("Deleted the “Product design” section")).toBeVisible();
  await expect(page.getByText("Its tasks stay in the project, in no section.")).toBeVisible();
  await expect(headings).toHaveText(["Security"]);
  await expect(band.getByRole("button", { name: task, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Section restored")).toBeVisible();
  await expect(headings).toHaveText(["Product design", "Security"]);
  await expect(productDesign.getByRole("button", { name: task, exact: true })).toBeVisible();

  // The task's page shows its section and moves it to another.
  await page.goto(`/tasks/${created.id}`);
  await page.getByRole("button", { name: "Section: Product design" }).click();
  await page.getByRole("option", { name: "Security" }).click();
  await expect(page.getByText("Moved to Security")).toBeVisible();
  await expect(page.getByRole("button", { name: "Section: Security" })).toBeVisible();

  // The selection bar's Section takes the selected tasks out of theirs.
  await page.goto("/tasks");
  await expect(band.getByRole("region", { name: "Security" }).getByRole("button", { name: task, exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: `Select ${task}` }).click();
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await bar.getByRole("button", { name: "Section", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "Security" })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "No section" }).click();
  await expect(page.getByText("1 task taken out of their section")).toBeVisible();
  await expect(band.getByRole("region", { name: "Security" })).toContainText("No tasks yet.");
  await expect(band.getByRole("button", { name: task, exact: true })).toBeVisible();
});

test("on a phone: sections are set up in a sheet, a section's ⋯ adds a task in it, and the selection's Project menu moves tasks", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phones only; computers are tested above.");
  await continueAsGuest(page);
  const project = await post(page, "/api/projects", { name: uniqueName("Phone sections") });
  const loose = uniqueName("Loose on a phone");
  await post(page, "/api/tasks", { title: loose, projectId: project.id });
  await page.goto("/tasks");
  const band = page.getByRole("region", { name: project.name });

  // The band's buttons are a finger's size: New section, New project and ⋯.
  for (const name of ["New section", "New project", `More for ${project.name}`]) {
    const box = (await band.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
  }

  // New section opens a sheet with the cursor in the name box.
  await band.getByRole("button", { name: "New section", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: `Sections in ${project.name}` });
  const name = sheet.getByRole("textbox", { name: "New section name" });
  await expect(name).toBeFocused();
  await name.fill("Security");
  await name.press("Enter");
  await expect(sheet.getByRole("list", { name: "Sections" }).getByRole("listitem")).toHaveText([/^Security/]);
  expect(await violations(page, "[role=dialog]")).toEqual([]);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  const security = band.getByRole("region", { name: "Security" });
  await expect(security).toContainText("No tasks yet. Use ⋯ to add one.");

  // A section's ⋯ adds a task in it, in the New task pop-up (#667).
  await security.getByRole("button", { name: "More for Security" }).click();
  await page.getByRole("menuitem", { name: "New task in Security" }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(dialog.getByLabel("Title")).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Section: Security" })).toBeVisible();
  const added = uniqueName("Added in Security");
  await dialog.getByLabel("Title").fill(added);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toBeHidden();
  await expect(security.getByRole("button", { name: added, exact: true })).toBeVisible();

  // Holding a task selects it; the selection bar's Project menu starts with the project's sections.
  await longPress(band.getByRole("button", { name: loose, exact: true }));
  const bar = page.getByRole("toolbar", { name: "Selected tasks" });
  await expect(bar).toContainText("1 selected");
  await bar.getByRole("button", { name: "Project" }).click();
  await expect(page.getByRole("menuitemradio", { name: "No section" })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Security" }).click();
  await expect(page.getByText("1 task moved to Security")).toBeVisible();
  await expect(security.getByRole("button", { name: loose, exact: true })).toBeVisible();
});

test("on a phone: a section's New task pop-up starts in the project and the section, and a long project name gives way", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Phones only; new-task-popup.spec.ts picks a section on a computer.");
  await continueAsGuest(page);
  // A long name: the pop-up's header shortens it, so the section and "New task" stay on screen (#652).
  const project = await post(page, "/api/projects", { name: uniqueName("Phone details for a project with a long name") });
  await post(page, `/api/projects/${project.id}/sections`, { name: "Security" });
  await page.goto("/tasks");
  const security = page.getByRole("region", { name: project.name }).getByRole("region", { name: "Security" });

  // A section's ⋯ → New task in Security opens the New task pop-up in the project and in Security (#667).
  await security.getByRole("button", { name: "More for Security" }).click();
  await page.getByRole("menuitem", { name: "New task in Security" }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(dialog.getByLabel("Title")).toBeFocused();
  await expect(dialog.getByRole("button", { name: `Project: ${project.name}` })).toBeVisible();
  const section = dialog.getByRole("button", { name: "Section: Security" });
  await expect(section).toBeVisible();
  expect(await violations(page, "[role=dialog]")).toEqual([]);

  // Once it has opened, the long project name gives way: Security shows whole, and "New task" stays on screen.
  expect(await section.locator(".truncate").evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
  const heading = (await dialog.getByRole("heading", { name: "New task" }).boundingBox())!;
  expect(heading.x + heading.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
