import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { ACCENTS } from "../../src/lib/accent";
import { PRIORITIES, priorityLabels } from "../../src/lib/priority";
import { pick } from "./attached-files";
import {
  accountMenu,
  accountMenuItem,
  continueAsGuest,
  holdGuestStart,
  openAccountMenu,
  openNote,
  plusTab,
  refuseGuestStart,
  signUpAndLogIn,
  signUpAsAppAdmin,
  uniqueName,
} from "./helpers";

// TEST-04 (#140) and DES-06 (#134): every page passes axe's WCAG 2.1 A and AA rules.
const wcag = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

// The slowest spec, about four minutes a browser in one worker. Its tests share nothing, so CI's
// shards and workers split them instead of waiting for one worker to finish them all (#758).
test.describe.configure({ mode: "parallel" });

/** axe's WCAG violations on the page, or only inside `include` (a CSS selector). */
async function violations(page: Page, label: string, include?: string) {
  // Let open/close animations finish, so colors are measured at full opacity.
  // Loading spinners loop forever, so skip animations that never end, and the
  // sweep of light over a guest's Sign up free (#458), which changes no color.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
        .filter((animation) => !(animation instanceof CSSAnimation && animation.animationName.startsWith("shine-")))
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const axe = new AxeBuilder({ page }).withTags(wcag);
  const results = await (include ? axe.include(include) : axe).analyze();
  return results.violations.map(
    (violation) => `${label}: ${violation.id} (${violation.nodes.length}) ${violation.help} -> ${violation.nodes[0]?.target.join(" ")}`,
  );
}

