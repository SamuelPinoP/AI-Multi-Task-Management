import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { AttachmentView } from "../../src/lib/attachments/core";
import { fakeMicrophone } from "./fake-microphone";
import { fakeSpeech, withoutSpeech } from "./fake-speech";
import { closeNote, closeTabOffline, comeBack, continueAsGuest, expectAccessible, openAiChat, openNote, queryDatabase, sessionUserId, signUpAndLogIn } from "./helpers";

// Voice notes (#784), with a microphone that hums (fake-microphone.ts), the browser's own recorder, and a recognizer that
// hears what the test says (fake-speech.ts). A computer keeps the sound with its words; a phone asks for one of them. The
// rules, such as where the words go in the text, are in src/lib/voice-notes/*.test.ts.

type SavedNote = { id: string; title: string; content: string | null; attachments: AttachmentView[] };

const notesOf = async (page: Page) => (await (await page.request.get("/api/notes")).json()) as SavedNote[];

async function addNote(page: Page, data: { title: string; content?: string }) {
  const response = await page.request.post("/api/notes", { data: { content: "", projectId: "", ...data } });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

const recorder = (page: Page) => page.getByRole("dialog", { name: "Voice note", exact: true });
const press = (page: Page, name: string) => recorder(page).getByRole("button", { name, exact: true }).click();
const textBox = (page: Page) => openNote(page).getByRole("textbox", { name: "Note", exact: true });
const player = (page: Page, name: string | RegExp = "Recording") => openNote(page).getByRole("group", { name, exact: true });
/** A note in the list, by what the list calls it. */
const card = (page: Page, name: string) => page.getByRole("main").getByRole("listitem").filter({ has: page.getByRole("button", { name, exact: true }) });
/** How far a player is, in seconds. */
const position = (page: Page) => player(page).getByRole("slider").evaluate((line) => (line as HTMLInputElement).valueAsNumber);

/** Opens a note and its recording page, which records at once where there's nothing to choose. */
async function openRecorder(page: Page, noteId: string) {
  await page.goto(`/notes?openNote=${noteId}`);
  await expect(textBox(page)).toBeEditable();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(recorder(page)).toBeVisible();
}

/** Lets it record until the page shows `seconds`. */
const untilItShows = (page: Page, seconds: number) => expect(recorder(page).getByRole("timer")).toHaveText(new RegExp(`^0:0[${seconds}-9]$`));

/** Makes a recording of a second or two in a note, without words: the way a phone does when it keeps the sound. */
async function record(page: Page, noteId: string, isMobile: boolean, seconds = 1) {
  await openRecorder(page, noteId);
  if (isMobile) await press(page, "Record");
  await untilItShows(page, seconds);
  await press(page, "Stop and save");
  await expect(recorder(page)).toHaveCount(0);
}

/** What the note has once everything made in it is saved: its text and its recordings. */
async function saved(page: Page, noteId: string, recordings: number) {
  let note: SavedNote | undefined;
  await expect
    .poll(async () => {
      note = (await notesOf(page)).find(({ id }) => id === noteId);
      return note?.attachments.length;
    }, { timeout: 20_000 })
    .toBe(recordings);
  return note!;
}

test("on a computer the sound is kept, with its words under it as the note's text", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone can't do both at once");
  test.setTimeout(90_000);
  const [microphone, speech] = [await fakeMicrophone(page), await fakeSpeech(page)];
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Ideas for the trip", content: "Pack light." });
  await openRecorder(page, id);

  // With one way to make it there's nothing to choose, so it starts at once: the sound first, then the words.
  await expect(recorder(page).getByText("Recording", { exact: true })).toBeVisible();
  await expect.poll(() => speech.calls()).toEqual(["start"]);
  expect([await microphone.asked(), await microphone.isOn()]).toEqual([1, true]);
  await expect(recorder(page).getByRole("button", { name: "Stop and save" })).toBeFocused();
  await expect(recorder(page)).toContainText("Your words show here as you speak.");
  await untilItShows(page, 1);
  const tallest = recorder(page).locator('span[aria-hidden="true"] > span').nth(3);
  await expect.poll(async () => (await tallest.boundingBox())!.height, "the bars follow the sound").toBeGreaterThan(20);
  await speech.hear("then lunch", "we could take the early train.");
  await expect(recorder(page)).toContainText("We could take the early train. Then lunch…");
  await expectAccessible(page, "the recording page");

  // Paused, the time stands still, and it goes on after.
  await press(page, "Pause");
  await expect(recorder(page).getByText("Paused", { exact: true })).toBeVisible();
  await speech.end();
  const shown = await recorder(page).getByRole("timer").textContent();
  await page.waitForTimeout(1_200);
  await expect(recorder(page).getByRole("timer")).toHaveText(shown!);
  await press(page, "Resume");
  await untilItShows(page, 3);
  expect((await speech.calls()).filter((call) => call === "start")).toHaveLength(2);
  await speech.hear("by the lake");

  // The note is there at once, with the words so far under what was in it.
  await press(page, "Stop and save");
  await expect(recorder(page)).toHaveCount(0);
  expect(await microphone.isOn(), "the microphone is let go").toBe(false);
  await expect(player(page)).toBeVisible();
  await expect(openNote(page).getByText("Writing the words…")).toBeVisible();
  await expect(textBox(page)).toHaveValue("Pack light.\n\nWe could take the early train. Then lunch by the lake");
  await expect(textBox(page), "the keyboard is back where it was").toBeFocused();
  await speech.hear("", "by the lake with Ana.");
  await speech.end();
  const text = "Pack light.\n\nWe could take the early train. Then lunch by the lake with Ana.";
  await expect(textBox(page)).toHaveValue(text);
  await expect(openNote(page).getByText("Writing the words…")).toHaveCount(0);

  const note = await saved(page, id, 1);
  expect(note).toMatchObject({ title: "Ideas for the trip", content: text });
  const [sound] = note.attachments;
  expect(sound).toMatchObject({ name: "Voice note.webm", type: "audio/webm", recordingWords: "WRITTEN" });
  expect(sound.recordingSeconds).toBeGreaterThanOrEqual(3);
  expect(sound.recordingSeconds).toBeLessThan(15);
  await expectAccessible(page, "a note with a recording");

  // Another day the words are corrected, and the sound stays as it is.
  await page.reload();
  await expect(player(page).getByRole("button", { name: "Play the recording" })).toBeEnabled();
  await textBox(page).fill("Pack light. Take the early train.");
  await expect.poll(async () => (await notesOf(page))[0].content).toBe("Pack light. Take the early train.");
  expect((await notesOf(page))[0].attachments).toEqual([sound]);
  await player(page).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.3);
});

