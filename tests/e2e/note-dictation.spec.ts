import { expect, test, type Page } from "@playwright/test";
import { fakeMicrophone } from "./fake-microphone";
import { fakeSpeech, withoutSpeech } from "./fake-speech";
import { askToDeleteNote, closeNote, expectAccessible, hidePhoneKeyboard, leaveAiBox, openNote, plusTab, pressToOpen, showPhoneKeyboard, signUpAndLogIn, uniqueName } from "./helpers";

// The microphone in a note's tools and in New task's description (#796), with a recognizer that hears what the test says
// (fake-speech.ts). Where the words go and how long a pause is are in src/lib/dictation-core.test.ts.

type Speech = Awaited<ReturnType<typeof fakeSpeech>>;

const microphone = (page: Page) => page.getByRole("button", { name: "Speak to type", exact: true });
const listening = (page: Page) => page.getByRole("button", { name: "Stop listening", exact: true });
const titleBox = (page: Page) => openNote(page).getByLabel("Title", { exact: true });
const textBox = (page: Page) => openNote(page).getByRole("textbox", { name: "Note", exact: true });
const inList = (page: Page, title: string) => page.getByRole("main").getByRole("button", { name: title });
const newTask = (page: Page) => page.getByRole("dialog", { name: "New task", exact: true });
/** What a screen reader says. */
const announced = (page: Page) => openNote(page).or(newTask(page)).getByRole("status").and(page.locator(".sr-only"));
/** What the panel shows. A note's page has one for phones and one for computers. */
const shown = (page: Page, words: string) => page.getByText(words, { exact: true }).and(page.locator(":not(.sr-only)")).filter({ visible: true });

async function savedNotes(page: Page) {
  return (await (await page.request.get("/api/notes")).json()) as { id: string; title: string; content: string | null }[];
}

/** Opens a new note with this text from the list: over the whole screen on a phone, in the side sheet on a computer. Or with `page` at its own address. */
async function open(page: Page, content: string, where: "list" | "page" = "list") {
  const title = uniqueName("Shopping");
  const response = await page.request.post("/api/notes", { data: { title, content } });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  await page.goto(where === "page" ? `/notes/${id}` : "/notes");
  if (where === "list") await inList(page, title).click();
  await expect(textBox(page)).toBeEditable();
  return { id, title };
}

/** Puts the cursor in the note's text, before `words`. */
async function putCursorBefore(page: Page, words: string) {
  await textBox(page).click();
  await textBox(page).evaluate((element, wanted) => {
    const box = element as HTMLTextAreaElement;
    const at = box.value.indexOf(wanted);
    box.setSelectionRange(at, at);
  }, words);
}

/** One dictation from the tap to the pause that ends it. */
async function say(page: Page, speech: Speech, words: string) {
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("", words);
  await speech.end();
  await expect(microphone(page)).toBeVisible();
}

for (const where of ["list", "page"] as const) {
  test(`what's said goes in the middle of a note's text, at the cursor (${where})`, async ({ page }) => {
    const speech = await fakeSpeech(page);
    await signUpAndLogIn(page, "E2E dictation");
    await open(page, "Buy bread today.", where);
    await putCursorBefore(page, " today");

    await microphone(page).click();
    // The browser may be asking for the microphone now.
    await expect(listening(page)).toBeVisible();
    await expect(shown(page, "Starting…")).toBeVisible();
    expect(await speech.calls()).toEqual(["start"]);
    expect(await speech.language()).toBe(await page.evaluate(() => navigator.language));
    await speech.turnOn();
    await expect(shown(page, "Listening…")).toBeVisible();
    await expect(announced(page)).toHaveText("Listening");
    await expectAccessible(page, "a note that listens");

    // As it was heard, and the text waits.
    await speech.hear("and two kinds of");
    await expect(shown(page, "and two kinds of")).toBeVisible();
    await expect(textBox(page)).toHaveValue("Buy bread today.");

    // A second tap stops it, and the last words still come.
    await listening(page).click();
    expect(await speech.calls()).toEqual(["start", "stop"]);
    await speech.hear("", "and two kinds of cheese");
    await speech.end();
    await expect(textBox(page)).toHaveValue("Buy bread and two kinds of cheese today.");
    await expect(microphone(page)).toBeVisible();
    await expect(shown(page, "and two kinds of cheese")).toHaveCount(0);
    await expect(announced(page)).toHaveText("Stopped");

    // The cursor is after the words, so typing and the next words go on from there.
    await expect(textBox(page)).toBeFocused();
    await page.keyboard.type(",");
    await say(page, speech, "fresh milk");
    await expect(textBox(page)).toHaveValue("Buy bread and two kinds of cheese, fresh milk today.");
    await expect.poll(async () => (await savedNotes(page))[0].content).toBe("Buy bread and two kinds of cheese, fresh milk today.");
  });
}

