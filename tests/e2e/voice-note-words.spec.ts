import { expect, test, type Page } from "@playwright/test";
import { finishWebm } from "../../src/lib/voice-notes/webm";
import { listen } from "./attached-files";
import { fakeMicrophone } from "./fake-microphone";
import { fakeSpeech, withoutSpeech } from "./fake-speech";
import { fakeSpeechModel, HEARD, HEARD_IN_SPANISH, withoutMemory } from "./fake-speech-model";
import { clickToOpen, expectAccessible, openNote, openSearchWithShortcut, signUpAndLogIn } from "./helpers";
import { bytesOf, KNOWS_RECORDINGS, phoneWithFiles, SOON, type Parent } from "./phone-with-files";
import { addNote, card, notesOf, openRecorder, player, press, record, recorder, saved, stopAndSave, textBox, untilItShows } from "./recording-page";

// The words of a voice note that the browser writes from its sound (#802), where it can't listen while it records: a phone's
// browsers, and a computer's without a recognizer. The microphone hums (fake-microphone.ts), and the speech model is a small
// one that knows two sentences (fake-speech-model.ts). The rules are in src/lib/voice-notes/speech.test.ts.

/** A browser that writes them after, with that microphone and that model. */
async function writesAfter(page: Page, isMobile: boolean) {
  if (isMobile) await fakeSpeech(page);
  else await withoutSpeech(page);
  return { microphone: await fakeMicrophone(page), model: await fakeSpeechModel(page) };
}

const note = (page: Page) => openNote(page);
const title = (page: Page) => note(page).getByRole("textbox", { name: "Title", exact: true });
const tap = (page: Page, name: string) => note(page).getByRole("button", { name, exact: true }).click();
const question = (isMobile: boolean) => `Write the words on this ${isMobile ? "phone" : "device"}?`;
/** Opens a new note that nobody wrote in yet. */
async function openNewNote(page: Page, isMobile: boolean) {
  await page.goto("/notes");
  if (isMobile) return clickToOpen(page.getByRole("button", { name: "New note", exact: true }), note(page));
  await openSearchWithShortcut(page);
  await page.getByRole("option", { name: "New note" }).click();
}

/** Whether the page is at something that one tab at a time does. */
const isAt = (page: Page, lock: string) => page.evaluate(async (name) => (await navigator.locks.query()).held!.some((its) => its.name!.startsWith(name)), lock);
/** What became of the words of a note's last recording, as AI Multi has it. */
const wordsOf = async (page: Page, id: string) => (await notesOf(page)).find((its) => its.id === id)?.attachments.at(-1)?.recordingWords;

