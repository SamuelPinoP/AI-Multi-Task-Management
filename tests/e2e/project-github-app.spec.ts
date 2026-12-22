import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { loginToGithub } from "./github-app-stub";
import { continueAsGuest, leaveAiBox, queryDatabase, sessionUserId, signUpAndLogIn, uniqueName } from "./helpers";

// #487: a project's owner and admins connect a GitHub repository, private ones too, through the AI Multi app. GitHub,
// with the pages a person clicks through there, is played by tests/e2e/github-app-stub.ts.

const panel = (page: Page) => page.getByRole("region", { name: "GitHub" });
const connectButton = (page: Page) => panel(page).getByRole("button", { name: "Connect GitHub" });
const picker = (page: Page) => page.getByRole("dialog", { name: "Choose a repository" });

async function newProject(page: Page) {
  const response = await page.request.post("/api/projects", { data: { name: uniqueName("GitHub app") } });
  return ((await response.json()) as { id: string }).id;
}

async function storedConnection(projectId: string) {
  const { rows } = await queryDatabase(`SELECT "githubRepo", "githubInstallationId", "githubRepositoryId" FROM "Project" WHERE id = $1`, [projectId]);
  return rows[0];
}

/** Someone in the project who can't manage it, in a browser of their own. */
async function addEditor(browser: Browser, owner: Page, projectId: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const { email } = await signUpAndLogIn(page, "GitHub app editor");
  expect((await owner.request.post(`/api/projects/${projectId}/invitations`, { data: { email, role: "EDITOR" } })).ok()).toBe(true);
  const [invitation] = (await (await page.request.get("/api/project-invitations")).json()) as { id: string }[];
  expect((await page.request.patch(`/api/project-invitations/${invitation.id}`, { data: { action: "ACCEPT" } })).ok()).toBe(true);
  return page;
}

async function expectAccessible(page: Page, state: string) {
  // Animations change colors, so let the dialogs' finish first.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => undefined))));
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.target.join(" ")}`), state).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${state} fits the screen`).toBeLessThanOrEqual(0);
}

test("an owner connects a private repository they choose on GitHub, everyone sees it, and disconnects it", async ({ page, context, browser }) => {
  await signUpAndLogIn(page, "GitHub app owner");
  const projectId = await newProject(page);
  const editor = await addEditor(browser, page, projectId);
  const github = await loginToGithub(context, {
    repositories: [
      { name: "plans", private: true, pulls: ["Draft the launch plan"], issues: ["Pick a date"] },
      { name: "site", issues: ["Fix the footer"] },
    ],
  });
  // Nothing the browser gets from the app holds one of GitHub's tokens.
  const leaks: string[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/") && /gh[su]_\w{20}/.test(await response.text().catch(() => ""))) leaks.push(response.url());
  });

  await page.goto(`/projects/${projectId}`);
  await connectButton(page).click();
  // GitHub asks who they are, then which repositories the app can open, since it isn't installed yet.
  await page.getByRole("button", { name: "Authorize AI Multi" }).click();
  await page.getByLabel(github.full("plans")).check();
  await page.getByRole("button", { name: "Install" }).click();

  // Back in the project, the picker offers what they chose there and nothing else.
  await expect(picker(page)).toContainText(`You're @${github.login} on GitHub.`);
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
  await expect(picker(page).getByRole("option")).toHaveText([`${github.full("plans")}Private`]);
  await expectAccessible(page, "the picker");
  await picker(page).getByRole("option", { name: github.full("plans") }).click();

  await expect(page.getByText("Repository connected")).toBeVisible();
  await expect(panel(page).getByRole("link", { name: github.full("plans") })).toHaveAttribute("href", `https://github.com/${github.full("plans")}`);
  await expect(panel(page).getByText("Private", { exact: true })).toBeVisible();
  await expect(panel(page).getByRole("link", { name: "#21 Draft the launch plan" })).toBeVisible();
  await expect(panel(page).getByRole("link", { name: "#1 Pick a date" })).toBeVisible();
  await expectAccessible(page, "a connected repository");

  // The rest of the project sees it, without the buttons.
  await editor.goto(`/projects/${projectId}`);
  await expect(panel(editor).getByRole("link", { name: "#1 Pick a date" })).toBeVisible();
  await expect(panel(editor).getByRole("button")).toHaveCount(0);

  // The account keeps the GitHub username. The person's token went back to GitHub, and the app's tokens open this one
  // repository, for reading.
  const { rows } = await queryDatabase(
    `SELECT "githubUsername", (SELECT count(*)::int FROM "GithubRepositoryList" WHERE "userId" = "User".id) AS lists FROM "User" WHERE id = $1`,
    [await sessionUserId(context)],
  );
  expect(rows).toEqual([{ githubUsername: github.login, lists: 0 }]);
  const { personTokens, installationTokens, installation, repositories } = await github.state();
  expect(personTokens).toEqual([]);
  expect(installationTokens.length).toBeGreaterThan(0);
  for (const asked of installationTokens) expect(asked).toEqual({ repository_ids: [repositories[0].id], permissions: { metadata: "read", issues: "read", pull_requests: "read" } });
  expect(leaks).toEqual([]);
  // How the server opens the repository stays on the server.
  expect(await storedConnection(projectId)).toEqual({
    githubRepo: github.full("plans"),
    githubInstallationId: String(installation!.id),
    githubRepositoryId: String(repositories[0].id),
  });
  for (const address of [`/projects/${projectId}`, `/api/projects/${projectId}`, "/api/projects", `/api/projects/${projectId}/github`]) {
    expect(await (await page.request.get(address)).text(), address).not.toContain(String(installation!.id));
  }

  await panel(page).getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog", { name: `Disconnect ${github.full("plans")}?` }).getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Repository disconnected")).toBeVisible();
  await expect(connectButton(page)).toBeVisible();
  expect(await storedConnection(projectId)).toEqual({ githubRepo: null, githubInstallationId: null, githubRepositoryId: null });
  // For the others it goes away as well, as when nothing was ever linked.
  await editor.goto(`/projects/${projectId}`);
  await expect(editor.getByRole("region", { name: "Members" }).filter({ visible: true })).toBeVisible();
  await expect(panel(editor)).toHaveCount(0);
  await editor.context().close();
});

