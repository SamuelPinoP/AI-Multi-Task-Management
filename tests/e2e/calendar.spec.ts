import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { continueAsGuest, gapBelow, middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";

function dateInputValue(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** How the Month tab names a day: "Thursday, October 22, 2026". */
function fullDate(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(date);
}

/** On a phone, the selected day's list under the grid, named after its date. */
function dayPanel(page: Page, daysFromToday = 0) {
  return page.getByRole("complementary", { name: fullDate(daysFromToday) });
}

/**
 * A day's details: on a phone the list under the grid; on wider screens the
 * day's pop-over (design 4B, #363), opened from its number when it's closed.
 */
async function openDay(page: Page, isMobile: boolean, daysFromToday = 0) {
  if (isMobile) return dayPanel(page, daysFromToday);
  const popover = page.getByRole("dialog", { name: fullDate(daysFromToday) });
  if (!(await popover.isVisible())) await page.getByRole("button", { name: new RegExp(`^${fullDate(daysFromToday)}(, today)?, `) }).click();
  await expect(popover).toBeVisible();
  return popover;
}

test("calendar: Show tasks hides due tasks and is remembered; New event opens on the selected day", async ({ page, isMobile }) => {
  const task = uniqueName("Calendar task");
  const event = uniqueName("Calendar event");
  const created = uniqueName("Made on the calendar");
  await continueAsGuest(page);
  expect((await page.request.post("/api/tasks", { data: { title: task, dueDate: dateInputValue(0) } })).ok()).toBe(true);
  expect(
    (
      await page.request.post("/api/events", {
        data: { title: event, startDate: dateInputValue(0), startTime: "10:00", endDate: "", endTime: "", recurrence: "NONE" },
      })
    ).ok(),
  ).toBe(true);

  await page.goto("/events/calendar");
  let today = await openDay(page, isMobile);
  await expect(today.getByRole("link", { name: task })).toBeVisible();
  await expect(today.getByRole("button", { name: event, exact: true })).toBeVisible();

  // Off: the task leaves the grid and the day's details; events stay.
  const showTasks = page.getByRole("switch", { name: "Show tasks" });
  await expect(showTasks).toHaveAttribute("aria-checked", "true");
  await showTasks.click();
  await expect(showTasks).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText(task)).toHaveCount(0);
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: event, exact: true })).toBeVisible();

  // The browser remembers it.
  await page.reload();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: event, exact: true })).toBeVisible();
  await expect(showTasks).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText(task)).toHaveCount(0);
  await showTasks.click();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("link", { name: task })).toBeVisible();

  // New event starts on the selected day (today) and appears there once created.
  await page.getByRole("button", { name: "New event" }).click();
  const sheet = page.getByRole("dialog", { name: "New event" });
  await expect(sheet.getByLabel("Starts")).toHaveValue(dateInputValue(0));
  await sheet.getByLabel("Title").fill(created);
  await sheet.getByLabel("Start time").fill("16:30");
  await sheet.getByRole("button", { name: "Create event" }).click();
  await expect(sheet).toBeHidden();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: created, exact: true })).toBeVisible();
  await expect(today.getByRole("article").filter({ hasText: created })).toContainText("4:30 PM");

  // The card's delete button names its event; the dialog moves it to Trash.
  await today.getByRole("button", { name: `Delete ${created}` }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this event?" });
  await confirm.getByRole("button", { name: "Move to Trash" }).click();
  await expect(confirm).toBeHidden();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: created, exact: true })).toHaveCount(0);
  await expect(today.getByRole("button", { name: event, exact: true })).toBeVisible();
});

