import { expect, test, type Page } from "@playwright/test";
import { AI_NOTICE_VERSION } from "../../src/lib/ai/notice";
import { fakeSpeech, withoutSpeech } from "./fake-speech";
import { animationsDone, expectAccessible, leaveAiBox, signUpAndLogIn } from "./helpers";

// The AI's microphone (#781), with a recognizer that hears what the test says (fake-speech.ts). The
// rules, such as how long a pause is, are in src/lib/dictation-core.test.ts.

const PHONE_BAR = "Ask AI Multi: Create a task, ask, or create an event";

const speak = (page: Page) => page.getByRole("button", { name: "Speak", exact: true });
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
const panel = (page: Page) => page.getByRole("dialog", { name: "Listening" });
const announced = (page: Page) => page.locator('[role="status"][aria-live="polite"]');

/** Opens the AI chat from its bar, with nothing typed. */
const openChat = (page: Page, isMobile: boolean) => page.getByRole("button", { name: isMobile ? PHONE_BAR : "Open the AI chat" }).click();

/** The box or bar with the microphone: the computer's bar, the phone's, or the AI page's box. */
const box = (page: Page) => page.locator("[data-ai-box]").filter({ visible: true });

test("the bar's microphone turns speech into the bar's text, and nothing is sent by itself", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  await expect(speak(page)).toBeVisible();
  await expect(send(page)).toBeHidden();
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/agent/chat") asked.push(request.url());
  });

  const barBox = (await box(page).boundingBox())!;
  await speak(page).click();
  // The browser may be asking for the microphone now.
  const starting = page.getByRole("dialog", { name: "Starting…" });
  await expect(starting).toContainText("Your words show here as you speak.");
  expect(await speech.calls()).toEqual(["start"]);
  expect(await speech.language()).toBe(await page.evaluate(() => navigator.language));

  await speech.turnOn();
  await expect(panel(page)).toBeVisible();
  await expect(announced(page)).toHaveText("Listening");
  await expect(panel(page).getByRole("button", { name: "Stop" })).toBeFocused();
  // It covers the bar: as wide, and ending where the bar ends.
  const panelBox = (await panel(page).boundingBox())!;
  expect(Math.abs(panelBox.x - barBox.x)).toBeLessThan(1);
  expect(Math.abs(panelBox.width - barBox.width)).toBeLessThan(1);
  expect(Math.abs(panelBox.y + panelBox.height - (barBox.y + barBox.height))).toBeLessThan(1);
  await expectAccessible(page, "the listening panel");

  await speech.hear("create a task to paint");
  await speech.hear("create a task to paint the fence");
  await expect(panel(page)).toContainText("Create a task to paint the fence…");
  await expect(panel(page).getByText("the fence…", { exact: true })).toHaveCSS("color", await page.evaluate(() => {
    const probe = document.body.appendChild(Object.assign(document.createElement("i"), { className: "text-muted" }));
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }));
  // A press beside the panel loses nothing.
  await page.mouse.click(panelBox.x + panelBox.width / 2, 20);
  await expect(panel(page)).toBeVisible();

  await panel(page).getByRole("button", { name: "Stop" }).click();
  expect(await speech.calls()).toEqual(["start", "stop"]);
  await speech.hear("", "create a task to paint the fence on Saturday");
  await speech.end();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(announced(page)).toHaveText("Stopped");
  await expect(speak(page)).toHaveCount(0);

  const heard = "Create a task to paint the fence on Saturday";
  if (isMobile) {
    // The phone's bar shows the words with the arrow, and opens the chat to send or change them.
    const bar = page.getByRole("button", { name: `Ask AI Multi: ${heard}` });
    await expect(bar).toBeFocused();
    await bar.click();
    await expect(page.getByRole("dialog", { name: "AI chat" }).getByRole("textbox", { name: "Message the AI" })).toHaveValue(heard);
  } else {
    const input = page.getByRole("textbox", { name: "Ask AI Multi" });
    await expect(input).toHaveValue(heard);
    await expect(input).toBeFocused();
    // The caret is after the words, so typing goes on from there.
    await page.keyboard.type(" at noon");
    await expect(input).toHaveValue(`${heard} at noon`);
  }
  await expect(send(page)).toHaveClass(/\bai-send\b/);
  expect(asked).toEqual([]);

  // Sent like typed words, and the empty box has its microphone again after the answer.
  await send(page).click();
  await page.getByRole("region", { name: "Before your first question" }).getByRole("button", { name: "Agree and continue" }).click();
  await expect(page.getByLabel("AI chat", { exact: true }).getByText(`You asked: ${heard}${isMobile ? "" : " at noon"}`, { exact: true })).toBeVisible();
  await expect(speak(page)).toBeVisible();
});

