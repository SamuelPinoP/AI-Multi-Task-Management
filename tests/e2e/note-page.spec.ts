import { expect, test, type Page } from "@playwright/test";
import {
  addEditor,
  askToDeleteNote,
  clickToOpen,
  closeNote,
  continueAsGuest,
  expectAccessible,
  hidePhoneKeyboard,
  openNote,
  openSearchFromTopBar,
  openSearchWithShortcut,
  showPhoneKeyboard,
  signUpAndLogIn,
  uniqueName,
} from "./helpers";

// A note is a page (#782): over the whole screen on a phone and a tablet, with the tools right above the keyboard, and at
// /notes/<id> on any screen. The side sheet of computers is in notes.spec.ts and linked-notes.spec.ts too.

type SavedNote = { id: string; title: string; content: string | null; projectId: string | null };

async function savedNotes(page: Page) {
  return (await (await page.request.get("/api/notes")).json()) as SavedNote[];
}

async function make<Item = { id: string }>(page: Page, address: string, data: Record<string, unknown>) {
  const response = await page.request.post(address, { data });
  expect(response.ok(), address).toBe(true);
  return (await response.json()) as Item;
}

const titleBox = (page: Page) => openNote(page).getByLabel("Title", { exact: true });
const textBox = (page: Page) => openNote(page).getByRole("textbox", { name: "Note", exact: true });
const status = (page: Page) => openNote(page).getByRole("status");
const card = (page: Page, title: string) => page.getByRole("main").getByRole("button", { name: title });
const listed = (page: Page, title: string) => page.getByRole("main").getByRole("listitem").filter({ hasText: title });

/** Marks `words` in the note's text, as holding a finger on them and dragging does. */
async function mark(page: Page, words: string) {
  // The page shows before it takes typing, and gives the keyboard to nothing until then.
  await expect(textBox(page)).toBeEditable();
  await textBox(page).evaluate((element, wanted) => {
    const box = element as HTMLTextAreaElement;
    box.focus();
    box.setSelectionRange(box.value.indexOf(wanted), box.value.indexOf(wanted) + wanted.length);
  }, words);
}