test("words take the place of what's marked, and a cursor in the title brings them there", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  const { title } = await open(page, "Buy bread today.");
  await textBox(page).click();
  await textBox(page).evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(4, 9));
  await say(page, speech, "oat milk");
  await expect(textBox(page)).toHaveValue("Buy oat milk today.");

  await titleBox(page).click();
  await page.keyboard.press("End");
  await say(page, speech, "for Friday");
  await expect(titleBox(page)).toHaveValue(`${title} for Friday`);
  await expect(titleBox(page)).toBeFocused();
  await expect(textBox(page)).toHaveValue("Buy oat milk today.");
});

test("Undo takes back one dictation at a time, apart from what was typed", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await textBox(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(", fruit");
  await say(page, speech, "and milk");
  await say(page, speech, "and eggs");
  await page.keyboard.type(" today");
  await expect(textBox(page)).toHaveValue("Buy bread, fruit and milk and eggs today");

  // Chromium takes typed text back a letter at a time here.
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+z");
    await expect(textBox(page)).toHaveValue("Buy bread, fruit and milk and eggs", { timeout: 250 });
  }).toPass();
  for (const left of ["Buy bread, fruit and milk", "Buy bread, fruit"]) {
    await page.keyboard.press("ControlOrMeta+z");
    await expect(textBox(page)).toHaveValue(left);
  }
  await expect.poll(async () => (await savedNotes(page))[0].content).toBe("Buy bread, fruit");
});

test("Esc stops it, keeps what was said, and leaves the note open", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await textBox(page).click();
  await page.keyboard.press("End");

  // Before the microphone is on there's nothing to keep.
  await microphone(page).click();
  await page.keyboard.press("Escape");
  await expect(microphone(page)).toBeVisible();
  expect(await speech.calls()).toEqual(["start", "abort"]);

  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and milk");
  await page.keyboard.press("Escape");
  await speech.end();
  await expect(textBox(page)).toHaveValue("Buy bread and milk");
  await expect(microphone(page)).toBeVisible();

  // The next one closes the note, as before.
  await page.keyboard.press("Escape");
  await expect(openNote(page)).toHaveCount(0);
});

/** The person goes to another tab, or to another app on a phone. With `words`, as they are heard: before the page has drawn them. */
const goAway = (page: Page, words = "") =>
  page.evaluate((words) => {
    const { now } = (window as unknown as { speech: { now: { onresult: (event: unknown) => void } } }).speech;
    if (words) now.onresult({ results: [Object.assign([{ transcript: words }], { isFinal: false })] });
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "hidden");
  }, words);

test("leaving the note, the page or the tab stops it and keeps what was said", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  const { id, title } = await open(page, "Buy bread");
  const content = async () => (await savedNotes(page)).find((note) => note.id === id)?.content;
  const hear = async (words: string) => {
    await microphone(page).click();
    await speech.turnOn();
    await speech.hear(words);
    await expect(shown(page, words)).toBeVisible();
  };

  // The words are in at once: the browser may stop a page that nobody sees.
  await hear("and milk");
  await goAway(page);
  expect(await textBox(page).inputValue()).toBe("Buy bread and milk");
  await expect(microphone(page)).toBeVisible();
  await microphone(page).click();
  await goAway(page, "and cheese");
  expect(await textBox(page).inputValue()).toBe("Buy bread and milk and cheese");
  await expect(microphone(page)).toBeVisible();

  await hear("and eggs");
  await closeNote(page);
  await expect.poll(content).toBe("Buy bread and milk and cheese and eggs");
  expect((await speech.calls()).at(-1)).toBe("abort");

  await inList(page, title).click();
  await expect(textBox(page)).toHaveValue("Buy bread and milk and cheese and eggs");
  await hear("and tea");
  await page.reload();
  await expect.poll(content).toBe("Buy bread and milk and cheese and eggs and tea");
  await expect(textBox(page)).toHaveValue("Buy bread and milk and cheese and eggs and tea");
});