test("the first letter brings the arrow and clearing the text the microphone, on the AI page and in the open chat", async ({ page, isMobile }) => {
  await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/ai");
  const swaps = async () => {
    const message = page.getByRole("textbox", { name: "Message the AI" });
    await expect(speak(page)).toBeVisible();
    await expect(send(page)).toBeHidden();
    await animationsDone(page);
    const round = (await speak(page).boundingBox())!;
    await message.fill("P");
    await expect(speak(page)).toHaveCount(0);
    await expect(send(page)).toHaveClass(/\bai-send\b/);
    // The same circle in the same place.
    expect(await send(page).boundingBox()).toEqual(round);
    await message.fill("  ");
    await expect(speak(page)).toBeVisible();
    await message.fill("");
    await expect(speak(page)).toBeVisible();
    await expect(send(page)).toBeHidden();
  };
  await swaps();
  await expectAccessible(page, "the AI page's empty box");

  await page.goto("/tasks");
  await openChat(page, isMobile);
  await swaps();
});

test("while an answer arrives, the round button is the gray arrow", async ({ page }) => {
  await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  expect((await page.request.post("/api/agent/notice", { data: { version: AI_NOTICE_VERSION } })).ok()).toBe(true);
  await page.goto("/ai");
  await expect(speak(page)).toBeVisible();
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/agent/chat", async (route) => {
    await held;
    await route.abort();
  });
  await page.getByRole("textbox", { name: "Message the AI" }).fill("What's due?");
  await send(page).click();
  await expect(send(page)).toBeDisabled();
  await expect(speak(page)).toHaveCount(0);
  answer();
  await expect(speak(page)).toBeVisible();
});

test("in the open chat, Cancel and Esc drop the words and leave the chat open", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  await openChat(page, isMobile);
  const message = page.getByRole("textbox", { name: "Message the AI" });

  for (const drop of [() => panel(page).getByRole("button", { name: "Cancel" }).click(), () => page.keyboard.press("Escape")]) {
    await speak(page).click();
    await speech.turnOn();
    await speech.hear("paint the fence");
    await expect(panel(page)).toContainText("Paint the fence…");
    await drop();
    await expect(panel(page)).toHaveCount(0);
    await expect(announced(page)).toHaveText("Stopped");
    await expect(message).toBeVisible();
    await expect(message).toHaveValue("");
    // A computer's text box has the keyboard again. A phone's would open its on-screen one.
    await expect(isMobile ? speak(page) : message).toBeFocused();
  }
  expect(await speech.calls()).toEqual(["start", "abort", "start", "abort"]);

  await speak(page).click();
  await speech.turnOn();
  await speech.hear("", "paint the fence");
  await panel(page).getByRole("button", { name: "Stop" }).click();
  await speech.end();
  await expect(message).toHaveValue("Paint the fence");
  await expect(isMobile ? send(page) : message).toBeFocused();
});