function dateInputValue(daysFromToday: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function seedWorkspace(page: Page) {
  const post = async (url: string, data: Record<string, unknown>) => (await page.request.post(url, { data })).json();
  const project = (await post("/api/projects", { name: uniqueName("A11y project"), color: "#0f9488" })) as { id: string };
  const note = (await post("/api/notes", { title: "A note", content: "Some text, for [[Another note]]", projectId: project.id })) as { id: string };
  await post("/api/tasks", { title: "Overdue task", priority: "HIGH", dueDate: dateInputValue(-2), projectId: project.id, noteId: note.id });
  await post("/api/tasks", { title: "Task for today", description: "Shown under the title", dueDate: dateInputValue(0) });
  await post("/api/tasks", { title: "Finished task", status: "DONE" });
  await post("/api/events", {
    title: "Stand-up",
    startDate: dateInputValue(-3),
    startTime: "09:00",
    endDate: "",
    endTime: "",
    recurrence: "DAILY",
    projectId: project.id,
  });
  // A linked repository on the project page (the GitHub stand-in from github-stub.ts).
  await page.request.put(`/api/projects/${project.id}/github`, { data: { repo: "ai-multi-demo/roadmap" } });
  // A tree page with a child, so the tree view shows a filled root card and a plain one.
  const tree = (await post("/api/tree-pages", { title: "A11y tree" })) as { id: string; nodes: { id: string }[] };
  await post(`/api/tree-pages/${tree.id}/nodes`, { title: "Child idea", parentId: tree.nodes[0].id, color: "amber" });
  return { projectId: project.id, notePath: `/notes/${note.id}`, treePath: `/tree/${tree.id}` };
}

test("public pages have no WCAG A/AA violations", async ({ page, browser }) => {
  const found: string[] = [];
  // "/" starts a guest workspace (#460); held back here, its start page stays put for the scan.
  const release = await holdGuestStart(page);
  for (const path of ["/", "/login", "/login?error=invalid", "/login?error=session-ended", "/signup", "/forgot-password", "/verify-email", "/verify-email?status=invalid", "/privacy", "/terms"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, path)));
  }

  // With guest workspaces off, "/" offers sign-up and log-in instead (#460).
  await release();
  await refuseGuestStart(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign up free" })).toBeVisible();
  found.push(...(await violations(page, "/ with guest workspaces off")));

  // Sign-up errors show on the form (#351); this one has a "Log in instead" link.
  const other = await browser.newContext();
  const existing = await signUpAndLogIn(await other.newPage(), "A11y existing");
  await other.close();
  await page.goto("/signup");
  await page.getByLabel("Name", { exact: true }).fill("A11y visitor");
  await page.getByLabel("Username").fill(uniqueName("a11y").replace(" ", "_"));
  await page.getByLabel("Email").fill(existing.email);
  await page.getByLabel("Password", { exact: true }).fill(existing.password);
  await page.getByLabel("Confirm password").fill(existing.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("link", { name: "Log in instead" })).toBeVisible();
  found.push(...(await violations(page, "sign-up with an email that has an account")));

  expect(found).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`every signed-in page has no WCAG A/AA violations (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await continueAsGuest(page);
    const { projectId, notePath, treePath } = await seedWorkspace(page);
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    // The consent page AI apps send people to (#477), for an app that registered; a guest gets the sign-up prompt.
    const registration = await page.request.post("/api/oauth/register", {
      data: { client_name: "A11y app", redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none" },
    });
    const { client_id: clientId } = (await registration.json()) as { client_id: string };
    const consentPath = `/oauth/authorize?${new URLSearchParams({ client_id: clientId, response_type: "code", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256" })}`;

    const found: string[] = [];
    // "/login?email=…" for another address shows "Switch accounts?".
    for (const path of ["/", "/today", "/login?email=a11y-other%40example.test", "/chats", `/chats?project=${projectId}`, "/tasks", "/projects", `/projects/${projectId}`, "/notes", notePath, "/events", "/events/calendar", "/board", "/tree", treePath, "/planner", "/goals", "/roadmap", "/integrations", consentPath, "/trash", "/account", "/ai"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      found.push(...(await violations(page, path)));
    }

    // The chat header's ⋯ menu (#408). While a menu is open Radix hides the rest of the page from
    // screen readers, so only the menu is checked, as for the account menu below.
    await page.goto(`/chats?project=${projectId}`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("region", { name: "Conversation" }).getByRole("button", { name: "More", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: /^Board/ })).toBeVisible();
    found.push(...(await violations(page, "chat header's ⋯ menu", '[role="menu"]')));
    await page.keyboard.press("Escape");

    // Search inside the chat, with results (#409).
    expect((await page.request.post(`/api/projects/${projectId}/comments`, { multipart: { message: "The launch plan is ready." } })).ok()).toBe(true);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.getByRole("region", { name: "Conversation" }).getByRole("button", { name: "Search in this chat" }).click();
    await page.getByRole("combobox", { name: "Search in this chat" }).fill("launch");
    await expect(page.getByRole("option", { name: /The launch plan is ready/ })).toBeVisible();
    found.push(...(await violations(page, "chat search with results")));
    await page.keyboard.press("Escape");

    // At 320px wide, tables scroll sideways whatever the fonts; they must stay keyboard-reachable.
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/projects/${projectId}`);
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, "project page at 320px")));
    // Quick Actions' sheets only render after a click (#305, DES-18). A new note is a page on this screen (#782).
    for (const action of ["New task", "New note", "New event"]) {
      await page.locator("#main-content").getByRole("button", { name: action, exact: true }).click();
      const opened = action === "New note" ? openNote(page) : page.getByRole("dialog", { name: action });
      await expect(opened).toBeVisible();
      found.push(...(await violations(page, `project page's ${action} at 320px`)));
      await page.keyboard.press("Escape");
      await expect(opened).toBeHidden();
    }
    if (viewport) await page.setViewportSize(viewport);

    // A task's page (#352), then dialogs and sheets.
    await page.goto("/tasks");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Overdue task", exact: true }).click();
    await expect(page.getByLabel("Title")).toHaveValue("Overdue task");
    await expect(page.getByRole("region", { name: "Activity" })).toContainText("created the task");
    found.push(...(await violations(page, "task page")));
    await page.goto("/tasks");
    await page.waitForLoadState("networkidle");

    await page.keyboard.press("n");
    await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
    found.push(...(await violations(page, "new task dialog")));
    await page.keyboard.press("Escape");

    await page.goto("/projects");
    await page.locator("#main-content").getByRole("button", { name: "New project" }).click();
    await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
    found.push(...(await violations(page, "new project sheet")));
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+K");
    await page.keyboard.type("task");
    await expect(page.getByRole("option").first()).toBeVisible();
    found.push(...(await violations(page, "command palette")));
    await page.keyboard.press("Escape");

    // The guest's log-in pop-up over a page (#543): empty, after a wrong password, and with the note for an
    // email that isn't confirmed; then the sign-up pop-up it switches to.
    await page.goto("/tasks");
    await page.waitForLoadState("networkidle");
    const profile = page.getByRole("region", { name: "Guest workspace" });
    if (!(await profile.isVisible())) await page.getByRole("button", { name: /^Open navigation/ }).click();
    await profile.getByRole("button", { name: "Log in", exact: true }).click();
    const login = page.getByRole("dialog", { name: "Log in to AI Multi" });
    await expect(login).toBeVisible();
    found.push(...(await violations(page, "log-in pop-up")));
    await login.getByLabel("Email or username").fill(uniqueName("nobody").replace(" ", "_"));
    await login.getByLabel("Password").fill("wrong-password");
    await login.getByRole("button", { name: "Log in", exact: true }).click();
    await expect(login.getByText("Incorrect email, username or password.")).toBeVisible();
    found.push(...(await violations(page, "log-in pop-up after a wrong password")));
    await page.route("**/api/auth/login", (route) => route.fulfill({ status: 403, json: { error: "unconfirmed" } }));
    await login.getByLabel("Password").fill("any-password");
    await login.getByRole("button", { name: "Log in", exact: true }).click();
    await expect(login.getByRole("button", { name: "Get a new link" })).toBeVisible();
    found.push(...(await violations(page, "log-in pop-up for an unconfirmed email")));
    await page.unroute("**/api/auth/login");
    await login.getByRole("button", { name: "Sign up free" }).click();
    await expect(page.getByRole("dialog", { name: "Keep your work with a free account" })).toBeVisible();
    found.push(...(await violations(page, "sign-up pop-up")));

    expect(found).toEqual([]);
  });
}

// DES-15 (#321): Home and the account menu that picks the color, in every accent palette and both themes.
// The AI page (#308) for an account (guests get a short message, checked above): a new chat, the
// data notice, and an answer with links to what it used, from the e2e server's fake model.
for (const theme of ["light", "dark"] as const) {
  test(`the AI page has no WCAG A/AA violations (${theme})`, async ({ page, isMobile }) => {
    test.setTimeout(120_000);
    await signUpAndLogIn(page, "A11y AI");
    expect((await page.request.post("/api/tasks", { data: { title: "Rotate the API keys" } })).status()).toBe(201);
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);

    const found: string[] = [];
    await page.goto("/ai");
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, "AI page, new chat")));

    await page.getByRole("textbox", { name: "Message the AI" }).fill("What's on my plate? list_open_tasks");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("region", { name: "Before your first question" })).toBeVisible();
    found.push(...(await violations(page, "AI page, data notice")));

    await page.getByRole("button", { name: "Agree and continue" }).click();
    await expect(page.getByRole("list", { name: "Used to answer" })).toBeVisible();
    found.push(...(await violations(page, "AI page, an answer with its sources")));

    if (isMobile) {
      await page.getByRole("button", { name: "Your chats" }).click();
      await expect(page.getByRole("region", { name: "Chats", exact: true })).toBeVisible();
      found.push(...(await violations(page, "AI page, the list of chats on a phone")));
    }

    // A ticket (#433): its card, its draft with a section being edited, and the task's page.
    const ticket = {
      title: "Export tasks as CSV",
      summary: "Download the tasks as a CSV file.",
      acceptanceCriteria: ["An Export button downloads the file"],
      openQuestions: ["Should done tasks be in it?"],
      estimate: { size: "4 h", reason: "One button and a test." },
    };
    await page.goto("/ai");
    await page.getByRole("textbox", { name: "Message the AI" }).fill(`Write a ticket. create_ticket ${JSON.stringify(ticket)}`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const card = page.getByRole("region", { name: "Changes to apply" });
    await expect(card.getByRole("button", { name: `Open draft of ${ticket.title}` })).toBeVisible();
    found.push(...(await violations(page, "AI page, a ticket's card")));
    await card.getByRole("button", { name: `Open draft of ${ticket.title}` }).click();
    // A sheet on a phone; on a computer, a column beside the chat (#551).
    const draft = page.getByRole(isMobile ? "dialog" : "complementary", { name: ticket.title });
    await draft.getByRole("button", { name: "Edit Summary" }).click();
    await expect(draft.getByRole("group", { name: "Editing Summary" })).toBeVisible();
    found.push(...(await violations(page, "AI page, a ticket's draft with a section being edited")));
    await page.keyboard.press("Escape");
    await expect(draft.getByRole("group", { name: "Editing Summary" })).toHaveCount(0);
    await expect(draft).toBeVisible();
    // Escape closes the sheet; the column's Escape needs the keyboard in it, which the message box
    // has on a computer (#609), so it closes with its X here (ai-tickets.spec.ts tries its Escape).
    if (isMobile) await page.keyboard.press("Escape");
    else await draft.getByRole("button", { name: "Close the draft" }).click();
    await expect(draft).toBeHidden();
    await card.getByRole("button", { name: "Apply all 1" }).click();
    await page.getByRole("region", { name: "Applied changes" }).getByRole("link", { name: ticket.title }).click();
    await page.getByRole("button", { name: "Edit Summary" }).click();
    await expect(page.getByRole("group", { name: "Editing Summary" })).toBeVisible();
    found.push(...(await violations(page, "a ticket's task page with a section being edited")));
    expect(found).toEqual([]);
  });
}

