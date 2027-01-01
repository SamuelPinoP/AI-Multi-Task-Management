import { expect, type Page } from "@playwright/test";
import type { AttachmentView } from "../../src/lib/attachments/core";
import { openNote } from "./helpers";

// Voice notes (#784), for the tests of recording (voice-notes.spec.ts) and of the words that are written from the sound
// (voice-note-words.spec.ts).

export type SavedNote = { id: string; title: string; content: string | null; attachments: AttachmentView[] };

export const notesOf = async (page: Page) => (await (await page.request.get("/api/notes")).json()) as SavedNote[];

export async function addNote(page: Page, data: { title: string; content?: string }) {
  const response = await page.request.post("/api/notes", { data: { content: "", projectId: "", ...data } });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

export const recorder = (page: Page) => page.getByRole("dialog", { name: "Voice note", exact: true });
export const press = (page: Page, name: string) => recorder(page).getByRole("button", { name, exact: true }).click();
export const textBox = (page: Page) => openNote(page).getByRole("textbox", { name: "Note", exact: true });
export const player = (page: Page, name: string | RegExp = "Recording") => openNote(page).getByRole("group", { name, exact: true });
/** A note in the list, by what the list calls it. */
export const card = (page: Page, name: string) => page.getByRole("main").getByRole("listitem").filter({ has: page.getByRole("button", { name, exact: true }) });

/** Opens a note and its recording page, which records at once where there's nothing to choose. */
export async function openRecorder(page: Page, noteId: string) {
  await page.goto(`/notes?openNote=${noteId}`);
  await expect(textBox(page)).toBeEditable();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(recorder(page)).toBeVisible();
}

/** Lets it record until the page shows `seconds`. */
export const untilItShows = (page: Page, seconds: number) => expect(recorder(page).getByRole("timer")).toHaveText(new RegExp(`^0:0[${seconds}-9]$`));

/** Lets the recording page record a second or two, and saves that. */
export async function stopAndSave(page: Page, seconds = 1) {
  await untilItShows(page, seconds);
  await press(page, "Stop and save");
  await expect(recorder(page)).toHaveCount(0);
}

/** Makes a recording in a note, in a browser that starts one at once. */
export async function record(page: Page, noteId: string, seconds = 1) {
  await openRecorder(page, noteId);
  await stopAndSave(page, seconds);
}

/** What the note has once everything made in it is saved: its text and its recordings. */
export async function saved(page: Page, noteId: string, recordings: number) {
  let note: SavedNote | undefined;
  await expect
    .poll(async () => {
      note = (await notesOf(page)).find(({ id }) => id === noteId);
      return note?.attachments.length;
    }, { timeout: 20_000 })
    .toBe(recordings);
  return note!;
}