test("after one question and one download the words come by themselves, from the sound", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  let runtimes = 0;
  page.on("request", (request) => {
    if (request.url().endsWith(".wasm")) runtimes += 1;
  });
  await signUpAndLogIn(page, "Voice note");
  await openNewNote(page, isMobile);
  await tap(page, "Voice note");
  // There's nothing to choose between, so it records at once.
  await expect(recorder(page)).toContainText("The words are written when you stop.");
  await expect(recorder(page).getByRole("radio")).toHaveCount(0);
  await untilItShows(page, 1);
  await expectAccessible(page, "the recording page, with the words after");
  await press(page, "Stop and save");
  await expect(recorder(page)).toHaveCount(0);
  await expect(note(page)).toContainText(question(isMobile));

  // The sound is saved by now, and nothing was downloaded. The name that AI Multi keeps it under isn't shown as its title.
  const id = new URL(page.url()).searchParams.get("openNote")!;
  expect(await saved(page, id, 1)).toMatchObject({ title: "Voice note", content: null, attachments: [{ recordingWords: "PENDING" }] });
  await expect(title(page)).toHaveValue("");
  expect(model.asked).toEqual([]);
  await expect(note(page)).toContainText("One free download of about 85 MB. After that it works without a connection");
  await expect(note(page).getByRole("button", { name: "Not now" })).toBeVisible();
  await expect(note(page).getByRole("button", { name: "Wait for Wi-Fi" }), "this browser can't tell").toHaveCount(0);
  await expectAccessible(page, "the question whether the speech model may come");

  const release = model.hold();
  const writes = await model.takeItsTime(page);
  await tap(page, "Download now");
  await expect(note(page)).toContainText("Downloading… 27%");
  await expect(note(page).getByRole("progressbar", { name: "Downloading" })).toHaveAttribute("aria-valuenow", "27");
  await expectAccessible(page, "the speech model's download");
  release();
  await expect(note(page).getByText("Writing the words…")).toBeVisible();
  await expect(title(page)).toHaveValue("");
  await expectAccessible(page, "a note whose words are being written");
  await writes();
  await expect(textBox(page)).toHaveValue(HEARD);
  await expect(title(page)).toHaveValue("");
  await expect(note(page).getByText("Writing the words…")).toHaveCount(0);
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
  expect(await saved(page, id, 1)).toMatchObject({ title: "", content: HEARD });

  // Hugging Face was asked for each file once, and got nothing with it: no sound, and not which page of AI Multi it was.
  expect(model.asked.map(({ file }) => file).sort()).toEqual([...model.files].sort());
  for (const request of model.asked) expect(request).toMatchObject({ method: "GET", body: null, referrer: undefined });

  // The next one asks nothing, and its words go under its name.
  await tap(page, "Voice note");
  await stopAndSave(page);
  await expect(textBox(page)).toHaveValue(new RegExp(`^${HEARD}\n\nRecording 2, \\d+:\\d\\d [AP]M\n${HEARD}$`));
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
  expect(model.asked).toHaveLength(model.files.length);
  expect(runtimes, "what runs the model comes once too").toBe(1);

  // Only once the browser has cleared it, to make room, does the note ask again.
  await page.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith("ai-multi-speech-")) await caches.delete(name);
  });
  await tap(page, "Voice note");
  await stopAndSave(page);
  await expect(note(page)).toContainText(question(isMobile));
  expect(model.asked).toHaveLength(model.files.length);
});

test("a download that fails can be tried again, and after Not now the words can still be written later", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await record(page, id);
  await expect(note(page)).toContainText(question(isMobile));
  await tap(page, "Not now");
  await expect(note(page)).toContainText("Its words aren’t written.");
  await expect(note(page)).not.toContainText(question(isMobile));
  await expect(title(page)).toHaveValue("On the bus");
  await expectAccessible(page, "a recording without words that can have them");
  await saved(page, id, 1);

  // From then on it's one or the other again, where the browser has both.
  await tap(page, "Voice note");
  if (isMobile) await expect(recorder(page).getByRole("radio", { name: "Sound", exact: true })).toBeChecked();
  await expect(recorder(page)).toContainText("The words aren’t written.");
  await press(page, isMobile ? "Back" : "Discard");
  await expect(recorder(page)).toHaveCount(0);

  await tap(page, "Write the words");
  await expect(note(page)).toContainText(question(isMobile));
  model.goAway();
  await tap(page, "Download now");
  await expect(note(page)).toContainText("The download stopped");
  await expect(note(page)).toContainText("Check your connection, then try again.");
  await expectAccessible(page, "a download that stopped");
  model.goAway(false);
  await tap(page, "Try again");
  await expect(textBox(page)).toHaveValue(HEARD);
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
  await expect(title(page)).toHaveValue("On the bus");
});

test("a download that stops isn't tried again before someone asks", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  // What the page does anyway looks for waiting words too: it sends the recording, and hears of each change in the speed.
  const changeSpeed = () => page.evaluate(() => (navigator as unknown as { connection: EventTarget }).connection.dispatchEvent(new Event("change")));
  let send = () => {};
  const mayGo = new Promise<void>((resolve) => (send = resolve));
  await page.route("**/api/attachments", async (route) => {
    await mayGo;
    await route.continue();
  });
  await record(page, id);
  const release = model.hold();
  await tap(page, "Download now");
  await expect(note(page)).toContainText("Downloading… 27%");
  send();
  await saved(page, id, 1);
  await expect.poll(() => isAt(page, "ai-multi-recording:")).toBe(false);
  await changeSpeed();
  model.goAway();
  release();
  await expect(note(page)).toContainText("The download stopped");
  await changeSpeed();
  await expect.poll(() => isAt(page, "ai-multi-speech")).toBe(false);
  expect(model.asked).toHaveLength(model.files.length);

  // It goes on from there: what was complete doesn't come again.
  model.goAway(false);
  await tap(page, "Try again");
  await expect(textBox(page)).toHaveValue(HEARD);
  expect(model.asked).toHaveLength(model.files.length + 1);
});