test("a phone asks for the sound or the words, records nothing before Record, and remembers", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a computer does both at once");
  test.setTimeout(90_000);
  const [microphone, speech] = [await fakeMicrophone(page), await fakeSpeech(page)];
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await openRecorder(page, id);
  const choice = (name: string) => recorder(page).getByRole("radio", { name, exact: true });
  await expect(choice("Sound")).toBeChecked();
  await expect(recorder(page)).toContainText("The words aren’t written.");
  await expectAccessible(page, "the choice between the sound and the words");
  expect([await microphone.asked(), await speech.calls()]).toEqual([0, []]);

  await press(page, "Record");
  await expect(recorder(page).getByText("Recording", { exact: true })).toBeVisible();
  await untilItShows(page, 1);
  await expectAccessible(page, "the recording page");
  await press(page, "Stop and save");
  await expect(recorder(page)).toHaveCount(0);
  await expect(player(page)).toBeVisible();
  await expect(openNote(page)).toContainText("Its words aren’t written.");
  await expect(openNote(page).getByRole("button", { name: "Voice note" })).toBeFocused();
  expect((await saved(page, id, 1)).attachments[0]).toMatchObject({ recordingWords: "PENDING" });
  expect(await speech.calls(), "the browser's recognizer wasn't asked").toEqual([]);
  await expectAccessible(page, "a note with a recording without words");

  // The words alone, which keep no sound.
  await openNote(page).getByRole("button", { name: "Voice note" }).click();
  await choice("Words").check();
  await expect(recorder(page)).toContainText("The sound isn’t kept.");
  await press(page, "Record");
  await expect(recorder(page).getByText("Starting…")).toBeVisible();
  await speech.turnOn();
  await expect(recorder(page).getByText("Listening")).toBeVisible();
  await speech.hear("remember the tickets");
  await expect(recorder(page)).toContainText("Remember the tickets…");
  await press(page, "Stop and save");
  await expect(recorder(page).getByText("Saving…").first()).toBeVisible();
  await speech.hear("", "remember the tickets");
  await speech.end();
  await expect(recorder(page)).toHaveCount(0);
  await expect(textBox(page)).toHaveValue("Remember the tickets");
  expect(await microphone.asked(), "only the recognizer listened").toBe(1);
  await expect.poll(async () => (await notesOf(page))[0]?.content).toBe("Remember the tickets");
  await saved(page, id, 1);

  await openRecorder(page, id);
  await expect(choice("Words")).toBeChecked();
});

