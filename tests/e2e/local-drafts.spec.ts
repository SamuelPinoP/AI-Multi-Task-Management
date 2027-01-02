import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { accountMenuItem, closeNote, closeTabOffline, continueAsGuest, endSession, logIn, openAccountMenu, openNote, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

// #619: text typed and not yet saved or sent is kept in this browser, for its account, until the server has
// it: after the session ended and the person logs in again, and after the tab closed or reloaded.

const sessionEnded = (action: string) => `Your session ended. What you typed is kept in this browser: log in again to ${action}.`;
const NOTE_RESTORED = "Restored changes that weren’t saved.";
const TASK_RESTORED = "Restored the task you were writing.";

/** The sidebar's New task on a computer, the + tab on a phone (which opens it on every page but Tasks, #521). */
async function openNewTask(page: Page) {
  await page.getByRole("button", { name: "New task", exact: true }).filter({ visible: true }).click();
  return page.getByRole("dialog", { name: "New task" });
}

/**
 * Comes back to the tab, as after switching to another one. A page refreshes on coming back once it's ten
 * seconds old (useRefreshOnReturn), and the app shell then finds the session gone and opens the log-in page.
 */
async function comeBackUntilLogIn(page: Page) {
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.dispatchEvent(new Event("focus"))).catch(() => {});
        return new URL(page.url()).pathname;
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBe("/login");
}

/**
 * Types after a note's text. The editor puts the caret there when the note opens, in an animation frame that
 * can come between fill()'s select-all and its typing, which then adds to the text instead of replacing it.
 */
async function typeAtEnd(field: Locator, text: string) {
  // The page shows before it takes typing: on a slow computer the words went to its shortcuts, and "n" opened New task.
  await expect(field).toBeEditable();
  await field.focus();
  await field.press("ControlOrMeta+End");
  await field.pressSequentially(text);
}

async function noteContent(page: Page, id: string) {
  const notes = (await (await page.request.get("/api/notes")).json()) as { id: string; content: string | null }[];
  return notes.find((note) => note.id === id)?.content;
}

/** The tab closes and another opens: what the browser keeps is all that's left. */
async function reopenTab(page: Page, context: BrowserContext, path: string) {
  await page.close();
  const next = await context.newPage();
  await next.goto(path);
  return next;
}

/** What the browser keeps for the app, by account (src/lib/local-drafts-core.ts). */
async function keptKeys(page: Page) {
  return page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("ai-multi:draft:")));
}

async function logOut(page: Page) {
  await openAccountMenu(page);
  await accountMenuItem(page, "Log out").click();
  await page.waitForURL((url) => url.pathname !== "/ai");
}

test("a note typed after the session ended is back after logging in again", async ({ page, context }) => {
  const { email, password } = await signUpAndLogIn(page, "E2E kept note");
  const note = (await (await page.request.post("/api/notes", { data: { title: uniqueName("Kept note"), content: "Saved before." } })).json()) as {
    id: string;
  };
  await page.goto(`/notes?openNote=${note.id}&focus=content`);
  const editor = openNote(page);
  await expect(editor.getByLabel("Note", { exact: true })).toHaveValue("Saved before.");

  await endSession(context);
  await typeAtEnd(editor.getByLabel("Note", { exact: true }), " Typed after it ended.");
  await expect(editor.getByRole("status")).toHaveText("Not saved");
  // In plain words, with the way back in, instead of "Authentication required".
  await expect.soft(editor.getByRole("alert")).toHaveText(sessionEnded("save it"));

  // Reloading, like coming back to the tab, opens the log-in page, which comes back to the note.
  await page.reload();
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=/);
  await logIn(page, email, password);
  await expect(page).toHaveURL(new RegExp(`/notes\\?openNote=${note.id}`));
  await expect(editor.getByLabel("Note", { exact: true })).toHaveValue("Saved before. Typed after it ended.");
  await expect(editor.getByText(NOTE_RESTORED)).toBeVisible();
  await expect(editor.getByRole("status")).toHaveText("Saved");
  await expect.poll(() => noteContent(page, note.id)).toBe("Saved before. Typed after it ended.");
});