test("a download that's stopped halfway leaves nothing, and silence gives no words", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { microphone, model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus", content: "Pack light." });
  // A microphone that's muted: there's nothing for a model to hear, so nobody is asked for one.
  await page.goto("/notes");
  await microphone.setVolume(0);
  await card(page, "On the bus").getByRole("button", { name: "On the bus", exact: true }).click();
  await tap(page, "Voice note");
  await stopAndSave(page);
  await expect(note(page)).toContainText("No words heard");
  await expect.poll(() => wordsOf(page, id)).toBe("NONE_HEARD");
  expect(model.asked).toEqual([]);

  // A quiet hum: the model hears that nobody speaks.
  await microphone.setVolume(0.005);
  await tap(page, "Voice note");
  await stopAndSave(page);
  await expect(note(page)).toContainText(question(isMobile));
  const release = model.hold();
  await tap(page, "Download now");
  await expect(note(page)).toContainText("Downloading… 27%");
  await tap(page, "Cancel");
  await expect(note(page)).toContainText("Its words aren’t written.");
  const kept = () => page.evaluate(async () => (await caches.keys()).filter((name) => name.includes("speech")));
  await expect.poll(kept).toEqual([]);
  release();
  await tap(page, "Write the words");
  await tap(page, "Download now");
  await expect(note(page).getByText("No words heard")).toHaveCount(2);
  await expect.poll(() => wordsOf(page, id)).toBe("NONE_HEARD");
  await expect(textBox(page)).toHaveValue("Pack light.");
  expect((await kept()).length).toBe(1);
});

test("what someone writes meanwhile stays, and so does where they are in it", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  // A recording without words left it with only this name.
  const id = await addNote(page, { title: "Voice note" });
  await record(page, id);
  const writes = await model.takeItsTime(page);
  await expect(title(page)).toHaveValue("");
  await tap(page, "Download now");
  await expect(note(page).getByText("Writing the words…")).toBeVisible();
  await textBox(page).click();
  await page.keyboard.type("Pack light. Bring a map.");
  await expect(title(page)).toHaveValue("");
  for (let back = 0; back < "map.".length; back += 1) await page.keyboard.press("ArrowLeft");
  await writes();
  await expect(textBox(page)).toHaveValue(`Pack light. Bring a map.\n\n${HEARD}`);
  await page.keyboard.type("good ");
  await expect(textBox(page)).toHaveValue(`Pack light. Bring a good map.\n\n${HEARD}`);
  await expect.poll(async () => (await notesOf(page))[0]).toMatchObject({ title: "", content: `Pack light. Bring a good map.\n\n${HEARD}`, attachments: [{ recordingWords: "WRITTEN" }] });
});

test("the buttons under the player work from the keyboard, one after the other", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has none of these keys");
  test.setTimeout(90_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  await record(page, await addNote(page, { title: "On the bus" }));
  const button = (name: string) => note(page).getByRole("button", { name, exact: true });
  await button("Not now").focus();
  await page.keyboard.press("Enter");
  await expect(button("Write the words")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Download now")).toBeFocused();
  const release = model.hold();
  await page.keyboard.press("Enter");
  await expect(button("Cancel")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Write the words")).toBeFocused();
  release();
});

test("words that are in the note aren't written in it again by a browser that forgot them", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Standup" });
  await record(page, id);
  await saved(page, id, 1);
  const waiting = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes(":words:")));
  const before = await waiting();
  expect(before).toHaveLength(1);
  await tap(page, "Download now");
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
  await expect.poll(waiting).toEqual([]);

  // One that's killed, as a phone that runs out of power, loses the last seconds of what it remembered. Another device that
  // wrote them leaves it the same.
  await page.goto("/tasks");
  await page.evaluate(([[key, value]]) => localStorage.setItem(key, value), before);
  await page.reload();
  await expect.poll(waiting).toEqual([]);
  expect(model.asked.length, "the model was still here").toBeLessThan(10);
  expect(await saved(page, id, 1)).toMatchObject({ title: "Standup", content: HEARD });
});