test("a browser without speech recognition only has the sound", async ({ page }) => {
  await fakeMicrophone(page);
  await withoutSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await openRecorder(page, id);
  await expect(recorder(page).getByText("Recording", { exact: true })).toBeVisible();
  await expect(recorder(page).getByRole("radio")).toHaveCount(0);
  await expect(recorder(page)).toContainText("The words aren’t written.");
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(openNote(page)).toContainText("Its words aren’t written.");
  expect((await saved(page, id, 1)).attachments[0]).toMatchObject({ recordingWords: "PENDING" });
});

test("a player plays, moves, changes its speed, and saves, shares and deletes the sound", async ({ page }) => {
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  await withoutSpeech(page);
  await page.addInitScript(() => {
    navigator.canShare = (data) => Boolean(data?.files?.length);
    navigator.share = async (data) => {
      const [file] = data?.files ?? [];
      Object.assign(window, { shared: { name: file.name, type: file.type, size: file.size } });
    };
  });
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Ideas for the trip", content: "Take the early train." });
  await record(page, id, false, 3);
  const [sound] = (await saved(page, id, 1)).attachments;
  const line = player(page).getByRole("slider", { name: "Position in the recording" });
  const audio = player(page).locator("audio");
  await expect(player(page)).toContainText(new RegExp(`0:000:0${sound.recordingSeconds}`));

  await player(page).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.4);
  await player(page).getByRole("button", { name: "Pause the recording" }).click();
  await expect(player(page).getByRole("button", { name: "Play the recording" })).toBeVisible();

  // The line goes where it's dragged, and the sound with it once it's let go.
  const box = (await line.boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height / 2);
  const at = await position(page);
  await page.mouse.move(box.x + 8 + ((box.width - 16) * at) / (await line.evaluate((input) => Number((input as HTMLInputElement).max))), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  const half = (await line.evaluate((input) => Number((input as HTMLInputElement).max))) / 2;
  await expect.poll(async () => Math.abs((await position(page)) - half)).toBeLessThan(0.2);
  await page.mouse.up();
  await expect.poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime).then((time) => Math.abs(time - half))).toBeLessThan(0.2);
  expect(await line.getAttribute("aria-valuetext")).toMatch(/^1 second of \d seconds$/);
  await line.press("ArrowLeft");
  await expect.poll(() => position(page)).toBeLessThan(half - 0.8);
  // There, away and there again before the sound has followed, on a page that's busy: Chrome's player stands still after that.
  await line.evaluate(async (input) => {
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowRight"]) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      // The next one starts from where this one put the line.
      await Promise.resolve();
      const since = performance.now();
      while (performance.now() - since < 12);
    }
  });
  await expect.poll(async () => Math.abs((await position(page)) - half)).toBeLessThan(0.2);

  // At the end it goes back to the start.
  await player(page).getByRole("button", { name: "Speed, 1×" }).click();
  await player(page).getByRole("button", { name: "Speed, 1.5×" }).click();
  await player(page).getByRole("button", { name: "Play the recording" }).click();
  expect(await audio.evaluate((element) => (element as HTMLAudioElement).playbackRate)).toBe(2);
  await expect(player(page).getByRole("button", { name: "Play the recording" })).toBeVisible();
  await expect.poll(() => position(page)).toBe(0);
  await player(page).getByRole("button", { name: "Speed, 2×" }).click();
  await expect(player(page).getByRole("button", { name: "Speed, 1×" })).toBeVisible();

  const more = async (item: string) => {
    await player(page).getByRole("button", { name: "More for the sound" }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await player(page).getByRole("button", { name: "More for the sound" }).click();
  await expectAccessible(page, "a player's menu", '[role="menu"]');
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await more("Save the sound");
  const file = await download;
  expect(file.suggestedFilename()).toBe("Ideas for the trip.webm");
  expect((await readFile(await file.path())).length).toBe(sound.size);
  await more("Share the sound");
  await expect.poll(() => page.evaluate(() => (window as typeof window & { shared?: unknown }).shared)).toEqual({ name: "Ideas for the trip.webm", type: "audio/webm", size: sound.size });

  // Deleting it asks first, and leaves the words.
  await more("Delete the sound");
  const question = page.getByRole("dialog", { name: "Delete the sound?" });
  await expect(question).toContainText("The words stay in the note.");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(player(page)).toBeVisible();
  await more("Delete the sound");
  await question.getByRole("button", { name: "Delete the sound" }).click();
  await expect(question).toHaveCount(0);
  await expect(player(page)).toHaveCount(0);
  await expect(textBox(page)).toHaveValue("Take the early train.");
  expect(await saved(page, id, 0)).toMatchObject({ content: "Take the early train." });
  await page.goto("/notes");
  await expect(card(page, "Ideas for the trip")).toContainText("Edited");
  await expect(card(page, "Ideas for the trip")).not.toContainText("0:0");
});