/** Where the line with the caret is, top and bottom, for a caret at the end of the note's text. */
async function lastLine(page: Page) {
  const box = (await textBox(page).boundingBox())!;
  const height = await textBox(page).evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
  return { top: box.y + box.height - height, bottom: box.y + box.height };
}

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "Phones only: computers open notes in the side sheet.");

  test("+ Note opens a page over the whole screen, which saves while it's typed; reload keeps it open and Back closes it", async ({ page }) => {
    await signUpAndLogIn(page, "Note page");
    await page.goto("/notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();

    // The text is ready to write in, and the app's own bars are gone.
    const note = openNote(page);
    await expect(textBox(page)).toBeFocused();
    await expect(titleBox(page)).toHaveValue("");
    await expect(page.getByRole("banner")).toHaveCount(0);
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Notes" })).toHaveCount(0);
    const screen = page.viewportSize()!;
    expect(await note.boundingBox()).toEqual({ x: 0, y: 0, ...screen });

    // Nothing to save yet, so nothing says that it is, and its address knows that it's new.
    await expect(status(page)).toHaveText("");
    await expect(page).toHaveURL(/\/notes\?openNote=[0-9a-f-]{36}&new=1$/);
    expect(await savedNotes(page)).toEqual([]);

    await page.keyboard.type("Ask about the apartment near the river.");
    await expect(status(page)).toHaveText("Saved");
    const title = uniqueName("Ideas");
    await titleBox(page).fill(title);
    // Enter goes on to the text: a title is one line.
    await titleBox(page).press("Enter");
    await expect(textBox(page)).toBeFocused();
    await expect.poll(async () => (await savedNotes(page)).map(({ title: name, content }) => [name, content])).toEqual([[title, "Ask about the apartment near the river."]]);
    const [{ id }] = await savedNotes(page);
    await expect(page).toHaveURL(new RegExp(`/notes\\?openNote=${id}$`));

    // The server's page has the note already, before any script runs.
    const html = await (await page.request.get(`/notes?openNote=${id}`)).text();
    expect(html).toContain('data-note-page=""');
    await page.reload();
    await expect(titleBox(page)).toHaveValue(title);
    await expect(textBox(page)).toHaveValue("Ask about the apartment near the river.");

    // The phone's own Back, or the arrow, goes back to the list, which has it.
    await page.goBack();
    await expect(openNote(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
    await card(page, title).click();
    await expect(titleBox(page)).toHaveValue(title);
    // To read, a note opens with the keyboard down.
    await expect(textBox(page)).not.toBeFocused();
    await closeNote(page);
    await expect(page).toHaveURL(/\/notes$/);
    await expect(card(page, title)).toBeFocused();
  });

  test("Back right after typing loses nothing, and an empty note isn't kept", async ({ page }) => {
    await signUpAndLogIn(page, "Note back");
    await page.goto("/notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(textBox(page)).toBeFocused();
    await page.goBack();
    await expect(openNote(page)).toHaveCount(0);
    expect(await savedNotes(page)).toEqual([]);

    const title = uniqueName("Quick thought");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await titleBox(page).fill(title);
    await page.goBack();
    // It's in the list at once, on its way to the server.
    await expect(card(page, title)).toBeVisible();
    await expect.poll(async () => (await savedNotes(page)).map((note) => note.title)).toEqual([title]);

    // The same for a change, and the list has the new words.
    await card(page, title).click();
    await textBox(page).click();
    await page.keyboard.type("With more to say");
    await page.goBack();
    await expect(listed(page, title)).toContainText("With more to say");
    await expect.poll(async () => (await savedNotes(page))[0].content).toBe("With more to say");
    // Nothing of it is left over in the browser.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("note:")))).toEqual([]);
  });

  test("going back to the list asks the server for nothing but the save", async ({ page }) => {
    await signUpAndLogIn(page, "Note requests");
    const { id } = await make(page, "/api/notes", { title: "Packing", content: "Socks" });
    await page.goto("/notes");
    await expect(card(page, "Packing")).toBeVisible();
    await card(page, "Packing").click();
    await textBox(page).click();
    await page.keyboard.type(", shoes");
    await expect.poll(async () => (await savedNotes(page)).find((note) => note.id === id)?.content).toBe("Socks, shoes");
    await expect(status(page)).toHaveText("Saved");
    const asked: string[] = [];
    page.on("request", (request) => {
      if (/_rsc|\/api\/notes(\?|$)/.test(request.url())) asked.push(request.url());
    });
    await page.goBack();
    await expect(listed(page, "Packing")).toContainText("Socks, shoes");
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);
  });

  test("a note typed without a connection is kept, also a new one, and is saved the next time it opens", async ({ page, context }) => {
    await signUpAndLogIn(page, "Note draft");
    await page.goto("/notes");
    const title = uniqueName("Written on the train");
    await context.setOffline(true);
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await titleBox(page).fill(title);
    await expect(openNote(page).getByRole("alert").filter({ hasText: "No connection" })).toBeVisible();
    await expect(status(page)).toHaveText("Not saved");
    // The page covers the app's own word that there's no connection, so it says so too.
    await expect(page.getByText("You're offline").filter({ visible: true })).toHaveCount(1);
    await page.close();
    await context.setOffline(false);

    // The browser starts again: the list has the note, and says what's the matter with it.
    const next = await context.newPage();
    await next.goto("/notes");
    await expect(listed(next, title)).toContainText("Unsaved changes");
    expect(await savedNotes(next)).toEqual([]);
    await card(next, title).click();
    await expect(titleBox(next)).toHaveValue(title);
    await expect(openNote(next).getByText("Restored changes that weren’t saved.")).toBeVisible();
    await expect.poll(async () => (await savedNotes(next)).map((note) => note.title)).toEqual([title]);
    await closeNote(next);
    await expect(listed(next, title)).not.toContainText("Unsaved changes");
  });

  test("what couldn't be saved is saved once the connection is back", async ({ page, context }) => {
    await signUpAndLogIn(page, "Note reconnect");
    const { id } = await make(page, "/api/notes", { title: "On the train", content: "Before the tunnel." });
    await page.goto(`/notes?openNote=${id}`);
    await textBox(page).click();
    await context.setOffline(true);
    await textBox(page).press("ControlOrMeta+End");
    await page.keyboard.type(" In the tunnel.");
    await expect(status(page)).toHaveText("Not saved");
    await context.setOffline(false);
    await expect(status(page)).toHaveText("Saved");
    expect((await savedNotes(page))[0].content).toBe("Before the tunnel. In the tunnel.");
  });

  test("the tools and the line being typed stay above the keyboard on a small phone", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await signUpAndLogIn(page, "Note keyboard");
    await page.goto("/notes");
    const tools = page.getByRole("group", { name: "Tools" });
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(textBox(page)).toBeFocused();
    // Without a keyboard they're at the bottom of the screen.
    const atRest = (await tools.boundingBox())!;
    expect(Math.round(atRest.y + atRest.height)).toBe(640);

    const keyboardTop = await showPhoneKeyboard(page, 300);
    await expect.poll(async () => Math.round((await tools.boundingBox())!.y + (await tools.boundingBox())!.height)).toBe(keyboardTop);
    for (let line = 1; line <= 14; line += 1) await page.keyboard.type(`Line ${line} of a longer text\n`);
    await page.keyboard.type("The last one");
    const toolsTop = (await tools.boundingBox())!.y;
    const typed = await lastLine(page);
    expect(typed.bottom).toBeLessThanOrEqual(toolsTop);
    expect(typed.top).toBeGreaterThanOrEqual(56);

    // It comes up again with the caret further up, in a line that it would cover.
    await hidePhoneKeyboard(page);
    await expect.poll(async () => Math.round((await tools.boundingBox())!.y)).toBe(Math.round(atRest.y));
    await textBox(page).evaluate((element) => {
      const box = element as HTMLTextAreaElement;
      const at = box.value.indexOf("Line 12");
      box.setSelectionRange(at, at);
    });
    await showPhoneKeyboard(page, 300);
    await expect
      .poll(async () => {
        const box = (await textBox(page).boundingBox())!;
        const height = await textBox(page).evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
        return box.y + 12 * height <= (await tools.boundingBox())!.y && box.y + 11 * height >= 56;
      })
      .toBe(true);

    // What the page says keeps above the tools too.
    await tools.getByRole("button", { name: "Make a task" }).click();
    const toast = page.getByText("Mark the words for the task first.");
    await expect(toast).toBeVisible();
    await expect.poll(async () => (await toast.boundingBox())!.y + (await toast.boundingBox())!.height <= (await tools.boundingBox())!.y).toBe(true);
  });

  test("the tools make a task from the marked words, link another note, and keep the keyboard", async ({ page }) => {
    await signUpAndLogIn(page, "Note tools");
    const [plan, budget, action] = [uniqueName("Launch plan"), uniqueName("Budget"), uniqueName("Call the caterer")];
    await make(page, "/api/notes", { title: budget, content: "Numbers" });
    const { id } = await make(page, "/api/notes", { title: plan, content: `Agenda\n${action}\nSee the numbers.` });
    await page.goto(`/notes?openNote=${id}`);
    const note = openNote(page);
    const tools = note.getByRole("group", { name: "Tools" });

    await mark(page, action);
    await tools.getByRole("button", { name: "Make a task" }).click();
    await expect(page.getByText("Task created")).toBeVisible();
    await expect(textBox(page)).toBeFocused();
    const tasks = note.getByRole("region", { name: "Tasks from this note" });
    await expect(tasks.getByRole("link", { name: action })).toBeVisible();

    // Its circle marks it done, with Undo.
    await tasks.getByRole("button", { name: `Mark done: ${action}` }).click();
    await expect(page.getByText("Task completed")).toBeVisible();
    await expect(tasks.getByRole("button", { name: `Done: ${action}` })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(tasks.getByRole("button", { name: `Mark done: ${action}` })).toBeVisible();

    // A link goes over the marked words, from a search of the notes' names.
    await mark(page, "the numbers");
    await tools.getByRole("button", { name: "Link a note" }).click();
    await page.getByRole("combobox", { name: "Link a note" }).fill(budget.slice(0, 12));
    await page.getByRole("option", { name: budget, exact: true }).click();
    await expect(textBox(page)).toHaveValue(`Agenda\n${action}\nSee [[${budget}]].`);
    await expect(textBox(page)).toBeFocused();
    const links = note.getByRole("region", { name: "Links" });
    await expect(links.getByRole("button", { name: budget })).toBeVisible();
    // So does one to a note that isn't there yet, which the list of links makes.
    const venue = uniqueName("Venue");
    await textBox(page).press("End");
    await tools.getByRole("button", { name: "Link a note" }).click();
    await page.getByRole("combobox", { name: "Link a note" }).fill(venue);
    await page.getByRole("option", { name: `Link a new note, “${venue}”` }).click();
    await links.getByRole("button", { name: `Create the note ${venue}` }).click();
    await expect(titleBox(page)).toHaveValue(venue);
    await expect(note.getByRole("region", { name: "Linked from" }).getByRole("button", { name: plan })).toBeVisible();

    // Back goes through the notes that were opened, to the first.
    await page.goBack();
    await expect(titleBox(page)).toHaveValue(plan);
    await expect(textBox(page)).toHaveValue(new RegExp(`\\[\\[${venue}\\]\\]`));
  });

  test("files attach to a new note, which gets the file's name", async ({ page }) => {
    await signUpAndLogIn(page, "Note files");
    await page.goto("/notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const choosing = page.waitForEvent("filechooser");
    await openNote(page).getByRole("button", { name: "Attach files" }).click();
    await (await choosing).setFiles({ name: "Packing list.txt", mimeType: "text/plain", buffer: Buffer.from("Socks") });
    await expect(titleBox(page)).toHaveValue("Packing list");
    await expect(openNote(page).getByRole("region", { name: "Attachments" })).toContainText("Packing list.txt");
    await expect(status(page)).toHaveText("Saved");
    await closeNote(page);
    await expect(listed(page, "Packing list")).toContainText("1 file");

    // With its words gone it keeps the file, and a name.
    await card(page, "Packing list").click();
    await titleBox(page).fill("");
    await expect(openNote(page).getByText("Add a title or some text before saving.")).toBeVisible();
    await closeNote(page);
    await expect(card(page, "Packing list")).toBeVisible();
  });

  test("a note left without a word goes to the Trash, and Undo brings it back; so does Delete", async ({ page, isMobile }) => {
    await signUpAndLogIn(page, "Note delete");
    const [emptied, deleted] = [uniqueName("Emptied"), uniqueName("Deleted")];
    await make(page, "/api/notes", { title: emptied });
    await make(page, "/api/notes", { title: deleted, content: "All of it" });
    await page.goto("/notes");

    await card(page, emptied).click();
    await titleBox(page).fill("");
    await closeNote(page);
    await expect(page.getByText("Moved to Trash")).toBeVisible();
    await expect(card(page, emptied)).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, emptied)).toBeVisible();

    await card(page, deleted).click();
    await (await askToDeleteNote(page, isMobile)).getByRole("button", { name: "Delete" }).click();
    await expect(openNote(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/notes$/);
    await expect(card(page, deleted)).toHaveCount(0);
    expect((await savedNotes(page)).map((note) => note.title)).toEqual([emptied]);
    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect(listed(page, deleted)).toContainText("All of it");
    expect((await savedNotes(page)).map((note) => note.title).sort()).toEqual([deleted, emptied].sort());
  });

  test("the project and the event are under the title, and both can change", async ({ page }) => {
    await signUpAndLogIn(page, "Note chips");
    const project = await make<{ id: string; name: string }>(page, "/api/projects", { name: uniqueName("Trip") });
    const day = await page.evaluate(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10));
    await make(page, "/api/events", { title: "Tram tour", startDate: day, startTime: "10:00", projectId: project.id });
    const { id } = await make(page, "/api/notes", { title: "Ideas", content: "Ask first." });
    await page.goto(`/notes?openNote=${id}`);
    const note = openNote(page);

    await note.getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("dialog").getByRole("option", { name: project.name }).click();
    await expect(note.getByRole("button", { name: `Project: ${project.name}` })).toBeVisible();
    await expect.poll(async () => (await savedNotes(page))[0].projectId).toBe(project.id);
    // The project's events can be chosen now.
    await note.getByRole("button", { name: "Event", exact: true }).click();
    await page.getByRole("dialog").getByRole("option", { name: /^Tram tour/ }).click();
    await expect(note.getByRole("button", { name: "Event: Tram tour, today" })).toBeVisible();
    await page.reload();
    const event = note.getByRole("button", { name: "Event: Tram tour, today" });
    // From there the event opens too, and Back comes back to the note.
    await clickToOpen(event, page.getByRole("dialog").getByRole("option", { name: "Open event" }));
    await page.getByRole("dialog").getByRole("option", { name: "Open event" }).click();
    await expect(page).toHaveURL(/\/events\?event=[^&]+$/);
    await expect(page.getByRole("dialog", { name: "Edit event" }).getByLabel("Title")).toHaveValue("Tram tour");
    await page.goBack();
    await expect(event).toBeVisible();
    // ⋯ says how long the note is.
    await note.getByRole("button", { name: "More", exact: true }).click();
    await expect(page.getByRole("menu")).toContainText(/Edited (just now|today) · 2 words/);
  });

  test("New note in search and on a project opens the page, in the project", async ({ page }) => {
    await signUpAndLogIn(page, "Note entries");
    const project = await make<{ id: string; name: string }>(page, "/api/projects", { name: uniqueName("Trip") });
    await page.goto("/tasks");
    await openSearchFromTopBar(page);
    await page.getByRole("option", { name: "New note" }).click();
    await expect(page).toHaveURL(/\/notes\?openNote=[0-9a-f-]{36}&new=1$/);
    await expect(textBox(page)).toBeFocused();
    // Back goes to where it was opened.
    await openNote(page).getByRole("button", { name: "Back" }).click();
    await expect(page).toHaveURL(/\/tasks$/);

    await page.goto(`/projects/${project.id}`);
    await clickToOpen(page.getByRole("button", { name: "New note" }), openNote(page));
    await expect(openNote(page).getByRole("button", { name: `Project: ${project.name}` })).toBeVisible();
    await textBox(page).fill("In the project from the start");
    await expect.poll(async () => (await savedNotes(page)).map(({ content, projectId }) => [content, projectId])).toEqual([["In the project from the start", project.id]]);
  });

  test("a guest at the limit is asked to sign up before writing a note", async ({ page }) => {
    await continueAsGuest(page);
    for (const title of ["One", "Two"]) await make(page, "/api/notes", { title });
    await page.goto("/notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await textBox(page).fill("Three");
    await expect(status(page)).toHaveText("Saved");
    await closeNote(page);
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "You've used your 3 guest notes" })).toBeVisible();
    await expect(openNote(page)).toHaveCount(0);
  });

  test("a note that's gone says so, and Back to Notes shows the list", async ({ page }) => {
    await continueAsGuest(page);
    await page.goto("/notes?openNote=cm0000000000000000000000");
    await expect(page.getByRole("heading", { name: "Note not found" })).toBeVisible();
    await page.getByRole("button", { name: "Back to Notes" }).click();
    await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  });

  test("the page has no WCAG A/AA violations, in light and dark", async ({ page }) => {
    await signUpAndLogIn(page, "Note axe");
    const project = await make<{ id: string }>(page, "/api/projects", { name: "Trip" });
    const { id } = await make(page, "/api/notes", { title: "Ideas", content: "See [[Budget]].", projectId: project.id });
    await make(page, "/api/tasks", { title: "Book the tram tour", noteId: id, projectId: project.id });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto(`/notes?openNote=${id}`);
      await expect(openNote(page).getByRole("region", { name: "Tasks from this note" })).toBeVisible();
      await expectAccessible(page, `the note's page (${colorScheme})`);
      await openNote(page).getByRole("button", { name: "Link a note" }).click();
      await expect(page.getByRole("combobox", { name: "Link a note" })).toBeVisible();
      await expectAccessible(page, `its link tool (${colorScheme})`);
      await page.keyboard.press("Escape");
    }
  });
});