test("someone who leaves loses nothing: the words are written on whatever page comes next", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "Standup" });
  await record(page, id);
  await saved(page, id, 1);
  const release = model.hold();
  await tap(page, "Download now");
  await expect(note(page)).toContainText("Downloading… 27%");

  // In the middle of the download, then twice in the middle of the writing. That's no failure of this device.
  await page.goto("/tasks");
  release();
  await expect.poll(() => wordsOf(page, id), { timeout: 20_000 }).toBe("WRITTEN");
  expect(await saved(page, id, 1)).toMatchObject({ title: "Standup", content: HEARD });
  await page.goto(`/notes?openNote=${id}`);
  await expect(textBox(page)).toHaveValue(HEARD);
  const finish = await model.takeItsTime(page);
  await tap(page, "Voice note");
  await stopAndSave(page);
  await expect(note(page).getByText("Writing the words…")).toBeVisible();
  await saved(page, id, 2);
  for (let visit = 0; visit < 2; visit += 1) {
    await page.reload();
    await expect(note(page).getByText("Writing the words…")).toBeVisible();
  }
  await finish();
  await expect(textBox(page)).toHaveValue(new RegExp(`^${HEARD}\n\nRecording 2, .*\n${HEARD}$`));
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
});

test("the words are in the language of the browser", async ({ browser, baseURL }, { project }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ ...project.use, baseURL, locale: "es-MX" });
  const page = await context.newPage();
  await writesAfter(page, project.name === "mobile");
  await signUpAndLogIn(page, "Voice note");
  await record(page, await addNote(page, { title: "Viaje" }));
  await tap(page, "Download now");
  await expect(textBox(page)).toHaveValue(HEARD_IN_SPANISH);
  await context.close();
});

test("someone can wait for Wi-Fi where the browser can tell, and the download starts with it", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await page.addInitScript(() => {
    const connection = Object.assign(new EventTarget(), { type: sessionStorage.getItem("connection") ?? "cellular", saveData: false });
    Object.defineProperty(Navigator.prototype, "connection", { configurable: true, get: () => connection });
  });
  const connectTo = (type: string) =>
    page.evaluate((its) => {
      sessionStorage.setItem("connection", its);
      const { connection } = navigator as unknown as { connection: EventTarget & { type: string } };
      connection.type = its;
      connection.dispatchEvent(new Event("change"));
    }, type);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await connectTo("wifi");
  await record(page, id);
  await expect(note(page).getByRole("button", { name: "Download now" })).toBeVisible();
  await expect(note(page).getByRole("button", { name: "Wait for Wi-Fi" }), "it's on Wi-Fi").toHaveCount(0);
  await connectTo("cellular");
  await expect(note(page).getByRole("button", { name: "Wait for Wi-Fi" })).toBeVisible();
  await expectAccessible(page, "the question, with Wi-Fi to wait for");
  await tap(page, "Wait for Wi-Fi");
  await expect(note(page)).toContainText("Waiting for Wi-Fi");
  await expect(note(page)).toContainText(`The words are written once this ${isMobile ? "phone" : "device"} is on Wi-Fi.`);
  await expectAccessible(page, "waiting for Wi-Fi");
  await page.reload();
  await expect(note(page)).toContainText("Waiting for Wi-Fi");
  expect(model.asked).toEqual([]);
  await connectTo("wifi");
  await expect(textBox(page)).toHaveValue(HEARD);
  await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");
});

test("a device that can't run the model says so after two tries, and has what it had before", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await record(page, id);
  model.breakIt();
  await tap(page, "Download now");
  await expect(note(page)).toContainText("Its words couldn’t be written.");
  await expect(note(page).getByRole("button", { name: "Write the words" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).filter((name) => name.includes("speech")))).toEqual([]);
  expect((await saved(page, id, 1)).attachments[0]).toMatchObject({ recordingWords: "PENDING" });
  await tap(page, "Voice note");
  if (isMobile) await expect(recorder(page).getByRole("radio", { name: "Sound", exact: true })).toBeChecked();
  await expect(recorder(page)).toContainText("The words aren’t written.");
});