test("a note with several recordings names them, and each one's words go under its name", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone writes no words beside the sound");
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Standup" });
  const say = async (words: string) => {
    await expect.poll(async () => (await speech.calls()).at(-1)).toBe("start");
    await untilItShows(page, 1);
    await speech.hear("", words);
    await press(page, "Stop and save");
    await speech.end();
    await expect(recorder(page)).toHaveCount(0);
  };
  await openRecorder(page, id);
  await say("ana does the menu");
  await expect(player(page)).toBeVisible();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await say("leo calls the hotel");

  const { attachments } = await saved(page, id, 2);
  expect(attachments.map(({ name }) => name)).toEqual(["Voice note.webm", "Recording 2.webm"]);
  const times = await page.evaluate((made) => made.map((at) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace("\u202f", " ")), attachments.map(({ createdAt }) => createdAt));
  await expect(textBox(page)).toHaveValue(`Ana does the menu\n\nRecording 2, ${times[1]}\nLeo calls the hotel`);
  const [first, second] = [player(page, `Recording 1 · ${times[0]}`), player(page, `Recording 2 · ${times[1]}`)];
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();

  // One plays at a time.
  await first.getByRole("button", { name: "Play the recording" }).click();
  await second.getByRole("button", { name: "Play the recording" }).click();
  await expect(first.getByRole("button", { name: "Play the recording" })).toBeVisible();
  await expect(second.getByRole("button", { name: "Pause the recording" })).toBeVisible();

  // The next one's number isn't one that the text has already, though only one sound is left.
  await first.getByRole("button", { name: "More for the sound" }).click();
  await page.getByRole("menuitem", { name: "Delete the sound" }).click();
  await page.getByRole("dialog", { name: "Delete the sound?" }).getByRole("button", { name: "Delete the sound" }).click();
  await expect(player(page)).toBeVisible();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await say("done");
  expect((await saved(page, id, 2)).attachments.map(({ name }) => name)).toEqual(["Recording 2.webm", "Recording 3.webm"]);
  await expect(textBox(page)).toHaveValue(/\n\nRecording 3, \d+:\d\d [AP]M\nDone$/);
});