test("by keyboard, Speak and Stop work with Enter and show their focus", async ({ page, isMobile }) => {
  test.skip(isMobile, "a computer's keyboard");
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/ai");
  const stop = panel(page).getByRole("button", { name: "Stop" });

  // With the mouse there's no ring, as on every other button.
  await speak(page).click();
  await speech.turnOn();
  await expect(stop).toBeFocused();
  await expect(stop).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Escape");

  // Esc lets go of the box, and Tab goes on from it.
  await leaveAiBox(page);
  await page.keyboard.press("Tab");
  await expect(speak(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await speech.turnOn();
  await expect(stop).toBeFocused();
  await expect(stop).not.toHaveCSS("outline-style", "none");
  await speech.hear("", "paint the fence");
  await page.keyboard.press("Enter");
  await speech.end();
  await expect(page.getByRole("textbox", { name: "Message the AI" })).toHaveValue("Paint the fence");
});

test("a pause ends it with the words, and so do another page and another tab", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/ai");
  const message = page.getByRole("textbox", { name: "Message the AI" });
  await speak(page).click();
  await speech.turnOn();
  await speech.hear("", "paint the fence");
  // Some seconds without a new word stop it, though this recognizer never says that it ended.
  await expect(message).toHaveValue("Paint the fence");
  expect(await speech.calls()).toEqual(["start", "stop", "abort"]);

  await message.fill("");
  await speak(page).click();
  await speech.turnOn();
  await speech.hear("call the plumber");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "hidden");
  });
  await expect(message).toHaveValue("Call the plumber");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Back, with the bar on both pages.
  await message.fill("");
  for (const name of ["Tasks", "Calendar"]) {
    await page.getByRole("link", { name, exact: true }).filter({ visible: true }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
  await speak(page).click();
  await speech.turnOn();
  await speech.hear("water the plants");
  await expect(panel(page)).toContainText("Water the plants…");
  await page.goBack();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (isMobile) await expect(page.getByRole("button", { name: "Ask AI Multi: Water the plants" })).toBeVisible();
  else await expect(page.getByRole("textbox", { name: "Ask AI Multi" })).toHaveValue("Water the plants");
});

test("a refused microphone says how to allow it, and hearing nothing says to try again", async ({ page, isMobile }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  await speak(page).click();
  await speech.fail("not-allowed");
  await expect(page.getByText("AI Multi can't use the microphone. Allow it from the icon beside the page's address, then try again.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(speak(page)).toBeVisible();

  await speak(page).click();
  await speech.turnOn();
  await speech.fail("no-speech");
  await expect(page.getByText(`Didn't catch that. ${isMobile ? "Tap" : "Click"} the microphone and try again.`)).toBeVisible();
  await expect(speak(page)).toBeVisible();
});

test("on a computer the bars follow how loud the person speaks, and the microphone is let go after", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "a phone's bars move with the words");
  const speech = await fakeSpeech(page);
  await context.grantPermissions(["microphone"]);
  // A steady tone in the microphone's place.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const output = audio.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      Object.assign(window, { sound: output.stream });
      return output.stream;
    };
  });
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  await speak(page).click();
  const tallest = panel(page).locator('span[aria-hidden="true"] > span').nth(3);
  await speech.turnOn();
  await expect.poll(async () => (await tallest.boundingBox())!.height).toBeGreaterThan(20);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as typeof window & { sound: MediaStream }).sound.getTracks().map((track) => track.readyState))).toEqual(["ended"]);
});

test("a double click on the microphone doesn't stop it", async ({ page }) => {
  const speech = await fakeSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  await speak(page).dblclick();
  await speech.turnOn();
  await expect(panel(page)).toBeVisible();
});

test("a browser that can't turn speech into text has the gray arrow", async ({ page, isMobile }) => {
  await withoutSpeech(page);
  await signUpAndLogIn(page, "E2E microphone");
  await page.goto("/tasks");
  if (isMobile) await expect(page.getByRole("button", { name: PHONE_BAR }).locator("svg").last()).toBeVisible();
  else await expect(send(page)).toBeVisible();
  await expect(speak(page)).toBeHidden();
  await page.goto("/ai");
  await expect(send(page)).toBeVisible();
  await expect(send(page)).not.toHaveClass(/\bai-send\b/);
  await expect(speak(page)).toBeHidden();
});

test("only AI Multi's own pages may use the microphone", async ({ request }) => {
  for (const path of ["/login", "/", "/api/agent/status"]) {
    expect((await request.get(path, { maxRedirects: 0 })).headers()["permissions-policy"], path).toBe("microphone=(self)");
  }
});