// #672: a press on a day's number while the page is still starting opens the day once it ends.
// The number was Radix's PopoverTrigger, which swapped its button for a new one as the page
// started, and Chrome makes no click from a press that began on a button the page removed. The
// browser runs where it's midday, so today stays today while the test runs (#615).
test.describe("calendar: a day pressed while the page starts", () => {
  const timezoneId = middayTimeZone();
  test.use({ timezoneId });

  test("opens when the press ends (#672)", async ({ page, isMobile }) => {
    test.skip(isMobile, "Phones list the selected day under the grid, with no pop-over.");
    const event = uniqueName("Calendar event");
    await continueAsGuest(page);
    // The server draws today in the browser's zone once the browser has sent it.
    await expect
      .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "tz")?.value)
      .toBe(encodeURIComponent(timezoneId));
    const today = await page.evaluate(() => {
      const now = new Date();
      const pad = (value: number) => String(value).padStart(2, "0");
      return {
        input: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
        label: new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(now),
      };
    });
    expect(
      (
        await page.request.post("/api/events", {
          data: { title: event, startDate: today.input, startTime: "10:00", endDate: "", endTime: "", recurrence: "NONE" },
        })
      ).ok(),
    ).toBe(true);

    // The page's scripts wait for the press, so it starts on the server's HTML, before React wakes the page up.
    let pressed!: () => void;
    const scriptsWait = new Promise<void>((resolve) => (pressed = resolve));
    await page.route(/\/_next\/static\/chunks\/.*\.js(\?|$)/, async (route) => {
      await scriptsWait;
      await route.continue();
    });
    await page.goto("/events/calendar", { waitUntil: "commit" });
    const number = page.getByRole("button", { name: new RegExp(`^${today.label}, today, `) });
    await number.hover();
    await page.mouse.down();
    pressed();

    // The page wakes up and loads the day's event while the button is down; letting go is the click.
    await expect(number).toHaveAccessibleName(`${today.label}, today, 1 item`);
    await page.mouse.up();
    const day = page.getByRole("dialog", { name: today.label });
    await expect(day).toBeVisible();
    await expect(day.getByRole("button", { name: event, exact: true })).toBeVisible();
  });
});

// #675: with a day open, a click on another day opens that day, and it stays open. That click
// opens the other day and closes the first one, which gave the keyboard back to its own number a
// moment later, and the other day closed on losing it. The browser runs where it's midday, so
// today stays today while the test runs (#615).
test.describe("calendar: another day clicked while a day is open", () => {
  const timezoneId = middayTimeZone();
  test.use({ timezoneId });

  test("opens that day, and it stays open (#675)", async ({ page, isMobile }) => {
    test.skip(isMobile, "Phones list the selected day under the grid, with no pop-over.");
    await continueAsGuest(page);
    await expect
      .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "tz")?.value)
      .toBe(encodeURIComponent(timezoneId));
    // Today, and the same weekday a week away in this month: a day's pop-over opens beside it, never over the other.
    const days = await page.evaluate(() => {
      const now = new Date();
      const label = (date: Date) => new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(date);
      const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7).getMonth() === now.getMonth() ? 7 : -7;
      return { today: label(now), other: label(new Date(now.getFullYear(), now.getMonth(), now.getDate() + week)) };
    });
    const today = page.getByRole("dialog", { name: days.today });
    const other = page.getByRole("dialog", { name: days.other });
    const todayNumber = page.getByRole("button", { name: new RegExp(`^${days.today}, today, `) });
    const otherNumber = page.getByRole("button", { name: new RegExp(`^${days.other}, `) });
    const otherClose = other.getByRole("button", { name: "Close" });
    // A closed day gives the keyboard back a moment after it goes: this waits for that.
    const afterClose = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
    await page.goto("/events/calendar");

    // With today open, the other day's number opens that day, which keeps the keyboard.
    await todayNumber.click();
    await expect(today).toBeVisible();
    await otherNumber.click();
    await afterClose();
    await expect(today).toBeHidden();
    await expect(other).toBeVisible();
    await expect(otherClose).toBeFocused();

    // Esc closes it, and its number gets the keyboard back.
    await page.keyboard.press("Escape");
    await expect(other).toBeHidden();
    await expect(otherNumber).toBeFocused();

    // The free space of the other day's cell does the same as its number.
    await todayNumber.click();
    await expect(today).toBeVisible();
    const cell = otherNumber.locator("..");
    const box = (await cell.boundingBox())!;
    await cell.click({ position: { x: 6, y: box.height - 6 } });
    await afterClose();
    await expect(today).toBeHidden();
    await expect(other).toBeVisible();
    await expect(otherClose).toBeFocused();

    // Its own number and Close close it too, giving the keyboard back to the number.
    await otherNumber.click();
    await expect(other).toBeHidden();
    await expect(otherNumber).toBeFocused();
    await otherNumber.click();
    await otherClose.click();
    await expect(other).toBeHidden();
    await expect(otherNumber).toBeFocused();

    // A click elsewhere closes it and leaves the keyboard where the click put it.
    await otherNumber.click();
    await expect(other).toBeVisible();
    const showTasks = page.getByRole("switch", { name: "Show tasks" });
    await showTasks.click();
    await expect(other).toBeHidden();
    await afterClose();
    await expect(showTasks).toBeFocused();
  });
});