test("a voice note from the AI's microphone takes the words along and opens as a new note, named after what it says", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  await page.goto("/tasks");
  if (isMobile) {
    // From the chat, which covers the page on a phone.
    await page.getByRole("button", { name: /^Ask AI Multi: / }).click();
  } else await openAiChat(page);
  await page.getByRole("button", { name: "Speak", exact: true }).last().click();
  await speech.turnOn();
  await speech.hear("remember to call the hotel");
  await page.getByRole("dialog", { name: "Listening" }).getByRole("button", { name: "Voice note" }).click();
  await expect(recorder(page)).toContainText("Remember to call the hotel");
  if (isMobile) await press(page, "Record");
  else {
    await expect.poll(async () => (await speech.calls()).at(-1)).toBe("start");
    await speech.hear("", "and ask for a late check out");
  }
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(page).toHaveURL(/\/notes\?openNote=[0-9a-f-]{36}/);
  await expect(recorder(page)).toHaveCount(0);
  await speech.end();
  const words = isMobile ? "Remember to call the hotel" : "Remember to call the hotel and ask for a late check out";
  await expect(textBox(page)).toHaveValue(words);
  await expect(player(page)).toBeVisible();
  const id = new URL(page.url()).searchParams.get("openNote")!;
  expect(await saved(page, id, 1)).toMatchObject({ title: "", content: words });

  // Back on a phone goes to where it was started. On a computer the note is over the list.
  if (isMobile) {
    await page.goBack();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
    await page.goto("/notes");
  } else await closeNote(page);
  await expect(card(page, words)).toContainText(/0:0\d/);
  await expect(card(page, words).getByText(/^Voice note, \d seconds?$/)).toHaveCount(1);
});

test("a recording is discarded at once while it's short, and with words not without asking", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const microphone = await fakeMicrophone(page);
  const speech = await fakeSpeech(page);
  // The browser takes a second to write the last of what it recorded.
  await page.addInitScript(() => {
    const { set } = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, "onstop")!;
    Object.defineProperty(MediaRecorder.prototype, "onstop", {
      set(this: MediaRecorder, onStop: () => void) {
        set!.call(this, () => window.setTimeout(onStop, 1_000));
      },
    });
  });
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await openRecorder(page, id);
  if (isMobile) await press(page, "Record");
  await untilItShows(page, 1);
  await press(page, "Discard");
  await expect(recorder(page)).toHaveCount(0);
  expect(await microphone.isOn(), "the microphone is let go at once").toBe(false);
  await expect(openNote(page)).toBeVisible();
  await expect(player(page)).toHaveCount(0);

  // After five seconds it asks, whichever way someone leaves.
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  if (isMobile) await press(page, "Record");
  await untilItShows(page, 5);
  if (isMobile) await page.goBack();
  else await page.keyboard.press("Escape");
  const question = page.getByRole("dialog", { name: "Discard this recording?" });
  await expect(question).toContainText("The sound and its words are deleted.");
  await expectAccessible(page, "the question before a recording is discarded");
  await question.getByRole("button", { name: "Keep recording" }).click();
  await expect(question).toHaveCount(0);
  await untilItShows(page, 6);
  if (isMobile) await page.goBack();
  else await press(page, "Discard");
  await question.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(recorder(page)).toHaveCount(0);
  await expect(openNote(page)).toBeVisible();
  await expect(player(page)).toHaveCount(0);
  expect(await notesOf(page)).toMatchObject([{ id, content: null, attachments: [] }]);

  // Words from the AI's microphone are asked for from the start.
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Speak", exact: true }).first().click();
  await speech.turnOn();
  await speech.hear("call the hotel");
  await page.getByRole("dialog", { name: "Listening" }).getByRole("button", { name: "Voice note" }).click();
  if (isMobile) await press(page, "Record");
  await untilItShows(page, 0);
  await press(page, "Discard");
  await question.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/tasks$/);
  expect(await notesOf(page)).toHaveLength(1);
});

