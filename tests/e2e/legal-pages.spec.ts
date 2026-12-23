import { expect, test, type Page } from "@playwright/test";
import { continueAsGuest, expectHome } from "./helpers";

// #358: the Privacy Policy and Terms of Service, which Google's sign-in
// Branding page links to (#356), open signed out and are linked where people
// look for them.

const CONTACT = "samuelpinopena@gmail.com";

async function expectLegalLinks(page: Page, scope = page.locator("body")) {
  await expect(scope.getByRole("link", { name: "Privacy Policy" }).first()).toHaveAttribute("href", "/privacy");
  await expect(scope.getByRole("link", { name: "Terms of Service" }).first()).toHaveAttribute("href", "/terms");
}

test("both documents open signed out, dated, with the contact address", async ({ page }) => {
  const privacy = await page.goto("/privacy");
  expect(privacy?.status()).toBe(200);
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page).toHaveTitle("Privacy Policy · AI Multi");
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  // The policy is long enough that React streams it: until its reveal script runs, a hidden copy sits
  // in the page beside the one people see, so text is read from the visible document.
  const policy = page.getByRole("article");
  await expect(policy.getByText(/^Last updated [A-Z][a-z]+ \d{1,2}, \d{4}$/)).toBeVisible();
  // What Google's review looks for: how Google user data is used, and the Limited Use statement.
  await expect(policy.getByRole("heading", { name: "Google user data" })).toBeVisible();
  await expect(policy.getByText(/adheres to the Google API Services User Data Policy, including the Limited Use requirements/)).toBeVisible();
  await expect(policy.getByText("AI Multi is for people 18 and older.")).toBeVisible();
  // AI apps connected over MCP (#478): what they see, who processes it, and how to disconnect them (#477).
  await expect(policy.getByRole("heading", { name: "Connected AI apps" })).toBeVisible();
  await expect(policy.getByText(/that company's terms and privacy policy apply, not this one/)).toBeVisible();
  await expect(policy.getByText(/on the Integrations page, under Connected apps, click Disconnect next to the app/)).toBeVisible();
  // The Android app (#687, #688): what sync records and for how long (SYNC_RECORD_DAYS, and a day), and how to disconnect it.
  await expect(policy.getByRole("heading", { name: "AI Multi for Android" })).toBeVisible();
  // It goes by its own name, AI Multi for Android, everywhere in the policy (#737).
  await expect(policy).not.toContainText("Multi app");
  await expect(policy.getByText(/These records are deleted after 91 days, and backups leave them out/)).toBeVisible();
  await expect(policy.getByText(/click Disconnect next to AI Multi for Android/)).toBeVisible();
  // Connecting GitHub (#487, #283, #488, #489, #490, #491): what it reads, sends, keeps and never stores, and how to disconnect it.
  await expect(policy.getByRole("heading", { name: "GitHub repositories" })).toBeVisible();
  await expect(policy.getByText(/numbers, titles and states, when they last changed, and the GitHub usernames of the people who opened them/)).toBeVisible();
  await expect(policy.getByText(/With a task, it keeps the pull requests that name it, the issue made from it, and the pull requests and issues someone links to it/)).toBeVisible();
  await expect(policy.getByText(/An import reads the same of all its open issues, its closed ones or both/)).toBeVisible();
  await expect(policy.getByText(/A task made from an issue also has the issue's description and labels/)).toBeVisible();
  await expect(policy.getByText(/it also reads the last runs of the repository's workflows on its default branch/)).toBeVisible();
  await expect(policy.getByText(/It also keeps the name of the repository's default branch and, for each workflow that failed there, the last failure/)).toBeVisible();
  await expect(policy.getByText(/AI Multi stores no other pull requests, issues, descriptions, branch names or runs/)).toBeVisible();
  await expect(policy.getByText(/AI Multi opens an issue with the task's title and description, a link to the task/)).toBeVisible();
  await expect(policy.getByText(/opens an issue only when someone sends a task/)).toBeVisible();
  await expect(policy.getByText(/in the project's GitHub section, click Disconnect/)).toBeVisible();
  await expect(page.getByRole("link", { name: CONTACT }).first()).toHaveAttribute("href", `mailto:${CONTACT}`);

  const terms = await page.goto("/terms");
  expect(terms?.status()).toBe(200);
  await expect(page).toHaveTitle("Terms of Service · AI Multi");
  await expect(page.getByRole("heading", { level: 1, name: "Terms of Service" })).toBeVisible();
  await expect(page.getByText("You must be at least 18 years old.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: CONTACT }).first()).toHaveAttribute("href", `mailto:${CONTACT}`);

  // Each links to the other, from its footer.
  await expectLegalLinks(page, page.getByRole("navigation", { name: "Legal" }));
  await page.getByRole("navigation", { name: "Legal" }).getByRole("link", { name: "Privacy Policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("the home page links both before a workspace exists, a guest's Home doesn't, and log in and sign up do", async ({ browser, baseURL, page }) => {
  // The home page that Google's Branding page names must link the privacy policy. What "/" serves with no
  // cookies, before the browser starts a guest workspace (#460), is the start page, which links both.
  const noCookies = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const start = await noCookies.newPage();
    expect((await start.goto("/"))?.status()).toBe(200);
    await expect(start.getByRole("heading", { level: 1, name: "AI Multi" })).toBeVisible();
    await expectLegalLinks(start, start.getByRole("navigation", { name: "Legal" }));
  } finally {
    await noCookies.close();
  }

  // Then the guest's Home has no legal text (#545): both documents are in the settings menu (app-shell.spec.ts).
  await page.goto("/");
  await expectHome(page);
  await expect(page.getByText("AI Multi, a free app by Samuel Pino.")).toHaveCount(0);
  await expect(page.locator("#main-content").getByRole("link", { name: /^(Privacy Policy|Terms of Service)$/ })).toHaveCount(0);

  await page.goto("/login");
  await expect(page.getByText("By continuing, you agree to the Terms of Service and the Privacy Policy.")).toBeVisible();
  await expectLegalLinks(page);

  await page.goto("/signup");
  await expect(
    page.getByText("You must be 18 or older. By creating an account or continuing with Google, you agree to the Terms of Service and the Privacy Policy."),
  ).toBeVisible();
  await expectLegalLinks(page);
  await page.getByRole("link", { name: "Terms of Service" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Terms of Service" })).toBeVisible();
});

test("signed in, the documents still open, and the Account page links to them", async ({ page }) => {
  await continueAsGuest(page);
  await page.goto("/privacy");
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();

  await page.goto("/account");
  await expectLegalLinks(page, page.locator("#main-content"));
  // Guests have no email to write from, so the deletion note is for accounts.
  await expect(page.getByText("To get a copy of your data or delete your account")).toHaveCount(0);
});

test("no Search Console tag until GOOGLE_SITE_VERIFICATION is set", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('meta[name="google-site-verification"]')).toHaveCount(0);
});
