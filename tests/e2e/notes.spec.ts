import { expect, test } from "@playwright/test";
import { askToDeleteNote, chooseNoteProject, closeNote, continueAsGuest, openNote, uniqueName } from "./helpers";

test("notes: a link opens the editor; project changes save; delete moves to Trash", async ({ page, isMobile }) => {
  const title = uniqueName("Linked note");
  await continueAsGuest(page);
  const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("Notes project") } })).json()) as {
    id: string;
    name: string;
  };
  const note = (await (
    await page.request.post("/api/notes", { data: { title, content: "Opened from a link.", projectId: project.id } })
  ).json()) as { id: string };

  // From the list, which Back on a phone goes back to.
  await page.goto("/notes");
  await page.goto(`/notes?openNote=${note.id}&focus=title`);
  const editor = openNote(page);
  await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(title);
  await expect(editor.getByLabel("Title", { exact: true })).toBeFocused();

  await chooseNoteProject(page, isMobile, "No project");
  await closeNote(page);
  await expect(page).toHaveURL(/\/notes$/);

  // Closing saves it. A reload that gets ahead of the save shows the note as it was (#883).
  await expect.poll(async () => (await (await page.request.get(`/api/notes/${note.id}`)).json()).projectId).toBeNull();
  await page.reload();
  // The card is the list item; its title button covers the whole card.
  const card = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: title }) });
  await expect(card).toContainText("Opened from a link.");
  await expect(card).not.toContainText(project.name);

  await card.click();
  await (await askToDeleteNote(page, isMobile)).getByRole("button", { name: "Delete" }).click();
  // The toast shows once the server has moved the note. The check after it
  // can't tell: while the dialog is open, the list behind it is hidden from
  // getByRole, so it passes at once, and Trash could open before the delete
  // lands (#466).
  await expect(page.getByText("Moved to Trash", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: title })).toHaveCount(0);

  await page.goto("/trash");
  await expect(page.getByText(title)).toBeVisible();
});
