import { defineConfig, devices } from "@playwright/test";
import { firebaseTestEnv } from "./scripts/e2e-firebase.mjs";
import { githubAppTestEnv } from "./scripts/e2e-github-app.mjs";

const e2ePort = process.env.E2E_PORT || "3100";
// tests/e2e/github-stub.ts answers for GitHub's API on this port (SMART-12),
// and tests/e2e/google-stub.ts for Google's sign-in on the next one (#356).
const githubStubUrl = `http://127.0.0.1:${Number(e2ePort) + 1000}`;
const googleStubUrl = `http://127.0.0.1:${Number(e2ePort) + 1001}`;
// tests/e2e/realtime-stub.ts stands in for the live-updates Worker (#496) on the one after, and
// tests/e2e/fcm-stub.ts for Firebase Cloud Messaging (#689) on the next (scripts/e2e-firebase.mjs).
const realtimeStubUrl = `http://127.0.0.1:${Number(e2ePort) + 1002}`;
const baseURL =
  process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${e2ePort}`;
const isCI = Boolean(process.env.CI);
// "start" builds the app and serves the production build. A dev server takes
// about a second to hydrate each page, so tests that type or click right after
// load can act on the server-rendered HTML. Both modes use webpack, because
// Turbopack won't compile a worktree whose node_modules is a junction to
// another checkout; CI's `npm run build` still uses Turbopack, like Vercel.
const serveProductionBuild = process.env.E2E_SERVER_MODE === "start";
const nextCli = "node node_modules/next/dist/bin/next";
const serverArgs = `--hostname localhost --port ${e2ePort}`;
// Vercel preview URLs are behind Deployment Protection; CI passes this secret
// so the @smoke tests can reach them.
const vercelBypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
// A Chromium that's already installed, for a machine whose browser isn't the build this Playwright
// downloads, such as a cloud sandbox's /opt/pw-browsers/chromium (docs/development.md). Playwright
// starts it instead and records no video, since that build's ffmpeg is usually missing too.
const chromiumPath = process.env.E2E_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: ["./tests/e2e/github-stub.ts", "./tests/e2e/google-stub.ts", "./tests/e2e/realtime-stub.ts", "./tests/e2e/fcm-stub.ts"],
  timeout: 60_000,
  // Two tests at once against the production build, as in CI (#582): it compiles
  // nothing on demand. A cold dev server compiling routes for two workers at once
  // aborts navigations, so it keeps one.
  workers: serveProductionBuild ? 2 : 1,
  // On CI a failed test runs once more, so one slow moment on the runner
  // doesn't block a merge. A test that passes only on its retry still counts
  // as flaky: the GitHub reporter marks it with an error annotation and the
  // run summary counts it, so it gets fixed rather than hidden (#466).
  // Locally, a failure fails at once.
  retries: isCI ? 1 : 0,
  // A test.only left in by accident would skip every other test and still pass (#758).
  forbidOnly: isCI,
  expect: { timeout: 10_000 },
  // CI's Playwright check overrides these: each of its shards writes a blob report
  // (--reporter=list,github,blob in ci.yml), and its last job merges them into one HTML report (#596).
  reporter: isCI
    ? [["list"], ["github"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    // The production build registers a service worker (SMART-10). It would
    // answer requests before page.route() mocks see them, so only pwa.spec.ts
    // turns it on.
    serviceWorkers: "block",
    // The browser follows TZ like the test process does. Chromium on Windows
    // ignores TZ, so with TZ=UTC a test's new Date() and the page disagree on
    // the date every evening. user-time-zone.spec.ts still sets its own zone.
    timezoneId: process.env.TZ || undefined,
    extraHTTPHeaders: vercelBypassSecret
      ? {
          "x-vercel-protection-bypass": vercelBypassSecret,
          "x-vercel-set-bypass-cookie": "true",
        }
      : undefined,
    // CI records every test (video, trace, screenshot) so each run can be
    // watched afterwards from the HTML report.
    screenshot: isCI ? "on" : "only-on-failure",
    trace: isCI ? "on" : "on-first-retry",
    video: chromiumPath ? "off" : isCI ? "on" : "retain-on-failure",
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: serveProductionBuild
          ? `${nextCli} build --webpack && ${nextCli} start ${serverArgs}`
          : `${nextCli} dev --webpack ${serverArgs}`,
        env: {
          // appAdminEmail() in tests/e2e/helpers.ts: the accounts that may open the free-tier usage
          // page (#286), one for each of up to four workers, so two tests at once never share one (#582).
          ADMIN_EMAILS: [0, 1, 2, 3].map((worker) => `usage-admin-${worker}@example.test`).join(","),
          EMAIL_PROVIDER: "disabled",
          GUEST_LOGIN_ENABLED: "true",
          PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "local",
          PROJECT_CHAT_PUBLIC_UPLOAD_PATH: "/uploads/project-chat",
          PROJECT_CHAT_STORAGE_PROVIDER: "",
          PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "local",
          SIGNUP_ENABLED: "true",
          GITHUB_API_URL: githubStubUrl,
          GITHUB_TOKEN: "",
          // The AI Multi app on GitHub (#487), with a key made for this run; github-app-stub.ts plays its side.
          ...githubAppTestEnv(),
          // The OAuth client tests/e2e/google-stub.ts accepts; test values, not secrets.
          GOOGLE_CLIENT_ID: "e2e-client.apps.googleusercontent.com",
          GOOGLE_CLIENT_SECRET: "e2e-client-secret",
          GOOGLE_OAUTH_URL: googleStubUrl,
          // The app's Android client in the stand-in's project (#725), as tests/e2e/google-stub.ts names it in ID tokens.
          GOOGLE_ANDROID_CLIENT_IDS: "e2e-android.apps.googleusercontent.com",
          // The AI assistant answers by the fake provider's rules (#307): no test calls a real model.
          AI_PROVIDER: "fake",
          GEMINI_API_KEY: "",
          // AI apps over MCP (#478), with the signing secret tests/e2e/mcp.spec.ts mints tokens with.
          MCP_ENABLED: "true",
          MCP_TOKEN_SECRET: "e2e-mcp-token-secret-not-a-real-secret",
          // The Android app's sign-in and API (#687, #688), with the same secret.
          MOBILE_APP_ENABLED: "true",
          // Live updates (#496) through the Worker's stand-in, with the secret it checks (REALTIME_E2E_SECRET).
          REALTIME_URL: realtimeStubUrl,
          REALTIME_SECRET: "e2e-realtime-secret-not-a-real-secret-0123",
          // Push messages to the Android app (#689) through Firebase's stand-in, with a key made for this run.
          ...firebaseTestEnv(e2ePort),
        },
        reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === "true",
        // The production build runs inside this timeout too.
        timeout: serveProductionBuild ? 600_000 : 120_000,
        url: baseURL,
      },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // The browser flows again on a phone-sized screen.
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      testMatch: /(workspace|app-shell|tab-switch|accent-color|theme|home|tasks|quick-add|projects|notes|note-page|note-dictation|events|calendar|accessibility|project-insights|subtasks|goals|linked-notes|project-templates|project-github|project-github-app|project-github-checks|project-github-import|project-github-issues|project-github-sync|tree|chat-composer|message-boxes|chat-messages|chat-search|phone-fields|text-size|labels|bulk-edit|tasks-by-project|tasks-phone|project-sections|send-to-github|task-comments|direct-messages|project-members|add-people|top-bar|usage|users|feedback|ai-page|ai-proposal-card|ai-tickets|ai-bar|ai-microphone|ai-dock|ai-focus|guest-mode|guest-login|guest-start|other-tabs|integrations|oauth|task-numbers|task-estimates|login-reasons|local-drafts|link-prefetch|attachments|voice-notes|voice-note-words).spec.ts/,
    },
  ],
});
