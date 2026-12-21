import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Client, Pool } from "pg";
import { SESSION_COOKIE_NAME } from "../../src/lib/auth-constants";
import { TIME_ZONE_COOKIE } from "../../src/lib/user-time";
import { DEMO_PROJECTS, resetVisitState, seedDemoWorkspace } from "./demo-workspace";
import {
  DEMO_NOW,
  DEMO_TIME_ZONE,
  SCREENSHOT_THEMES,
  SCREENSHOTS_DATABASE,
  screenshotFileName,
  screenshotsDatabaseUrl,
} from "./screenshots-core.mjs";

/*
 * `npm run screenshots` (#295): the README's pictures of the app, taken from a demo workspace.
 *
 * 1. Makes its own database on the local PostgreSQL server that DATABASE_URL names, migrates it and
 *    seeds the demo workspace (demo-workspace.ts).
 * 2. Builds the app (skip with `-- --no-build` to reuse a fresh build) and serves the production
 *    build, its clock stopped at the demo's "now" (fixed-clock.mjs). The browser's clock too.
 * 3. Saves Home, Tasks, a project and its chat in docs/screenshots: desktop and phone, light and dark.
 * 4. Drops its database.
 */

const root = process.cwd();
const outputDir = path.join(root, "docs", "screenshots");
const port = process.env.SCREENSHOTS_PORT || "3300";
const baseURL = `http://localhost:${port}`;
const shouldBuild = !process.argv.includes("--no-build");
let databaseUrl: string;
try {
  databaseUrl = screenshotsDatabaseUrl(process.env.DATABASE_URL);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
// An installed Chromium to start instead of Playwright's own, as in the e2e runs (docs/development.md).
const executablePath = process.env.E2E_CHROMIUM_PATH || undefined;

/** The same switches as the e2e server, so no email, AI model or storage bucket is reached. */
const serverEnv: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: "",
  PREVIEW_DATABASE_URL: "",
  VERCEL_ENV: "",
  TZ: "UTC",
  EMAIL_PROVIDER: "disabled",
  AI_PROVIDER: "fake",
  GEMINI_API_KEY: "",
  GITHUB_TOKEN: "",
  MCP_ENABLED: "",
  MOBILE_APP_ENABLED: "",
  ADMIN_EMAILS: "",
  PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "local",
  PROJECT_CHAT_STORAGE_PROVIDER: "",
  PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "local",
};

const DEVICES: Record<string, BrowserContextOptions> = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { ...devices["Pixel 7"] },
};

type Shot = { name: string; path: string; ready: (page: Page) => Promise<void> };

const project = DEMO_PROJECTS.website;
const SHOTS: Shot[] = [
  {
    name: "home",
    path: "/",
    ready: (page) => page.getByRole("link", { name: "Write the launch announcement" }).first().waitFor(),
  },
  {
    name: "tasks",
    path: "/tasks",
    ready: (page) => page.getByText("Plan next week's sprint").first().waitFor(),
  },
  {
    name: "project",
    path: `/projects/${project.id}`,
    ready: (page) => page.getByText("Set up redirects from the old docs").first().waitFor(),
  },
  {
    name: "project-chat",
    path: `/projects/${project.id}/chat`,
    ready: (page) => page.getByText("The redirects from the old docs are ready for review too.").first().waitFor(),
  },
];

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [command, ...args], { cwd: root, env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ${args[0]} exited with ${code}.`))));
  });
}

const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");
const nextCli = path.join(root, "node_modules", "next", "dist", "bin", "next");

/** Drops the script's database if it's there; with `create`, makes it again, empty. */
async function resetDatabase(create: boolean) {
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${SCREENSHOTS_DATABASE}" WITH (FORCE)`);
    if (create) await admin.query(`CREATE DATABASE "${SCREENSHOTS_DATABASE}"`);
  } catch (error) {
    throw new Error(`Couldn't make the ${SCREENSHOTS_DATABASE} database: DATABASE_URL's user needs CREATEDB. ${(error as Error).message}`);
  } finally {
    await admin.end();
  }
}

async function startServer() {
  const server = spawn(process.execPath, [nextCli, "start", "--hostname", "localhost", "--port", port], {
    cwd: root,
    // The server's clock stands at the demo's "now".
    env: { ...serverEnv, NODE_OPTIONS: `--import ${pathToFileURL(path.join(root, "scripts", "screenshots", "fixed-clock.mjs")).href}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr?.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error("The server stopped before it was ready.");
    try {
      if ((await fetch(`${baseURL}/login`, { redirect: "manual" })).status < 500) return server;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The server at ${baseURL} wasn't ready after a minute.`);
}

async function takeShot(browser: Browser, prisma: PrismaClient, token: string, shot: Shot, device: string, theme: string) {
  const context = await browser.newContext({
    ...DEVICES[device],
    baseURL,
    colorScheme: theme as "light" | "dark",
    locale: "en-US",
    timezoneId: DEMO_TIME_ZONE,
    reducedMotion: "reduce",
    // The production build's service worker would keep pages between pictures.
    serviceWorkers: "block",
  });
  try {
    await context.addCookies([
      { name: SESSION_COOKIE_NAME, value: token, url: baseURL, httpOnly: true, sameSite: "Lax" },
      { name: TIME_ZONE_COOKIE, value: encodeURIComponent(DEMO_TIME_ZONE), url: baseURL, sameSite: "Lax" },
    ]);
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(DEMO_NOW));
    await resetVisitState(prisma);
    await page.goto(shot.path);
    await shot.ready(page);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    const file = path.join(outputDir, screenshotFileName(shot.name, device, theme));
    await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
    console.log(`Saved ${path.relative(root, file)}`);
  } finally {
    await context.close();
  }
}

async function main() {
  if (!shouldBuild && !existsSync(path.join(root, ".next", "BUILD_ID"))) {
    throw new Error("There's no production build: run without --no-build, or run `npx next build` first.");
  }

  await resetDatabase(true);
  let server: ChildProcess | undefined;
  let browser: Browser | undefined;
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    await run(prismaCli, ["migrate", "deploy"], serverEnv);
    const token = await seedDemoWorkspace(prisma, DEMO_TIME_ZONE);
    if (shouldBuild) await run(nextCli, ["build"], serverEnv);

    server = await startServer();
    browser = await chromium.launch({ executablePath });
    mkdirSync(outputDir, { recursive: true });
    for (const shot of SHOTS) {
      for (const device of Object.keys(DEVICES)) {
        for (const theme of SCREENSHOT_THEMES) await takeShot(browser, prisma, token, shot, device, theme);
      }
    }
  } finally {
    await browser?.close();
    server?.kill();
    await prisma.$disconnect();
    await pool.end();
    await resetDatabase(false);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
