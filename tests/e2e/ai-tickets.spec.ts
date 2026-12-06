import { expect, test, type Locator, type Page } from "@playwright/test";
import { AI_NOTICE_VERSION } from "../../src/lib/ai/notice";
import { leaveAiBox, queryDatabase, signUpAndLogIn, uniqueName } from "./helpers";

// Tickets the AI writes (#433), on computers and phones. The card sums a ticket up and opens it as
// a draft with every section, where the person changes, renames, removes and adds sections before
// they apply it; Apply creates the task with the description as it is then. A task's page shows the
// sections formatted: each folds, edits with its own title, ticks its checklist, and goes with the
// bin, with Undo. Every task the AI creates ends with its estimate, which becomes the person's once
// they change it, so a plain task opens as a draft too; a subtask of a task without one gets none.
// Work over 2 days comes with subtasks that split it, unticked, each with its own estimate (#434).
// A message cut short after the model wrote a ticket keeps it on the card, not the planner (#632).
// A ticket written in reply to an offer quotes the message that described it, then the reply (#643).
// On a computer the draft is a column beside the chat, which stays in use (#551); on a phone it fills
// the screen. On a slow device, typing over a task's title or description as its page starts
// replaces the old text (#669).
// The server's fake model (src/lib/ai/providers/fake.ts) calls every tool a message names, with the
// JSON after each name; with "[cut short]" in the message, the request after the tools fails.

const messageBox = (page: Page) => page.getByRole("textbox", { name: "Message the AI" });

/** A new task's draft: a sheet on a phone; on a computer, a column beside the chat (#551). */
const draftOf = (page: Page, isMobile: boolean, title: string) => page.getByRole(isMobile ? "dialog" : "complementary", { name: title });

/** Types a question and sends it with the button: on a touch screen Enter starts a new line (#303). */
async function ask(page: Page, question: string) {
  await messageBox(page).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** A message the fake model reads as these tool calls, in order. */
const calls = (...named: Array<[string, Record<string, unknown>]>) => named.map(([name, args]) => `${name} ${JSON.stringify(args)}`).join(" ");

async function signedInWithTheNotice(page: Page, label: string) {
  await signUpAndLogIn(page, label);
  expect((await page.request.post("/api/agent/notice", { data: { version: AI_NOTICE_VERSION } })).status()).toBe(200);
}

/** Clicks the button and waits for the save it starts: `PATCH` to a URL ending in `path`. */
async function saving(page: Page, path: RegExp, click: () => Promise<void>) {
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && path.test(new URL(response.url()).pathname));
  await click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(200);
}

/** The section's title, as the button that folds it. */
const fold = (scope: Locator, title: string) => scope.getByRole("button", { name: new RegExp(`^${title}( \\d+ of \\d+)?$`) });

/** The sections' titles, in order. */
const headings = (scope: Locator, level: 2 | 3) => scope.locator("section").getByRole("heading", { level });

const ticket = {
  summary: "Let people download their tasks as a CSV file from the Tasks page.",
  background: ["The person asked for a CSV export."],
  acceptanceCriteria: ["The Tasks page has an Export button", "The file has a column for each field", "A test downloads the file"],
  outOfScope: ["Importing tasks from a CSV file"],
  openQuestions: ["Should done tasks be in the file?", "Should the export follow the filters?"],
  estimate: { size: "1 day", reason: "A button, the file's columns and a test." },
};

