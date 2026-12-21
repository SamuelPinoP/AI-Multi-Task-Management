// Creates the "AI Multi" GitHub App from manifest.json (#487): run `npm run github-app:create`, open the page it names, and
// click Create on GitHub. GitHub gives a new App's secrets to whoever started it, so this runs on the owner's computer: it
// takes the manifest to GitHub, gets the App's five settings back and writes them to .env.github-app, which git ignores, to
// import in Vercel. It never prints a secret. The steps are in the README, "Setting up the AI Multi app".
//
// For an App of your own, such as one to try this out locally: npm run github-app:create -- --url http://localhost:3000
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const ENV_FILE = ".env.github-app";

/** manifest.json for the site at `siteUrl`. The webhook's address stays as it is: it's off, and GitHub refuses localhost there. */
export function githubAppManifest(siteUrl) {
  const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
  if (!siteUrl) return manifest;
  const moved = (address) => address.replace(manifest.url, siteUrl.replace(/\/+$/, ""));
  return { ...manifest, url: moved(manifest.url), callback_urls: manifest.callback_urls.map(moved), setup_url: moved(manifest.setup_url) };
}

/** The App's settings as an env file: one line each, without quotes, so a value can also be pasted as it is. */
export function githubAppEnv({ id, slug, client_id, client_secret, pem }) {
  const settings = {
    GITHUB_APP_ID: id,
    GITHUB_APP_SLUG: slug,
    GITHUB_APP_CLIENT_ID: client_id,
    GITHUB_APP_CLIENT_SECRET: client_secret,
    GITHUB_APP_PRIVATE_KEY: String(pem).trim().replace(/\r?\n/g, "\\n"),
  };
  return Object.entries(settings)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");
}

const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/**
 * The page on localhost: `/` takes the manifest to GitHub, and GitHub comes back to `/created` with a code that is good for
 * one hour and one answer. `onCreated` gets the App's address once its settings are in `envFile`.
 */
export function githubAppCreator({ manifest, envFile, onCreated, fetch = globalThis.fetch }) {
  const state = randomBytes(24).toString("base64url");
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const page = (status, body) =>
      response
        .writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
        .end(`<!doctype html><html lang="en"><title>AI Multi on GitHub</title><body style="font: 1rem system-ui; margin: 3rem">${body}</body></html>`);

    if (url.pathname === "/") {
      const withReturn = { ...manifest, redirect_url: `http://localhost:${server.address().port}/created` };
      page(
        200,
        `<form method="post" action="https://github.com/settings/apps/new?state=${state}">
          <input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(withReturn))}">
          <button>Continue on GitHub</button>
        </form>`,
      );
    } else if (url.pathname !== "/created") {
      page(404, "Nothing here.");
    } else if (url.searchParams.get("state") !== state || !url.searchParams.get("code")) {
      page(400, 'GitHub\'s answer is for another try. <a href="/">Start again</a>.');
    } else {
      try {
        const answer = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(url.searchParams.get("code"))}/conversions`, {
          method: "POST",
          headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AI-Multi" },
        });
        if (!answer.ok) throw new Error(`GitHub answered ${answer.status}.`);
        const app = await answer.json();
        // "wx": never over a file that's there, which could hold another App's only key. Mode 600: for this account only.
        writeFileSync(envFile, githubAppEnv(app), { flag: "wx", mode: 0o600 });
        page(200, `Created. Its settings are in ${escapeHtml(envFile)}: go back to the terminal for the next step.`);
        onCreated(String(app.html_url));
      } catch (error) {
        page(502, `The app's settings didn't arrive: ${escapeHtml(error instanceof Error ? error.message : "unknown error")} Reload this page to try again.`);
      }
    }
  });
  return server;
}

function main() {
  const { values } = parseArgs({ options: { url: { type: "string" } } });
  if (existsSync(ENV_FILE)) {
    console.error(`${ENV_FILE} is already here, and could hold the only copy of an app's key. Move or delete it first.`);
    process.exit(1);
  }
  const server = githubAppCreator({
    manifest: githubAppManifest(values.url),
    envFile: ENV_FILE,
    onCreated: (address) => {
      console.log(`Created ${address}. Its five settings are in ${ENV_FILE}.`);
      console.log("Next: import that file in Vercel (Settings > Environment Variables > Import .env), for Production only, then delete it.");
      server.close();
      server.closeAllConnections();
    },
  });
  server.listen(0, "localhost", () => {
    console.log(`Open http://localhost:${server.address().port} in the browser where you're logged in to GitHub. Ctrl+C stops.`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