test("words that stop don't stop the recording, and the note says so", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "a phone writes no words beside the sound");
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Standup" });
  await openRecorder(page, id);
  await expect.poll(() => speech.calls()).toEqual(["start"]);
  await speech.hear("", "Ana does the menu");
  await context.setOffline(true);
  await speech.fail("network");
  await expect(recorder(page)).toContainText("The words stopped: they need a connection in this browser. The recording goes on.");
  await context.setOffline(false);
  await expect(recorder(page).getByText("Recording", { exact: true })).toBeVisible();
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(openNote(page)).toContainText("Some of its words couldn’t be written.");
  await expect(textBox(page)).toHaveValue("Ana does the menu");
  expect(await saved(page, id, 1)).toMatchObject({ content: "Ana does the menu", attachments: [{ recordingWords: "PENDING" }] });

  // Without a word before that, none are written.
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect.poll(async () => (await speech.calls()).at(-1)).toBe("start");
  await speech.fail("service-not-allowed");
  await expect(recorder(page)).toContainText("The words stopped, but the recording goes on.");
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(player(page, /^Recording 2 · /)).toBeVisible();
  await expect(openNote(page)).toContainText("Its words couldn’t be written.");
  await expect(textBox(page)).toHaveValue("Ana does the menu");
});

test("without a connection a recording is kept here, plays, and goes once there's one again", async ({ page, context, isMobile }) => {
  test.setTimeout(120_000);
  await fakeMicrophone(page);
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the train" });
  await openRecorder(page, id);
  await context.setOffline(true);
  if (isMobile) await press(page, "Record");
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(openNote(page)).toContainText("The sound is kept in this browser until AI Multi has it.");
  await player(page).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.2);
  await context.setOffline(false);
  await expect(openNote(page)).not.toContainText("The sound is kept in this browser");
  await saved(page, id, 1);

  // In a new note, from a page that can't open it without a connection. The tab closes before there's one.
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Speak", exact: true }).first().click();
  await speech.turnOn();
  await context.setOffline(true);
  await page.getByRole("dialog", { name: "Listening" }).getByRole("button", { name: "Voice note" }).click();
  if (isMobile) await press(page, "Record");
  await untilItShows(page, 1);
  await press(page, "Stop and save");
  await expect(page.getByText("The voice note is kept in this browser")).toBeVisible();
  await expect(page).toHaveURL(/\/tasks$/);
  await closeTabOffline(page);
  const later = await context.newPage();
  await later.goto("/goals");
  await expect.poll(async () => (await notesOf(later)).find(({ title }) => title === "Voice note")?.attachments.length, { timeout: 20_000 }).toBe(1);
  await later.goto("/notes");
  await expect(card(later, "Voice note")).toContainText("0:0");
  await later.close();
});

