import "dotenv/config";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { allowanceFor, untilReset } from "../../src/lib/ai/allowance";

// Hex without "d" and "e", with "k" and "x" in their place. Tests type these names into quick add, and it reads some
// hex endings as dates: "669d132d" is days to chrono-node, and "4feb7866" is February 4 (#692).
const NAME_CHARACTERS = "0123456789abcfkx";

/** A name no other test uses: the prefix and 8 random characters that quick add can't read as a date. */
export function uniqueName(prefix: string) {
  return `${prefix} ${Array.from(randomBytes(8), (byte) => NAME_CHARACTERS[byte % NAME_CHARACTERS.length]).join("")}`;
}

/**
 * A zone where it's midday right now, for `test.use({ timezoneId })`: today there stays today for
 * hours, whatever the time in UTC, so a test that adds something for today, or compares event times
 * with now, can't cross midnight halfway through (#615). Etc/GMT-N is UTC+N.
 */
export function middayTimeZone() {
  const offset = 12 - new Date().getUTCHours();
  return offset === 0 ? "Etc/UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

/**
 * How far below `upper`'s bottom edge `lower`'s top edge is, in px: negative while they overlap, and
 * null while either isn't on screen. Polled, it waits for a toast to finish sliding in (#597).
 */
export async function gapBelow(upper: Locator, lower: Locator) {
  const [above, below] = await Promise.all([upper.boundingBox(), lower.boundingBox()]);
  return above && below ? Math.round(below.y - (above.y + above.height)) : null;
}

/**
 * A pattern for when the AI's message says today's used-up allowance comes back, as the server writes
 * it at some moment between `from` and `to`: "It resets in about 7 hours.", or "about an hour" in the
 * last hour before midnight Pacific time, when the allowance resets (#307). Both wordings, if the hour
 * turns in between. Tests that accepted only a number of hours failed every run in that last hour (#538).
 */
export function resetsInPattern(from: Date, to: Date) {
  const words = (now: Date) => untilReset(allowanceFor({ user: 0, app: 0 }, { userDailyRequests: 0, appDailyRequests: 0 }, now), now);
  return `It resets in (?:${[...new Set([words(from), words(to)])].join("|")})\\.`;
}

/** Waits for the signed-in home screen: "Good morning", "Good afternoon", ..., or on a phone the day, "Wednesday, Dec 23" (#780). */
export async function expectHome(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: /^(Good (morning|afternoon|evening)|[A-Z][a-z]+day, [A-Z][a-z]{2} \d{1,2}$)/ })).toBeVisible();
}

/**
 * On a computer the AI's message box keeps the keyboard (#609): Esc in it gives the keyboard up
 * until the next click, as a person does before using Tab or a single-key shortcut on the page.
 * Not for the open chat, where Esc closes it. Phones have no such box, so nothing happens there.
 */
export async function leaveAiBox(page: Page) {
  if (!(await page.evaluate(() => window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches))) return;
  await expect(page.locator("textarea:focus")).toHaveAccessibleName(/^(Ask AI Multi|Message the AI)$/);
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
}

/**
 * Presses a key that opens something, again until it shows: a page that just loaded shows before it has hydrated and
 * listens, and a key pressed in between is lost (#736). Only while it's closed, as some keys close it too.
 */
