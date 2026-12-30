import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { loginToGithub } from "./github-app-stub";
import { googleStubUrl } from "./google-stub";
import { accountMenuItem, expectHome, openAccountMenu, openSection, signUpAndLogIn, uniqueName } from "./helpers";

// SMART-10: the installable app and offline reading.

/**
 * Fetches a file signed out and checks it wasn't swapped for the login page.
 * Redirects are followed: on Vercel previews the protection bypass answers
 * the first request with a redirect that sets its cookie.
 */
async function getSignedOut(request: APIRequestContext, path: string) {
  const response = await request.get(path);
  expect.soft(new URL(response.url()).pathname, path).toBe(path);
  expect.soft(response.status(), path).toBe(200);
  return response;
}

test("the manifest, icons and service worker load signed out", { tag: "@smoke" }, async ({ request }) => {
  const manifestResponse = await getSignedOut(request, "/manifest.webmanifest");
  const manifest = (await manifestResponse.json()) as {
    name: string;
    display: string;
    start_url: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({ name: "AI Multi", display: "standalone", start_url: "/" });
  // Chrome's install criteria: a 192px and a 512px icon. Android also wants a maskable one. Once
  // it's installed, "Open in app" in Chrome's address bar shows the 16px or the 32px one (SamuelPinoP/Multi#889).
  expect(manifest.icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["16x16", "32x32", "192x192", "512x512"]));
  expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);

  // Also push notifications' icon, and the badge they show in Android's status bar (public/sw.js).
  for (const src of [...manifest.icons.map((icon) => icon.src), "/icons/apple-touch-icon.png", "/icons/icon-192.png", "/icons/badge-96.png"]) {
    const icon = await getSignedOut(request, src);
    expect.soft(icon.headers()["content-type"], src).toBe("image/png");
  }

  const worker = await getSignedOut(request, "/sw.js");
  expect(worker.headers()["content-type"]).toContain("javascript");
  expect(worker.headers()["cache-control"]).toContain("no-cache");
});

test("pages link the manifest and the iPhone icon", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/login");
  // Vercel previews render the manifest link twice (both with crossorigin="use-credentials"); either works.
  await expect(page.locator('link[rel="manifest"]').first()).toHaveAttribute("href", "/manifest.webmanifest");
  await expect(page.locator('link[rel="apple-touch-icon"]').first()).toHaveAttribute("href", "/icons/apple-touch-icon.png");
});

