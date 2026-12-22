// The AI Multi GitHub App for the e2e server (#487), with a key made for this run only. GitHub's stand-in
// (tests/e2e/github-app-stub.ts) plays the App's side on the port github-stub.ts listens on.
// scripts/run-playwright-e2e.mjs and playwright.config.ts both use it; nothing here is a secret.
import { generateKeyPairSync } from "node:crypto";

export const E2E_GITHUB_APP = { id: "4242", slug: "ai-multi-e2e", clientId: "Iv23e2eGithubApp", clientSecret: "e2e-github-client-secret" };

/** The App's five settings for the e2e server. */
export function githubAppTestEnv() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  // The stand-in checks what the server signs. It runs in Playwright's own process, which is this one or one it starts.
  process.env.GITHUB_APP_PRIVATE_KEY = pem;
  return {
    GITHUB_APP_ID: E2E_GITHUB_APP.id,
    GITHUB_APP_SLUG: E2E_GITHUB_APP.slug,
    GITHUB_APP_CLIENT_ID: E2E_GITHUB_APP.clientId,
    GITHUB_APP_CLIENT_SECRET: E2E_GITHUB_APP.clientSecret,
    GITHUB_APP_PRIVATE_KEY: pem,
  };
}