export async function pressToOpen(page: Page, key: string, opened: Locator) {
  await expect(async () => {
    if (!(await opened.isVisible())) await page.keyboard.press(key);
    await expect(opened).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Opens search with Ctrl K, as soon as the page listens. */
export async function openSearchWithShortcut(page: Page) {
  const field = page.getByPlaceholder("Search or run a command...");
  await pressToOpen(page, "Control+K", field);
  await expect(field).toBeFocused();
}

/**
 * Clicks what opens something, again until it shows, as pressToOpen does with a key: a click before the page has
 * hydrated is lost too (#838). A try takes a second at most, as what has opened can cover the control.
 */
export async function clickToOpen(control: Locator, opened: Locator) {
  await expect(async () => {
    if (!(await opened.isVisible())) await control.click({ timeout: 1_000 });
    await expect(opened).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Opens search with the button in a phone's top bar, as soon as the page listens. */
export async function openSearchFromTopBar(page: Page) {
  const field = page.getByPlaceholder("Search or run a command...");
  await clickToOpen(page.getByRole("banner").getByRole("button", { name: "Search", exact: true }), field);
  await expect(field).toBeFocused();
}

/** Whether a request calls a server action, such as the start page's guest workspace (#628): Next.js names the action in a header. */
export function isServerAction(request: Request) {
  return request.method() === "POST" && Boolean(request.headers()["next-action"]);
}

/** The start page's address, where its server action posts. */
const startPage = (url: URL) => url.pathname === "/";

/**
 * Holds back the start page's guest workspace (#460): its server action fails as a dropped connection would,
 * so the start page stays and says the workspace didn't start. Returns the undo.
 */
export async function holdGuestStart(page: Page) {
  const hold = (route: Route) => (isServerAction(route.request()) ? route.abort() : route.fallback());
  await page.route(startPage, hold);
  return () => page.unroute(startPage, hold);
}

/**
 * Answers the start page's server action as when guest workspaces were switched off after the page was drawn,
 * so it offers sign-up and log-in instead. The real action runs, sent as a crawler's so it makes nothing, and
 * only the reason in its answer changes.
 */
export async function refuseGuestStart(page: Page) {
  await page.route(startPage, async (route) => {
    if (!isServerAction(route.request())) return route.fallback();
    const headers = { ...(await route.request().allHeaders()), "user-agent": "Googlebot/2.1" };
    const response = await route.fetch({ headers });
    const body = await response.text();
    expect(body, "the action's answer").toContain('"error":"automated"');
    await route.fulfill({ response, body: body.replace('"error":"automated"', '"error":"guest-disabled"') });
  });
}

/** Starts a guest workspace (local server only: guest login is off in production). */
export async function continueAsGuest(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: /continue as guest/i }).click();
  await expectHome(page);
}

/**
 * Follows a navigation link by its exact name: from the sidebar on wide
 * screens, or from the bottom tabs or the menu sheet on a phone.
 */
export async function openSection(page: Page, name: string) {
  const link = page.getByRole("link", { name, exact: true });
  if (!(await link.first().isVisible())) {
    // Named "Open navigation, 2 new notifications" while the bell has something (#404).
    await page.getByRole("button", { name: /^Open navigation/ }).click();
  }
  await link.first().click();
}

/**
 * The account menu's button in the sidebar's bottom bar (#404). Its name is the person's name followed by "Settings
 * and theme", the words it shows. A phone's menu has it too, and there it opens the account sheet (#779).
 */
export function accountMenuButton(page: Page) {
  return page.getByRole("button", { name: /Settings and theme$/ });
}

/** Who the page shows as signed in: in the sidebar's bottom bar, or by the picture in a phone's top bar (#779). */
export async function expectSignedInAs(page: Page, name: string) {
  const sidebar = page.getByRole("button", { name: `${name} Settings and theme`, exact: true });
  await expect(sidebar.or(page.getByRole("button", { name: `Account: ${name}`, exact: true }))).toBeVisible();
}

/**
 * Opens the account's settings: the menu in the sidebar's bottom bar on wide screens, or the account sheet on a phone
 * (#779). The picture in the top bar opens that one, and a guest, who has Sign up there, opens it from the menu.
 */
export async function openAccountMenu(page: Page) {
  const button = page.getByRole("button", { name: /^Account: |Settings and theme$/ });
  if (!(await button.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
  await button.click();
}

/** What openAccountMenu opens. */
export function accountMenu(page: Page) {
  return page.getByRole("menu").or(page.getByRole("dialog", { name: /^(Account: .+|Guest workspace)$/ }));
}

/** One of its lines, by its exact name or a pattern: an item of the menu, or a link or a button in the sheet. */
export function accountMenuItem(page: Page, name: string | RegExp) {
  const menu = accountMenu(page);
  const named = { name, exact: true };
  return menu.getByRole("menuitem", named).or(menu.getByRole("link", named)).or(menu.getByRole("button", named));
}

/** One of its choices, such as the Dark theme or the Blue accent color. The sheet's text sizes are "L, Large". */
export function accountMenuChoice(page: Page, name: string | RegExp) {
  const menu = accountMenu(page);
  const named = { name, exact: true };
  return menu.getByRole("menuitemradio", named).or(menu.getByRole("radio", named));
}

/** The + in a phone's bottom tabs. It opens the New task pop-up, on the Tasks page too (#667). */
export function plusTab(page: Page) {
  return page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "New task", exact: true });
}

/** Waits until the page, as it is now, has been drawn. */
async function frameDrawn(page: Page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * A phone's keyboard, which headless Chromium doesn't have. It shrinks the visual viewport, not the layout viewport
 * that fixed boxes are placed in, so a box pinned to the bottom of the screen goes under it (#667). This makes the
 * visual viewport `height` px shorter, as a keyboard that tall does, and returns where the keyboard starts.
 *
 * A page notices its new size as it's drawn, and a real keyboard takes many frames to move. So this and
 * `hidePhoneKeyboard` wait until the page has been drawn: on a computer that's slow at drawing, the keyboard was down and
 * up again before that, so the page noticed nothing and the typed line stayed under it.
 */
export async function showPhoneKeyboard(page: Page, height = 336) {
  const keyboardTop = await page.evaluate((keyboard) => {
    const viewport = window.visualViewport!;
    const top = window.innerHeight - keyboard;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => top });
    viewport.dispatchEvent(new Event("resize"));
    return top;
  }, height);
  await frameDrawn(page);
  return keyboardTop;
}

/** The keyboard goes down again after `showPhoneKeyboard`. */
export async function hidePhoneKeyboard(page: Page) {
  await page.evaluate(() => {
    delete (window.visualViewport as { height?: number }).height;
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  await frameDrawn(page);
}

/** The note that's open: over the whole screen on a phone and a tablet (#782), in the side sheet on a computer. */
export function openNote(page: Page) {
  const sheet = page.getByRole("dialog").filter({ has: page.getByLabel("Title", { exact: true }) });
  return page.locator("[data-note-page]").getByRole("article").or(sheet);
}

/**
 * Waits until the open note is in its place: on a computer it slides in. On a busy machine Playwright can take a button that
 * still slides for one that stands still, and the click is lost when the button moves away before the release (#883).
 */
async function noteInPlace(page: Page) {
  await openNote(page).evaluate((note) => Promise.all(note.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
}

/** Closes the open note: Back on a phone, Done on a computer. */
export async function closeNote(page: Page) {
  await noteInPlace(page);
  await openNote(page).getByRole("button", { name: /^(Back|Done)$/ }).click();
  await expect(openNote(page)).toHaveCount(0);
}

/**
 * Closes a tab that's offline, and brings the connection back. Playwright's offline mode ends just before its page does:
 * the page is online again for a last moment, whether the tab closes or goes somewhere else, and the app then saves what
 * was typed (#882). So from here on every `fetch` in the page fails, as it does offline. That's enough: notes go with
 * `fetch` alone, and a recording's file goes to an address that a `fetch` has to bring first.
 */
export async function closeTabOffline(page: Page) {
  const context = page.context();
  await page.evaluate(() => {
    window.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
  });
  await page.close();
  await context.setOffline(false);
}

/** Puts the open note in the project with this name ("No project" takes it out): the chip under a page's title, or the sheet's list. */
export async function chooseNoteProject(page: Page, isMobile: boolean, name: string) {
  if (!isMobile) {
    await openNote(page).getByLabel("Project").selectOption({ label: name });
    return;
  }
  await openNote(page).getByRole("button", { name: /^Project/ }).click();
  await page.getByRole("dialog").getByRole("option", { name }).click();
}

/** Asks for the open note to be deleted, up to the question whether to. */
export async function askToDeleteNote(page: Page, isMobile: boolean) {
  await noteInPlace(page);
  if (isMobile) await openNote(page).getByRole("button", { name: "More" }).click();
  await page.getByRole(isMobile ? "menuitem" : "button", { name: "Delete note" }).click();
  return page.getByRole("dialog", { name: "Delete this note?" });
}

/**
 * Press and hold, as a finger does on a phone: on the Tasks page it selects a task (#521). The
 * mouse stays down well past the page's 450 ms.
 */
export async function longPress(target: Locator) {
  await target.click({ delay: 700 });
}

/**
 * Drags with the mouse the way dnd-kit sees a person do it: press, a few small moves to start, then on to the target.
 * The button stays down, so `page.mouse.up()` drops it there.
 */
export async function dragOver(page: Page, from: Locator, to: Locator) {
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 24, start.y + start.height / 2 + 8, { steps: 4 });
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
}

/** Opens the AI's chat from its bar, with the keyboard in the chat's message box. */
export async function openAiChat(page: Page) {
  await page.getByRole("button", { name: "Open the AI chat" }).click();
  const chat = page.getByRole("region", { name: "AI chat" });
  await expect(chat.getByRole("textbox", { name: "Message the AI" })).toBeFocused();
  return chat;
}

/** Half a minute away (say, on the phone), then the window gets focus again. The page's clock is Playwright's (`page.clock.install()`). */
export async function comeBack(page: Page) {
  await page.clock.fastForward(31_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/** Runs one query against the test database (the server's DATABASE_URL). */
export async function queryDatabase<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return await pool.query<T>(text, values);
  } finally {
    await pool.end();
  }
}

/** The user a browser is signed in as, read through its session cookie: how a test finds a guest workspace, which no page names. */
export async function sessionUserId(context: BrowserContext) {
  const token = (await context.cookies()).find(({ name }) => name === "ai_multi_task_session")?.value;
  expect(token, "session cookie").toBeTruthy();
  const { rows } = await queryDatabase<{ userId: string }>(`SELECT "userId" FROM "Session" WHERE token = $1`, [
    createHash("sha256").update(token!).digest("hex"),
  ]);
  expect(rows, "the session").toHaveLength(1);
  return rows[0].userId;
}

/**
 * Ends this browser's session as Log out of other devices does from elsewhere, or 30 days unused: the cookie
 * stays, the session is gone, and the API answers 401 (#618, #619).
 */
export async function endSession(context: BrowserContext) {
  const cookie = (await context.cookies()).find((item) => item.name === "ai_multi_task_session");
  expect(cookie, "session cookie").toBeTruthy();
  await queryDatabase(`DELETE FROM "Session" WHERE token = $1`, [createHash("sha256").update(cookie!.value).digest("hex")]);
}

/** Logs in on the log-in page that's open, with an email or username. */
export async function logIn(page: Page, login: string, password: string) {
  await page.getByLabel("Email or username").fill(login);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

/** Whether a user, guest workspace or account, is still in the database. */
export async function userExists(id: string) {
  const { rows } = await queryDatabase(`SELECT 1 FROM "User" WHERE id = $1`, [id]);
  return rows.length === 1;
}

/**
 * Stores an AI chat (#452) for the account with `email`: `turns` questions ("Question 1", …) and
 * answers ("Answer 1", …), written to the database, so a test gets a conversation longer than the
 * screen without asking the model that many times.
 */
export async function storeAiChat(email: string, title: string, turns: number) {
  await queryDatabase(
    `WITH chat AS (
       INSERT INTO "AgentChat" (id, "userId", title, "createdAt", "updatedAt", "openedAt")
       SELECT $1, id, $3, t, t, t FROM "User", (SELECT now() AT TIME ZONE 'utc' AS t) AS at WHERE email = $2
       RETURNING id, "createdAt"
     )
     INSERT INTO "AgentChatMessage" (id, "chatId", role, content, "createdAt")
     SELECT $1 || '-q' || n, chat.id, 'USER'::"AgentChatRole", 'Question ' || n, chat."createdAt" + make_interval(secs => 2 * n) FROM chat, generate_series(1, $4::int) AS n
     UNION ALL SELECT $1 || '-a' || n, chat.id, 'ASSISTANT'::"AgentChatRole", 'Answer ' || n, chat."createdAt" + make_interval(secs => 2 * n + 1) FROM chat, generate_series(1, $4::int) AS n`,
    [`e2e-ai-chat-${randomUUID()}`, email, title, turns],
  );
}

/**
 * A link like the one in the confirmation email (#130), for the account with
 * `email`. Only its SHA-256 is stored, so tests make their own. `sentMinutesAgo`
 * dates it back, as if it went out earlier.
 */
export async function confirmationLink(
  email: string,
  { expiresInHours = 24, next, sentMinutesAgo = 0 }: { expiresInHours?: number; next?: string; sentMinutesAgo?: number } = {},
) {
  const token = randomBytes(32).toString("base64url");
  await queryDatabase(
    `INSERT INTO "EmailVerificationToken" (id, "userId", "tokenHash", "createdAt", "expiresAt")
     SELECT $1, id, $2, (now() AT TIME ZONE 'utc') - make_interval(mins => $3), (now() AT TIME ZONE 'utc') + make_interval(hours => $4)
     FROM "User" WHERE email = $5`,
    [`e2e-${randomUUID()}`, createHash("sha256").update(token).digest("hex"), sentMinutesAgo, expiresInHours, email],
  );
  const params = new URLSearchParams({ token });
  if (next) params.set("next", next);
  return `/api/auth/verify-email?${params}`;
}

/**
 * This worker's admin address: owner-only pages open for it (#286). The e2e server's ADMIN_EMAILS
 * (scripts/run-playwright-e2e.mjs, playwright.config.ts) lists one for each of up to four workers,
 * so two tests running at once never sign up as the same admin (#582).
 */
export function appAdminEmail() {
  return `usage-admin-${test.info().parallelIndex}@example.test`;
}

/**
 * Signs up as this worker's admin. An address has one account, so the one an earlier test or run
 * made gets a throwaway address first; only the new account is an admin.
 */
export async function signUpAsAppAdmin(page: Page) {
  const email = appAdminEmail();
  await queryDatabase(`UPDATE "User" SET email = concat('retired-', id, '@example.test') WHERE email = $1`, [email]);
  return signUpAndLogIn(page, "App admin", { email });
}

/**
 * Signs up a throwaway account on the local server. Sign-up ends on "Check
 * your email" (#350); unless `confirmEmail` is false, the account's link is
 * then opened in the same browser, which signs it in, as a person would.
 * `email` picks the address, such as a Gmail one for Google sign-in tests, and
 * `name` the whole name, which unlike the email needn't be unique.
 */
export async function signUpAndLogIn(
  page: Page,
  label = "E2E user",
  { confirmEmail = true, email: chosenEmail, name: chosenName }: { confirmEmail?: boolean; email?: string; name?: string } = {},
) {
  const id = randomUUID().slice(0, 8);
  const name = chosenName ?? `${label} ${id}`;
  const username = `e2e_${id}`;
  const email = chosenEmail ?? `e2e-${id}@example.test`;
  const password = `e2e-${randomUUID()}`;

  await page.goto("/signup");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  if (confirmEmail) {
    await page.goto(await confirmationLink(email));
    await expectHome(page);
  }

  return { name, username, email, password };
}

/** Someone in the owner's project who can't manage it, in a browser of their own. */
export async function addEditor(browser: Browser, owner: Page, projectId: string, label: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const { email } = await signUpAndLogIn(page, label);
  expect((await owner.request.post(`/api/projects/${projectId}/invitations`, { data: { email, role: "EDITOR" } })).ok()).toBe(true);
  const [invitation] = (await (await page.request.get("/api/project-invitations")).json()) as { id: string }[];
  expect((await page.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
  return page;
}

/** Waits until what slides or fades in is in its place, such as a sheet, a dialog or a color. */
export async function animationsDone(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
}

/**
 * The page has nothing WCAG A or AA forbids, as far as axe can tell, and fits the screen's width. `state` names it in a failure.
 * An open menu hides the page behind it from assistive tech, so then only `[role="menu"]` is looked at (`within`).
 */
export async function expectAccessible(page: Page, state: string, within?: string) {
  // A refresh puts in the page's title anew, and when that comes after the rest, the page has none for a third of a second.
  await expect(page, `${state} has a title`).toHaveTitle(/\S/);
  // Messages come, pile up and go by themselves, so axe could read the colors of one that's half faded. For now they show or they don't.
  const noFades = await page.addStyleTag({ content: "[data-sonner-toast], [data-sonner-toast] > * { transition: none !important }" });
  // Animations change colors, so let the dialogs' finish first.
  await animationsDone(page);
  const axe = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  const { violations } = await (within ? axe.include(within) : axe).analyze();
  await noFades.evaluate((style) => (style as HTMLStyleElement).remove());
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.target.join(" ")}`), state).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${state} fits the screen`).toBeLessThanOrEqual(0);
}