test("the words go in before something opens over the text: a picker, or the page that records", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await fakeMicrophone(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread", "page");
  await textBox(page).click();
  await page.keyboard.press("End");

  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and milk");
  await openNote(page).getByRole("button", { name: "Project", exact: true }).click();
  await expect(textBox(page)).toHaveValue("Buy bread and milk");
  await expect(microphone(page)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Change project" })).toBeFocused();
  await page.keyboard.press("Escape");

  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and eggs");
  await openNote(page).getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Voice note", exact: true })).toBeVisible();
  await expect.poll(async () => (await savedNotes(page))[0].content).toBe("Buy bread and milk and eggs");
});

test("on a computer, the words go in before the side sheet's list of projects opens", async ({ page, isMobile }) => {
  test.skip(isMobile, "the side sheet");
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and milk");
  const projects = openNote(page).getByRole("combobox", { name: "Project", exact: true });
  await projects.click();
  await expect(textBox(page)).toHaveValue("Buy bread and milk");
  await expect(projects).toBeFocused();
});

test("Delete note asks once the words are in, and no more come", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and milk");
  await expect(await askToDeleteNote(page, isMobile)).toBeVisible();
  expect((await speech.calls()).at(-1)).toBe("abort");
  // Behind the question, a screen reader finds nothing of the note.
  await expect(openNote(page)).toHaveCount(0);
  await expect.poll(async () => (await savedNotes(page))[0].content).toBe("Buy bread and milk");
});

test("a problem shows in the panel for a few seconds", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await microphone(page).click();
  await speech.fail("not-allowed");
  const refused = "AI Multi can't use the microphone. Allow it from the icon beside the page's address, then try again.";
  await expect(shown(page, refused)).toBeVisible();
  await expect(announced(page)).toHaveText(refused);
  await expectAccessible(page, "a note whose microphone was refused");

  await microphone(page).click();
  await expect(shown(page, refused)).toHaveCount(0);
  await speech.turnOn();
  await speech.fail("no-speech");
  const nothing = shown(page, `Didn't catch that. ${isMobile ? "Tap" : "Click"} the microphone and try again.`);
  await expect(nothing).toBeVisible();
  await expect(nothing).toHaveCount(0, { timeout: 8_000 });
  await expect(textBox(page)).toHaveValue("Buy bread");
});

test("a double click on the microphone doesn't stop it", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await microphone(page).dblclick();
  await speech.turnOn();
  await expect(listening(page)).toBeVisible();
});