test("with the keyboard, someone who installed the app before picks another repository", async ({ page, context }) => {
  await signUpAndLogIn(page, "GitHub app keys");
  const projectId = await newProject(page);
  const github = await loginToGithub(context, {
    authorized: true,
    installed: ["site", "plans", "a-repository-whose-long-name-does-not-fit-on-the-screen-of-a-phone"],
    repositories: [{ name: "site" }, { name: "plans", private: true }, { name: "a-repository-whose-long-name-does-not-fit-on-the-screen-of-a-phone" }, { name: "secret", private: true }],
  });
  await page.goto(`/projects/${projectId}`);
  await leaveAiBox(page);
  await connectButton(page).focus();
  await page.keyboard.press("Enter");

  // GitHub has nothing to ask, so the next thing they see is the picker, ready for typing.
  const search = picker(page).getByRole("combobox", { name: "Search repositories" });
  await expect(search).toBeFocused();
  await expect(picker(page).getByRole("option")).toHaveCount(3);
  await expectAccessible(page, "a long list");
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(connectButton(page)).toBeVisible();

  await leaveAiBox(page);
  await connectButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(picker(page).getByRole("option")).toHaveCount(3);
  await expect(search).toBeFocused();
  await page.keyboard.type("SITE");
  await expect(picker(page).getByRole("option")).toHaveText([`${github.full("site")}Public`]);
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("link", { name: github.full("site") })).toBeVisible();
  // A public repository shows its stars, connected or linked.
  await expect(panel(page)).toContainText("3 stars");
});