test("a page that crashes while it writes leaves it to the next one, and after two in a row the device doesn't try again", async ({ page: first, context, isMobile }) => {
  test.setTimeout(120_000);
  /** Ends the page's process in the middle, as a phone does that needs its memory, and gives another page. */
  async function crash(page: Page, failures: number) {
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("ai-multi-speech")!))).toMatchObject({ failures, isRunning: true });
    const crashed = page.waitForEvent("crash");
    await page.goto("chrome://crash").catch(() => undefined);
    await crashed;
    const next = await context.newPage();
    return { next, model: (await writesAfter(next, isMobile)).model };
  }
  const { model } = await writesAfter(first, isMobile);
  await signUpAndLogIn(first, "Voice note");
  const id = await addNote(first, { title: "On the bus" });
  await record(first, id);
  await saved(first, id, 1);
  await model.takeItsTime(first);
  await tap(first, "Download now");

  const second = await crash(first, 0);
  await second.next.goto(`/notes?openNote=${id}`);
  await expect(textBox(second.next)).toHaveValue(HEARD);
  await expect.poll(() => wordsOf(second.next, id)).toBe("WRITTEN");

  await second.model.takeItsTime(second.next);
  await tap(second.next, "Voice note");
  await stopAndSave(second.next);
  await saved(second.next, id, 2);
  const third = await crash(second.next, 0);
  await third.next.addInitScript(() => sessionStorage.setItem("speech-waits", "1"));
  await third.next.goto(`/notes?openNote=${id}`);
  const { next: last } = await crash(third.next, 1);
  await last.goto(`/notes?openNote=${id}`);
  await expect(note(last)).toContainText("Its words couldn’t be written.");
  await expect(note(last).getByRole("button", { name: "Write the words" })).toHaveCount(0);
  await expect(textBox(last)).toHaveValue(HEARD);
});

test("a device with too little memory doesn't offer to write them", async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { model } = await writesAfter(page, isMobile);
  await withoutMemory(page);
  await signUpAndLogIn(page, "Voice note");
  const id = await addNote(page, { title: "On the bus" });
  await openRecorder(page, id);
  await expect(recorder(page)).toContainText("The words aren’t written.");
  if (isMobile) await press(page, "Record");
  await stopAndSave(page);
  await expect(player(page)).toBeVisible();
  await expect(note(page)).toContainText("Its words aren’t written.");
  await expect(note(page).getByRole("button", { name: "Write the words" })).toHaveCount(0);
  expect(model.asked).toEqual([]);
});

/** The sample's 1.38 seconds of sound over and over, for 76 seconds. */
function longRecording() {
  const sample = bytesOf("sample-recording.webm");
  // Its one piece of sound starts with its time on the file's clock, in milliseconds. In the sample that takes one byte.
  const piece = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);
  const at = sample.lastIndexOf(piece);
  const sound = sample.subarray(sample.indexOf(Buffer.from([0xe7, 0x81, 0x00]), at) + 3);
  const pieces = Array.from({ length: 55 }, (_, index) => {
    const time = Buffer.alloc(4);
    time.writeUInt32BE(index * 1_380);
    // As one that's still being recorded, it doesn't say how long it is: that's all ones.
    return Buffer.concat([piece, Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe7, 0x84]), time, sound]);
  });
  return finishWebm(Uint8Array.from(Buffer.concat([sample.subarray(0, at), ...pieces])))!;
}

