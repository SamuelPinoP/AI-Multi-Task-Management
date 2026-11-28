/** The parts of `npm run screenshots` (#295) that need no database or browser, kept apart for unit tests. */

/** The demo's "now": Wednesday, November 18, 2026, at 9:41 AM in New York. */
export const DEMO_NOW = "2026-11-18T14:41:00.000Z";
/** The demo person's time zone, which the browser and the `tz` cookie use too. */
export const DEMO_TIME_ZONE = "America/New_York";

/** The database the script makes for itself, next to the one DATABASE_URL names. */
export const SCREENSHOTS_DATABASE = "ai_multi_screenshots";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * DATABASE_URL with its database swapped for the script's own. Only a PostgreSQL server on this
 * computer will do: the script drops and makes its database, which must never happen anywhere else.
 */
export function screenshotsDatabaseUrl(databaseUrl) {
  if (!databaseUrl) throw new Error("Set DATABASE_URL to your local PostgreSQL server (see CONTRIBUTING.md).");
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL isn't a valid address.");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new Error("DATABASE_URL must be a PostgreSQL address.");
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`npm run screenshots only uses a PostgreSQL server on this computer, and DATABASE_URL points at ${url.hostname}.`);
  }
  url.pathname = `/${SCREENSHOTS_DATABASE}`;
  return url.toString();
}

export const SCREENSHOT_THEMES = ["light", "dark"];

/** Each picture's file in docs/screenshots: "home-desktop-light.png". */
export function screenshotFileName(page, device, theme) {
  return `${page}-${device}-${theme}.png`;
}