test("every accent palette has no WCAG A/AA violations", async ({ page, isMobile }) => {
  test.skip(isMobile, "The palettes don't depend on the screen size.");
  test.setTimeout(120_000);
  await continueAsGuest(page);
  await seedWorkspace(page);

  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    for (const { id } of ACCENTS) {
      await page.evaluate(
        ([themeValue, accentValue]) => {
          localStorage.setItem("ai-multi-theme", themeValue);
          localStorage.setItem("ai-multi-accent", accentValue);
        },
        [theme, id],
      );
      await page.goto("/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator("html")).toHaveAttribute("data-accent", id);
      found.push(...(await violations(page, `Home (${id}, ${theme})`)));

      // Only the menu: while it's open, Radix hides the page behind it with aria-hidden
      // and keeps focus in the menu, which axe's aria-hidden-focus rule accepts only for dialogs.
      await openAccountMenu(page);
      await expect(page.getByRole("menuitemradio", { name: "Teal" })).toBeVisible();
      found.push(...(await violations(page, `account menu (${id}, ${theme})`, '[role="menu"]')));
      await page.keyboard.press("Escape");
    }
  }
  expect(found).toEqual([]);
});

// Send feedback (#430) is for accounts only, so an account opens it, empty and then with an error showing.
test("the account menu and the Send feedback dialog have no WCAG A/AA violations", async ({ page, isMobile }) => {
  await signUpAndLogIn(page, "A11y feedback");
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await openAccountMenu(page);
    await expect(accountMenu(page)).toBeVisible();
    // On a phone it's a sheet (#779), and with the page behind a sheet hidden, axe looks at that alone.
    found.push(...(await violations(page, `account menu (${theme})`, isMobile ? undefined : '[role="menu"]')));
    await accountMenuItem(page, "Send feedback").click();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    await expect(dialog).toBeVisible();
    found.push(...(await violations(page, `Send feedback dialog (${theme})`)));

    // A message the server refuses shows its reason in the dialog.
    await page.route("**/api/feedback", (route) => route.fulfill({ status: 502, json: { error: "Your feedback couldn't be sent. Try again in a minute." } }));
    await dialog.getByLabel("Your feedback").fill("Checking the error state.");
    await dialog.getByRole("button", { name: "Send feedback" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Your feedback couldn't be sent. Try again in a minute.");
    found.push(...(await violations(page, `Send feedback dialog with an error (${theme})`)));
    await page.unroute("**/api/feedback");
    await page.keyboard.press("Escape");
  }
  expect(found).toEqual([]);
});

// Guests see the Account page without its form (#351), so an account checks it, with an error showing.
test("the Account page has no WCAG A/AA violations", async ({ page }) => {
  await signUpAndLogIn(page, "A11y account");
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    await page.goto("/account");
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, `Account page (${theme})`)));
    await page.getByLabel("Username").fill("admin");
    await page.getByRole("button", { name: "Change username" }).click();
    await expect(page.getByText("That username is reserved. Try another one.")).toBeVisible();
    found.push(...(await violations(page, `Account page with an error (${theme})`)));
  }
  expect(found).toEqual([]);
});

