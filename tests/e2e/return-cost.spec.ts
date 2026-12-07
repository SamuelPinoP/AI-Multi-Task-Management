import { expect, test, type Page } from "@playwright/test";
import { middayTimeZone, signUpAndLogIn, uniqueName } from "./helpers";

// Coming back to an open tab asks the server one small question, and refreshes only when something changed
// (#685). The answer holds the reader's date, so the browser runs where it's midday: a run that
// crossed midnight would see the new day as a change.
test.use({ timezoneId: middayTimeZone() });

/** Half a minute away (say, on the phone), then the window gets focus again. */
async function comeBack(page: Page) {
  await page.clock.fastForward(31_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/** Each request the page makes of the server, leaving out the build's files, which are served as they are. */
function recordRequests(page: Page) {
  const seen: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(page.url()).origin || /^\/(_next\/static|_next\/image|_vercel|icons)\//.test(url.pathname)) return;
    const pageData = request.headers()["rsc"] === "1" || url.searchParams.has("_rsc");
    seen.push(`${request.method()} ${url.pathname}${pageData ? " (page data)" : ""}`);
  });
  return seen;
}

test("coming back with nothing changed costs one small request, and a change still shows", async ({ page }) => {
  test.setTimeout(120_000);
  await signUpAndLogIn(page, "E2E returner");
  const project = await page.request.post("/api/projects", { data: { name: uniqueName("Return project") } });
  expect(project.ok()).toBe(true);
  const { id } = (await project.json()) as { id: string };

  await page.clock.install();
  const seen = recordRequests(page);
  // Home and a project are drawn by the server; Tasks fetches its own list.
  for (const path of ["/", `/projects/${id}`, "/tasks"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    seen.length = 0;
    const counts = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspace-nav");
    await comeBack(page);
    expect(await (await counts).json(), path).toMatchObject({ unchanged: true });
    // Whatever else coming back set off would have started by now.
    await page.waitForTimeout(1_000);
    expect(seen, path).toEqual(["GET /api/workspace-nav"]);
  }

  // A task added on another device shows on coming back: the list, and the sidebar's count on a computer.
  const title = uniqueName("Added elsewhere");
  const added = await page.request.post("/api/tasks", { data: { title } });
  expect(added.ok()).toBe(true);
  await expect(page.getByText(title)).toHaveCount(0);
  await comeBack(page);
  await expect(page.getByText(title)).toBeVisible();
});