test("a ticket: the card sums it up, the draft changes it, and Apply creates the task with every section", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(90_000);
  await signedInWithTheNotice(page, "E2E tickets");
  const title = uniqueName("E2E Export tasks as CSV");
  const request = `Write a ticket for a CSV export. ${calls(["create_ticket", { title, ...ticket }])}`;

  await page.goto("/ai");
  await ask(page, request);
  await expect(page.getByRole("region", { name: "Conversation" })).toContainText(`Proposed: New task written as a ticket "${title}"`);

  // The card: the ticket's summary and what it holds, and the draft to open, never the Markdown.
  const card = page.getByRole("region", { name: "Changes to apply" });
  const box = card.getByRole("checkbox", { name: `New task ${title}` });
  await expect(box).toBeChecked();
  await expect(box).toHaveAccessibleName(new RegExp(`${ticket.summary} 3 acceptance criteria · 2 open questions`));
  await expect(card).not.toContainText("##");
  await expect(card.getByRole("button", { name: `Show details of ${title}` })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`ticket-card-${isMobile ? "phone" : "desktop"}.png`) });

  // The draft: every section in order, the person's own words folded at the end.
  await card.getByRole("button", { name: `Open draft of ${title}` }).click();
  const draft = draftOf(page, isMobile, title);
  await expect(draft).toBeVisible();
  await expect(draft).toContainText("Draft ticket · not created until you apply");
  await expect(headings(draft, 3)).toHaveText(["Summary", "Background", "Acceptance criteria 0 of 3", "Out of scope", "Open questions", "Estimate", "Original request"]);
  // The estimate is the AI's, with its reason (#434).
  await expect(draft.locator("p", { hasText: "AI estimate" })).toHaveText("1 day · AI estimate A button, the file's columns and a test.");
  await expect(fold(draft, "Original request")).toHaveAttribute("aria-expanded", "false");
  await expect(draft.getByText("Write a ticket for a CSV export.")).toHaveCount(0);
  await fold(draft, "Original request").click();
  await expect(draft.getByText(/^Write a ticket for a CSV export\./)).toBeVisible();
  // A phone's draft fills the screen; a computer's is a column at the right, beside the conversation,
  // in the list of chats' place (#551).
  if (isMobile) expect((await draft.boundingBox())!.width).toBeCloseTo(page.viewportSize()!.width, 0);
  else {
    const [chat, column] = [(await page.getByRole("region", { name: "Conversation" }).boundingBox())!, (await draft.boundingBox())!];
    expect(column.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
    expect(column.x + column.width).toBeCloseTo(page.viewportSize()!.width, 0);
    await expect(page.locator("#ai-chats")).toBeHidden();
  }
  await page.screenshot({ path: testInfo.outputPath(`ticket-draft-${isMobile ? "phone" : "desktop"}.png`) });

  // Change the summary's text.
  const editor = draft.getByRole("group", { name: /^(Editing |New section)/ });
  const summary = "Let people download every task they can see as a CSV file.";
  await draft.getByRole("button", { name: "Edit Summary" }).click();
  await expect(editor.getByRole("textbox", { name: "Section text" })).toBeFocused();
  await editor.getByRole("textbox", { name: "Section text" }).fill(summary);
  await saving(page, /\/draft$/, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(editor).toHaveCount(0);
  await expect(draft.getByText(summary)).toBeVisible();

  // Rename a section.
  await draft.getByRole("button", { name: "Edit Out of scope" }).click();
  await expect(draft.getByRole("group", { name: "Editing Out of scope" })).toBeVisible();
  await editor.getByRole("textbox", { name: "Section title" }).fill("Not in this ticket");
  await saving(page, /\/draft$/, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(fold(draft, "Not in this ticket")).toBeVisible();
  await expect(fold(draft, "Out of scope")).toHaveCount(0);

  // Remove one, with the bin at the editor's top right.
  await draft.getByRole("button", { name: "Edit Background" }).click();
  const bin = editor.getByRole("button", { name: "Remove Background" });
  const [binBox, editorBox] = [(await bin.boundingBox())!, (await editor.boundingBox())!];
  expect(editorBox.x + editorBox.width - (binBox.x + binBox.width)).toBeLessThan(16);
  expect(binBox.y - editorBox.y).toBeLessThan(16);
  await saving(page, /\/draft$/, () => bin.click());
  await expect(page.getByText("Section removed")).toBeVisible();
  await expect(fold(draft, "Background")).toHaveCount(0);

  // Add a Cost section, with a list.
  await draft.getByRole("button", { name: "Add a section" }).click();
  await expect(editor.getByRole("textbox", { name: "Section title" })).toBeFocused();
  await editor.getByRole("textbox", { name: "Section title" }).fill("Cost");
  await editor.getByRole("textbox", { name: "Section text" }).fill("- Down payment: $2,000\n- Monthly cost: $40");
  await saving(page, /\/draft$/, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(headings(draft, 3)).toHaveText(["Summary", "Acceptance criteria 0 of 3", "Not in this ticket", "Open questions", "Estimate", "Original request", "Cost"]);
  await expect(draft.getByRole("listitem").filter({ hasText: "Monthly cost: $40" })).toBeVisible();

  // Changing the estimate makes it the person's: the AI's mark goes (#434).
  await draft.getByRole("button", { name: "Edit Estimate" }).click();
  const estimateText = editor.getByRole("textbox", { name: "Section text" });
  await expect(estimateText).toHaveValue("**1 day** · AI estimate\nA button, the file's columns and a test.");
  await estimateText.fill("**2 days** · AI estimate\nA button, the file's columns and a test.");
  await saving(page, /\/draft$/, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(draft.locator("p", { hasText: "2 days" })).toHaveText("2 days A button, the file's columns and a test.");
  await expect(draft.getByText("AI estimate")).toHaveCount(0);

  // The changes are kept with the proposal; nothing is created yet.
  const { rows } = await queryDatabase<{ description: string }>(`SELECT steps -> 0 ->> 'description' AS description FROM "AgentProposal" WHERE steps -> 0 ->> 'title' = $1`, [title]);
  expect(rows).toHaveLength(1);
  const description = rows[0].description;
  expect(description).toContain(`## Summary\n\n${summary}\n\n## Acceptance criteria\n\n- [ ] The Tasks page has an Export button`);
  expect(description).toContain("## Not in this ticket\n\n- Importing tasks from a CSV file");
  expect(description).toContain("## Estimate\n\n**2 days**\nA button, the file's columns and a test.\n\n## Original request");
  expect(description).toMatch(/## Cost\n\n- Down payment: \$2,000\n- Monthly cost: \$40$/);
  expect(description).not.toContain("## Background");
  expect((await queryDatabase(`SELECT id FROM "Task" WHERE title = $1`, [title])).rows).toEqual([]);

  // Back to the card, which sums up the changed ticket; on a computer, the list of chats comes back.
  await draft.getByRole("button", { name: isMobile ? "Back to the chat" : "Back to the card" }).last().click();
  await expect(draft).toBeHidden();
  await expect(box).toHaveAccessibleName(new RegExp(`${summary} 3 acceptance criteria · 2 open questions`));
  if (!isMobile) await expect(page.locator("#ai-chats")).toBeVisible();

  // Apply creates the task with the description as the draft left it.
  await card.getByRole("button", { name: "Apply all 1" }).click();
  const applied = page.getByRole("region", { name: "Applied changes" });
  await expect(applied).toContainText("Applied 1 change");
  const created = await queryDatabase<{ id: string; description: string }>(`SELECT id, description FROM "Task" WHERE title = $1`, [title]);
  expect(created.rows).toEqual([{ id: expect.any(String), description }]);

  // The task's page shows every section.
  await applied.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${created.rows[0].id}$`));
  const main = page.locator("#main-content");
  await expect(main.getByText(summary)).toBeVisible();
  const sections = ["Summary", "Acceptance criteria 0 of 3", "Not in this ticket", "Open questions", "Estimate", "Original request", "Cost"];
  for (const section of sections) await expect(main.getByRole("heading", { level: 2, name: section, exact: true })).toBeVisible();
  // In that order, before the page's own sections such as Sub-tasks.
  const pageHeadings = await headings(main, 2).allTextContents();
  expect(pageHeadings.slice(0, sections.length)).toEqual(sections);
  await expect(fold(main, "Original request")).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({ path: testInfo.outputPath(`ticket-task-page-${isMobile ? "phone" : "desktop"}.png`), fullPage: true });
});

test("a message cut short after the AI wrote a ticket keeps it on the card and says more may have been coming, instead of the planner (#632)", async ({ page, isMobile }, testInfo) => {
  await signedInWithTheNotice(page, "E2E cut short");
  const title = uniqueName("E2E Show how much code AI wrote");

  // The fake model writes the ticket, then the request for its closing words fails like an outage.
  await page.goto("/ai");
  await ask(page, `[cut short] Write tickets for these ideas. ${calls(["create_ticket", { title, ...ticket }])}`);
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByText(/^I was cut off before I could finish, so this may not be everything you asked for\./)).toBeVisible();
  const card = page.getByRole("region", { name: "Changes to apply" });
  await expect(card.getByRole("checkbox", { name: `New task ${title}` })).toBeChecked();
  await expect(conversation.getByText("Your planner answered this one instead of the AI.")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`cut-short-card-${isMobile ? "phone" : "desktop"}.png`) });

  // The ticket applies like any other.
  await card.getByRole("button", { name: "Apply all 1" }).click();
  await expect(page.getByRole("region", { name: "Applied changes" })).toContainText("Applied 1 change");
  expect((await queryDatabase(`SELECT id FROM "Task" WHERE title = $1`, [title])).rows).toHaveLength(1);
});

test("a ticket written in reply to an offer quotes the message that described the work, then the reply (#643)", async ({ page, isMobile }, testInfo) => {
  await signedInWithTheNotice(page, "E2E ticket reply");
  const title = uniqueName("E2E Offline mode");
  const described = "Perhaps I could add an offline mode to the app. Would it be doable?";

  await page.goto("/ai");
  await ask(page, described);
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByText(`You asked: ${described}`)).toBeVisible();

  // The reply names none of the work, so the model copies a few words of the message that did.
  await ask(page, `create a task ${calls(["create_ticket", { title, ...ticket, describedIn: "an offline mode" }])}`);
  await expect(conversation).toContainText(`Proposed: New task written as a ticket "${title}"`);
  await page.getByRole("region", { name: "Changes to apply" }).getByRole("button", { name: `Open draft of ${title}` }).click();
  const draft = draftOf(page, isMobile, title);
  await fold(draft, "Original request").click();
  const quotes = draft.locator("blockquote");
  await expect(quotes).toHaveCount(2);
  await expect(quotes.first()).toHaveText(described);
  await expect(quotes.last()).toContainText("create a task create_ticket");
  await quotes.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`ticket-reply-quotes-${isMobile ? "phone" : "desktop"}.png`) });
});

test("work over 2 days: the subtasks that split it start unticked, and only the ones the person ticks are created (#434)", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(60_000);
  await signedInWithTheNotice(page, "E2E ticket split");
  const title = uniqueName("E2E Add two-step sign-in");
  const split = [
    { title: "Set up an authenticator app", size: "2 days", reason: "Pairing an app with the account, and its tests." },
    { title: "Ask for the code at sign-in", size: "1 day", reason: "One more step at sign-in, and its tests." },
    { title: "Recovery codes", size: "1 day", reason: "Codes to keep, and signing in with one." },
  ];
  const titles = split.map((subtask) => subtask.title);
  const big = {
    title,
    summary: "Ask for a code from an authenticator app at sign-in.",
    acceptanceCriteria: ["A person can turn on two-step sign-in", "Sign-in asks for the code"],
    estimate: { size: "1 week", reason: "An app to set up, a code at sign-in, recovery codes, and tests for each." },
    split,
  };
  await page.goto("/ai");
  await ask(page, `Write a ticket for two-step sign-in. ${calls(["create_ticket", big])}`);
  await expect(page.getByRole("region", { name: "Conversation" })).toContainText(`Proposed: New task written as a ticket "${title}", and 3 subtasks that split it`);

  // The ticket is ticked; the subtasks it suggests aren't, under it.
  const card = page.getByRole("region", { name: "Changes to apply" });
  await expect(card.getByRole("checkbox", { name: `New task ${title}` })).toBeChecked();
  for (const subtask of titles) await expect(card.getByRole("checkbox", { name: `Suggested subtask ${subtask} Personal · Under ${title}` })).not.toBeChecked();
  await expect(card).toContainText("1 of 4 selected");
  await page.screenshot({ path: testInfo.outputPath(`ticket-split-${isMobile ? "phone" : "desktop"}.png`) });

  // The draft says why.
  await card.getByRole("button", { name: `Open draft of ${title}` }).click();
  const draft = draftOf(page, isMobile, title);
  await expect(draft.locator("p", { hasText: "AI estimate" })).toHaveText("1 week · AI estimate An app to set up, a code at sign-in, recovery codes, and tests for each.");
  await expect(draft.getByText("More than 2 days of work: worth splitting into subtasks.")).toBeVisible();
  await draft.getByRole("button", { name: isMobile ? "Back to the chat" : "Back to the card" }).last().click();
  await expect(draft).toBeHidden();

  // Each subtask has an estimate of its own, of 2 days or less, so it opens as a draft too, with no advice to split it.
  await card.getByRole("button", { name: `Open draft of ${titles[2]}` }).click();
  const subtaskDraft = draftOf(page, isMobile, titles[2]);
  await expect(subtaskDraft).toContainText("Draft task · not created until you apply");
  await expect(subtaskDraft.locator("p", { hasText: "AI estimate" })).toHaveText(`1 day · AI estimate ${split[2].reason}`);
  await expect(subtaskDraft.getByText("worth splitting")).toHaveCount(0);
  await subtaskDraft.getByRole("button", { name: isMobile ? "Back to the chat" : "Back to the card" }).last().click();
  await expect(subtaskDraft).toBeHidden();

  // Tick one, and only it is created, under the ticket's task.
  await card.getByRole("checkbox", { name: `Suggested subtask ${titles[2]}` }).check();
  await card.getByRole("button", { name: "Apply 2 of 4" }).click();
  const applied = page.getByRole("region", { name: "Applied changes" });
  await expect(applied).toContainText("Applied 2 of 4 changes");
  await expect(applied).toContainText(`Left out: ${titles[0]}, ${titles[1]}`);
  const created = await queryDatabase<{ title: string; parent: string | null; description: string }>(
    // Both are created in one transaction, so the parent comes first by having none, not by time.
    `SELECT t.title, p.title AS parent, t.description FROM "Task" t LEFT JOIN "Task" p ON p.id = t."parentId" WHERE t.title = $1 OR p.title = $1 ORDER BY t."parentId" NULLS FIRST`,
    [title],
  );
  expect(created.rows).toEqual([
    { title, parent: null, description: expect.stringContaining("More than 2 days of work: worth splitting into subtasks.") },
    { title: titles[2], parent: title, description: `## Estimate\n\n**1 day** · AI estimate\n${split[2].reason}` },
  ]);
});

test("a plain task: the AI's estimate follows its details and opens it as a draft; a subtask of a task without an estimate gets none (#434)", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(60_000);
  await signedInWithTheNotice(page, "E2E task estimate");
  const title = uniqueName("E2E Call the plumber");
  const parent = uniqueName("E2E Buy plants");
  const subtask = uniqueName("E2E Compare prices");
  expect((await page.request.post("/api/tasks", { data: { title: parent } })).status()).toBe(201);
  const estimate = "## Estimate\n\n**15 min** · AI estimate\nOne call to book a visit.";

  await page.goto("/ai");
  await ask(
    page,
    calls(
      ["create_task", { title, description: "The kitchen sink leaks.", estimate: { size: "15 min", reason: "One call to book a visit." } }],
      ["create_task", { title: subtask, parent, estimate: { size: "1 h", reason: "A visit to the nursery." } }],
    ),
  );
  // The model hears why the subtask's estimate was left out.
  await expect(page.getByRole("region", { name: "Conversation" })).toContainText("Its estimate was left out: a subtask gets one only when its parent has one.");

  // The card shows the task's details, never its estimate, and the draft to open; the subtask has neither.
  const card = page.getByRole("region", { name: "Changes to apply" });
  await expect(card.getByRole("checkbox", { name: `New task ${title}` })).toHaveAccessibleName(/The kitchen sink leaks\./);
  await expect(card).not.toContainText("AI estimate");
  await expect(card).not.toContainText("##");
  await expect(card.getByRole("checkbox", { name: `New subtask ${subtask} Personal · Under ${parent}` })).toBeChecked();
  await expect(card.getByRole("button", { name: `Open draft of ${subtask}` })).toHaveCount(0);
  await expect(card.getByRole("button", { name: `Show details of ${subtask}` })).toHaveCount(0);

  // The draft: the details first, then the AI's estimate.
  await card.getByRole("button", { name: `Open draft of ${title}` }).click();
  const draft = draftOf(page, isMobile, title);
  await expect(draft).toContainText("Draft task · not created until you apply");
  await expect(draft.getByRole("textbox", { name: "Description" })).toHaveValue("The kitchen sink leaks.");
  await expect(headings(draft, 3)).toHaveText(["Estimate"]);
  await expect(draft.locator("p", { hasText: "AI estimate" })).toHaveText("15 min · AI estimate One call to book a visit.");
  await page.screenshot({ path: testInfo.outputPath(`task-draft-${isMobile ? "phone" : "desktop"}.png`) });
  await draft.getByRole("button", { name: isMobile ? "Back to the chat" : "Back to the card" }).last().click();
  await expect(draft).toBeHidden();

  // Apply creates both: the task with its estimate, the subtask without one.
  await card.getByRole("button", { name: "Apply all 2" }).click();
  await expect(page.getByRole("region", { name: "Applied changes" })).toContainText("Applied 2 changes");
  const stored = async (name: string) =>
    (
      await queryDatabase<{ parent: string | null; description: string | null }>(
        `SELECT p.title AS parent, t.description FROM "Task" t LEFT JOIN "Task" p ON p.id = t."parentId" WHERE t.title = $1`,
        [name],
      )
    ).rows;
  expect(await stored(title)).toEqual([{ parent: null, description: `The kitchen sink leaks.\n\n${estimate}` }]);
  expect(await stored(subtask)).toEqual([{ parent, description: null }]);

  // The list shows the task's details, not its estimate.
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name: title, exact: true })).toHaveAccessibleDescription("The kitchen sink leaks.");
});