// Only the app's admins can open the free-tier usage page (#286), so its own account checks it.
test("the free-tier usage page has no WCAG A/AA violations", async ({ page }) => {
  await signUpAsAppAdmin(page);
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    await page.goto("/usage");
    await expect(page.getByRole("heading", { level: 1, name: "Free-tier usage" }).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, `usage page (${theme})`)));
  }
  expect(found).toEqual([]);
});

// The Users page and a person's page are owner-only too; the admin's own account is on the list.
test("the Users pages have no WCAG A/AA violations", async ({ page }) => {
  const admin = await signUpAsAppAdmin(page);
  const found: string[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    await page.goto("/users");
    await expect(page.getByRole("heading", { level: 1, name: "Users" }).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, `Users page (${theme})`)));

    await page.getByRole("link", { name: admin.name }).filter({ visible: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: admin.name }).filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    found.push(...(await violations(page, `a person's page (${theme})`)));
  }
  expect(found).toEqual([]);
});

// Unread badges only show after someone else posts, which the scans above never do.
test("unread chat badges have no WCAG A/AA violations", async ({ page, browser, isMobile }) => {
  test.skip(isMobile, "The sidebar is a menu sheet on phones.");
  const teammateContext = await browser.newContext();
  const teammatePage = await teammateContext.newPage();
  const teammate = await signUpAndLogIn(teammatePage, "A11y teammate");
  // An account: guests can't invite people (#458).
  await signUpAndLogIn(page, "A11y owner");

  const projectName = uniqueName("A11y shared project");
  const project = (await (await page.request.post("/api/projects", { data: { name: projectName } })).json()) as { id: string; userId: string };
  expect((await page.request.post(`/api/projects/${project.id}/invitations`, { data: { email: teammate.email, role: "EDITOR" } })).ok()).toBe(true);
  const invitations = (await (await teammatePage.request.get("/api/project-invitations")).json()) as { id: string; project: { id: string } }[];
  const invitation = invitations.find((item) => item.project.id === project.id);
  expect(invitation).toBeTruthy();
  expect((await teammatePage.request.patch(`/api/project-invitations/${invitation!.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
  expect((await teammatePage.request.post(`/api/projects/${project.id}/comments`, { data: { message: "A new message" } })).ok()).toBe(true);
  // And a direct message (#387).
  expect((await teammatePage.request.post(`/api/direct-chats/${project.userId}/comments`, { data: { message: "A direct message" } })).ok()).toBe(true);
  await teammateContext.close();
  const details = (await (await page.request.get(`/api/projects/${project.id}`)).json()) as { members: { user: { id: string; email: string } | null }[] };
  const teammateId = details.members.find((member) => member.user?.email === teammate.email)!.user!.id;

  // The sidebar's Chats link and the open project's Chat link show a count.
  const found: string[] = [];
  await page.goto(`/projects/${project.id}`);
  await page.waitForLoadState("networkidle");
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await expect(sidebar.getByRole("link", { name: "Chats, 2 with new messages" })).toBeVisible();
  await expect(sidebar.getByRole("group", { name: `${projectName} pages` }).getByRole("link", { name: "Chat, 1 unread" })).toBeVisible();
  found.push(...(await violations(page, "project page with an unread message")));

  // The icon rail (#415): the count sits on the Chats icon, and the names show as tooltips.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await sidebar.getByRole("link", { name: "Chats, 2 with new messages" }).hover();
  await expect(page.locator("[data-tooltip]")).toContainText("2 new");
  found.push(...(await violations(page, "the icon rail with a tooltip")));
  await page.getByRole("button", { name: "Expand sidebar" }).click();

  await page.goto("/chats");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("list", { name: "Project chats" }).getByRole("link", { name: new RegExp(`^${projectName}.*1 unread message$`) })).toBeVisible();
  await expect(page.getByRole("list", { name: "Direct messages" }).getByRole("link", { name: /1 unread message$/ })).toBeVisible();
  found.push(...(await violations(page, "Chats page with an unread message")));
  await page.getByLabel("Search people").fill("A11y");
  await expect(page.getByRole("list", { name: "People" })).toBeVisible();
  found.push(...(await violations(page, "Chats page's people search")));

  // The list shrunk to photos (#416): Home on its edge collapses it; each photo keeps its count and a tooltip.
  await page.getByRole("separator", { name: "Resize chat list" }).focus();
  await page.keyboard.press("Home");
  const photos = page.getByRole("list", { name: "Project chats" });
  await photos.getByRole("link", { name: `${projectName}, 1 unread message` }).hover();
  await expect(page.locator("[data-tooltip]")).toContainText("1 new");
  found.push(...(await violations(page, "Chats page's column of photos")));
  await page.getByRole("button", { name: "Search chats" }).click();
  await expect(page.getByLabel("Search people")).toBeFocused();

  await page.goto(`/chats?person=${teammateId}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("region", { name: "Conversation" }).getByText("A direct message")).toBeVisible();
  found.push(...(await violations(page, "a direct chat")));

  expect(found).toEqual([]);
});

// Attachments need an account (guests can't upload), so the scans above never see them.
for (const theme of ["light", "dark"] as const) {
  test(`project chat with attachments has no WCAG A/AA violations (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    const fixture = (name: string) => path.join(process.cwd(), "tests", "fixtures", name);
    const chatMessage = uniqueName("A11y attachments");
    await signUpAndLogIn(page, "A11y uploader");
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("A11y chat project") } })).json()) as { id: string };

    const found: string[] = [];
    await page.goto(`/projects/${project.id}/chat`);
    await page.waitForLoadState("networkidle");
    // The chat's attachments input; the owner's project photo picker (#403) is another file input.
    await page
      .locator('input[type="file"][multiple]')
      .setInputFiles(["sample-photo.png", "sample-clip.webm", "sample-brief.pdf", "sample-notes.docx", "sample-tasks.csv"].map(fixture));
    await expect(page.getByRole("list", { name: "Files to send" }).getByRole("listitem")).toHaveCount(5);
    found.push(...(await violations(page, "chat composer with files")));

    await page.getByPlaceholder("Type here", { exact: true }).fill(chatMessage);
    await page.getByRole("button", { name: /send message/i }).click();
    const messageCard = page.locator("article").filter({ hasText: chatMessage });
    await expect(messageCard.getByText("Sending")).toBeHidden();
    await expect(messageCard.getByText(/^\d+:\d{2}$/)).toBeVisible();
    await messageCard.getByRole("button", { name: "Open sample-brief.pdf" }).scrollIntoViewIfNeeded();
    await expect(messageCard.getByText(/PDF document .* 2 pages/)).toBeVisible({ timeout: 30_000 });
    found.push(...(await violations(page, "chat message with attachments")));

    // The viewer, on a photo and on the PDF (its zoom bar), with the other files as thumbs.
    await messageCard.getByRole("button", { name: "Open sample-photo.png" }).click();
    const viewer = page.getByRole("dialog");
    await expect(viewer).toHaveAccessibleName("sample-photo.png, 1 of 5");
    found.push(...(await violations(page, "attachment viewer on a photo")));
    await viewer.getByRole("button", { name: "Show sample-brief.pdf" }).click();
    await expect(viewer).toHaveAccessibleName("sample-brief.pdf, 3 of 5");
    await expect(viewer.getByRole("button", { name: "Zoom in" })).toBeVisible();
    found.push(...(await violations(page, "attachment viewer on a PDF")));
    await viewer.getByRole("button", { name: "Show sample-tasks.csv" }).click();
    await expect(viewer.getByRole("table")).toBeVisible();
    found.push(...(await violations(page, "attachment viewer on a CSV file")));

    expect(found).toEqual([]);
  });
}

// Someone who controls the computer by voice says the word they read, so a button's name has to have it (#751).
test("a task's priority button has no WCAG A/AA violations, whichever the priority", async ({ page, isMobile }) => {
  await signUpAndLogIn(page, "A11y priorities");
  const found: string[] = [];
  for (const priority of PRIORITIES) {
    const word = priorityLabels[priority];
    const { id } = (await (await page.request.post("/api/tasks", { data: { title: `${word} task`, priority } })).json()) as { id: string };
    await page.goto(`/tasks/${id}`);
    await expect(page.getByLabel("Title")).toHaveValue(`${word} task`);
    await expect(page.getByRole("button", { name: `Priority: ${word}` })).toBeVisible();
    await expect(page.getByRole("region", { name: "Activity" })).toContainText("created the task");
    found.push(...(await violations(page, `a task's page (${word})`)));
  }

  // The New task pop-up names the same button the same way.
  await page.goto("/tasks");
  if (isMobile) await plusTab(page).click();
  else await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "New task", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("button", { name: "Priority: No priority" }).click();
  await page.getByRole("option", { name: "Medium" }).click();
  await expect(dialog.getByRole("button", { name: "Priority: Medium" })).toBeVisible();
  found.push(...(await violations(page, "the New task pop-up (Medium)")));
  expect(found).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`files on tasks and notes have no WCAG A/AA violations (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    const fixture = (name: string) => path.join(process.cwd(), "tests", "fixtures", name);
    await signUpAndLogIn(page, "A11y files");
    await page.evaluate((value) => localStorage.setItem("ai-multi-theme", value), theme);
    const { id } = (await (await page.request.post("/api/tasks", { data: { title: uniqueName("A11y files") } })).json()) as { id: string };

    const found: string[] = [];
    await page.goto(`/tasks/${id}`);
    await expect(page.getByLabel("Title")).toBeEditable();
    const files = page.getByRole("region", { name: "Attachments" });
    await files.locator('input[type="file"]').setInputFiles(["sample-photo.png", "sample-clip.webm", "sample-notes.docx", "sample-tasks.csv"].map(fixture));
    await expect(files.getByRole("button", { name: "Open sample-tasks.csv" })).toBeEnabled();
    await expect(files.getByText(/^\d+:\d{2}$/)).toBeVisible();
    found.push(...(await violations(page, "a task with files")));
    await files.getByRole("button", { name: "More actions for sample-photo.png" }).click();
    await expect(page.getByRole("menuitem", { name: "Remove from this device" })).toBeVisible();
    // An open menu hides the page behind it from assistive tech, so only the menu is scanned.
    found.push(...(await violations(page, "a file's menu", '[role="menu"]')));
    await page.keyboard.press("Escape");
    await files.getByRole("button", { name: "About attachments" }).click();
    await expect(page.getByText("Files go to every device of everyone who can see this")).toBeVisible();
    found.push(...(await violations(page, "how attachments work")));

    // As if the browser had cleared the site's files, with nobody else to get them from.
    await page.goto("about:blank");
    await page.goto("/privacy");
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
    });
    await page.goto(`/tasks/${id}`);
    await expect(files.getByText("This file is gone: no device has it any more")).toHaveCount(4);
    found.push(...(await violations(page, "files that aren't here")));

    const note = (await (await page.request.post("/api/notes", { data: { title: "A note with a file", content: "Some text" } })).json()) as { id: string };
    await page.goto(`/notes?openNote=${note.id}&focus=content`);
    await pick(page, "sample-photo.png");
    await expect(files.getByRole("button", { name: "Open sample-photo.png" })).toBeEnabled();
    found.push(...(await violations(page, "a note with a photo")));

    expect(found).toEqual([]);
  });
}