test("a recording ends by itself when it's as big as a file can be, or the microphone goes away, and is saved", async ({ page }) => {
  test.setTimeout(90_000);
  const microphone = await fakeMicrophone(page);
  await withoutSpeech(page);
  // The browser hands over 10 MB more than it recorded: a part that WebM files may have anywhere and that says nothing.
  await page.addInitScript(() => {
    const size = 10 * 1024 * 1024;
    const nothing = new Blob([Uint8Array.of(0xec, 0x10 | (size >>> 24), (size >>> 16) & 255, (size >>> 8) & 255, size & 255), new Uint8Array(size)]);
    const { set } = Object.getOwnPropertyDescriptor(MediaRecorder.prototype, "ondataavailable")!;
    Object.defineProperty(MediaRecorder.prototype, "ondataavailable", {
      set(this: MediaRecorder, onData: (event: { data: Blob }) => void) {
        let pieces = 0;
        set!.call(this, ({ data }: BlobEvent) => {
          pieces += 1;
          onData({ data: pieces === 2 && (window as typeof window & { isLong?: boolean }).isLong ? new Blob([data, nothing]) : data });
        });
      },
    });
  });
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "A whole lecture" });
  await openRecorder(page, id);
  await untilItShows(page, 1);
  await microphone.unplug();
  await expect(page.getByText("The microphone went away, so the recording was saved.")).toBeVisible();
  await expect(recorder(page)).toHaveCount(0);
  await saved(page, id, 1);

  await page.evaluate(() => Object.assign(window, { isLong: true }));
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(page.getByText("This recording is as long as one can be, so it was saved.")).toBeVisible();
  await expect(recorder(page)).toHaveCount(0);
  const [, second] = (await saved(page, id, 2)).attachments;
  expect(second.size, "without what said nothing").toBeLessThan(100_000);
  await player(page, /^Recording 2 · /).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => player(page, /^Recording 2 · /).locator("audio").evaluate((audio) => (audio as HTMLAudioElement).currentTime)).toBeGreaterThan(0.2);
});

test("a file that can't be given its length is kept as the browser wrote it", async ({ page }) => {
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  await withoutSpeech(page);
  await page.addInitScript(() => {
    // The page can't make out what the recorder wrote, the first time it looks.
    const { arrayBuffer } = Blob.prototype;
    let hasLooked = false;
    Blob.prototype.arrayBuffer = function (this: Blob) {
      if (hasLooked || this.type !== "audio/webm") return arrayBuffer.call(this);
      hasLooked = true;
      return Promise.resolve(new ArrayBuffer(this.size));
    };
  });
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the tram" });
  await record(page, id, false, 2);
  const [first] = (await saved(page, id, 1)).attachments;
  expect(first.recordingSeconds).toBeGreaterThanOrEqual(2);
  await expect(player(page)).toContainText(`0:0${first.recordingSeconds}`);
  await player(page).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.2);

  // Safari before version 18.4 only makes MP4 files, which say how long they are.
  await page.addInitScript(() => {
    const { isTypeSupported } = MediaRecorder;
    MediaRecorder.isTypeSupported = (type) => type.startsWith("audio/mp4") && isTypeSupported.call(MediaRecorder, type);
  });
  await record(page, id, false, 2);
  const [, second] = (await saved(page, id, 2)).attachments;
  expect([second.name, second.type]).toEqual(["Recording 2.m4a", "audio/mp4"]);
  expect(second.recordingSeconds).toBeGreaterThanOrEqual(2);
  await player(page, /^Recording 2 · /).getByRole("button", { name: "Play the recording" }).click();
  await expect.poll(() => player(page, /^Recording 2 · /).locator("audio").evaluate((audio) => (audio as HTMLAudioElement).currentTime)).toBeGreaterThan(0.2);
});

