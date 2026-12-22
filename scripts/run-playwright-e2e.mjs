import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { firebaseTestEnv } from "./e2e-firebase.mjs";
import { githubAppTestEnv } from "./e2e-github-app.mjs";
import { nodeConnectCrashWarning } from "./node-connect-crash.mjs";

const root = process.cwd();
const e2ePort = process.env.E2E_PORT || "3100";
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${e2ePort}`;
const shouldStartServer = !process.env.PLAYWRIGHT_BASE_URL;
// "start" serves the production build (run `npm run build` first); CI uses it
// because a cold dev server compiles every route on first use.
const serverMode = process.env.E2E_SERVER_MODE === "start" ? "start" : "dev";

const e2eEnv = {
  ...process.env,
  // appAdminEmail() in tests/e2e/helpers.ts: the accounts that may open the free-tier usage
  // page (#286), one for each of up to four workers, so two tests at once never share one (#582).
  ADMIN_EMAILS: [0, 1, 2, 3].map((worker) => `usage-admin-${worker}@example.test`).join(","),
  EMAIL_PROVIDER: "disabled",
  GUEST_LOGIN_ENABLED: "true",
  PLAYWRIGHT_BASE_URL: baseURL,
  PROJECT_CHAT_DEFAULT_STORAGE_PROVIDER: "local",
  PROJECT_CHAT_PUBLIC_UPLOAD_PATH: "/uploads/project-chat",
  PROJECT_CHAT_STORAGE_PROVIDER: "",
  PROJECT_CHAT_VIDEO_STORAGE_PROVIDER: "local",
  SIGNUP_ENABLED: "true",
  // The GitHub stand-in from tests/e2e/github-stub.ts (Playwright's global setup).
  GITHUB_API_URL: `http://127.0.0.1:${Number(e2ePort) + 1000}`,
  GITHUB_TOKEN: "",
  // The AI Multi app on GitHub (#487), with a key made for this run; tests/e2e/github-app-stub.ts plays its side.
  ...githubAppTestEnv(),
  // The Google sign-in stand-in from tests/e2e/google-stub.ts, and the OAuth client
  // it accepts (#356). Test values, not secrets.
  GOOGLE_CLIENT_ID: "e2e-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "e2e-client-secret",
  GOOGLE_OAUTH_URL: `http://127.0.0.1:${Number(e2ePort) + 1001}`,
  // The app's Android client in the stand-in's project (#725), as tests/e2e/google-stub.ts names it in ID tokens.
  GOOGLE_ANDROID_CLIENT_IDS: "e2e-android.apps.googleusercontent.com",
  // The AI assistant (#307) answers by the fake provider's rules (src/lib/ai/providers/fake.ts),
  // so no test calls a real model, whatever key a local .env holds.
  AI_PROVIDER: "fake",
  GEMINI_API_KEY: "",
  // AI apps over MCP (#478): on, with a signing secret tests/e2e/mcp.spec.ts mints its own
  // tokens with. A test value, not a secret.
  MCP_ENABLED: "true",
  MCP_TOKEN_SECRET: "e2e-mcp-token-secret-not-a-real-secret",
  // The Android app's sign-in and API (#687, #688), with the same secret.
  MOBILE_APP_ENABLED: "true",
  // Live updates (#496) through the Worker's stand-in from tests/e2e/realtime-stub.ts, with the secret
  // it checks. A test value, not a secret.
  REALTIME_URL: `http://127.0.0.1:${Number(e2ePort) + 1002}`,
  REALTIME_SECRET: "e2e-realtime-secret-not-a-real-secret-0123",
  // Push messages to the Android app (#689) through Firebase's stand-in from tests/e2e/fcm-stub.ts, with a
  // service account whose key is made for this run.
  ...firebaseTestEnv(e2ePort),
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(server) {
  const deadline = Date.now() + 120_000;

  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error("The Next.js E2E server exited before it was ready.");
    }

    try {
      const response = await fetch(baseURL, { redirect: "manual" });
      if (response.status < 500) return;
    } catch {}

    await delay(250);
  }

  throw new Error(`Timed out waiting for the E2E server at ${baseURL}.`);
}

async function stopServer(server) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;

  server.kill();
  const exited = await Promise.race([
    once(server, "exit").then(() => true),
    delay(5_000).then(() => false),
  ]);

  if (exited) return;

  if (process.platform === "win32" && server.pid) {
    spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    server.kill("SIGKILL");
  }

  await Promise.race([once(server, "exit"), delay(5_000)]);
}

function pipeServerOutput(server) {
  server.stdout?.on("data", (chunk) => {
    process.stdout.write(`[E2E server] ${chunk}`);
  });
  server.stderr?.on("data", (chunk) => {
    process.stderr.write(`[E2E server] ${chunk}`);
  });
}

// A server that dies mid-run fails every remaining test with ERR_CONNECTION_REFUSED; its exit code
// says why (3221226505 on Windows is a crash, like the Node bug in node-connect-crash.mjs).
function reportServerExit(code, signal) {
  console.error(`[E2E server] exited during the run (code=${code}, signal=${signal}).`);
}

async function main() {
  let server = null;
  const crashWarning = nodeConnectCrashWarning();
  if (crashWarning) console.warn(`Warning: ${crashWarning}`);

  try {
    if (shouldStartServer) {
      const nextCli = path.join(root, "node_modules", "next", "dist", "bin", "next");
      server = spawn(
        process.execPath,
        [
          nextCli,
          ...(serverMode === "start" ? ["start"] : ["dev", "--webpack"]),
          "--hostname",
          "localhost",
          "--port",
          e2ePort,
        ],
        {
          cwd: root,
          env: e2eEnv,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      pipeServerOutput(server);
      await waitForServer(server);
      server.once("exit", reportServerExit);
    }

    const playwrightCli = path.join(root, "node_modules", "playwright", "cli.js");
    const testProcess = spawn(
      process.execPath,
      [playwrightCli, "test", ...process.argv.slice(2)],
      {
        cwd: root,
        env: e2eEnv,
        stdio: "inherit",
      },
    );

    const [code, signal] = await once(testProcess, "exit");
    if (signal) process.kill(process.pid, signal);
    process.exitCode = typeof code === "number" ? code : 1;
  } finally {
    server?.off("exit", reportServerExit);
    await stopServer(server);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