test("a long recording from the app gets its words here, part by part, and goes on after a reload", async ({ page, request, isMobile }) => {
  test.setTimeout(120_000);
  const { model } = await writesAfter(page, isMobile);
  await signUpAndLogIn(page, "Voice note");
  const phone = await phoneWithFiles(page, request, { knows: KNOWS_RECORDINGS });
  const lecture: Parent = { kind: "note", id: await addNote(page, { title: "Lecture", content: "Read chapter 4." }) };
  await phone.catchUp();
  await listen(page, `/notes?openNote=${lecture.id}`);
  const { bytes, seconds } = longRecording();
  await phone.attach(lecture, "Voice note.webm", null, { recordingSeconds: Math.round(seconds), recordingWords: "PENDING", createdAt: new Date().toISOString() }, Buffer.from(bytes));
  await expect(player(page).getByRole("button", { name: "Play the recording" })).toBeEnabled(SOON);
  await expect(note(page)).toContainText("Its words aren’t written.");

  // It hears 30 seconds at most at a time.
  const writes = await model.takeItsTime(page);
  await tap(page, "Write the words");
  await tap(page, "Download now");
  await expect(note(page).getByText("Writing the words…")).toBeVisible();
  await writes(true);
  await expect.poll(() => page.evaluate(() => Object.entries(localStorage).some(([key, value]) => key.includes(":words:") && /"upTo":[1-9]/.test(value)))).toBe(true);
  await page.reload();
  await expect(note(page).getByText("Writing the words…")).toBeVisible();
  await writes();
  await expect(textBox(page)).toHaveValue(`Read chapter 4.\n\n${HEARD} ${HEARD} ${HEARD}`);
  expect(await model.heard(page), "what it had written, it doesn't write again").toBe(2);

  // The phone gets the words with the note, and hears that they're there.
  await expect.poll(() => wordsOf(page, lecture.id)).toBe("WRITTEN");
  await phone.sync();
  const { fields } = phone.items.get(`note:${lecture.id}`)!;
  expect(fields).toMatchObject({ content: `Read chapter 4.\n\n${HEARD} ${HEARD} ${HEARD}`, attachments: [{ recordingWords: "WRITTEN" }] });
});

test.describe("without a connection", () => {
  test.use({ serviceWorkers: "allow" });
  test.skip(process.env.E2E_SERVER_MODE !== "start", "The service worker registers in production builds only.");

  test("the words are written all the same once the model is here, and saved when there's one again", async ({ page, context, isMobile }) => {
    test.setTimeout(120_000);
    const { model } = await writesAfter(page, isMobile);
    await signUpAndLogIn(page, "Voice note");
    const id = await addNote(page, { title: "On the train" });
    await record(page, id);
    await tap(page, "Download now");
    await expect(textBox(page)).toHaveValue(HEARD);
    await expect.poll(() => wordsOf(page, id)).toBe("WRITTEN");

    // The service worker keeps only the latest of AI Multi's files. After some updates, those that write the words aren't
    // among them any more, but they're beside the model too.
    const forgotten = await page.evaluate(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith("ai-multi-speech-"))!;
      const own = (await (await caches.open(name)).keys()).filter(({ url }) => url.startsWith(location.origin));
      for (const cache of await caches.keys()) if (cache !== name) for (const request of own) await (await caches.open(cache)).delete(request);
      return own.length;
    });
    expect(forgotten, "the worker, and what runs the model").toBeGreaterThanOrEqual(2);

    // Without a connection a page shows what its last visit brought.
    await page.reload();
    await expect(textBox(page)).toHaveValue(HEARD);
    await context.setOffline(true);
    await page.reload();
    await expect(textBox(page)).toHaveValue(HEARD);
    await tap(page, "Voice note");
    await expect(recorder(page)).toContainText("The words are written when you stop.");
    await stopAndSave(page);
    const both = new RegExp(`^${HEARD}\n\nRecording 2, .*\n${HEARD}$`);
    await expect(textBox(page)).toHaveValue(both);
    expect(model.asked).toHaveLength(model.files.length);

    await context.setOffline(false);
    await expect.poll(() => wordsOf(page, id), { timeout: 20_000 }).toBe("WRITTEN");
    expect((await saved(page, id, 2)).content).toMatch(both);
  });

  test("a new voice note gets its words on another page too, once AI Multi has the note", async ({ page, context, isMobile }) => {
    test.setTimeout(120_000);
    const { model } = await writesAfter(page, isMobile);
    await signUpAndLogIn(page, "Voice note");
    await record(page, await addNote(page, { title: "On the train" }));
    await tap(page, "Download now");
    await expect(textBox(page)).toHaveValue(HEARD);
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();

    await openNewNote(page, isMobile);
    const finish = await model.takeItsTime(page);
    await context.setOffline(true);
    await tap(page, "Voice note");
    await stopAndSave(page);
    await expect(note(page).getByText("Writing the words…")).toBeVisible();
    const id = new URL(page.url()).searchParams.get("openNote")!;
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();
    await finish();
    expect((await notesOf(page)).map((its) => its.id)).not.toContain(id);

    await context.setOffline(false);
    await expect.poll(() => wordsOf(page, id), { timeout: 20_000 }).toBe("WRITTEN");
    expect(await saved(page, id, 1)).toMatchObject({ title: "", content: HEARD });
  });
});