test.describe("offline reading", () => {
  test.use({ serviceWorkers: "allow" });
  test.skip(process.env.E2E_SERVER_MODE !== "start", "The service worker registers in production builds only.");

  /** How many pages and API answers are saved for offline reading. Doesn't create caches. */
  async function savedEntries(page: Page) {
    return page.evaluate(async () => {
      let total = 0;
      for (const name of await caches.keys()) {
        if (name.startsWith("ai-multi-user-")) total += (await (await caches.open(name)).keys()).length;
      }
      return total;
    });
  }

  /** Whether a page (or API answer) at `path` is saved in the given cache. */
  async function isSaved(page: Page, cacheName: string, path: string) {
    return page.evaluate(
      async ({ cacheName, path }) => Boolean(await caches.match(new URL(path, location.href).href, { cacheName })),
      { cacheName, path },
    );
  }

  /** Whether any saved page or API answer holds `text`. Doesn't create caches. */
  async function anySavedHolds(page: Page, text: string) {
    return page.evaluate(async (text) => {
      for (const name of await caches.keys()) {
        if (!name.startsWith("ai-multi-user-")) continue;
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          if ((await (await cache.match(request))?.text())?.includes(text)) return true;
        }
      }
      return false;
    }, text);
  }

  test("opened pages stay readable offline, and logging out deletes them", async ({ page, context }) => {
    const account = await signUpAndLogIn(page, "Offline");
    const title = uniqueName("Read me offline");
    expect((await page.request.post("/api/tasks", { data: { title } })).status()).toBe(201);

    // The worker installed itself on the sign-up page. Start over as someone who comes back
    // with a session but no worker yet: the first page loads before the worker takes over,
    // then hands it the URLs to save.
    await page.evaluate(async () => {
      for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
    });
    await page.goto("/tasks");
    await expect(page.getByText(title)).toBeVisible();
    await expect.poll(async () => (await isSaved(page, "ai-multi-user-pages", "/tasks")) && isSaved(page, "ai-multi-user-api", "/api/tasks?description=preview")).toBe(true);

    // Pages opened once the worker is in charge are saved as they load. Home lists the task too.
    await page.goto("/");
    await expectHome(page);
    await expect.poll(() => isSaved(page, "ai-multi-user-pages", "/")).toBe(true);

    await context.setOffline(true);
    await page.goto("/tasks");
    await expect(page.getByText(title)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toBeVisible();

    // In-app links work offline too: the app falls back to a full page load, which the worker answers.
    await openSection(page, "Home");
    await expectHome(page);
    // The sidebar link also shows the task count ("Tasks 1"). Home lists the task as well, so
    // wait for the Tasks page before looking for it.
    await page.locator("aside").getByRole("link", { name: /^Tasks\b/ }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();

    // A page never opened on this device gets the offline notice instead of a browser error.
    await page.goto("/goals");
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();

    await context.setOffline(false);
    await page.goto("/tasks");
    await expect(page.getByText(title)).toBeVisible();
    expect(await savedEntries(page)).toBeGreaterThan(0);
    expect(await anySavedHolds(page, title)).toBe(true);
    expect(await anySavedHolds(page, account.name)).toBe(true);

    // Logging out lands in a new guest workspace (#544), which saves the pages it opens, but nothing
    // the account saved is left: not its task, nor any page with its name.
    await openAccountMenu(page);
    await accountMenuItem(page, "Log out").click();
    await expect(page.getByRole("link", { name: "Write the launch post" }).first()).toBeVisible();
    expect(await anySavedHolds(page, title)).toBe(false);
    expect(await anySavedHolds(page, account.name)).toBe(false);
    expect(await isSaved(page, "ai-multi-user-pages", "/tasks")).toBe(false);
  });

  test("offline, a page shows what its last visit brought, after a switch between tabs too (#777)", async ({ page, context }) => {
    await signUpAndLogIn(page, "Offline switcher");
    await page.goto("/notes");
    await expect(page.getByRole("heading", { level: 1, name: "Notes" })).toBeVisible();
    await expect.poll(() => isSaved(page, "ai-multi-user-pages", "/notes")).toBe(true);
    await openSection(page, "Home");
    await expectHome(page);

    // The next visit is a switch from Home, which loads no new document for the worker to save.
    const title = uniqueName("Written since");
    expect((await page.request.post("/api/notes", { data: { title, content: "" } })).status()).toBe(201);
    await openSection(page, "Notes");
    await expect(page.getByText(title)).toBeVisible();
    await expect.poll(() => anySavedHolds(page, title)).toBe(true);

    await context.setOffline(true);
    await page.goto("/notes");
    await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();
  });

  test("a file on a task opens offline, from the copy this browser keeps (#743)", async ({ page, context }) => {
    await signUpAndLogIn(page, "Offline files");
    const created = await page.request.post("/api/tasks", { data: { title: uniqueName("Photo for the train") } });
    const address = `/tasks/${((await created.json()) as { id: string }).id}`;
    await page.goto(address);
    await expect(page.getByLabel("Title")).toBeEditable();
    const files = page.getByRole("region", { name: "Attachments" });
    await files.locator('input[type="file"]').setInputFiles(join(process.cwd(), "tests", "fixtures", "sample-photo.png"));
    const photo = files.getByRole("button", { name: "Open sample-photo.png", exact: true });
    await expect(photo).toBeEnabled();
    await page.reload();
    await expect.poll(() => anySavedHolds(page, "sample-photo.png")).toBe(true);

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toBeVisible();
    await photo.click();
    const picture = page.getByRole("dialog", { name: "sample-photo.png" }).getByRole("img", { name: "sample-photo.png" });
    await expect.poll(() => picture.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(240);
  });
});

test.describe("addresses that work once (#863)", () => {
  test.use({ serviceWorkers: "allow" });
  test.skip(process.env.E2E_SERVER_MODE !== "start", "The service worker registers in production builds only.");

  /** Waits until the worker answers for this site, as on every visit after the first. */
  async function workerInCharge(page: Page) {
    const inCharge = () =>
      page.evaluate(async () => {
        const { navigationPreload } = await navigator.serviceWorker.ready;
        return navigator.serviceWorker.controller !== null && (await navigationPreload.getState()).enabled;
      });
    await expect.poll(inCharge).toBe(true);
  }

  test("GitHub's way back is opened once, so the repository connects", async ({ page, context }) => {
    await signUpAndLogIn(page, "Worker GitHub");
    const created = await page.request.post("/api/projects", { data: { name: uniqueName("Connected") } });
    const github = await loginToGithub(context, { repositories: [{ name: "plans" }] });
    await page.goto(`/projects/${((await created.json()) as { id: string }).id}`);
    await workerInCharge(page);

    await page.getByRole("region", { name: "GitHub" }).getByRole("button", { name: "Connect GitHub" }).click();
    await page.getByRole("button", { name: "Authorize AI Multi" }).click();
    await page.getByLabel(github.full("plans")).check();
    await page.getByRole("button", { name: "Install" }).click();
    await page.getByRole("dialog", { name: "Choose a repository" }).getByRole("option", { name: github.full("plans") }).click();
    await expect(page.getByText("Repository connected")).toBeVisible();
    // Once before installing the app and once after. A second request with the same code would fail.
    expect((await github.state()).codesTried).toBe(2);
  });

  test("Google's way back is opened once, so nobody has to log in again", async ({ page, context }) => {
    const sub = `1${Date.now()}`;
    const account = { sub, email: `e2e.worker.${sub}@gmail.com`, name: "Worker Google" };
    await context.addCookies([{ name: "stub_account", value: encodeURIComponent(JSON.stringify(account)), url: googleStubUrl() }]);
    await page.goto("/signup");
    await workerInCharge(page);

    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expectHome(page);
    expect(await (await page.request.get(`${googleStubUrl()}/test/tries?sub=${sub}`)).json()).toEqual({ tries: 1 });
  });
});