test("a refused microphone says how to allow it, and one that a call takes comes back", async ({ page }) => {
  test.setTimeout(90_000);
  const microphone = await fakeMicrophone(page);
  await withoutSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await page.goto(`/notes?openNote=${id}`);
  await expect(textBox(page)).toBeEditable();
  await microphone.refuse("NotAllowedError");
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(recorder(page).getByRole("alert")).toHaveText("AI Multi can't use the microphone. Allow it from the icon beside the page's address, then try again.");
  await expectAccessible(page, "the recording page without a microphone");
  await microphone.refuse("NotFoundError");
  await press(page, "Record");
  await expect(recorder(page).getByRole("alert")).toHaveText("This device has no microphone.");
  await microphone.refuse(null);
  await press(page, "Record");
  await untilItShows(page, 1);

  // A call takes it: nothing is recorded, so the time stands still.
  await microphone.take(true);
  await expect(recorder(page).getByText("Waiting for the microphone")).toBeVisible();
  await expect(recorder(page)).toContainText("A call or another app is using the microphone. The recording goes on once it’s free.");
  const shown = await recorder(page).getByRole("timer").textContent();
  await page.waitForTimeout(1_200);
  await expect(recorder(page).getByRole("timer")).toHaveText(shown!);
  await microphone.take(false);
  await expect(recorder(page).getByText("Recording", { exact: true })).toBeVisible();
  await untilItShows(page, 2);
  await press(page, "Stop and save");
  expect((await saved(page, id, 1)).attachments[0].recordingSeconds).toBeLessThan(6);
});

test("leaving the page while it records asks first, and a browser without room tries again", async ({ page }) => {
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  await withoutSpeech(page);
  await page.addInitScript(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...given: Parameters<typeof put>) {
      if (this.name === "recordings" && !(window as typeof window & { hasRoom?: boolean }).hasRoom) throw new DOMException("Full", "QuotaExceededError");
      return put.apply(this, given);
    };
  });
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await openRecorder(page, id);
  await untilItShows(page, 1);
  const asked = page.waitForEvent("dialog");
  const closing = page.close({ runBeforeUnload: true });
  const question = await asked;
  expect(question.type()).toBe("beforeunload");
  await question.dismiss();
  await closing;
  await untilItShows(page, 2);

  await press(page, "Stop and save");
  await expect(recorder(page).getByText("Not saved")).toBeVisible();
  await expect(recorder(page)).toContainText("There's no room for the recording in this browser.");
  await expect(recorder(page).getByRole("button", { name: "Try again" })).toBeFocused();
  await expectAccessible(page, "a recording that there was no room for");
  await page.evaluate(() => Object.assign(window, { hasRoom: true }));
  await press(page, "Try again");
  await expect(recorder(page)).toHaveCount(0);
  await saved(page, id, 1);
});

test("a recording that's deleted on another device goes here too", async ({ page }) => {
  test.setTimeout(90_000);
  await fakeMicrophone(page);
  await withoutSpeech(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await page.clock.install();
  await record(page, id, false);
  const [sound] = (await saved(page, id, 1)).attachments;
  await expect(player(page).getByRole("button", { name: "Play the recording" })).toBeEnabled();
  expect((await page.request.delete(`/api/attachments/${sound.id}`)).ok()).toBe(true);
  await comeBack(page);
  await expect(player(page)).toHaveCount(0);
});

test("a note with as many files as it can have says that before it records", async ({ page, context }) => {
  const microphone = await fakeMicrophone(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Every receipt" });
  await queryDatabase(
    `INSERT INTO "Attachment" (id, "userId", "noteId", name, type, size, checksum)
     SELECT gen_random_uuid(), $1, $2, 'receipt.txt', 'text/plain', 4, repeat('0', 64) FROM generate_series(1, 20)`,
    [await sessionUserId(context), id],
  );
  await page.goto(`/notes?openNote=${id}`);
  await expect(textBox(page)).toBeEditable();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(page.getByText("A note has room for 20 files, and a recording is one.")).toBeVisible();
  await expect(recorder(page)).toHaveCount(0);
  expect(await microphone.asked()).toBe(0);
});

test("a guest is asked to sign up", async ({ page }) => {
  const microphone = await fakeMicrophone(page);
  await continueAsGuest(page);
  const id = await addNote(page, { title: "On the bus" });
  await page.goto(`/notes?openNote=${id}`);
  await expect(textBox(page)).toBeEditable();
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Voice notes need a free account" })).toBeVisible();
  expect(await microphone.asked()).toBe(0);
});