test("once the app is uninstalled on GitHub, the panel says so and connects again", async ({ page, context, browser }) => {
  await signUpAndLogIn(page, "GitHub app gone");
  const projectId = await newProject(page);
  const editor = await addEditor(browser, page, projectId);
  const github = await loginToGithub(context, {
    authorized: true,
    installed: ["another", "plans"],
    repositories: [{ name: "another" }, { name: "plans", private: true, issues: ["Pick a date"] }],
  });
  await page.goto(`/projects/${projectId}`);
  await connectButton(page).click();
  await picker(page).getByRole("option", { name: github.full("plans") }).click();
  await expect(panel(page).getByRole("link", { name: "#1 Pick a date" })).toBeVisible();

  // The server still holds the token it just used, so GitHub refuses that one first.
  await github.suspend();
  await page.reload();
  await expect(panel(page)).toContainText(`AI Multi is suspended on GitHub, so it can't read ${github.full("plans")} until the suspension is lifted there.`);
  await github.uninstall();
  await page.reload();
  await expect(panel(page)).toContainText(`AI Multi was uninstalled on GitHub, so it can't read ${github.full("plans")} any more.`);
  await expect(panel(page).getByRole("button", { name: "Disconnect" })).toBeVisible();
  await expectAccessible(page, "a broken connection");
  await editor.goto(`/projects/${projectId}`);
  await expect(panel(editor)).toContainText("The project's owner or an admin can reconnect it.");
  await expect(panel(editor).getByRole("button")).toHaveCount(0);
  await editor.context().close();

  // Installing the app again and picking the same repository, which comes first, brings it back.
  await panel(page).getByRole("button", { name: "Reconnect" }).click();
  await page.getByLabel(github.full("another")).check();
  await page.getByLabel(github.full("plans")).check();
  await page.getByRole("button", { name: "Install" }).click();
  await expect(picker(page).getByRole("option")).toHaveText([`${github.full("plans")}Private`, `${github.full("another")}Public`]);
  await picker(page).getByRole("option").first().click();
  await expect(panel(page).getByRole("link", { name: "#1 Pick a date" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Reconnect" })).toHaveCount(0);

  // A repository renamed on GitHub keeps its connection and gets its new name.
  await queryDatabase(`UPDATE "Project" SET "githubRepo" = 'old/name' WHERE id = $1`, [projectId]);
  await page.reload();
  await expect(panel(page).getByRole("link", { name: github.full("plans") })).toBeVisible();
  expect((await storedConnection(projectId)).githubRepo).toBe(github.full("plans"));
});

test("coming back from GitHub without a repository says why", async ({ page, context }) => {
  await signUpAndLogIn(page, "GitHub app maybe");
  const projectId = await newProject(page);
  await loginToGithub(context, { needsApproval: true, repositories: [{ name: "plans" }] });
  await page.goto(`/projects/${projectId}`);
  await connectButton(page).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(panel(page).getByRole("alert")).toHaveText("You cancelled on GitHub, so nothing was connected.");
  await expect(panel(page).getByRole("alert")).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

  // An organization's member can only ask its owners to install the app.
  await connectButton(page).click();
  await page.getByRole("button", { name: "Authorize AI Multi" }).click();
  await page.getByRole("button", { name: "Request" }).click();
  await expect(panel(page).getByRole("alert")).toContainText("GitHub asked the organization's owners to approve AI Multi.");
  // The message comes with the page; the button works once the page has started, which also cleans the address.
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

  // Installed without choosing anything the app can open: the picker sends them back to choose.
  const github = await loginToGithub(context, { authorized: true, installed: [], repositories: [{ name: "plans" }] });
  await connectButton(page).click();
  await expect(picker(page)).toContainText(`AI Multi can't open any of @${github.login}'s repositories yet.`);
  await expectAccessible(page, "an empty picker");
  await picker(page).getByRole("button", { name: "Choose repositories on GitHub" }).click();
  await page.getByLabel(github.full("plans")).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(picker(page).getByRole("option")).toHaveCount(1);

  // The list lasts an hour.
  await queryDatabase(`UPDATE "GithubRepositoryList" SET "expiresAt" = now() - interval '1 minute' WHERE "userId" = $1`, [await sessionUserId(context)]);
  await picker(page).getByRole("option").click();
  await expect(picker(page)).toContainText("The list from GitHub has expired.");
  await picker(page).getByRole("button", { name: "Get the list again" }).click();
  await picker(page).getByRole("option", { name: github.full("plans") }).click();
  await expect(panel(page).getByRole("link", { name: github.full("plans") })).toBeVisible();

  // Someone who changes the app's repositories on GitHub's own pages lands on Projects.
  await context.clearCookies({ name: "ai_multi_task_github_trip" });
  await page.goto("/api/github/setup?installation_id=1&setup_action=update");
  await expect(page).toHaveURL(/\/projects\?github=installed$/);
  await expect(page.getByText("GitHub saved the repositories AI Multi can open.")).toBeVisible();
});

test("nobody connects a repository, or a GitHub account, that isn't theirs", async ({ page, context, browser }) => {
  await signUpAndLogIn(page, "GitHub app victim");
  const projectId = await newProject(page);
  await loginToGithub(context, { authorized: true, installed: ["mine"], repositories: [{ name: "mine" }] });

  // Someone else on AI Multi, with a private repository the app can open.
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await signUpAndLogIn(other, "GitHub app other");
  const theirs = await loginToGithub(otherContext, { authorized: true, installed: ["secret"], repositories: [{ name: "secret", private: true }] });
  const { repositories } = await theirs.state();

  // Its ID alone connects nothing, even with a list of one's own.
  await page.goto(`/projects/${projectId}`);
  await connectButton(page).click();
  await expect(picker(page).getByRole("option")).toHaveCount(1);
  const refused = await page.request.put(`/api/projects/${projectId}/github`, { data: { repositoryId: String(repositories[0].id) } });
  expect(refused.status()).toBe(409);
  expect(await storedConnection(projectId)).toEqual({ githubRepo: null, githubInstallationId: null, githubRepositoryId: null });

  // A link that finishes someone else's trip to GitHub changes nothing for whoever opens it.
  const otherProject = await newProject(other);
  const { url } = (await (await other.request.post(`/api/projects/${otherProject}/github/connect`, { data: {} })).json()) as { url: string };
  const back = (await other.request.get(url, { maxRedirects: 0 })).headers().location;
  expect(back).toContain("/api/github/callback?code=");
  await context.clearCookies({ name: "ai_multi_task_github_trip" });
  await page.goto(back);
  await expect(page).toHaveURL(/\/projects\?github=failed$/);
  await expect(page.getByText("Connecting to GitHub didn't work. Try again.")).toBeVisible();
  const { rows } = await queryDatabase(`SELECT "githubUsername" FROM "User" WHERE id = $1`, [await sessionUserId(context)]);
  expect(rows[0].githubUsername).not.toBe(theirs.login);
  await otherContext.close();
});

test("a guest needs an account to connect GitHub", async ({ page }) => {
  await page.goto("/");
  await continueAsGuest(page);
  const projectId = await newProject(page);
  await page.goto(`/projects/${projectId}`);
  await connectButton(page).click();
  await expect(page.getByRole("dialog", { name: "Connecting GitHub needs a free account" })).toBeVisible();
});