test("on a phone, a note that's being read gets the words after its text, and the keyboard stays down", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a phone's keyboard");
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, `${Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`).join("\n")}\nBuy bread`);
  // What a phone would show a keyboard for.
  await textBox(page).evaluate((box) => {
    const asked: string[] = [];
    Object.assign(window, { asked });
    box.addEventListener("focus", () => asked.push((box as HTMLTextAreaElement).inputMode));
  });
  await say(page, speech, "and milk");
  await expect(textBox(page)).toHaveValue(/\nBuy bread and milk$/);
  await expect(textBox(page)).not.toBeFocused();
  await expect(textBox(page)).not.toHaveAttribute("inputmode");
  expect(await page.evaluate(() => (window as typeof window & { asked: string[] }).asked)).toEqual(["none"]);
  // The new words are in sight, above the tools.
  const text = (await textBox(page).boundingBox())!;
  const tools = (await page.getByRole("group", { name: "Tools" }).boundingBox())!;
  expect(text.y + text.height).toBeLessThanOrEqual(tools.y);

  // The next ones go on from there.
  await say(page, speech, "and eggs");
  await expect(textBox(page)).toHaveValue(/\nBuy bread and milk and eggs$/);

  // What the page says keeps above the panel too.
  await microphone(page).click();
  await speech.turnOn();
  await openNote(page).getByRole("button", { name: "Make a task" }).click();
  const toast = page.getByText("Mark the words for the task first.");
  await expect(toast).toBeVisible();
  await expect
    .poll(async () => {
      const [message, panel] = [await toast.boundingBox(), await shown(page, "Listening…").boundingBox()];
      return message && panel && message.y + message.height < panel.y;
    })
    .toBe(true);
});

test("on a phone, a keyboard that was put away stays down, and the words still go in at the cursor", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a phone's keyboard");
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread today.");
  // Chrome on Android shows its keyboard at the end of a tap, and for a box that a script gives the focus, unless the box wants none.
  await page.evaluate(() => {
    const wanted: string[] = [];
    const ask = () => wanted.push((document.activeElement as HTMLTextAreaElement).inputMode || "a keyboard");
    Object.assign(window, { wanted });
    window.addEventListener("click", ask);
    window.addEventListener("focusin", ask);
  });
  const wanted = () => page.evaluate(() => (window as typeof window & { wanted: string[] }).wanted.splice(0));

  await putCursorBefore(page, " today");
  await showPhoneKeyboard(page, 300);
  await wanted();
  await say(page, speech, "and milk");
  expect(await wanted()).toEqual(["a keyboard"]);

  await hidePhoneKeyboard(page);
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and eggs");
  await listening(page).click();
  await speech.end();
  await expect(textBox(page)).toHaveValue("Buy bread and milk and eggs today.");
  await expect(textBox(page)).toBeFocused();
  expect(await wanted()).toEqual(["none", "none"]);
  await expect(textBox(page)).not.toHaveAttribute("inputmode");

  // In New task the cursor goes from the title to the words in the description.
  await closeNote(page);
  await plusTab(page).click();
  const title = newTask(page).getByLabel("Title", { exact: true });
  await expect(title).toBeFocused();
  await wanted();
  await say(page, speech, "ask Ana about the cake");
  const description = newTask(page).getByLabel("Description", { exact: true });
  await expect(description).toHaveValue("Ask Ana about the cake");
  await expect(description).toBeFocused();
  expect(await wanted()).toEqual(["none", "none"]);
  await expect(description).not.toHaveAttribute("inputmode");

  // Someone who goes on to the title meanwhile stays there.
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("", "and the music");
  await title.click();
  await wanted();
  await speech.end();
  await expect(description).toHaveValue("Ask Ana about the cake and the music");
  await expect(title).toBeFocused();
  expect(await wanted()).toEqual(["none", "none"]);
  await expect(title).not.toHaveAttribute("inputmode");
});

test("New task's microphone writes its description, and Create task takes along what's being said", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await page.goto("/tasks");
  await leaveAiBox(page);
  await pressToOpen(page, "n", newTask(page));
  const title = newTask(page).getByLabel("Title", { exact: true });
  const description = newTask(page).getByLabel("Description", { exact: true });
  const name = uniqueName("Plan the party");
  await expect(title).toBeFocused();
  await page.keyboard.type(name);

  await microphone(page).click();
  await speech.turnOn();
  await expect(shown(page, "Listening…")).toBeVisible();
  await expect(announced(page)).toHaveText("Listening");
  await expectAccessible(page, "New task that listens");
  await speech.hear("", "ask Ana about the cake");
  await listening(page).click();
  await speech.end();
  await expect(description).toHaveValue("Ask Ana about the cake");
  await expect(description).toBeFocused();
  await expect(title).toHaveValue(name);

  // Esc stops it, and the pop-up stays.
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and the music");
  await page.keyboard.press("Escape");
  await speech.end();
  await expect(description).toHaveValue("Ask Ana about the cake and the music");
  await expect(newTask(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(description).toHaveValue("Ask Ana about the cake");

  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and the drinks");
  await newTask(page).getByRole("button", { name: "Create task" }).click();
  await expect(page.getByText("Task created")).toBeVisible();
  const tasks = (await (await page.request.get("/api/tasks")).json()) as { title: string; description: string | null }[];
  expect(tasks.find((task) => task.title === name)?.description).toBe("Ask Ana about the cake and the drinks");
  expect((await speech.calls()).at(-1)).toBe("abort");
});

test("New task closed or reloaded while it listens keeps what was said, and Cancel drops it", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await page.goto("/tasks");
  await leaveAiBox(page);
  await pressToOpen(page, "n", newTask(page));
  const description = newTask(page).getByLabel("Description", { exact: true });
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("ask Ana about the cake");
  await page.mouse.click(5, 5);
  await expect(newTask(page)).toHaveCount(0);
  expect((await speech.calls()).at(-1)).toBe("abort");

  await leaveAiBox(page);
  await pressToOpen(page, "n", newTask(page));
  await expect(description).toHaveValue("Ask Ana about the cake");
  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and the drinks");
  await page.reload();
  await expect(description).toHaveValue("Ask Ana about the cake and the drinks");

  await microphone(page).click();
  await speech.turnOn();
  await speech.hear("and the music");
  await newTask(page).getByRole("button", { name: "Cancel" }).click();
  await expect(newTask(page)).toHaveCount(0);

  await leaveAiBox(page);
  await pressToOpen(page, "n", newTask(page));
  await expect(microphone(page)).toBeVisible();
  await expect(description).toHaveValue("");
});

test("a browser that can't turn speech into text has no microphone there", async ({ page }) => {
  await withoutSpeech(page);
  await signUpAndLogIn(page, "E2E dictation");
  await open(page, "Buy bread");
  await expect(openNote(page).getByRole("button", { name: "Voice note", exact: true })).toBeVisible();
  await expect(microphone(page)).toHaveCount(0);
  await closeNote(page);
  await leaveAiBox(page);
  await pressToOpen(page, "n", newTask(page));
  await expect(newTask(page).getByLabel("Description", { exact: true })).toBeVisible();
  await expect(microphone(page)).toHaveCount(0);
});
