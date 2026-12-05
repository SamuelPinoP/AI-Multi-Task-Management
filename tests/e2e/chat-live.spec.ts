import "dotenv/config";
import { expect, test, type Request } from "@playwright/test";
import { Pool } from "pg";
import { signUpAndLogIn, uniqueName } from "./helpers";

test("a teammate's message appears in an open chat without reloading", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);

  await signUpAndLogIn(page, "E2E chat owner");
  const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("E2E live chat") } })).json()) as {
    id: string;
  };

  const teammateContext = await browser.newContext({ baseURL });
  const teammate = await teammateContext.newPage();
  const { email: teammateEmail } = await signUpAndLogIn(teammate, "E2E chat teammate");
  expect(
    (await page.request.post(`/api/projects/${project.id}/invitations`, { data: { email: teammateEmail, role: "EDITOR" } })).status(),
  ).toBe(201);
  const invitations = (await (await teammate.request.get("/api/project-invitations")).json()) as {
    id: string;
    project: { id: string };
  }[];
  const invitation = invitations.find((item) => item.project.id === project.id)!;
  expect((await teammate.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);

  await page.goto(`/projects/${project.id}/chat`);
  await expect(page.getByPlaceholder("Type here", { exact: true })).toBeVisible();

  const message = uniqueName("Live update from a teammate");
  expect((await teammate.request.post(`/api/projects/${project.id}/comments`, { data: { message } })).status()).toBe(201);

  // The open chat checks every few seconds while visible; no reload.
  await expect(page.getByText(message)).toBeVisible({ timeout: 20_000 });

  // A caller who already has the latest version gets a short "no change" answer.
  const latest = (await (await page.request.get(`/api/projects/${project.id}/comments`)).json()) as { version: string };
  const again = (await (await page.request.get(`/api/projects/${project.id}/comments?version=${encodeURIComponent(latest.version)}`)).json()) as {
    changed: boolean;
    comments?: unknown[];
  };
  expect(again.changed).toBe(false);
  expect(again.comments).toBeUndefined();

  // The activity feed records it as a chat message, not as creating the project.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const actions = await pool.query<{ action: string }>(
      `SELECT action FROM "Activity" WHERE "projectId" = $1 AND message LIKE 'Added a discussion comment%'`,
      [project.id],
    );
    expect(actions.rows.map((row) => row.action)).toEqual(["COMMENTED"]);
  } finally {
    await pool.end();
  }

  await teammateContext.close();
});

test("a quiet open chat checks less and less often, typing brings it back to every 7 seconds, and no check downloads what it has", async ({ page }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E quiet chat");
  const project = (await (await page.request.post("/api/projects", { data: { name: uniqueName("E2E quiet chat") } })).json()) as {
    id: string;
  };
  const earlier = uniqueName("Already in the chat");
  expect((await page.request.post(`/api/projects/${project.id}/comments`, { data: { message: earlier } })).status()).toBe(201);

  // Every check the open chat makes, and whether its answer brought the messages back.
  const isCheck = (request: Request) => request.method() === "GET" && request.url().includes(`/api/projects/${project.id}/comments`);
  let checks = 0;
  let unanswered = 0;
  const downloads: boolean[] = [];
  page.on("request", (request) => {
    if (!isCheck(request)) return;
    checks += 1;
    unanswered += 1;
  });
  page.on("requestfailed", (request) => {
    if (isCheck(request)) unanswered -= 1;
  });
  page.on("response", async (response) => {
    if (!isCheck(response.request())) return;
    downloads.push(Boolean(((await response.json()) as { comments?: unknown[] }).comments));
    unanswered -= 1;
  });

  await page.clock.install();
  await page.goto(`/projects/${project.id}/chat`);
  const box = page.getByPlaceholder("Type here", { exact: true });
  await expect(page.getByText(earlier)).toBeVisible();
  // From here the page's clock moves only when the test moves it, a second at a time, each check answered before the next second.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  async function wait(seconds: number) {
    for (let second = 0; second < seconds; second += 1) {
      await page.clock.runFor(1_000);
      await expect.poll(() => unanswered).toBe(0);
    }
  }

  // Two quiet minutes: checks at about 7, 14, 29, 44, 74 and 104 seconds, where every 7 seconds made 17.
  await wait(120);
  expect(checks).toBeGreaterThanOrEqual(5);
  expect(checks).toBeLessThanOrEqual(7);
  // The chat sent the version of the messages the page brought, so none of them came back again.
  expect(downloads).not.toContain(true);

  // Typing brings the next check within 7 seconds, though the chat was waiting up to 30.
  const beforeTyping = checks;
  await box.fill(uniqueName("Typing a reply"));
  await wait(7);
  await expect.poll(() => checks).toBe(beforeTyping + 1);

  // Sending: the chat works out the version with the new message, so the next check downloads nothing either.
  const reply = uniqueName("A reply");
  await box.fill(reply);
  await box.press("Enter");
  await expect(page.getByRole("article").filter({ hasText: reply }).getByText("You", { exact: true })).toBeVisible();
  const beforeNext = downloads.length;
  await wait(8);
  await expect.poll(() => downloads.length).toBeGreaterThan(beforeNext);
  expect(downloads).not.toContain(true);
});