test("on a computer the draft is a column beside the chat, which stays in use; one draft shows at a time, and Escape, Apply and Cancel close it (#551)", async ({
  page,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, "A phone's draft fills the screen, as the first test shows.");
  test.setTimeout(60_000);
  await signedInWithTheNotice(page, "E2E draft column");
  const [first, second] = [uniqueName("E2E Book the venue"), uniqueName("E2E Send the invitations")];
  await page.goto("/ai");
  await ask(
    page,
    calls(
      ["create_task", { title: first, estimate: { size: "1 h", reason: "Two calls and a booking form." } }],
      ["create_task", { title: second, estimate: { size: "30 min", reason: "One email to everyone." } }],
    ),
  );
  const card = page.getByRole("region", { name: "Changes to apply" });
  const chats = page.locator("#ai-chats");
  await expect(card).toContainText("2 of 2 selected");
  await expect(chats).toBeVisible();

  // The draft opens at the right, as wide as design 2C's 520 px at this size, in the list of chats' place.
  await card.getByRole("button", { name: `Open draft of ${first}` }).click();
  const draft = page.getByRole("complementary", { name: first });
  await expect(draft).toContainText("Draft task · not created until you apply");
  await expect(chats).toBeHidden();
  const [chat, column] = [(await page.getByRole("region", { name: "Conversation" }).boundingBox())!, (await draft.boundingBox())!];
  expect(column.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
  expect(column.width).toBeCloseTo(520, 0);
  await page.screenshot({ path: testInfo.outputPath("draft-column-desktop.png") });

  // Nothing covers the chat: the card's boxes tick, and the message box takes a click and typing.
  const secondBox = card.getByRole("checkbox", { name: `New task ${second}` });
  await secondBox.uncheck();
  await expect(card).toContainText("1 of 2 selected");
  await secondBox.check();
  await messageBox(page).click();
  await messageBox(page).pressSequentially("Still here");
  await expect(messageBox(page)).toHaveValue("Still here");
  await messageBox(page).fill("");

  // Another draft takes its place.
  await card.getByRole("button", { name: `Open draft of ${second}` }).click();
  await expect(page.getByRole("complementary", { name: second })).toContainText("30 min");
  await expect(draft).toHaveCount(0);

  // With the keyboard: Enter on Open draft moves it into the draft, and Escape closes the draft and
  // gives it back to Open draft. The list of chats comes back.
  await leaveAiBox(page);
  const open = card.getByRole("button", { name: `Open draft of ${first}` });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(draft).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(draft).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(chats).toBeVisible();

  // Apply closes the draft that's open.
  await open.click();
  await expect(draft).toBeVisible();
  await card.getByRole("button", { name: "Apply all 2" }).click();
  await expect(page.getByRole("region", { name: "Applied changes" })).toContainText("Applied 2 changes");
  await expect(draft).toHaveCount(0);
  await expect(chats).toBeVisible();

  // So does Cancel, which the draft no longer covers. The applied card is no longer "Changes to
  // apply", so `card` is the new one.
  const third = uniqueName("E2E Order the cake");
  await ask(page, calls(["create_task", { title: third, estimate: { size: "15 min", reason: "One order online." } }]));
  await card.getByRole("button", { name: `Open draft of ${third}` }).click();
  const thirdDraft = page.getByRole("complementary", { name: third });
  await expect(thirdDraft).toContainText("15 min");
  await expect(chats).toBeHidden();
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Conversation" }).getByText("Cancelled. Nothing was changed.")).toBeVisible();
  await expect(thirdDraft).toHaveCount(0);
  await expect(chats).toBeVisible();
});

test("a task's page: sections fold, edit with their titles, tick, go with the bin and come back with Undo", async ({ page, isMobile }, testInfo) => {
  await signUpAndLogIn(page, "E2E task sections");
  const title = uniqueName("E2E Move house");
  const response = await page.request.post("/api/tasks", {
    data: {
      title,
      description: "## Summary\n\nPlan the move.\n\n## Checklist\n\n- [ ] Book the van\n- [ ] Pack the kitchen\n\n## Cost\n\n- Down payment: $500\n- Monthly cost: $40",
    },
  });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  const stored = async () => (await queryDatabase<{ description: string }>(`SELECT description FROM "Task" WHERE id = $1`, [id])).rows[0].description;
  const taskPath = new RegExp(`^/api/tasks/${id}$`);

  // In the list, the summary, not the Markdown.
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name: title, exact: true })).toHaveAccessibleDescription("Plan the move.");

  await page.goto(`/tasks/${id}`);
  const main = page.locator("#main-content");
  await expect(fold(main, "Checklist")).toHaveText("Checklist 0 of 2");

  // The arrow folds a section and opens it again.
  await fold(main, "Summary").click();
  await expect(fold(main, "Summary")).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByText("Plan the move.")).toHaveCount(0);
  await fold(main, "Summary").click();
  await expect(fold(main, "Summary")).toHaveAttribute("aria-expanded", "true");
  await expect(main.getByText("Plan the move.")).toBeVisible();

  // A checklist box ticks, and stays ticked.
  await saving(page, taskPath, () => main.getByRole("checkbox", { name: "Book the van" }).check());
  await expect(fold(main, "Checklist")).toHaveText("Checklist 1 of 2");
  await page.reload();
  await expect(main.getByRole("checkbox", { name: "Book the van" })).toBeChecked();
  await expect(main.getByRole("checkbox", { name: "Pack the kitchen" })).not.toBeChecked();

  // The pencil edits the section's title and text; Escape leaves it as it was.
  const editor = main.getByRole("group", { name: /^(Editing |New section)/ });
  await main.getByRole("button", { name: "Edit Summary" }).click();
  await editor.getByRole("textbox", { name: "Section text" }).fill("Something else");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(main.getByText("Plan the move.")).toBeVisible();
  // The keyboard is back on the pencil (on a computer, in the AI's box: #609), and the page stayed
  // (Escape elsewhere goes back to the list).
  await expect(isMobile ? main.getByRole("button", { name: "Edit Summary" }) : page.getByRole("textbox", { name: "Ask AI Multi" })).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));

  await main.getByRole("button", { name: "Edit Cost" }).click();
  await editor.getByRole("textbox", { name: "Section title" }).fill("Costs");
  await page.screenshot({ path: testInfo.outputPath(`task-section-editor-${isMobile ? "phone" : "desktop"}.png`) });
  await saving(page, taskPath, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(fold(main, "Costs")).toBeVisible();

  // The bin removes it; Undo brings it back.
  await main.getByRole("button", { name: "Edit Costs" }).click();
  await saving(page, taskPath, () => editor.getByRole("button", { name: "Remove Costs" }).click());
  await expect(fold(main, "Costs")).toHaveCount(0);
  await saving(page, taskPath, () => page.getByRole("button", { name: "Undo" }).click());
  await expect(fold(main, "Costs")).toBeVisible();

  // A new section needs a title; then it's added at the end, formatted.
  await main.getByRole("button", { name: "Add a section" }).click();
  await editor.getByRole("textbox", { name: "Section text" }).fill("Call the landlord **first**.");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByText("Give the section a title.")).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "Section title" })).toHaveAttribute("aria-invalid", "true");
  await editor.getByRole("textbox", { name: "Section title" }).fill("Notes");
  await saving(page, taskPath, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(main.locator("strong", { hasText: "first" })).toBeVisible();

  expect(await stored()).toBe(
    "## Summary\n\nPlan the move.\n\n## Checklist\n\n- [x] Book the van\n- [ ] Pack the kitchen\n\n## Costs\n\n- Down payment: $500\n- Monthly cost: $40\n\n## Notes\n\nCall the landlord **first**.",
  );
});