test("a task written as the session ended opens again after logging in again", async ({ page, context }) => {
  const { email, password } = await signUpAndLogIn(page, "E2E kept task");
  const title = uniqueName("Kept task");
  await page.goto("/notes");
  const dialog = await openNewTask(page);
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Description").fill("Written as the session ended.");

  await endSession(context);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect.soft(dialog.getByRole("alert")).toHaveText(sessionEnded("create the task"));

  await comeBackUntilLogIn(page);
  await expect(page).toHaveURL(/\/login\?error=session-ended&next=%2Fnotes$/);
  await logIn(page, email, password);
  await expect(page).toHaveURL(/\/notes$/);
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
  await expect(dialog.getByLabel("Description")).toHaveValue("Written as the session ended.");
  await expect(dialog.getByText(TASK_RESTORED)).toBeVisible();
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Task created", { exact: true })).toBeVisible();

  // Created, it's no longer kept: the next New task starts empty.
  await page.reload();
  await openNewTask(page);
  await expect(dialog.getByLabel("Title")).toHaveValue("");
});

test("a note that couldn't be saved is back when it opens again after the tab closed", async ({ page, context }) => {
  await continueAsGuest(page);
  const title = uniqueName("Offline note");
  const note = (await (await page.request.post("/api/notes", { data: { title, content: "Saved." } })).json()) as { id: string };
  await page.goto(`/notes?openNote=${note.id}&focus=content`);
  await expect(openNote(page).getByLabel("Note", { exact: true })).toHaveValue("Saved.");
  // The connection drops while typing, and the tab closes before it's back: no save reaches the server.
  await context.setOffline(true);
  await typeAtEnd(openNote(page).getByLabel("Note", { exact: true }), " Typed while offline.");
  await expect(openNote(page).getByRole("status")).toHaveText("Not saved");

  await closeTabOffline(page);
  const next = await context.newPage();
  await next.goto("/notes");
  // The card says so; opening the note brings the text back and saves it.
  const card = next.getByRole("listitem").filter({ has: next.getByRole("button", { name: title }) });
  await expect.soft(card).toContainText("Unsaved changes");
  await next.getByRole("button", { name: title }).click();
  const editor = openNote(next);
  await expect(editor.getByLabel("Note", { exact: true })).toHaveValue("Saved. Typed while offline.");
  await expect(editor.getByText(NOTE_RESTORED)).toBeVisible();
  await expect(editor.getByRole("status")).toHaveText("Saved");
  await expect.poll(() => noteContent(next, note.id)).toBe("Saved. Typed while offline.");

  // Discard goes back to the version the server had.
  await editor.getByRole("button", { name: "Discard" }).click();
  await expect(editor.getByLabel("Note", { exact: true })).toHaveValue("Saved.");
  await expect(editor.getByText(NOTE_RESTORED)).toHaveCount(0);
  await expect.poll(() => noteContent(next, note.id)).toBe("Saved.");
  await closeNote(next);
  await expect(card).not.toContainText("Unsaved changes");
});

test("the New task pop-up keeps what was written when the tab closes or it's closed, until Cancel", async ({ page, context }) => {
  await continueAsGuest(page);
  const title = uniqueName("Unsent task");
  await page.goto("/notes");
  let dialog = await openNewTask(page);
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Description").fill("Kept when the tab closed.");

  const next = await reopenTab(page, context, "/notes");
  dialog = next.getByRole("dialog", { name: "New task" });
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
  await expect(dialog.getByLabel("Description")).toHaveValue("Kept when the tab closed.");
  await expect(dialog.getByText(TASK_RESTORED)).toBeVisible();

  // Esc, like a click outside, keeps it for the next New task.
  await next.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await openNewTask(next);
  await expect(dialog.getByLabel("Title")).toHaveValue(title);

  // Cancel drops it.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await openNewTask(next);
  await expect(dialog.getByLabel("Title")).toHaveValue("");
  await expect(dialog.getByText(TASK_RESTORED)).toHaveCount(0);
});