// #828: Mark done is off while its task is saved, so the keyboard leaves it. For an account the AI's message box, which
// keeps the keyboard on a computer (#609), took it then, and the day closed on losing it. Guests have no such box.
test.describe("calendar: tasks marked done in a day's pop-over", () => {
  const timezoneId = middayTimeZone();
  test.use({ timezoneId });

  for (const who of ["an account", "a guest"] as const) {
    test(`the day stays open for ${who}, so the next one can be marked too (#828)`, async ({ page, isMobile }) => {
      test.skip(isMobile, "Phones list the selected day under the grid, with no pop-over.");
      const account = who === "an account";
      const [first, second, third] = [uniqueName("First"), uniqueName("Second"), uniqueName("Third")];
      if (account) await signUpAndLogIn(page, "Calendar done");
      else await continueAsGuest(page);
      // The server draws this month in the browser's zone once the browser has sent it.
      await expect
        .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "tz")?.value)
        .toBe(encodeURIComponent(timezoneId));
      // The 15th of this month: in the middle of the grid, whatever today is.
      const due = await page.evaluate(() => {
        const now = new Date();
        const date = new Date(now.getFullYear(), now.getMonth(), 15);
        return {
          input: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-15`,
          label: new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(date),
        };
      });
      for (const title of [first, second, third]) {
        expect((await page.request.post("/api/tasks", { data: { title, dueDate: due.input } })).ok()).toBe(true);
      }
      // A save takes a while, as it does over the internet, and until it's answered the button is off.
      await page.route("**/api/tasks/*", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.continue();
      });

      await page.goto("/events/calendar");
      const aiBox = page.getByRole("form", { name: "Ask AI Multi" }).getByRole("textbox", { name: "Ask AI Multi" });
      if (account) await expect(aiBox).toBeFocused();
      const number = page.getByRole("button", { name: new RegExp(`^${due.label}(, today)?, 3 items$`) });
      const day = page.getByRole("dialog", { name: due.label });
      const markDone = async (title: string) => {
        await day.getByRole("button", { name: `Mark done: ${title}` }).click();
        await expect(day.getByRole("article").filter({ hasText: title }).getByText("Done", { exact: true })).toBeVisible();
      };

      // One after the other in the same day, then Esc closes it. The keyboard goes back to the day's number (#675), where
      // for an account the AI's box takes it.
      await number.click();
      await markDone(first);
      await markDone(second);
      await page.keyboard.press("Escape");
      await expect(day).toBeHidden();
      await expect(account ? aiBox : number).toBeFocused();

      // A click elsewhere closes it too.
      await number.click();
      await markDone(third);
      const showTasks = page.getByRole("switch", { name: "Show tasks" });
      await showTasks.click();
      await expect(day).toBeHidden();
      await expect(account ? aiBox : showTasks).toBeFocused();
    });
  }
});

/** How the delete dialog names a day: "Friday, October 23". */
function longDay(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(date);
}

/** The Events agenda's heading for a day after tomorrow, e.g. "Sun, Oct 25". */
function agendaLabel(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(date);
}

test("calendar: delete one day of a repeating event, undo it, then that day and later, then the series", async ({ page, isMobile }) => {
  const standup = uniqueName("Daily stand-up");
  await continueAsGuest(page);
  const created = await page.request.post("/api/events", {
    data: { title: standup, startDate: dateInputValue(-3), startTime: "09:00", endDate: "", endTime: "09:15", recurrence: "DAILY" },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };

  // Only today: the dialog offers the three choices, with "Only <today>" picked.
  await page.goto("/events/calendar");
  let today = await openDay(page, isMobile);
  await today.getByRole("button", { name: `Delete ${standup}` }).click();
  const dialog = page.getByRole("dialog", { name: "Delete a repeating event" });
  await expect(dialog.getByRole("radio", { name: new RegExp(`^Only ${longDay(0)}`) })).toBeChecked();
  await expect(dialog.getByRole("radio")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: standup, exact: true })).toHaveCount(0);

  // The other days keep it.
  await page.goto("/events");
  await expect(page.getByRole("region", { name: /^Today/ }).getByRole("button", { name: standup, exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: /^Tomorrow/ }).getByRole("button", { name: standup, exact: true })).toBeVisible();

  // Bringing the day back (what Undo calls) shows it again.
  await page.goto("/events/calendar");
  const events = async () => (await (await page.request.get("/api/events")).json()) as Array<{ id: string; skippedDates: string[]; repeatUntil: string | null }>;
  expect((await events()).find((event) => event.id === id)?.skippedDates).toEqual([`${dateInputValue(0)}T00:00:00.000Z`]);
  expect((await page.request.patch(`/api/events/${id}/repeats`, { data: { restoreDate: dateInputValue(0) } })).ok()).toBe(true);
  await page.reload();
  today = await openDay(page, isMobile);
  await expect(today.getByRole("button", { name: standup, exact: true })).toBeVisible();

  // The same from the Events page, with the toast's Undo: two days ahead and every day after.
  await page.goto("/events");
  const later = page.getByRole("region", { name: new RegExp(`^${agendaLabel(2)}\\b`) });
  await later.getByRole("button", { name: `More actions for ${standup}` }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog.getByText(/and every day after/).click();
  await expect(dialog.getByRole("radio", { name: /and every day after/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(later.getByRole("button", { name: standup, exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: /^Tomorrow/ }).getByRole("button", { name: standup, exact: true })).toBeVisible();
  expect((await events()).find((event) => event.id === id)?.repeatUntil).toBe(`${dateInputValue(1)}T00:00:00.000Z`);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Brought back")).toBeVisible();
  await expect(later.getByRole("button", { name: standup, exact: true })).toBeVisible();
  expect((await events()).find((event) => event.id === id)?.repeatUntil).toBeNull();

  // Every day: the series moves to Trash.
  await page.getByRole("region", { name: /^Today/ }).getByRole("button", { name: `More actions for ${standup}` }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog.getByText(/^Every day$/).click();
  await dialog.getByRole("button", { name: "Move to Trash" }).click();
  // Wait for the server's answer before opening Trash (#466): the toast, since
  // the check after it passes at once while the dialog hides the page.
  await expect(page.getByText("Moved to Trash", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: standup, exact: true })).toHaveCount(0);
  await page.goto("/trash");
  await expect(page.getByText(standup)).toBeVisible();
});

test("events API: deleting days checks the day, the event and the request", async ({ page, request }) => {
  await continueAsGuest(page);
  const create = async (data: Record<string, string>) => {
    const response = await page.request.post("/api/events", { data: { endDate: "", endTime: "", startTime: "", recurrence: "NONE", ...data } });
    return ((await response.json()) as { id: string }).id;
  };
  const weekly = await create({ title: uniqueName("Weekly"), startDate: dateInputValue(0), recurrence: "WEEKLY" });
  const once = await create({ title: uniqueName("Once"), startDate: dateInputValue(0) });
  const patch = (id: string, data: Record<string, unknown>) => page.request.patch(`/api/events/${id}/repeats`, { data });

  expect((await patch(weekly, { skipDate: dateInputValue(1) })).status()).toBe(400); // not a day it repeats on
  expect((await patch(weekly, { skipDate: "2026-02-30" })).status()).toBe(400);
  expect((await patch(weekly, { skipDate: dateInputValue(7), restoreDate: dateInputValue(7) })).status()).toBe(400);
  expect((await patch(weekly, { repeatUntil: dateInputValue(-1) })).status()).toBe(400); // before the first day
  expect((await patch(once, { skipDate: dateInputValue(0) })).status()).toBe(400);
  expect((await patch("missing-event", { skipDate: dateInputValue(0) })).status()).toBe(404);

  // Deleting a day twice keeps one entry; bringing it back removes it.
  expect((await patch(weekly, { skipDate: dateInputValue(7) })).ok()).toBe(true);
  const twice = (await (await patch(weekly, { skipDate: dateInputValue(7) })).json()) as { skippedDates: string[] };
  expect(twice.skippedDates).toEqual([`${dateInputValue(7)}T00:00:00.000Z`]);
  const restored = (await (await patch(weekly, { restoreDate: dateInputValue(7) })).json()) as { skippedDates: string[] };
  expect(restored.skippedDates).toEqual([]);

  // The request fixture has no session.
  expect((await request.patch(`/api/events/${weekly}/repeats`, { data: { skipDate: dateInputValue(7) } })).status()).toBe(401);
});

// DES-16 (#331): on a phone the Month tab is a month grid with a dot per item; the selected
// day's events and tasks are listed under it, and the grid can shrink to one week.
test("calendar on a phone: pick a day in the month grid, then move a week at a time", async ({ page, isMobile }) => {
  test.skip(!isMobile, "The grid with dots replaces the month's previews below 640 px.");
  const event = uniqueName("Phone event");
  const task = uniqueName("Phone task");
  // A day in this month besides today, so it's in the grid whatever the date.
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const offset = tomorrow.getMonth() === new Date().getMonth() ? 1 : -1;
  await continueAsGuest(page);
  expect((await page.request.post("/api/tasks", { data: { title: task, dueDate: dateInputValue(offset) } })).ok()).toBe(true);
  expect(
    (
      await page.request.post("/api/events", {
        data: { title: event, startDate: dateInputValue(offset), startTime: "10:00", endDate: "", endTime: "", recurrence: "NONE" },
      })
    ).ok(),
  ).toBe(true);

  await page.goto("/events/calendar");
  const grid = page.locator("#calendar-phone-grid");
  await expect(grid.getByRole("button", { pressed: true })).toHaveAccessibleName(`${fullDate(0)}, today, nothing planned`);

  // The day's button counts its items; picking it lists them under the grid, the event's time first.
  const day = grid.getByRole("button", { name: `${fullDate(offset)}, 2 items` });
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
  const panel = dayPanel(page, offset);
  await expect(panel.getByRole("link", { name: task })).toBeVisible();
  const eventCard = panel.getByRole("article").filter({ has: page.getByRole("button", { name: event, exact: true }) });
  await expect(eventCard.getByText("10:00 AM", { exact: true }).filter({ visible: true })).toHaveCount(1);

  // One week: seven days, and Next week moves the selection seven days on.
  await page.getByRole("button", { name: "Show one week" }).click();
  await expect(grid.getByRole("button")).toHaveCount(7);
  await expect(day).toBeVisible();
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(dayPanel(page, offset + 7)).toBeVisible();
  await expect(grid.getByRole("button", { pressed: true })).toHaveAccessibleName(new RegExp(`^${fullDate(offset + 7)}`));

  // Back to the month, then to today.
  await page.getByRole("button", { name: "Show the month" }).click();
  expect(await grid.getByRole("button").count()).toBeGreaterThanOrEqual(28);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(dayPanel(page, 0)).toBeVisible();
  await expect(grid.getByRole("button", { pressed: true })).toHaveAccessibleName(`${fullDate(0)}, today, nothing planned`);
});

/** How the highlight banner names a due day: "Thursday, Nov 12". */
function bannerDay(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" }).format(date);
}

test("calendar: Show in calendar highlights the task and says why, until it's cleared (#363)", async ({ page, isMobile }) => {
  const title = uniqueName("Calendar highlight");
  await continueAsGuest(page);
  const task = (await (await page.request.post("/api/tasks", { data: { title, dueDate: dateInputValue(2), priority: "MEDIUM" } })).json()) as { id: string };

  // The task's page links here.
  await page.goto(`/tasks/${task.id}`);
  await page.getByRole("link", { name: "Show in calendar" }).click();
  await page.waitForURL((url) => url.pathname === "/events/calendar" && url.searchParams.get("task") === task.id);

  // A banner gives the reason, and the day's details say "Highlighted" in words as well as color.
  const banner = page.getByRole("status").filter({ hasText: "Highlighted because you opened it from Tasks." });
  await expect(banner).toContainText(`“${title}” is due ${bannerDay(2)}.`);
  const day = isMobile ? dayPanel(page, 2) : page.getByRole("dialog", { name: fullDate(2) });
  await expect(day.getByRole("article").filter({ hasText: title })).toContainText("Highlighted from Tasks");
  if (!isMobile) await expect(page.getByText(`Highlighted: ${title}`)).toBeVisible();
  await expect(banner.getByRole("link", { name: "Open task" })).toHaveAttribute("href", `/tasks/${task.id}`);

  // The highlight passes axe in this theme.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const axe = await new AxeBuilder({ page }).include("#main-content").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(axe.violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target.join(" ")}`)).toEqual([]);

  // Clear: the link loses the task, and the task stays on its day as a plain item.
  await banner.getByRole("button", { name: "Clear highlight" }).click();
  await expect(page).toHaveURL(/\/events\/calendar$/);
  await expect(page.getByRole("status").filter({ hasText: "Highlighted because" })).toHaveCount(0);
  const after = await openDay(page, isMobile, 2);
  await expect(after.getByRole("link", { name: title })).toBeVisible();
  await expect(after.getByRole("article").filter({ hasText: title })).not.toContainText("Highlighted");
});

// A month is taller than most screens, so a task due in its last week opened below the screen, out of reach, and
// task-descriptions.spec.ts, which opens one due today, failed in the last week of a month.
test("calendar: Show in calendar scrolls to a task due late in the month (#826)", async ({ page, isMobile }) => {
  test.skip(isMobile, "A phone's month fits the screen, and lists the day under the grid.");
  const title = uniqueName("Due late");
  await signUpAndLogIn(page, "Late");
  // The last day of a month that takes six weeks, so it's in the lowest row there is, whatever today is.
  const task = (await (await page.request.post("/api/tasks", { data: { title, dueDate: "2027-05-31" } })).json()) as { id: string };
  await page.goto(`/tasks/${task.id}`);
  await page.getByRole("link", { name: "Show in calendar" }).click();

  // The whole pop-over shows, and the day beside it, above the AI's message box.
  const day = page.getByRole("dialog", { name: "Monday, May 31, 2027" });
  await expect(day).toBeInViewport({ ratio: 1 });
  const cell = page.getByRole("button", { name: "Monday, May 31, 2027, 1 item" }).locator("..");
  await expect(cell).toBeInViewport({ ratio: 1 });
  await expect.poll(() => gapBelow(cell, page.getByRole("form", { name: "Ask AI Multi" }))).toBeGreaterThanOrEqual(0);

  await day.getByRole("button", { name: `Mark done: ${title}` }).click();
  await expect(page.getByRole("status").filter({ hasText: title })).toContainText("was due Monday, May 31 and is done.");
});

test("calendar: a highlighted task without a due date gets one by picking a day, with Undo (#363)", async ({ page }) => {
  const title = uniqueName("No date yet");
  await continueAsGuest(page);
  const task = (await (await page.request.post("/api/tasks", { data: { title } })).json()) as { id: string };
  const dueDate = async () => ((await (await page.request.get(`/api/tasks/${task.id}`)).json()) as { dueDate: string | null }).dueDate;
  // A day of this month other than today, so it's in the grid whatever the date.
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const offset = tomorrow.getMonth() === new Date().getMonth() ? 1 : -1;

  await page.goto(`/events/calendar?task=${task.id}`);
  // The app shell has a status region of its own, so the banner is found by the task's title.
  const banner = page.getByRole("status").filter({ hasText: title });
  await expect(banner).toContainText(`“${title}” has no due date yet. Pick a day below to set one.`);

  // Picking a day sets it, and the banner switches to the highlight.
  await page.getByRole("button", { name: new RegExp(`^${fullDate(offset)}, `) }).click();
  await expect(page.getByText("Due date set")).toBeVisible();
  await expect(banner).toContainText(`“${title}” ${offset > 0 ? "is due" : "was due"} ${bannerDay(offset)}`);
  expect((await dueDate())?.slice(0, 10)).toBe(dateInputValue(offset));

  // Undo takes it away again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(banner).toContainText("has no due date yet");
  await expect.poll(dueDate).toBeNull();
});