test("a plain description stays the text field it was, and can get sections too", async ({ page }) => {
  await signUpAndLogIn(page, "E2E plain description");
  const title = uniqueName("E2E Renew the passport");
  const response = await page.request.post("/api/tasks", { data: { title, description: "Bring the old one." } });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  const taskPath = new RegExp(`^/api/tasks/${id}$`);

  await page.goto(`/tasks/${id}`);
  const main = page.locator("#main-content");
  const field = main.getByRole("textbox", { name: "Description" });
  await expect(field).toHaveValue("Bring the old one.");
  await expect(main.getByTitle("Edit the section")).toHaveCount(0);
  await field.fill("Bring the old one and two photos.");
  await saving(page, taskPath, () => field.blur());

  await main.getByRole("button", { name: "Add a section" }).click();
  const editor = main.getByRole("group", { name: "New section" });
  await editor.getByRole("textbox", { name: "Section title" }).fill("Cost");
  await editor.getByRole("textbox", { name: "Section text" }).fill("Fee: to be decided");
  await saving(page, taskPath, () => editor.getByRole("button", { name: "Save" }).click());
  await expect(field).toHaveValue("Bring the old one and two photos.");
  await expect(fold(main, "Cost")).toBeVisible();
  const { rows } = await queryDatabase<{ description: string }>(`SELECT description FROM "Task" WHERE id = $1`, [id]);
  expect(rows[0].description).toBe("Bring the old one and two photos.\n\n## Cost\n\nFee: to be decided");
});

test("on a slow phone or computer, typing over a task's title or description as its page starts replaces the old text (#669)", async ({ page }) => {
  await signUpAndLogIn(page, "E2E slow device");
  const title = uniqueName("E2E Renew the passport");
  const response = await page.request.post("/api/tasks", { data: { title, description: "Bring the old one." } });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  const taskPath = new RegExp(`^/api/tasks/${id}$`);

  // Six times slower, as DevTools' "6x slowdown": the server's HTML shows the page well before React has taken it over.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });

  // fill() selects the field's text, then types over it. React took the field over in between, which rewrote its text and
  // put the caret at the start, so the new words went in front of the old ones.
  const main = page.locator("#main-content");
  for (const [name, typed] of [
    ["Description", "Bring the old one and two photos."],
    ["Title", `${title} and two photos`],
  ]) {
    await page.goto(`/tasks/${id}`);
    const field = main.getByRole("textbox", { name, exact: true });
    await field.fill(typed);
    await expect(field).toHaveValue(typed);
    await saving(page, taskPath, () => field.blur());
  }
  await page.reload();
  await expect(main.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(`${title} and two photos`);
  await expect(main.getByRole("textbox", { name: "Description", exact: true })).toHaveValue("Bring the old one and two photos.");
});