test("the AI's message box keeps a message that wasn't sent when the tab closes", async ({ page, context, isMobile }) => {
  await signUpAndLogIn(page, "E2E kept prompt");
  // The one that shows: while the page still arrives, React can hold a hidden copy of it (#740).
  const box = (tab: Page) => tab.getByLabel("Message the AI").filter({ visible: true });
  await page.goto("/ai");
  await box(page).fill("Plan my week around the launch");

  const next = await reopenTab(page, context, "/ai");
  await expect(box(next)).toHaveValue("Plan my week around the launch");

  // The AI bar on the other pages holds the same message.
  await next.goto("/notes");
  if (isMobile) await expect(next.getByRole("button", { name: "Ask AI Multi: Plan my week around the launch" })).toBeVisible();
  else await expect(next.getByRole("textbox", { name: "Ask AI Multi" })).toHaveValue("Plan my week around the launch");
});

test("a task's title, description and comment box keep what was typed when the tab closes", async ({ page, context }) => {
  await continueAsGuest(page);
  const title = uniqueName("Kept text task");
  const task = (await (await page.request.post("/api/tasks", { data: { title } })).json()) as { id: string };
  await page.goto(`/tasks/${task.id}`);
  await page.getByLabel("Leave a comment").fill("A comment not sent yet.");
  await page.getByLabel("Description").fill("A description typed, the tab closed before it was saved.");

  let next = await reopenTab(page, context, `/tasks/${task.id}`);
  await expect(next.getByLabel("Description")).toHaveValue("A description typed, the tab closed before it was saved.");
  await expect(next.getByLabel("Leave a comment")).toHaveValue("A comment not sent yet.");
  await expect
    .poll(async () => ((await (await next.request.get(`/api/tasks/${task.id}`)).json()) as { description: string | null }).description)
    .toBe("A description typed, the tab closed before it was saved.");

  // The title the same way.
  await next.getByLabel("Title", { exact: true }).fill(`${title} renamed`);
  next = await reopenTab(next, context, `/tasks/${task.id}`);
  await expect(next.getByLabel("Title", { exact: true })).toHaveValue(`${title} renamed`);
  await expect
    .poll(async () => ((await (await next.request.get(`/api/tasks/${task.id}`)).json()) as { title: string }).title)
    .toBe(`${title} renamed`);

  // Sent, the comment is no longer kept.
  await next.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(next.getByLabel("Leave a comment")).toHaveValue("");
  await next.reload();
  await expect(next.getByText("A comment not sent yet.")).toBeVisible();
  await expect(next.getByLabel("Leave a comment")).toHaveValue("");
});

test("kept text belongs to its account, and logging out drops it from the browser", async ({ page, context }) => {
  const first = await signUpAndLogIn(page, "E2E kept owner");
  const firstId = await sessionUserId(context);
  await page.goto("/ai");
  await page.getByLabel("Message the AI").fill("For the first account only");

  // That session ends, and another account logs in on this browser: it never sees the first one's text.
  await endSession(context);
  await signUpAndLogIn(page, "E2E other account");
  await page.goto("/ai");
  await page.getByLabel("Message the AI").fill("The second account's own");
  await page.reload();
  await expect(page.getByLabel("Message the AI")).toHaveValue("The second account's own");

  // Logging out drops that account's text from the browser, and only its own.
  await logOut(page);
  expect(await keptKeys(page)).toEqual([expect.stringContaining(firstId)]);

  await page.goto("/login");
  await logIn(page, first.email, first.password);
  await page.goto("/ai");
  await expect(page.getByLabel("Message the AI")).toHaveValue("For the first account only");
  await logOut(page);
  expect(await keptKeys(page)).toEqual([]);
});