test("a note's own address opens it for whoever can see it, on any screen", async ({ page, browser, isMobile }) => {
  await signUpAndLogIn(page, "Note owner");
  const project = await make<{ id: string }>(page, "/api/projects", { name: uniqueName("Shared") });
  const title = uniqueName("Shared note");
  const { id } = await make(page, "/api/notes", { title, content: "For the team.", projectId: project.id });
  const own = await make(page, "/api/notes", { title: "Only mine" });

  // What Share gives, with no list of apps to send it to.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/notes?openNote=${id}`);
  if (isMobile) {
    await expect(titleBox(page)).toBeEditable();
    await page.evaluate(() => Object.defineProperty(navigator, "share", { configurable: true, value: undefined }));
    await openNote(page).getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByText("Link copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/notes/${id}`);
  }

  const teammate = await addEditor(browser, page, project.id, "Note teammate");
  await teammate.goto(`/notes/${id}`);
  await expect(titleBox(teammate)).toHaveValue(title);
  await textBox(teammate).fill("For the team, with an answer.");
  await expect.poll(async () => (await savedNotes(page)).find((note) => note.id === id)?.content).toBe("For the team, with an answer.");
  // A note that isn't shared doesn't open for them.
  await teammate.goto(`/notes/${own.id}`);
  await expect(teammate.getByRole("heading", { name: "Note not found" })).toBeVisible();
  await teammate.context().close();

  // Its owner opens it as a page from the side sheet, and Back closes it again.
  await page.goto("/notes");
  await card(page, title).click();
  if (!isMobile) {
    await openNote(page).getByRole("button", { name: "Open as page" }).click();
    await expect(page).toHaveURL(new RegExp(`/notes/${id}$`));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(titleBox(page)).toHaveValue(title);
    // One goes on writing there.
    await expect(textBox(page)).toBeFocused();
    await expect(openNote(page).getByRole("button", { name: "Make a task" })).toBeVisible();
    await openNote(page).getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }
});

test("a new note sent twice is one note, and nobody else's is changed", async ({ page, browser }) => {
  await signUpAndLogIn(page, "Note once");
  const id = crypto.randomUUID();
  const put = (from: Page, content: string) => from.request.put(`/api/notes/${id}`, { data: { title: "", content, projectId: "" } });
  const both = await Promise.all([put(page, "Once"), put(page, "Once")]);
  expect(both.map((response) => response.status()).sort()).toEqual([200, 201]);
  expect((await put(page, "Twice")).status()).toBe(200);
  expect((await savedNotes(page)).map((note) => [note.id, note.content])).toEqual([[id, "Twice"]]);
  expect((await page.request.put("/api/notes/not-an-id", { data: { title: "x" } })).status()).toBe(400);

  const stranger = await (await browser.newContext()).newPage();
  await continueAsGuest(stranger);
  expect((await put(stranger, "Mine now")).status()).toBe(404);
  expect((await savedNotes(page))[0].content).toBe("Twice");
  await stranger.context().close();
});

test("on a computer, New note in search opens the side sheet with an empty note", async ({ page, isMobile }) => {
  test.skip(isMobile, "On a phone it's the page, above.");
  await signUpAndLogIn(page, "Note search");
  await page.goto("/tasks");
  await openSearchWithShortcut(page);
  await page.getByRole("option", { name: "New note" }).click();
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Note", exact: true })).toBeFocused();
  await titleBox(page).fill("From search");
  await expect.poll(async () => (await savedNotes(page)).map((note) => note.title)).toEqual(["From search"]);
  await closeNote(page);
  await expect(page).toHaveURL(/\/notes$/);
  await expect(card(page, "From search")).toBeVisible();
});
